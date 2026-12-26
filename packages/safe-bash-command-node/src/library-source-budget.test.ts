import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

async function run(command: ReturnType<typeof createNodeCommand>, source: string, module = false) {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await command.execute({
      command: 'node', args: [...(module ? ['--input-type=module'] : []), '-e', source],
      fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

const rejected = { exitCode: 1, stdout: '', stderr: 'node: Node source limit exceeded\n' };

for (const [label, character] of [['ASCII', 'a'], ['BMP', 'é'], ['astral', '😀'], ['lone surrogate', '\ud800']] as const) {
  for (const module of [false, true]) test(`oversized ${label} ${module ? 'ESM' : 'CJS'} library is rejected before encoding`, async t => {
    const source = `/*${character.repeat(4096)}*/console.log('must not execute');`;
    const encode = TextEncoder.prototype.encode;
    let encodings = 0;
    t.mock.method(TextEncoder.prototype, 'encode', function (this: TextEncoder, input?: string) {
      if (input === source) encodings++;
      return encode.call(this, input);
    });
    const command = createNodeCommand({
      libraries: [{ probe: async () => ({ source, names: [] }) }], limits: { sourceBytes: 1024 },
    });
    const script = module ? `import 'probe';` : `try { require('probe'); } catch {} console.log('must not continue');`;
    assert.deepEqual(await run(command, script, module), rejected);
    assert.equal(encodings, 0, 'already oversized library must not allocate a UTF-8 copy');
  });

  for (const allowance of [-1, 0, 1]) test(`${label} library respects exact UTF-8 boundary ${allowance}`, async () => {
    const script = `console.log(require('probe'));`;
    const source = `/*${character.repeat(16)}*/module.exports = 'OK';`;
    const sourceBytes = Buffer.byteLength(script) + Buffer.byteLength(source) + allowance;
    if (label !== 'ASCII') assert.ok(script.length + source.length < sourceBytes);
    const command = createNodeCommand({
      libraries: [{ probe: async () => ({ source, names: [] }) }], limits: { sourceBytes },
    });
    assert.deepEqual(await run(command, script), allowance < 0 ? rejected : { exitCode: 0, stdout: 'OK\n', stderr: '' });
  });
}

for (const lowerBound of [true, false]) test(`libraries share the remaining source allowance (${lowerBound ? 'lower bound' : 'exact bytes'})`, async t => {
  const script = `require('first'); require('second');`;
  const first = `/*${'a'.repeat(128)}*/module.exports = 1;`;
  const second = `/*${(lowerBound ? 'a' : 'é').repeat(128)}*/console.log('must not execute');`;
  const sourceBytes = Buffer.byteLength(script + first + second) - 1;
  assert.ok(second.length < sourceBytes, 'second library alone fits the total allowance');
  const encode = TextEncoder.prototype.encode;
  let encodings = 0;
  t.mock.method(TextEncoder.prototype, 'encode', function (this: TextEncoder, input?: string) {
    if (input === second) encodings++;
    return encode.call(this, input);
  });
  const command = createNodeCommand({
    libraries: [{ first: async () => ({ source: first, names: [] }), second: async () => ({ source: second, names: [] }) }],
    limits: { sourceBytes },
  });
  assert.deepEqual(await run(command, script), rejected);
  assert.equal(encodings, lowerBound ? 0 : 1);
});

for (const module of [false, true]) test(`cached ${module ? 'ESM/CJS' : 'CJS'} imports charge source once per invocation and reload on the next invocation`, async () => {
  const script = (module ? `import value from 'probe';` : `const value = require('probe');`) +
    `console.log(value === require('probe'), value === require('probe'));`;
  const source = `/*${'a'.repeat(256)}*/module.exports = {};`;
  let loads = 0;
  const command = createNodeCommand({
    libraries: [{ probe: async () => { loads++; return { source, names: [] }; } }],
    // Leave room for the ESM bridge, but not a second copy of the library.
    limits: { sourceBytes: Buffer.byteLength(script + source) + (module ? 128 : 0) },
  });
  for (let invocation = 1; invocation <= 2; invocation++) {
    assert.deepEqual(await run(command, script, module), { exitCode: 0, stdout: 'true true\n', stderr: '' });
    assert.equal(loads, invocation);
  }
});
