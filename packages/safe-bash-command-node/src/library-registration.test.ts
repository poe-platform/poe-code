import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(source: string, options?: NodeCommandsOptions, module = false) {
  let stdout = '', stderr = '';
  const result = await createNodeCommand(options).execute({
    command: 'node', args: [...(module ? ['--input-type=module'] : []), '-e', source],
    fs: createMemoryFuseFileSystem(), cwd: '/', env: {},
    signal: new AbortController().signal, stdin: toByteSource(''),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

test('core Node does not expose unregistered libraries', async () => {
  const result = await run(`try { require('pdf-lib'); } catch (e) { console.log(e.code); }`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'MODULE_NOT_FOUND\n');
});

test('consumer libraries execute in the guest and share CJS/ESM identity', async () => {
  let loads = 0;
  const options = { libraries: [{ example: async () => {
    loads++;
    return { source: 'module.exports = { value: 42, identity: {}, binding: typeof process.binding };', names: ['value', 'identity', 'binding'] };
  } }] };
  const result = await run(`
    import example, { value, identity, binding } from 'example';
    console.log(value, binding, example === require('example'), identity === require('example').identity);
  `, options, true);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '42 undefined true true\n');
  assert.equal(loads, 1);
  assert.match((await run(`require('example')`)).stderr, /Cannot find module/);
});

test('shared dependencies deduplicate and conflicting library registrations fail', () => {
  const first = async () => ({ source: 'module.exports = 1', names: [] });
  const second = async () => ({ source: 'module.exports = 2', names: [] });
  assert.doesNotThrow(() => createNodeCommand({ libraries: [{ example: first }, { example: first }] }));
  assert.throws(() => createNodeCommand({ libraries: [{ example: first }, { example: second }] }), /Conflicting library/);
  for (const name of ['fs', 'node:fs', './example', '/example', '#platform', 'stream', 'stream/promises', 'stream/web', 'node:stream/web', 'events', 'string_decoder', 'v8', 'node:v8']) {
    assert.throws(() => createNodeCommand({ libraries: [{ [name]: first }] }), /Invalid library name/);
  }
});

test('registered library source consumes the same fatal source budget', async () => {
  const result = await run(`try { require('example'); } catch {}`, {
    libraries: [{ example: async () => ({ source: '// ' + 'x'.repeat(1024), names: [] }) }],
    limits: { sourceBytes: 1024 },
  });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /source limit exceeded/);
});
