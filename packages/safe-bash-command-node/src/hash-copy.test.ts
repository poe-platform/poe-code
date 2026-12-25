import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { RustHash } from 'safe-bash-checksum-engine/hash';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(source: string, options: NodeCommandsOptions = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand(options).execute({
      command: 'node', args: ['-e', source], fs, cwd: '/', env: {}, signal,
      stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

const ab = 'fb8e20fc2e4c3f248c60c39bd652f3c1347298bb977b8b4d5903b85055620603';
const ac = 'f45de51cdef30991551e41e882dd7b5404799648a0a00753f44fc966e6153fc1';

test('Hash.copy branches accumulated state with independent updates and finalization', async () => {
  const result = await run(`
    const h = require('crypto').createHash('sha256').update('a');
    const b = h.copy(), c = b.copy();
    console.log(b.update('b').digest('hex'));
    console.log(h.update('c').digest('hex'));
    console.log(c.copy().update('b').digest('hex'));
    console.log(c.update('c').digest('hex'));
    for (const hash of [h, b, c]) for (const action of [() => hash.copy(), () => hash.copy({outputLength:-1}), () => hash.update('d'), () => hash.digest()]) {
      try { action(); throw new Error('accepted finalized hash'); }
      catch (e) { if (e.code !== 'ERR_CRYPTO_HASH_FINALIZED') throw e; }
    }
    if (typeof require('crypto').createHmac('sha256', 'key').copy !== 'undefined') throw new Error('HMAC must not expose copy');
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, [ab, ac, ab, ac, ''].join('\n'));
});

test('Hash.copy preserves empty states, supported algorithms and output lengths', async () => {
  const fixtures = [
    ['md5', 16, 'd41d8cd98f00b204e9800998ecf8427e'],
    ['sha1', 20, 'da39a3ee5e6b4b0d3255bfef95601890afd80709'],
    ['SHA-256', 32, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['sha384', 48, '38b060a751ac96384cd9327eb1b1e36a21fdb71114be07434c0cc7bf63f6e1da274edebfe76f65fbd51ad2f14898b95b'],
    ['sha512', 64, 'cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e'],
  ];
  const result = await run(`
    const assert = require('assert/strict'), crypto = require('crypto');
    for (const [algorithm, length, expected] of ${JSON.stringify(fixtures)}) {
      const h = crypto.createHash(algorithm, {outputLength:length});
      const copy = h.copy({outputLength:length});
      assert.equal(h.digest('hex'), expected);
      assert.equal(copy.copy(null).digest().toString('hex'), expected);
      assert.equal(copy.digest('hex'), expected);
    }
    const h = crypto.createHash('sha256').update('a');
    for (const [outputLength, code] of [[16,'ERR_OSSL_EVP_NOT_XOF_OR_INVALID_LENGTH'], [0,'ERR_OSSL_EVP_NOT_XOF_OR_INVALID_LENGTH'], [-1,'ERR_OUT_OF_RANGE'], [1.5,'ERR_OUT_OF_RANGE'], [4294967296,'ERR_OUT_OF_RANGE'], ['32','ERR_INVALID_ARG_TYPE'], [null,'ERR_INVALID_ARG_TYPE']]) {
      assert.throws(() => h.copy({outputLength}), {code});
      assert.throws(() => crypto.createHash('sha256', {outputLength}), {code});
    }
    assert.equal(h.copy().update('b').digest('hex'), '${ab}');
    assert.equal(h.update('c').digest('hex'), '${ac}');
    assert.throws(() => crypto.createHash('unsupported'), /Unsupported hash algorithm/);
  `);
  assert.equal(result.exitCode, 0, result.stderr);
});

test('Hash.copy snapshots offset binary views without retaining their storage or replaying updates', async t => {
  const update = t.mock.method(RustHash.prototype, 'update');
  const clone = t.mock.method(RustHash.prototype, 'clone');
  const result = await run(`
    const assert = require('assert/strict'), crypto = require('crypto');
    for (const view of [b => b.subarray(2,4), b => new Uint16Array(b.buffer,2,1), b => new DataView(b.buffer,2,2)]) {
      const bytes = Buffer.from([0,0,97,98,0,0]);
      const h = crypto.createHash('sha256').update(view(bytes));
      bytes.fill(0);
      const copy = h.copy();
      assert.equal(copy.digest('hex'), '${ab}');
      assert.equal(h.digest('hex'), '${ab}');
    }
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(update.mock.callCount(), 3);
  assert.equal(clone.mock.callCount(), 3);
});

test('Hash.copy preserves compressed blocks and reclaims finalized handle slots', async t => {
  let renew: () => void;
  const clone = RustHash.prototype.clone;
  t.mock.method(RustHash.prototype, 'clone', function(this: RustHash) {
    renew();
    return clone.call(this);
  });
  const result = await run(`
    const h = require('crypto').createHash('sha256').update(Buffer.alloc(129, 97));
    for (let i = 0; i < 20; i++) if (h.copy().update('b').digest('hex') !== '5183d395e599fc8bbe61a5cc60caaf325265669c0aab365811abfd357c5f3fd4') throw new Error('copy digest');
    if (h.update('c').digest('hex') !== '355f308d367629583334128b1aa3cbb6754d76884c01ed85f3170e82e46ae0b1') throw new Error('original digest');
  `, { limits: { operations: 16 }, onExecution(reset) { renew = reset; } });
  assert.equal(result.exitCode, 0, result.stderr);
});

test('Hash.copy charges one operation and cannot catch a resource limit', async () => {
  const source = `const h = require('crypto').createHash('sha256'); h.copy().digest(); h.digest();`;
  const allowed = await run(source, { limits: { operations: 6 } });
  assert.equal(allowed.exitCode, 0, allowed.stderr);
  const denied = await run(`try { ${source} } catch {} console.log('escaped');`, { limits: { operations: 5 } });
  assert.equal(denied.exitCode, 1);
  assert.equal(denied.stdout, '');
  assert.match(denied.stderr, /operations limit exceeded/);
});

for (const outcome of ['success', 'throw', 'cancellation', 'limit'] as const) {
  test(`Hash.copy cleans up every branch on ${outcome}`, async t => {
    const controller = new AbortController();
    const reason = new Error('cancel cloned hashes');
    const clone = RustHash.prototype.clone;
    const copies: RustHash[] = [], originals: RustHash[] = [];
    const destroy = t.mock.method(RustHash.prototype, 'destroy');
    let renew: () => void;
    t.mock.method(RustHash.prototype, 'clone', function(this: RustHash) {
      originals.push(this);
      const copy = clone.call(this);
      copies.push(copy);
      if (outcome === 'cancellation') controller.abort(reason);
      if (outcome === 'limit') renew();
      return copy;
    });
    const source = `const h = require('crypto').createHash('sha256'); h.copy(); h.copy(); ${outcome === 'limit' ? 'while(true) h.copy();' : outcome === 'throw' ? 'throw new Error("stop");' : ''}`;
    const pending = run(source, { limits: { operations: 8 }, onExecution(reset) { renew = reset; } }, controller.signal);
    if (outcome === 'cancellation') await assert.rejects(pending, error => error === reason);
    else {
      const result = await pending;
      assert.equal(result.exitCode, outcome === 'success' ? 0 : 1, result.stderr);
      if (outcome === 'limit') assert.match(result.stderr, /hash handles limit exceeded/);
    }
    assert.ok(copies.length > 0);
    assert.ok(copies.length <= 7);
    for (const hash of new Set([...originals, ...copies])) {
      assert.ok(destroy.mock.calls.some(call => call.this === hash));
      assert.throws(() => hash.update(new Uint8Array()), /finalized or destroyed/);
    }
  });
}
