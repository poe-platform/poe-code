import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { test } from 'node:test';
import { QuickJSAsyncContext } from 'quickjs-emscripten-core';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { RustHash } from 'safe-bash-checksum-engine/hash';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(source: string, options: NodeCommandsOptions = {}) {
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

test('binary hash updates avoid numeric JSON and full-input Buffer copies', async () => {
  const result = await run(`
    const crypto = require('crypto'), bytes = Buffer.alloc(65537, 120);
    const from = Buffer.from, array = Array.from, stringify = JSON.stringify;
    Buffer.from = function(value, ...args) {
      if (value === bytes) throw new Error('full-input copy');
      return from(value, ...args);
    };
    Array.from = function(value, ...args) {
      if (value.length > 1024) throw new Error('numeric expansion');
      return array(value, ...args);
    };
    JSON.stringify = function(value, ...args) {
      const text = stringify(value, ...args);
      if (text.length > 1024) throw new Error('large JSON transfer');
      return text;
    };
    console.log(crypto.createHash('sha256').update(bytes).digest('hex'));
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.trim(), createHash('sha256').update(Buffer.alloc(65537, 120)).digest('hex'));
});

for (const size of [0, 65535, 65536, 65537, 1024 * 1024, 4 * 1024 * 1024]) {
  test(`hash and HMAC preserve ${size} bytes, view offsets and successive updates`, async () => {
    const bytes = Buffer.alloc(size, 120);
    const expected = [
      createHash('sha256').update(bytes).update('café 😀').digest('hex'),
      createHmac('sha512', 'key').update(bytes).update('café 😀').digest('base64url'),
    ];
    const result = await run(`
      const crypto = require('crypto'), storage = Buffer.alloc(${size + 17}, 120);
      storage.fill(255, 0, 7); storage.fill(254, ${size + 7});
      const bytes = storage.subarray(7, ${size + 7});
      const hash = crypto.createHash('sha256');
      if (hash.update(bytes) !== hash) throw new Error('update must return the receiver');
      bytes.fill(0);
      console.log(hash.update('café 😀').digest('hex'));
      bytes.fill(120);
      const hmac = crypto.createHmac('sha512', 'key');
      hmac.update(bytes.subarray(0, 13)).update(bytes.subarray(13)).update('café 😀');
      console.log(hmac.digest('base64url'));
    `, { limits: { memoryBytes: 128 * 1024 * 1024 } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.stdout.trim().split('\n'), expected);
  });
}

test('hash strings, raw digests and finalized errors keep supported Node semantics', async () => {
  const inputs = [['café 😀', 'utf8'], ['00ff8041', 'hex'], ['AP+AQQ==', 'base64'], ['AP-AQQ', 'base64url'], ['café', 'latin1'], ['café 😀', 'utf16le']] as const;
  const expected = inputs.map(([value, enc]) => createHash('sha256').update(value, enc).digest('hex'));
  const result = await run(`
    const crypto = require('crypto');
    for (const [value, encoding] of ${JSON.stringify(inputs)}) {
      const hash = crypto.createHash('sha256').update(value, encoding);
      const digest = hash.digest();
      if (!Buffer.isBuffer(digest)) throw new Error('expected guest Buffer');
      console.log(digest.toString('hex'));
      for (const action of [() => hash.update('late'), () => hash.digest()]) {
        try { action(); throw new Error('accepted finalized hash'); }
        catch (error) { if (error.code !== 'ERR_CRYPTO_HASH_FINALIZED') throw error; }
      }
    }
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split('\n'), expected);
});

test('hash chunks retain one public operation charge and enforce the whole update byte limit', async () => {
  const source = `require('crypto').createHash('sha256').update(Buffer.alloc(131073)).digest();`;
  // Bootstrap uses two operations; create/update/digest use three, independent of chunk count.
  const allowed = await run(source, { limits: { operations: 5, fileBytes: 131073 } });
  assert.equal(allowed.exitCode, 0, allowed.stderr);
  for (const limits of [{ operations: 4 }, { fileBytes: 131072 }]) {
    const result = await run(`try { ${source} } catch {} console.log('success');`, { limits });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /limit exceeded/);
  }
});

for (const outcome of ['budget', 'cancellation'] as const) {
  test(`hash ${outcome} stops between bounded host chunks and disposes resources`, async t => {
    const fs = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const reason = new Error(outcome);
    let stop = false, stdout = '', stderr = '';
    const release = t.mock.method(fs, 'release');
    const dispose = t.mock.method(QuickJSAsyncContext.prototype, 'dispose');
    const destroy = t.mock.method(RustHash.prototype, 'destroy');
    const update = RustHash.prototype.update;
    const updates = t.mock.method(RustHash.prototype, 'update', function(this: RustHash, bytes: Uint8Array) {
      assert.ok(bytes.length <= 65536, 'bound each non-preemptible hash call');
      const result = update.call(this, bytes);
      stop = true;
      if (outcome === 'cancellation') controller.abort(reason);
      return result;
    });
    try {
      await assert.rejects(async () => createNodeCommand().execute({
        command: 'node', args: ['-e', `
          require('fs').openSync('/retained', 'w');
          setTimeout(() => console.log('late'), 10000);
          process.on('exit', () => console.log('exit'));
          try { require('crypto').createHash('sha256').update(Buffer.alloc(131073)).digest(); } catch {}
          console.log('success');
        `], fs, cwd: '/', env: {}, signal: controller.signal, stdin: toByteSource(''),
        ...{ checkBudget() { if (stop && outcome === 'budget') throw reason; } },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      }), error => error === reason);
      assert.equal(updates.mock.callCount(), 1);
      assert.equal(destroy.mock.callCount(), 1);
      assert.equal(dispose.mock.callCount(), 1);
      const vm = dispose.mock.calls[0]!.this;
      assert.ok(vm instanceof QuickJSAsyncContext);
      assert.equal(vm.alive, false);
      assert.equal(release.mock.callCount(), 1);
      assert.equal(stdout, ''); assert.equal(stderr, '');
    } finally { await fs.destroy(); }
  });
}


test('hash transfer uses private intrinsics and cannot bypass byte quotas through JSON hooks', async () => {
  const result = await run(`
    const crypto = require('crypto'), bytes = Buffer.alloc(65537, 120);
    const min = Math.min, set = Uint8Array.prototype.set;
    Math.min = () => { throw new Error('mutable Math.min'); };
    Uint8Array.prototype.set = () => { throw new Error('mutable set'); };
    Object.defineProperty(Uint8Array, Symbol.species, {configurable:true, get() { throw new Error('species'); }});
    for (const key of ['buffer', 'byteOffset', 'byteLength']) Object.defineProperty(bytes, key, {get() { throw new Error(key); }});
    const hash = crypto.createHash('sha256').update(bytes);
    Math.min = min; Uint8Array.prototype.set = set; delete Uint8Array[Symbol.species];
    console.log(hash.digest('hex'));
    console.log(typeof globalThis.__hashUpdate);
    console.log(crypto.createHash.constructor('return typeof process.binding')());
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, createHash('sha256').update(Buffer.alloc(65537, 120)).digest('hex') + '\nundefined\nundefined\n');
  const limited = await run(`
    const hash = require('crypto').createHash('sha256'), bytes = Buffer.alloc(65537);
    const stringify = JSON.stringify;
    JSON.stringify = value => stringify(Array.isArray(value) && value[1] === 65537 ? [value[0], 0] : value);
    try { hash.update(bytes); } catch {}
    console.log('success');
  `, { limits: { fileBytes: 65536 } });
  assert.equal(limited.exitCode, 1);
  assert.equal(limited.stdout, '');
  assert.match(limited.stderr, /crypto limit exceeded/);
});

test('hash chunks preserve byte order and synchronous updates across host yields', async () => {
  const bytes = Buffer.alloc(1024 * 1024 + 3, 120);
  bytes.fill(17, 65536, 131072); bytes.fill(255, 1024 * 1024);
  const expected = createHash('sha256').update(bytes).digest('hex');
  const result = await run(`
    const crypto = require('crypto'), bytes = new Uint8Array(1024 * 1024 + 3);
    bytes.fill(120); bytes.fill(17, 65536, 131072); bytes.fill(255, 1024 * 1024);
    Promise.resolve().then(() => bytes.fill(0));
    console.log(crypto.createHash('sha256').update(bytes).digest('hex'));
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, expected + '\n');
});
