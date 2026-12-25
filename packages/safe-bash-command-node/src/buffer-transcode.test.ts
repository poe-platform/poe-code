import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QuickJSAsyncContext } from 'quickjs-emscripten-core';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';
import reference from './fixtures/buffer-transcode-node22.json' with { type: 'json' };

async function run(source: string, options: NodeCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand(options).execute({
      command: 'node', args: ['--input-type=module', '-e', source], fs, cwd: '/', env: {},
      signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

test('buffer.transcode matches recorded Node 22.22.0 bytes and malformed-input errors', async () => {
  const result = await run(`
    const {transcode} = require('buffer');
    const rows = ${JSON.stringify(reference)};
    console.log(JSON.stringify(rows.map(([from,to,hex]) => {
      try { return {hex:transcode(Buffer.from(hex,'hex'),from,to).toString('hex')}; }
      catch ({name,code,errno}) { return {name,code,errno}; }
    })));
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), reference.map(row => row[3]));
});

test('transcode exports, aliases and byte views preserve guest Buffer ownership', async () => {
  const result = await run(`
    import {transcode} from 'node:buffer';
    import {transcode as plain} from 'buffer';
    const assert = require('assert');
    assert.strictEqual(transcode,plain);
    assert.strictEqual(transcode,require('buffer').transcode);
    const storage = new Uint8Array([255,104,195,169,255]);
    const source = storage.subarray(1,4);
    for (const from of ['utf8','utf-8','UTF8',undefined,null,'',new String('utf8')]) {
      for (const to of ['utf16le','utf-16le','ucs2','ucs-2','UCS-2']) {
        const output = transcode(source,from,to);
        assert(Buffer.isBuffer(output));
        assert.strictEqual(output.toString('hex'),'6800e900');
        output.fill(0);
      }
    }
    for (const name of ['latin1','binary','LATIN1']) {
      assert.strictEqual(transcode(source,'utf8',name).toString('hex'),'68e9');
      assert.strictEqual(transcode(new Uint8Array([233]),name,'utf8').toString('hex'),'c3a9');
    }
    assert.strictEqual(storage.join(','),'255,104,195,169,255');
    assert.strictEqual(transcode(new Uint8Array([65]),'ascii','ascii').toString(),'A');
    console.log('ok');
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'ok\n');
});

test('transcode validates source types and unsupported encodings, with the empty-input shortcut', async () => {
  const result = await run(`
    const {transcode} = require('buffer'), assert = require('assert');
    for (const source of [undefined,null,'a',[],{},new ArrayBuffer(2),new DataView(new ArrayBuffer(2)),new Uint16Array(1),new Uint8ClampedArray(1)]) {
      assert.throws(() => transcode(source,'utf8','utf8'), {name:'TypeError',code:'ERR_INVALID_ARG_TYPE'});
    }
    for (const encoding of ['hex','base64','base64url','utf16','bogus',42,false,{},[],1n,Symbol('encoding')]) {
      for (const args of [[encoding,'utf8'],['utf8',encoding]]) {
        assert.throws(() => transcode(new Uint8Array([65]),...args), {name:'Error',code:'U_ILLEGAL_ARGUMENT_ERROR',errno:1});
        const empty = transcode(new Uint8Array(0),...args);
        assert(Buffer.isBuffer(empty)); assert.strictEqual(empty.length,0);
      }
    }
    console.log('ok');
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'ok\n');
});

test('transcode admits input before host copying and bounds expanded output', async t => {
  const copy = t.mock.method(QuickJSAsyncContext.prototype, 'getArrayBuffer');
  const denied = await run(`try { require('buffer').transcode(Buffer.alloc(9),'ascii','utf8'); } catch {} console.log('escaped');`, { limits: { fileBytes: 8 } });
  assert.equal(denied.exitCode, 1);
  assert.equal(denied.stdout, '');
  assert.match(denied.stderr, /encoding limit exceeded/);
  assert.equal(copy.mock.callCount(), 0);
  const expanded = await run(`try { require('buffer').transcode(Buffer.alloc(5,65),'ascii','utf16le'); } catch {} console.log('escaped');`, { limits: { fileBytes: 8 } });
  assert.equal(expanded.exitCode, 1);
  assert.equal(expanded.stdout, '');
  assert.match(expanded.stderr, /encoding limit exceeded/);
  const allowed = await run(`require('buffer').transcode(Buffer.alloc(4,65),'ascii','utf16le');`, { limits: { fileBytes: 8 } });
  assert.equal(allowed.exitCode, 0, allowed.stderr);
});

test('transcode work counts against the invocation operation budget', async () => {
  const result = await run(`try { for(let i=0;i<10;i++) require('buffer').transcode(new Uint8Array([65]),'ascii','utf8'); } catch {} console.log('escaped');`, { limits: { operations: 8 } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /operations limit exceeded/);
});
