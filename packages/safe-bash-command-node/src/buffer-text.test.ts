import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

async function evaluate(source: string) {
  let stdout = '', stderr = '';
  const result = await createNodeCommand().execute({
    command: 'node', args: ['-e', source], fs: createMemoryFuseFileSystem(), cwd: '/', env: {},
    signal: new AbortController().signal, stdin: toByteSource(''),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  return stdout;
}

test('Buffer concatenation, encodings, and offset views match Node document workflows', async () => {
  assert.equal(await evaluate(`
    const bytes = Buffer.from([99, 0, 128, 255, 42, 99]);
    const view = Buffer.from(bytes.buffer, bytes.byteOffset + 1, 4);
    const slice = view.slice(1, 3);
    slice[0] = 129;
    const joined = Buffer.concat([view, Buffer.from('日本語')]);
    console.log(view.toString('hex'), bytes[2], joined.toString('base64'));
    console.log(Buffer.from(joined.toString('base64'), 'base64').equals(joined));
    console.log(Buffer.byteLength('日本語'), Buffer.isEncoding('base64'), require('buffer').Buffer === Buffer);
  `), '0081ff2a 129 AIH/KuaXpeacrOiqng==\ntrue\n9 true true\n');
});

test('Buffer copies preserve overlapping views and constrain source and destination ranges', async () => {
  assert.equal(await evaluate(`
    const bytes = Buffer.from([1,2,3,4,5]);
    console.log(bytes.copy(bytes, 1, 0, 4), bytes.toString('hex'));
    const target = new Uint8Array(3);
    console.log(bytes.copy(target, 1, 2, 99), target.join(','));
    console.log(bytes.copy(target, 10), bytes.copy(target, 0, 2, 1));
    for (const args of [[target,-1],[target,0,-1],[target,0,99],[target,0,0,-1],[[]]]) {
      try { bytes.copy(...args); } catch(error) { console.log(error.name); }
    }
    const allocated = Buffer.allocUnsafe(3), slow = Buffer.allocUnsafeSlow(2);
    console.log(Buffer.isBuffer(allocated), allocated.toString('hex'), slow.toString('hex'));
  `), '4 0101020304\n2 0,2,3\n0 0\nRangeError\nRangeError\nRangeError\nRangeError\nTypeError\ntrue 000000 0000\n');
});

test('TextEncoder and TextDecoder preserve Unicode, byte offsets, and streaming state', async () => {
  assert.equal(await evaluate(`
    const encoder = new TextEncoder();
    const bytes = encoder.encode('A😀日');
    const decoder = new TextDecoder();
    console.log(decoder.decode(bytes.subarray(0, 3), { stream: true }));
    console.log(decoder.decode(bytes.subarray(3)));
    const destination = new Uint8Array(4);
    console.log(JSON.stringify(encoder.encodeInto('😀x', destination)), destination.join(','));
    console.log(new TextDecoder('utf-8', { ignoreBOM: true }).decode(new Uint8Array([239,187,191,65])).length);
    try { new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array([255])); }
    catch (error) { console.log(error.name); }
  `), 'A\n😀日\n{"read":2,"written":4} 240,159,152,128\n2\nTypeError\n');
});

test('text conversion respects view bounds, malformed input, and decoder reset', async () => {
  assert.equal(await evaluate(String.raw`
    const decoder = new TextDecoder('UTF8', { fatal: true });
    console.log(decoder.encoding, decoder.fatal, decoder.ignoreBOM);
    const bytes = new Uint8Array([255, 65, 66, 255]);
    console.log(decoder.decode(new DataView(bytes.buffer, 1, 2)));
    try { decoder.decode(new Uint8Array([255])); } catch (e) { console.log(e.name); }
    console.log(decoder.decode(new Uint8Array([67])));
    const destination = new Uint8Array([99, 99, 99, 99, 99]);
    console.log(JSON.stringify(new TextEncoder().encodeInto('A😀', destination.subarray(1, 4))), destination.join(','));
    console.log(Buffer.from(new TextEncoder().encode('\ud800')).toString('hex'));
    try { new TextDecoder('not-an-encoding'); } catch (e) { console.log(e.name); }
    try { decoder.decode([65]); } catch (e) { console.log(e.name); }
  `), 'utf-8 true false\nAB\nTypeError\nC\n{"read":1,"written":1} 99,65,99,99,99\nefbfbd\nRangeError\nTypeError\n');
});

test('filesystem string encodings preserve binary payloads and Buffer module identity', async () => {
  assert.equal(await evaluate(`
    const fs = require('fs');
    fs.writeFileSync('/binary', 'AP9B', { encoding: 'base64' });
    console.log(fs.readFileSync('/binary', 'hex'));
    console.log(fs.readFileSync('/binary', { encoding: null }).join(','));
    console.log(require('buffer') === require('node:buffer'));
  `), '00ff41\n0,255,65\ntrue\n');
});

test('ArrayBuffer transfer detaches all source views and preserves the transferred bytes', async () => {
  assert.equal(await evaluate(`
    const original = new Uint8Array([1, 128, 255]);
    const view = new DataView(original.buffer);
    const transferred = original.buffer.transfer();
    console.log(original.byteLength, original.buffer.byteLength, new Uint8Array(transferred).join(','));
    try { view.getUint8(0); } catch (error) { console.log(error.name); }
  `), '0 0 1,128,255\nTypeError\n');
});
