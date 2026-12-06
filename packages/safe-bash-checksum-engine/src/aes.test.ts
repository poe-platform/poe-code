import assert from "node:assert/strict";
import {createCipheriv, createDecipheriv} from "node:crypto";
import test from "node:test";
import {RustAes} from "./aes.js";
import {RustHash} from "./hash.js";
import {drainCooperativeSteps, registerYieldCheckpoint} from "safe-bash-contracts/yield";

for (const size of [16, 24, 32]) test(`Rust ZIP AES-${size * 8} matches Node across transfer and counter boundaries`, () => {
  const key = Uint8Array.from({length: size}, (_, index) => index);
  const input = Uint8Array.from({length: 65573}, (_, index) => index * 197 + 11);
  const original = input.slice();
  const aes = new RustAes(key);
  try {
    for (const position of [0, 15, 65535, 2 ** 40 + 7]) {
      const skip = position % 16;
      const counters = Buffer.alloc(Math.ceil((skip + input.length) / 16) * 16);
      for (let offset = 0; offset < counters.length; offset += 16)
        counters.writeBigUInt64LE(BigInt(Math.floor(position / 16) + offset / 16 + 1), offset);
      const cipher = createCipheriv(`aes-${size * 8}-ecb`, key, null);
      cipher.setAutoPadding(false);
      const stream = Buffer.concat([cipher.update(counters), cipher.final()]);
      const expected = input.map((byte, index) => byte ^ stream[skip + index]!);
      const output = aes.xorZipCtr(input, position);
      assert.deepEqual(output, expected);
      assert.deepEqual(aes.xorZipCtr(output, position), input);
      assert.deepEqual(aes.xorZipCtr(input.subarray(3, 24), position + 3), expected.subarray(3, 24));
      // Hash and cipher handles share an instance but must retain separate state.
      const hash = new RustHash("sha256");
      try { assert.equal(hash.update(output).digest().length, 32); } finally { hash.destroy(); }
    }
    assert.deepEqual(input, original);
    assert.deepEqual(key, Uint8Array.from({length: size}, (_, index) => index));
  } finally { aes.destroy(); }
  aes.destroy();
  assert.throws(() => aes.xorZipCtr(input), /destroyed/);
});

test("Rust AES rejects invalid inputs before crossing the WASM boundary", () => {
  for (const length of [0, 1, 15, 17, 23, 25, 31, 33]) assert.throws(() => new RustAes(new Uint8Array(length)), /key/);
  assert.throws(() => new RustAes([] as unknown as Uint8Array), /Uint8Array/);
  const aes = new RustAes(new Uint8Array(16));
  try {
    for (const position of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER])
      assert.throws(() => aes.xorZipCtr(new Uint8Array(1), position), /position/);
    assert.throws(() => aes.xorZipCtr([] as unknown as Uint8Array), /Uint8Array/);
    assert.deepEqual(aes.xorZipCtr(new Uint8Array()), new Uint8Array());
  } finally { aes.destroy(); }
});

for (const size of [16, 24, 32]) test(`Rust CTR AES-${size * 8} matches Node across transfer and counter boundaries`, () => {
  const key = Uint8Array.from({length: size}, (_, i) => i * 7), aes = new RustAes(key);
  try {
    for (const length of [0, 1, 15, 16, 17, 65519, 65520, 65521, 131073]) {
      const input = Uint8Array.from({length}, (_, i) => i * 197 + 11), saved = input.slice();
      for (const iv of [Buffer.from("0102030405060708090a0b0cffffffff", "hex"), Buffer.alloc(16, 255)]) {
        const cipher = createCipheriv(`aes-${size * 8}-ctr`, key, iv);
        const expected = Buffer.concat([cipher.update(input), cipher.final()]);
        const counter = new Uint8Array(iv);
        const encrypted = aes.xorCtr(input, counter);
        assert.deepEqual(Buffer.from(encrypted), expected);
        const next = (BigInt("0x" + iv.toString("hex")) + BigInt(Math.ceil(length / 16))) % (1n << 128n);
        assert.equal(Buffer.from(counter).toString("hex"), next.toString(16).padStart(32, "0"));
        const chunks = new Uint8Array(iv);
        assert.deepEqual(Buffer.concat([aes.xorCtr(input.subarray(0, 65520), chunks), aes.xorCtr(input.subarray(65520), chunks)]), expected);
        assert.deepEqual(aes.xorCtr(encrypted, new Uint8Array(iv)), input);
      }
      assert.deepEqual(input, saved);
    }
    assert.deepEqual(key, Uint8Array.from({length: size}, (_, i) => i * 7));
  } finally { aes.destroy(); }
  assert.throws(() => aes.xorCtr(new Uint8Array(1), new Uint8Array(16)), /destroyed/);
});

test("Rust CTR validates counters and discards unused tail bytes between calls", () => {
  const aes = new RustAes(new Uint8Array(16));
  try {
    for (const length of [0, 15, 17]) assert.throws(() => aes.xorCtr(new Uint8Array(1), new Uint8Array(length)), /IV/);
    assert.throws(() => aes.xorCtr([] as unknown as Uint8Array, new Uint8Array(16)), /Uint8Array/);
    assert.throws(() => aes.xorCtr(new Uint8Array(1), [] as unknown as Uint8Array), /Uint8Array/);
    const iv = new Uint8Array(16), counter = iv.slice();
    const cipher = createCipheriv("aes-128-ctr", new Uint8Array(16), iv);
    const stream = Buffer.concat([cipher.update(new Uint8Array(33)), cipher.final()]);
    assert.deepEqual(Buffer.from(aes.xorCtr(new Uint8Array(17), counter)), stream.subarray(0, 17));
    assert.deepEqual(Buffer.from(aes.xorCtr(new Uint8Array(1), counter)), stream.subarray(32, 33));
    assert.equal(counter[15], 3);
  } finally { aes.destroy(); }
});

for (const size of [16, 24, 32]) test(`Rust CBC AES-${size * 8} matches Node across transfer and padding boundaries`, () => {
  const key = Uint8Array.from({length: size}, (_, i) => i * 7);
  const iv = Uint8Array.from({length: 16}, (_, i) => i * 11);
  const originalIv = iv.slice();
  const aes = new RustAes(key);
  try {
    for (const length of [0, 1, 15, 16, 17, 65519, 65520, 65521, 131072]) {
      const input = Uint8Array.from({length}, (_, i) => i * 197 + 11);
      const original = input.slice();
      for (const padding of [true, false]) {
        if (!padding && length % 16) continue;
        const cipher = createCipheriv(`aes-${size * 8}-cbc`, key, iv).setAutoPadding(padding);
        const expected = new Uint8Array(Buffer.concat([cipher.update(input), cipher.final()]));
        const encrypted = aes.encryptCbc(input, iv, padding);
        assert.deepEqual(encrypted, expected);
        // Decrypt independent ciphertext, including a Buffer view, without mutating it.
        const ciphertext = Buffer.from(expected);
        assert.deepEqual(aes.decryptCbc(ciphertext, iv, padding), input);
        assert.deepEqual(new Uint8Array(ciphertext), expected);
        const decipher = createDecipheriv(`aes-${size * 8}-cbc`, key, iv).setAutoPadding(padding);
        assert.deepEqual(new Uint8Array(Buffer.concat([decipher.update(encrypted), decipher.final()])), input);
      }
      assert.deepEqual(input, original);
      assert.deepEqual(iv, originalIv);
    }
  } finally { aes.destroy(); }
  assert.throws(() => aes.encryptCbc(new Uint8Array(), iv), /destroyed/);
  assert.throws(() => aes.decryptCbc(new Uint8Array(16), iv), /destroyed/);
});

test("Rust CBC rejects invalid IVs, lengths, and PKCS#7 padding", () => {
  const aes = new RustAes(new Uint8Array(32));
  const iv = new Uint8Array(16);
  try {
    for (const length of [0, 15, 17]) {
      assert.throws(() => aes.encryptCbc(new Uint8Array(), new Uint8Array(length)), /IV/);
      assert.throws(() => aes.decryptCbc(new Uint8Array(16), new Uint8Array(length)), /IV/);
    }
    for (const input of [new Uint8Array(1), new Uint8Array(17)]) {
      assert.throws(() => aes.encryptCbc(input, iv, false), /length/);
      assert.throws(() => aes.decryptCbc(input, iv, false), /length/);
    }
    assert.throws(() => aes.decryptCbc(new Uint8Array(), iv), /length/);
    const encrypted = aes.encryptCbc(new Uint8Array(), iv);
    for (const [index, value] of [[15, 16], [15, 1], [14, 1]]) {
      const badIv = iv.slice(); badIv[index!] = value!;
      assert.throws(() => aes.decryptCbc(encrypted, badIv), /padding/);
    }
    assert.throws(() => aes.encryptCbc([] as unknown as Uint8Array, iv), /Uint8Array/);
    assert.throws(() => aes.decryptCbc([] as unknown as Uint8Array, iv), /Uint8Array/);
    assert.throws(() => aes.encryptCbc(new Uint8Array(), [] as unknown as Uint8Array), /Uint8Array/);
  } finally { aes.destroy(); }
});

for (const size of [16, 24, 32]) test(`Rust GCM AES-${size * 8} matches Node across block and transfer boundaries`, async () => {
  const key = Uint8Array.from({length: size}, (_, i) => i * 7), aes = new RustAes(key);
  const nonce = Uint8Array.from({length: 12}, (_, i) => i * 11);
  const signal = new AbortController().signal;
  try {
    for (const length of [0, 1, 15, 16, 17, 65519, 65520, 65521, 131073]) {
      const input = Uint8Array.from({length}, (_, i) => i * 197 + 11), saved = input.slice();
      const cipher = createCipheriv(`aes-${size * 8}-gcm`, key, nonce) as import("node:crypto").CipherGCM;
      const expected = Buffer.concat([cipher.update(input), cipher.final(), cipher.getAuthTag()]);
      assert.deepEqual(Buffer.from(await drainCooperativeSteps(aes.encryptGcm(input, nonce, signal), signal)), expected);
      assert.deepEqual(await drainCooperativeSteps(aes.decryptGcm(expected, nonce, signal), signal), input);
      assert.deepEqual(input, saved);
      const corrupted = Buffer.from(expected);
      for (const offset of new Set([0, Math.max(0, length - 1), expected.length - 1])) {
        corrupted[offset]! ^= 1;
        const before = Buffer.from(corrupted);
        await assert.rejects(drainCooperativeSteps(aes.decryptGcm(corrupted, nonce, signal), signal), /authentication/);
        assert.deepEqual(corrupted, before);
        corrupted[offset]! ^= 1;
      }
    }
    const encrypted = await drainCooperativeSteps(aes.encryptGcm(new Uint8Array(17), nonce, signal), signal);
    for (let offset = 0; offset < nonce.length; offset++) {
      const wrongNonce = nonce.slice(); wrongNonce[offset]! ^= 1;
      await assert.rejects(drainCooperativeSteps(aes.decryptGcm(encrypted, wrongNonce, signal), signal), /authentication/);
    }
  } finally { aes.destroy(); }
});

test("Rust GCM isolates concurrent operations and snapshots caller-owned bytes", async () => {
  const aes = new RustAes(new Uint8Array(32)), nonce = new Uint8Array(12);
  const signal = new AbortController().signal;
  const plaintext = Uint8Array.from({length: 131073}, (_, i) => i);
  try {
    const [a, b] = await Promise.all([drainCooperativeSteps(aes.encryptGcm(plaintext, nonce, signal), signal), drainCooperativeSteps(aes.encryptGcm(plaintext, nonce, signal), signal)]);
    assert.deepEqual(a, b);
    const decrypting = drainCooperativeSteps(aes.decryptGcm(a, nonce, signal), signal);
    a.fill(255); nonce.fill(255);
    assert.deepEqual(await decrypting, plaintext);
    assert.deepEqual(await drainCooperativeSteps(aes.decryptGcm(b, new Uint8Array(12), signal), signal), plaintext);
  } finally { aes.destroy(); }
});

test("Rust GCM cancels between chunks, rejects destroyed keys and invalid inputs", async () => {
  const aes = new RustAes(new Uint8Array(32)), nonce = new Uint8Array(12);
  const signal = new AbortController().signal;
  try {
    const input = new Uint8Array(131073);
    const encrypted = await drainCooperativeSteps(aes.encryptGcm(input, nonce, signal), signal);
    for (const decrypt of [false, true]) {
      const controller = new AbortController(), reason = new Error("cancel GCM");
      const pending = decrypt ? drainCooperativeSteps(aes.decryptGcm(encrypted, nonce, controller.signal), controller.signal) : drainCooperativeSteps(aes.encryptGcm(input, nonce, controller.signal), controller.signal);
      controller.abort(reason);
      await assert.rejects(pending, error => error === reason);
      await assert.rejects(drainCooperativeSteps(aes.encryptGcm(input, nonce, controller.signal), controller.signal), error => error === reason);
    }
    const controller = new AbortController(), reason = new Error("cancel authenticated decryption");
    let chunks = 0;
    registerYieldCheckpoint(controller.signal, () => { if (++chunks === 4) controller.abort(reason); });
    await assert.rejects(drainCooperativeSteps(aes.decryptGcm(encrypted, nonce, controller.signal), controller.signal), error => error === reason);
    assert.equal(chunks, 4);
    assert.deepEqual(await drainCooperativeSteps(aes.decryptGcm(encrypted, nonce, signal), signal), input);
    for (const length of [0, 11, 13]) {
      await assert.rejects(drainCooperativeSteps(aes.encryptGcm(input, new Uint8Array(length), signal), signal), /nonce/);
      await assert.rejects(drainCooperativeSteps(aes.decryptGcm(encrypted, new Uint8Array(length), signal), signal), /nonce/);
    }
    await assert.rejects(drainCooperativeSteps(aes.decryptGcm(new Uint8Array(15), nonce, signal), signal), /length/);
    await assert.rejects(drainCooperativeSteps(aes.encryptGcm([] as unknown as Uint8Array, nonce, signal), signal), /Uint8Array/);
    await assert.rejects(drainCooperativeSteps(aes.decryptGcm([] as unknown as Uint8Array, nonce, signal), signal), /Uint8Array/);
    await assert.rejects(drainCooperativeSteps(aes.encryptGcm(input, [] as unknown as Uint8Array, signal), signal), /Uint8Array/);
    const pending = drainCooperativeSteps(aes.encryptGcm(input, nonce, signal), signal);
    aes.destroy();
    await assert.rejects(pending, /destroyed/);
    await assert.rejects(drainCooperativeSteps(aes.decryptGcm(encrypted, nonce, signal), signal), /destroyed/);
  } finally { aes.destroy(); }
});
