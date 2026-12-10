import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

async function run(source: string) {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand().execute({
      command: 'node', args: ['--input-type=module', '-e', source], fs, cwd: '/', env: {},
      signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

test('Node streams preserve bytes and backpressure through asynchronous transforms', async () => {
  const result = await run(`
    import { Readable, Transform, Writable } from 'node:stream';
    import { pipeline } from 'node:stream/promises';
    const chunks = []; let active = 0, maximum = 0;
    const transform = new Transform({ highWaterMark: 1, transform(chunk, encoding, callback) {
      maximum = Math.max(maximum, ++active);
      setImmediate(() => { active--; callback(null, chunk); });
    }});
    await pipeline(Readable.from([Buffer.from([0,255]), Buffer.from('café 😀')]), transform,
      new Writable({ highWaterMark: 1, write(chunk, encoding, callback) {
        chunks.push(chunk); setImmediate(callback);
      }}));
    console.log(Buffer.concat(chunks).toString('hex'), chunks.every(Buffer.isBuffer), maximum);
    console.log(transform.destroyed);
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '00ff636166c3a920f09f9880 true 1\ntrue\n');
});

test('Node streams decode split Unicode and retain Buffer identity when coalescing chunks', async () => {
  const result = await run(`
    const { Readable } = require('stream');
    const bytes = Buffer.from('café 😀');
    const input = new Readable({ read() {} });
    input.setEncoding('utf8');
    for (const byte of bytes) input.push(Buffer.from([byte]));
    input.push(null);
    let text = ''; for await (const chunk of input) text += chunk;
    const binary = new Readable({read() {}});
    binary.push(Buffer.from([0,255])); binary.push(Buffer.from([128,65])); binary.push(null);
    const value = binary.read(3);
    console.log(text, Buffer.isBuffer(value), value.toString('hex'), binary.read().toString('hex'));
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'café 😀 true 00ff80 41\n');
});

test('Node stream pipelines propagate errors and destroy every stage', async () => {
  const result = await run(`
    const {Readable,Transform,Writable} = require('stream');
    const {pipeline} = require('stream/promises');
    const input = Readable.from(['hello']);
    const transform = new Transform({transform(chunk,encoding,callback){callback(new Error('transform failed'));}});
    const output = new Writable({write(chunk,encoding,callback){callback();}});
    try { await pipeline(input,transform,output); } catch(error) { console.log(error.message); }
    console.log(input.destroyed, transform.destroyed, output.destroyed);
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'transform failed\ntrue true true\n');
});

test('Node stream async iteration closes generators on early return and abort', async () => {
  const result = await run(`
    const {Readable,Writable} = require('stream');
    let closed = false;
    const source = Readable.from((async function*(){try{yield 1;yield 2;}finally{closed=true;}})());
    for await (const value of source) { console.log(value); break; }
    await new Promise(resolve => setImmediate(resolve));
    console.log(closed,source.destroyed);
    const controller = new AbortController();
    const input = new Readable({read(){}});
    const output = new Writable({write(chunk,encoding,callback){callback();}});
    const done = require('stream/promises').pipeline(input,output,{signal:controller.signal});
    controller.abort();
    try { await done; } catch(error) { console.log(error.name,error.code); }
    console.log(input.destroyed,output.destroyed);
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '1\ntrue true\nAbortError ABORT_ERR\ntrue true\n');
});

test('Node streams share constructors and event emitters across import styles', async () => {
  const result = await run(`
    import stream, {Readable} from 'node:stream';
    import EventEmitter, {once} from 'node:events';
    import {StringDecoder} from 'node:string_decoder';
    console.log(stream === require('stream'), Readable === require('stream').Readable);
    console.log(stream === stream.Stream, stream !== Readable, stream.promises === require('stream/promises'));
    console.log(new Readable({read(){}}) instanceof EventEmitter, EventEmitter === require('events'));
    const emitter = new EventEmitter();
    const done = once(emitter,'ready');setImmediate(()=>emitter.emit('ready',42));
    console.log((await done)[0]);
    const decoder = new StringDecoder('utf8');
    console.log(decoder.write(Buffer.from([0xf0,0x9f])) + decoder.end(Buffer.from([0x98,0x80])));
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'true true\ntrue true true\ntrue true\n42\n😀\n');
});

test('an unhandled stream error fails the invocation', async () => {
  const result = await run(`
    const {Readable} = require('stream');
    const input = new Readable({read(){this.destroy(new Error('unhandled stream failure'));}});
    input.resume();
  `);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /unhandled stream failure/);
});
