import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import type { CommandContext } from 'safe-bash-contracts';
import { createGitCommand } from './index.js';

const module = new WebAssembly.Module(readFileSync(new URL(import.meta.resolve('@poe-code/git-rust/dist/git_rust.wasm'))));
const refusal = new Error('caller refused engine memory');
function budget(deny = Infinity) {
  return { calls: 0, live: 0, deny, reserve(bytes: number) {
    if (++this.calls === this.deny) throw refusal;
    this.live += bytes;
    let released = false;
    return () => { assert.equal(released, false); released = true; this.live -= bytes; };
  } };
}
async function run(memoryBudget: ReturnType<typeof budget>, packed = false) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/x', new Uint8Array([120]));
  if (packed) {
    await mkdirFusePath(fs, '/.git');
    await writeFuseFile(fs, '/.git/HEAD', Buffer.from('ref: refs/heads/main\n'));
    const header = Buffer.alloc(12);
    header.write('PACK'); header.writeUInt32BE(2, 4); header.writeUInt32BE(1, 8);
    const body = Buffer.concat([header, Buffer.from([0x31]), deflateSync(Buffer.from('x'))]);
    await writeFuseFile(fs, '/tiny.pack', Buffer.concat([body, createHash('sha1').update(body).digest()]));
  }
  return createGitCommand({ wasmModule: module }).execute({ command: 'git', args: packed ? ['index-pack', '/tiny.pack'] : ['status'], cwd: '/', env: {}, fs,
    signal: new AbortController().signal, memoryBudget, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write() {} },
  } as unknown as CommandContext);
}

test('actual engine shares caller admission and releases every accepted reservation on refusal', async () => {
  const accepted = budget();
  assert.equal((await run(accepted)).exitCode, 0);
  assert.equal(accepted.live, 0);
  assert.ok(accepted.calls > 100, 'Rust allocations reach the invocation budget');
  for (const deny of [1, 2, 3, 4, 5, 6, 7, 8, Math.floor(accepted.calls / 2), accepted.calls - 1, accepted.calls]) {
    const memory = budget(deny);
    await assert.rejects(run(memory), error => error === refusal, `reservation ${deny}`);
    assert.equal(memory.live, 0, `reservation ${deny} cleanup`);
  }
});

for (const packed of [false, true]) test(`engine and retained codec storage release after ${packed ? 'pack decoding' : 'success'}`, async () => {
  const memory = budget();
  assert.equal((await run(memory, packed)).exitCode, 0);
  assert.equal(memory.live, 0);
});

for (const phase of ['reserve_memory', 'grow_memory'] as const) test(`${phase} refusal precedes allocation and discards outstanding reservations`, async t => {
  const memory = budget();
  const Instance = WebAssembly.Instance;
  const grow = t.mock.method(WebAssembly.Memory.prototype, 'grow');
  let calls = 0, completed = 0;
  t.mock.method(WebAssembly, 'Instance', function (module: WebAssembly.Module, imports: WebAssembly.Imports) {
    const host = imports.git_host!;
    const original = host[phase] as (bytes: number) => void;
    host[phase] = (bytes: number) => {
      // Admit the input buffer, then deny parsing; growth stops on its first request.
      if (++calls === (phase === 'reserve_memory' ? 2 : 1)) memory.deny = memory.calls + 1;
      const result = original(bytes);
      completed++;
      return result;
    };
    return new Instance(module, imports);
  });
  await assert.rejects(run(memory), error => error === refusal);
  assert.equal(completed, phase === 'reserve_memory' ? 1 : 0);
  if (phase === 'grow_memory') assert.equal(grow.mock.callCount(), 0);
  assert.equal(memory.live, 0);
});

test('initial linear memory is admitted before constructing the engine', async t => {
  const memory = budget();
  const initial = Number(new TextDecoder().decode(WebAssembly.Module.customSections(module, 'git.memory')[0]));
  assert.ok(initial > 0);
  const reserve = memory.reserve.bind(memory);
  t.mock.method(memory, 'reserve', (bytes: number) => {
    if (bytes === initial) throw refusal;
    return reserve(bytes);
  });
  const instances = t.mock.method(WebAssembly, 'Instance');
  await assert.rejects(run(memory), error => error === refusal);
  assert.equal(instances.mock.callCount(), 0);
  assert.equal(memory.live, 0);
});
