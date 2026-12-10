import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(source: string, options?: NodeCommandsOptions) {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand(options).execute({
      command: 'node', args: ['-e', source], fs, cwd: '/', env: {},
      signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

test('callback filesystem workflows complete with binary data and asynchronous callbacks', async () => {
  const result = await run(`
    const fs = require('node:fs');
    fs.writeFile('/document', Buffer.from([0,255,128,65]), function(error) {
      if(error) throw error;
      console.log('write', arguments.length);
      fs.readFile('/document', (error, data) => {
        if(error) throw error;
        console.log(Buffer.isBuffer(data), data.toString('hex'));
        fs.readFile('/document', {encoding:'base64'}, (error, text) => {
          if(error) throw error; console.log(text);
        });
      });
    });
    console.log('entry');
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'entry\nwrite 1\ntrue 00ff8041\nAP+AQQ==\n');
});

test('filesystem callbacks deliver errors once and callback exceptions fail the command', async () => {
  const result = await run(`
    const fs = require('fs');
    fs.readFile('/absent', (error, data) => {
      console.log(error.code, data === undefined);
      throw new Error('callback failed');
    });
  `);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, 'ENOENT true\n');
  assert.match(result.stderr, /callback failed/);
});

test('invalid callbacks are rejected synchronously without writing a file', async () => {
  const result = await run(`
    const fs = require('fs');
    try { fs.writeFile('/unused', 'data', null); } catch(e) { console.log(e.name); }
    try { fs.readFile('/absent'); } catch(e) { console.log(e.name); }
    console.log(fs.existsSync('/unused'));
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'TypeError\nTypeError\nfalse\n');
});

test('callback writes preserve encodings and report filesystem failure once', async () => {
  const result = await run(`
    const fs = require('fs');
    fs.writeFile('/text', 'café 😀', 'utf16le', error => {
      if(error) throw error;
      fs.readFile('/text', 'utf16le', (error, text) => {
        if(error) throw error; console.log(text);
      });
    });
    fs.writeFile('/absent/child', 'data', error => console.log('failure', error.code));
    try { fs.readFile('/text', 'invalid-encoding', () => console.log('wrong callback')); }
    catch(error) { console.log(error.name); }
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'TypeError\nfailure ENOENT\ncafé 😀\n');
});

test('a rejected asynchronous filesystem callback fails the invocation', async () => {
  const result = await run(`
    require('fs').writeFile('/text', 'data', async error => {
      if(error) throw error;
      await Promise.resolve();
      throw new Error('asynchronous callback failed');
    });
  `);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /asynchronous callback failed/);
});

test('filesystem callbacks run after the current microtask queue', async () => {
  const result = await run(`
    const fs = require('fs');
    fs.writeFileSync('/text', 'data');
    fs.readFile('/text', () => console.log('callback'));
    Promise.resolve().then(() => console.log('promise'));
    queueMicrotask(() => console.log('microtask'));
    console.log('entry');
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'entry\npromise\nmicrotask\ncallback\n');
});

test('a filesystem callback cannot swallow a fatal file limit', async () => {
  const result = await run(`
    require('fs').writeFile('/oversized', new Uint8Array(65), () => {});
  `, { limits: { fileBytes: 64 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /file limit exceeded/);
});
