import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './index.js';

test('timer module imports share guest functions and drain virtual file writes', async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand().execute({
      command: 'node', args: ['--input-type=module', '-e', `
        import timers, { setTimeout as timeout, setImmediate as immediate } from 'node:timers';
        import { clearTimeout, clearImmediate } from 'timers';
        if (timers !== require('timers') || timers !== require('node:timers') ||
            timers !== process.getBuiltinModule('timers')) throw new Error('module identity');
        if (timeout !== globalThis.setTimeout || immediate !== globalThis.setImmediate ||
            clearTimeout !== globalThis.clearTimeout || clearImmediate !== globalThis.clearImmediate) {
          throw new Error('timer identity');
        }
        clearTimeout(timeout(() => { throw new Error('cancelled timeout ran'); }, 50));
        clearImmediate(immediate(() => { throw new Error('cancelled immediate ran'); }));
        const fs = require('fs');
        immediate(async (first, second) => {
          await fs.promises.writeFile('/immediate', first + second);
          timeout(async value => { await fs.promises.writeFile('/timeout', value); }, 1, 'nested');
        }, 'café ', '😀');
        console.log(typeof timeout(() => {}, 1));
      `], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, 'object\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/immediate')), 'café 😀');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/timeout')), 'nested');
  } finally { await fs.destroy(); }
});

test('timer module is reserved and callback rejections fail the command', async () => {
  assert.throws(() => createNodeCommand({ libraries: [{ timers: async () => ({ source: '', names: [] }) }] }), /Invalid library name/);
  assert.throws(() => createNodeCommand({ libraries: [{ 'timers/promises': async () => ({ source: '', names: [] }) }] }), /Invalid library name/);
  const fs = createMemoryFuseFileSystem();
  let stderr = '';
  try {
    const result = await createNodeCommand().execute({
      command: 'node', args: ['-e', `require('timers').setImmediate(async () => { throw new Error('timer module failure'); });`],
      fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 1);
    assert.match(stderr, /timer module failure/);
  } finally { await fs.destroy(); }
});
