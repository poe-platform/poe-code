import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

for (const moduleMode of [false, true]) test(`perf_hooks exposes a guest-owned monotonic millisecond clock (${moduleMode ? 'ESM' : 'CommonJS'})`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let stdout = '', stderr = '', now = 10000, wall = 100000;
  t.mock.method(performance, 'now', () => now);
  t.mock.method(Date, 'now', () => wall -= 1000);
  const result = await createNodeCommand().execute({
    command: 'node', args: [...(moduleMode ? ['--input-type=module'] : []), '-e', `
      ${moduleMode ? "import hooks, {performance as p} from 'node:perf_hooks';" : "const hooks=require('node:perf_hooks'),p=hooks.performance;"}
      const assert = require('node:assert/strict');
      const a=p.now(); console.log('advance'); const b=p.now();
      console.log(Number.isFinite(a)&&b>=a);
      assert.equal(a, 0); assert.equal(b-a, 0.25);
      assert.equal(p, globalThis.performance);
      assert.equal(hooks, require('perf_hooks'));
      assert.equal(hooks, process.getBuiltinModule('node:perf_hooks'));
      assert.deepEqual(Object.keys(hooks), ['performance']);
      assert.deepEqual(Object.keys(p), ['now']);
      assert.equal(p.now.constructor('return typeof __host')(), 'undefined');
      assert.equal(p.now.constructor('return typeof process.binding')(), 'undefined');
      Date.now = () => -1;
      assert.equal(p.now(), b);
      console.log(require('node:path').basename('/virtual/control.js'));
    `], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
    stdout: { async write(bytes) { const text = new TextDecoder().decode(bytes); stdout += text; if (text === 'advance\n') now += 0.25; } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, 'advance\ntrue\ncontrol.js\n');
});

test('performance reads retain the operation budget', async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let stderr = '';
  const result = await createNodeCommand({ limits: { operations: 10 } }).execute({
    command: 'node', args: ['-e', `const {performance:p}=require('node:perf_hooks'); for(let i=0;i<20;i++) {try {p.now()} catch {}}`],
    fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.match(stderr, /operations limit exceeded/);
});

test('perf_hooks cannot be overridden by a supplied library', () => {
  assert.throws(() => createNodeCommand({ libraries: [{ perf_hooks: async () => ({ source: '', names: [] }) }] }), /Invalid library name: perf_hooks/);
});
