import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './commands/node/index.js';

async function evaluate(source: string) {
  let stdout = '', stderr = '';
  const result = await createNodeCommand().execute({
    command: 'node', args: ['-e', source], fs: createMemoryFuseFileSystem(), cwd: '/work', env: { HOME: '/home/guest' },
    signal: new AbortController().signal, stdin: toByteSource(''),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  return stdout;
}

test('Node global aliases the guest global object across library Function wrappers', async () => {
  assert.equal(await evaluate(`
    console.log(global === globalThis, global.Buffer === Buffer, global.process === process);
    global.libraryMarker = 17;
    console.log(new Function('return global.libraryMarker')());
    console.log(typeof global.__host, typeof global.__schedule);
  `), 'true true true\n17\nundefined undefined\n');
});

test('NG hashes and HMAC preserve binary chunks and finalization semantics', async () => {
  const bytes = Buffer.from([0, 255, 128, 65]);
  const expected: string[] = [];
  for (const algorithm of ['md5', 'sha1', 'sha256', 'sha384', 'sha512']) {
    expected.push(createHash(algorithm).update(bytes).update('café').digest('hex'));
    expected.push(createHmac(algorithm, bytes).update(bytes).update('café').digest('base64'));
  }
  assert.equal(await evaluate(`
    const crypto = require('node:crypto');
    for (const name of ['md5','sha1','sha256','sha384','sha512']) {
      const bytes = Buffer.from([0,255,128,65]);
      console.log(crypto.createHash(name).update(bytes).update('café').digest('hex'));
      console.log(crypto.createHmac(name,bytes).update(bytes).update('café').digest('base64'));
    }
    const hash = crypto.createHash('sha256'); hash.digest();
    try { hash.update('late'); } catch (e) { console.log(e.code); }
    try { hash.digest(); } catch (e) { console.log(e.code); }
    console.log(Buffer.isBuffer(crypto.randomBytes(70000)), crypto.randomUUID().length);
  `), expected.join('\n') + '\nERR_CRYPTO_HASH_FINALIZED\nERR_CRYPTO_HASH_FINALIZED\ntrue 36\n');
});

test('virtual os, formatting, URLs and strict assertions work without host objects', async () => {
  assert.equal(await evaluate(`
    const os=require('os'), util=require('util'), url=require('url'), assert=require('assert/strict');
    assert.equal(os.homedir(), '/home/guest'); assert.equal(os.platform(),process.platform);
    assert.deepEqual({a:[1,2]}, {a:[1,2]});
    console.log(util.format('hello %s %d %f %%', 'world', 2.5, 3.5));
    const file=url.pathToFileURL('a #é.txt');
    console.log(file.href, url.fileURLToPath(file));
    try { assert.equal(1,'1'); } catch(e) { console.log(e.name,e.code); }
    for(const value of ['https://example.com/a','file://host/a','file:///a%2fb']) {
      try { url.fileURLToPath(value); console.log('accepted'); } catch(e) { console.log(e.code); }
    }
  `), 'hello world 2.5 3.5 %\nfile:///work/a%20%23%C3%A9.txt /work/a #é.txt\nAssertionError ERR_ASSERTION\nERR_INVALID_URL_SCHEME\nERR_INVALID_FILE_URL_HOST\nERR_INVALID_FILE_URL_PATH\n');
});

test('deep assertions distinguish sparse array lengths and regexp state', async () => {
  assert.equal(await evaluate(`
    const assert = require('assert/strict');
    for (const [left,right] of [[[],Array(3)],[Object.assign(/a/g,{lastIndex:1}),/a/g]]) {
      try { assert.deepEqual(left,right); console.log('accepted'); }
      catch (e) { console.log(e.code); }
    }
  `), 'ERR_ASSERTION\nERR_ASSERTION\n');
});

test('process high-resolution time uses the monotonic clock for tuples and bigint', async t => {
  t.mock.method(performance, 'now', () => 1250.125);
  assert.equal(await evaluate(`
    const assert = require('assert/strict');
    const first = process.hrtime();
    assert.deepEqual(first, [1,250125000]);
    assert.deepEqual(process.hrtime(first), [0,0]);
    assert.deepEqual(first, [1,250125000]);
    assert.deepEqual(process.hrtime([0,500000000]), [0,750125000]);
    assert.deepEqual(process.hrtime([2,500000000]), [-2,750125000]);
    assert.equal(process.hrtime.bigint(), 1250125000n);
    assert.equal(require('node:process').hrtime, process.hrtime);
    console.log('timing passed');
  `), 'timing passed\n');
});

test('process hrtime validates the previous tuple without changing bigint semantics', async () => {
  assert.equal(await evaluate(`
    for (const value of [null, {}, 1, [], [0], [0,0,0]]) {
      try { process.hrtime(value); console.log('accepted'); }
      catch (error) { console.log(error.code); }
    }
    const before = process.hrtime.bigint();
    const after = process.hrtime.bigint('ignored');
    console.log(typeof before, after >= before);
    const [seconds,nanoseconds] = process.hrtime(undefined);
    console.log(Number.isInteger(seconds), Number.isInteger(nanoseconds), nanoseconds >= 0 && nanoseconds < 1e9);
  `), 'ERR_INVALID_ARG_TYPE\nERR_INVALID_ARG_TYPE\nERR_INVALID_ARG_TYPE\nERR_OUT_OF_RANGE\nERR_OUT_OF_RANGE\nERR_OUT_OF_RANGE\nbigint true\ntrue true true\n');
});

test('clock reads do not consume the filesystem operation budget or expose the clock bridge', async () => {
  assert.equal(await evaluate(`
    const start = process.hrtime.bigint();
    for (let i = 0; i < 5000; i++) process.hrtime.bigint();
    console.log(process.hrtime.bigint() >= start, typeof globalThis.__hrtime);
  `), 'true undefined\n');
});
