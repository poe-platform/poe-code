import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, FsError } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createFdCommand } from './index.js';

for (const args of [
  ['-I', '-F', 'missing'],
  ['-I', '-S', '+0b'],
  ['-I', '-j1', '-x', 'first', ';', '-x', 'second'],
  ['-I', '-X', 'batch'],
  ['-I', '-l'],
  ['--no-ignore-vcs', '--no-ignore-parent'],
]) test(`owning budget stops all later work and releases resources: ${args.join(' ')}`, async t => {
  const core = createMemoryFuseFileSystem();
  t.after(() => core.destroy());
  await mkdirFusePath(core, '/input/dir', { recursive: true });
  for (const name of ['a', 'b', 'dir/c']) await writeFuseFile(core, '/input/' + name, new Uint8Array());
  await writeFuseFile(core, '/input/.ignore', new TextEncoder().encode('missing\n'));
  const reason = new FsError('ENOENT');
  let checks = 0, stop = Infinity, stopped = false, effects = 0, directories = 0, lookups = 0;
  const later: string[] = [];
  const effect = (operation: string) => { effects++; if (stopped) later.push(operation); };
  const fs = { ...core,
    async lookup(...params: Parameters<typeof core.lookup>) {
      effect('lookup'); const entry = await core.lookup(...params); lookups++; return entry;
    },
    async getattr(...params: Parameters<typeof core.getattr>) { effect('getattr'); return core.getattr(...params); },
    async opendir(...params: Parameters<typeof core.opendir>) {
      effect('opendir'); const handle = await core.opendir(...params); directories++; return handle;
    },
    async readdir(...params: Parameters<typeof core.readdir>) { effect('readdir'); return core.readdir(...params); },
    async open(...params: Parameters<typeof core.open>) { effect('open'); return core.open(...params); },
    async read(...params: Parameters<typeof core.read>) { effect('read'); return core.read(...params); },
    async forget(...params: Parameters<typeof core.forget>) { lookups -= params[1]; return core.forget(...params); },
    async releasedir(...params: Parameters<typeof core.releasedir>) { directories--; return core.releasedir(...params); },
  };
  const run = async () => createFdCommand().execute({
    command: 'fd', args, cwd: '/input', env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    checkBudget() { if (++checks === stop) { stopped = true; throw reason; } },
    stdout: { async write() { effect('stdout'); } },
    stderr: { async write() { effect('stderr'); } },
    async invoke() { effect('invoke'); return { exitCode: 0 }; },
  });
  assert.equal((await run()).exitCode, 0);
  const checkpoints = checks;
  assert.ok(checkpoints > 1, 'poll before work and throughout traversal');
  for (stop = 1; stop <= checkpoints; stop++) {
    checks = effects = 0; stopped = false;
    await assert.rejects(run(), error => error === reason);
    assert.equal(checks, stop, 'do not call a failed owner again');
    assert.deepEqual(later, [], `no effects after checkpoint ${stop}`);
    assert.equal(directories, 0, 'close directory handles');
    assert.equal(lookups, 0, 'forget retained inodes');
    if (stop === 1) assert.equal(effects, 0, 'initial failure precedes all work');
  }
});

for (const reason of [{ exhausted: true }, undefined]) test(`initial budget failure preserves ${String(reason)}`, async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  let checks = 0;
  await assert.rejects(async () => createFdCommand().execute({
    command: 'fd', args: ['-I', '-F', 'missing'], cwd: '/', env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    checkBudget() { checks++; throw reason; },
    stdout: { async write() { assert.fail('no output'); } },
    stderr: { async write() { assert.fail('no diagnostic'); } },
  }), error => error === reason);
  assert.equal(checks, 1);
});
