import { readFuseFile, writeFuseFile, statFusePath } from '@poe-code/safe-fs/runtime-core';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(args: string[], options: NodeCommandsOptions = {}, stdin = '') {
  let stdout = ''; let stderr = '';
  const fs = createMemoryFuseFileSystem();
  const result = await createNodeCommand(options).execute({command:'node', args, fs, cwd:'/', env:{}, signal:new AbortController().signal,
    stdin:toByteSource(stdin), stdout:{async write(bytes) { stdout += new TextDecoder().decode(bytes); }}, stderr:{async write(bytes) { stderr += new TextDecoder().decode(bytes); }},
  });
  return {...result, stdout, stderr, fs};
}

test('QuickJS executes JavaScript and exposes no native process bindings', async () => {
  const result = await run(['-p', 'JSON.stringify([2n ** 10n + "", typeof fetch, typeof process.binding])']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '["1024","undefined","undefined"]\n');
});
test('filesystem operations preserve binary bytes through safe-fs', async () => {
  const result = await run(['-e', `const fs = require('node:fs'); fs.writeFileSync('/out', Buffer.from([0,255,42])); console.log(fs.readFileSync('/out')[1]);`]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '255\n');
  assert.deepEqual(await readFuseFile(result.fs, '/out'), new Uint8Array([0,255,42]));
});
test('stdin and process status work', async () => {
  assert.equal((await run([], {}, 'console.log(42)')).stdout, '42\n');
  assert.equal((await run(['-e', 'process.exitCode = 7'])).exitCode, 7);
});
test('unavailable modules and dispatch fail closed', async () => {
  assert.equal((await run(['-e', `require('node:net')`])).exitCode, 1);
  const result = await run(['-e', `require('child_process').execSync('echo unsafe')`]);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /dispatch unavailable/);
  for (const method of ['get', 'request']) {
    const network = await run(['-e', `require('https').${method}('https://example.com')`]);
    assert.equal(network.exitCode, 1);
    assert.match(network.stderr, /Network access is unavailable/);
  }
});
test('CPU and output limits cannot be suppressed by guest catch', async () => {
  assert.equal((await run(['-e', 'while(true) {}'], {limits:{timeoutMs:100}})).exitCode, 1);
  assert.equal((await run(['-e', 'try {console.log("x".repeat(101))} catch(e) {}'], {limits:{outputBytes:100}})).exitCode, 1);
});
test('text conversion allocations obey the file byte budget even when caught', async () => {
  for (const source of [
    `Buffer.from('x'.repeat(65))`,
    `new TextEncoder().encodeInto('x', new Uint8Array(65))`,
    `new TextDecoder().decode(new Uint8Array(65))`,
  ]) {
    const result = await run(['-e', `try { ${source}; } catch {}`], { limits: { fileBytes: 64 } });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /encoding limit exceeded/);
  }
});
test('errors retain filesystem codes', async () => {
  assert.equal((await run(['-e', `try { require('fs').readFileSync('/missing') } catch(e) {console.log(e.code)}`])).stdout, 'ENOENT\n');
});

test('unsupported filesystem write options fail without changing data', async () => {
  const result = await run(['-e', `require('fs').writeFileSync('/out', 'x', {unknown:true})`]);
  assert.equal(result.exitCode, 1);
  await assert.rejects(statFusePath(result.fs, '/out'));
});

test('caller cancellation propagates into safe-fs and preserves its reason', async () => {
  const controller = new AbortController();
  const reason = new Error('cancelled by caller');
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/blocked', new Uint8Array([1]));
  const core = fs;
  const native = { ...core, async read(...args: Parameters<typeof core.read>) {
    assert.ok(args[4]?.signal);
    controller.abort(reason);
    args[4].signal.throwIfAborted();
    return new Uint8Array();
  } };
  await assert.rejects(async () => createNodeCommand().execute({command:'node',args:['-e', `require('fs').readFileSync('/blocked')`],fs: native,cwd:'/',env:{},signal:controller.signal,stdin:toByteSource(''),stdout:{async write() {}},stderr:{async write() {}}}), (error: unknown) => error === reason);
});
