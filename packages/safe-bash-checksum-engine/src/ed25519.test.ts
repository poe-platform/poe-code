import assert from "node:assert/strict";
import {createPrivateKey, createPublicKey, sign, verify} from "node:crypto";
import test from "node:test";
import {deriveEd25519PublicKey, signEd25519, verifyEd25519} from "./ed25519.js";
import {checksumRuntime} from "./runtime.js";

test("Rust Ed25519 signatures match independent Node signing across transfer sizes", () => {
  for (const length of [0, 1, 2, 63, 64, 65, 1023, 65504, 65505, 65536, 65537, 131073, 262145]) {
    const seed = Uint8Array.from({length: 34}, (_, i) => i * 197 + 11).subarray(1, -1);
    const original = seed.slice();
    const message = Uint8Array.from({length: length + 2}, (_, i) => i * 101 + 17).subarray(1, -1);
    const key = createPrivateKey({key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8"});
    const signature = signEd25519(message, seed);
    assert.deepEqual(signature, new Uint8Array(sign(null, message, key)));
    assert.equal(verify(null, message, createPublicKey(key), signature), true);
    assert.deepEqual(seed, original);
    const wasm = checksumRuntime();
    assert.ok(new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536).every(byte => byte === 0));
  }
});

test("Rust Ed25519 rejects invalid seeds before writing transfer memory", () => {
  for (const size of [0, 1, 31, 33, 64]) assert.throws(() => signEd25519(new Uint8Array(), new Uint8Array(size)), /seed length/);
  assert.throws(() => signEd25519(new Uint8Array(), "seed" as unknown as Uint8Array), TypeError);
  assert.throws(() => signEd25519("message" as unknown as Uint8Array, new Uint8Array(32)), TypeError);
});

test("Rust Ed25519 signing releases state after failures in either message pass", t => {
  const seed = new Uint8Array(32).fill(31);
  const message = new Uint8Array(65537).fill(197);
  const subarray = message.subarray.bind(message);
  const wasm = checksumRuntime();
  for (const failAt of [2, 4]) {
    let calls = 0;
    const failure = new Error("chunk failed");
    t.mock.method(message, "subarray", (start: number, end: number) => {
      if (++calls === failAt) throw failure;
      return subarray(start, end);
    });
    assert.throws(() => signEd25519(message, seed), error => error === failure);
    assert.ok(new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536).every(byte => byte === 0));
    t.mock.restoreAll();
  }
  const signature = signEd25519(message, seed);
  assert.equal(verifyEd25519(signature, message, deriveEd25519PublicKey(seed)), true);
  const warmed = wasm.memory.buffer.byteLength;
  const large = new Uint8Array(1024 * 1024 + 1).fill(17);
  for (let i = 0; i < 3; i++) signEd25519(large, seed);
  assert.ok(wasm.memory.buffer.byteLength <= warmed + 65536, "signing does not retain a whole-message Wasm copy");
});

test("Rust Ed25519 signer destruction erases buffered message bytes in either pass", () => {
  const wasm = checksumRuntime();
  const message = Buffer.from("private message still buffered during signing");
  for (const challenge of [false, true]) {
    new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 32).fill(37);
    const pointer = wasm.ed25519_sign_create();
    let offset = -1;
    try {
      if (challenge) wasm.ed25519_sign_challenge(pointer);
      new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536).set(message);
      wasm.ed25519_sign_update(pointer, message.length);
      offset = Buffer.from(wasm.memory.buffer).indexOf(message, pointer);
      assert.ok(offset >= pointer, "message is present in the signer allocation");
    } finally {
      wasm.ed25519_sign_destroy(pointer);
    }
    assert.ok(new Uint8Array(wasm.memory.buffer, offset, message.length).every(byte => byte === 0));
  }
});

test("Rust Ed25519 verifies independent signatures and rejects tampering across transfer sizes", () => {
  const seed = Uint8Array.from({length: 32}, (_, i) => i * 19 + 3);
  const key = createPrivateKey({key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8"});
  const publicKey = new Uint8Array(createPublicKey(key).export({format: "der", type: "spki"})).subarray(-32);
  for (const length of [0, 1, 32, 64, 1023, 65440, 65441, 65536, 65537, 131073]) {
    const message = Uint8Array.from({length: length + 2}, (_, i) => i * 197 + 11).subarray(1, -1);
    const signature = new Uint8Array(sign(null, message, key));
    const original = signature.slice();
    assert.equal(verifyEd25519(signature, message, publicKey), true);
    assert.deepEqual(signature, original);
    for (const offset of [0, 31, 32, 63]) {
      signature[offset]! ^= 1;
      assert.equal(verifyEd25519(signature, message, publicKey), false);
      signature[offset]! ^= 1;
    }
    assert.equal(verifyEd25519(signature, new Uint8Array([1, 2, 3]), publicKey), false);
    const wasm = checksumRuntime();
    assert.ok(new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536).every(byte => byte === 0));
  }
});

test("Rust Ed25519 verification rejects malformed lengths before processing messages", () => {
  for (const length of [0, 31, 33, 64]) assert.equal(verifyEd25519(new Uint8Array(64), new Uint8Array(), new Uint8Array(length)), false);
  for (const length of [0, 32, 63, 65]) assert.equal(verifyEd25519(new Uint8Array(length), new Uint8Array(), new Uint8Array(32)), false);
  assert.equal(verifyEd25519(new Uint8Array(64), new Uint8Array(65441), new Uint8Array(32)), false);
  assert.throws(() => verifyEd25519("signature" as unknown as Uint8Array, new Uint8Array(), new Uint8Array(32)), TypeError);
});

test("Rust Ed25519 verification rejects small-order points and noncanonical scalars", () => {
  const seed = new Uint8Array(32).fill(7), message = new Uint8Array([1, 2, 3]);
  const key = createPrivateKey({key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8"});
  const publicKey = new Uint8Array(createPublicKey(key).export({format: "der", type: "spki"})).subarray(-32);
  const signature = new Uint8Array(sign(null, message, key));
  for (const hex of ["00".repeat(32), "01" + "00".repeat(31), "ec" + "ff".repeat(30) + "7f",
    "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05"]) {
    const point = Buffer.from(hex, "hex");
    for (const signBit of [0, 128]) {
      point[31]! ^= signBit;
      const forged = new Uint8Array(64);
      forged.set(point);
      assert.equal(verifyEd25519(forged, message, point), false);
      assert.equal(verifyEd25519(signature, message, point), false);
      forged.set(signature.subarray(32), 32);
      assert.equal(verifyEd25519(forged, message, publicKey), false);
    }
  }
  signature.set(Buffer.from("edd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010", "hex"), 32);
  assert.equal(verifyEd25519(signature, message, publicKey), false);
});

test("Rust Ed25519 derives public keys from seeds without changing caller bytes", () => {
  for (const value of [0, 1, 19, 255]) {
    const seed = Buffer.alloc(34, value).subarray(1, -1), original = Buffer.from(seed);
    const key = createPrivateKey({key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8"});
    const expected = createPublicKey(key).export({format: "der", type: "spki"}).subarray(-32);
    assert.deepEqual(deriveEd25519PublicKey(seed), new Uint8Array(expected));
    assert.deepEqual(seed, original);
    const wasm = checksumRuntime();
    assert.ok(new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536).every(byte => byte === 0));
  }
  for (const size of [0, 31, 33, 64]) assert.throws(() => deriveEd25519PublicKey(new Uint8Array(size)), /seed length/);
  assert.throws(() => deriveEd25519PublicKey("seed" as unknown as Uint8Array), TypeError);
});

test("Rust Ed25519 verification rejects invalid points without consuming the message", t => {
  const message = new Uint8Array(131073);
  t.mock.method(message, "subarray", () => { throw new Error("message consumed"); });
  assert.equal(verifyEd25519(new Uint8Array(64), message, new Uint8Array(32)), false);
  const wasm = checksumRuntime();
  assert.ok(new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536).every(byte => byte === 0));
});

test("Rust Ed25519 verification clears transfer memory when a message chunk fails", t => {
  const key = createPrivateKey({key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, 19)]), format: "der", type: "pkcs8"});
  const publicKey = new Uint8Array(createPublicKey(key).export({format: "der", type: "spki"})).subarray(-32);
  const message = new Uint8Array(131073).fill(197);
  const signature = new Uint8Array(sign(null, message, key));
  const subarray = message.subarray.bind(message);
  const failure = new Error("chunk failed");
  t.mock.method(message, "subarray", (start: number, end: number) => {
    if (start > 0) throw failure;
    return subarray(start, end);
  });
  assert.throws(() => verifyEd25519(signature, message, publicKey), error => error === failure);
  const wasm = checksumRuntime();
  assert.ok(new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536).every(byte => byte === 0));
  t.mock.restoreAll();
  assert.equal(verifyEd25519(signature, message, publicKey), true);
});

test("Rust Ed25519 verifier destruction erases buffered message bytes", () => {
  const key = createPrivateKey({key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, 23)]), format: "der", type: "pkcs8"});
  const publicKey = new Uint8Array(createPublicKey(key).export({format: "der", type: "spki"})).subarray(-32);
  const message = Buffer.from("private message still buffered during verification");
  const wasm = checksumRuntime();
  const buffer = new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536);
  buffer.set(sign(null, message, key));
  buffer.set(publicKey, 64);
  const pointer = wasm.ed25519_verify_create();
  assert.notEqual(pointer, 0);
  let offset = -1;
  try {
    new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536).set(message);
    wasm.ed25519_verify_update(pointer, message.length);
    offset = Buffer.from(wasm.memory.buffer).indexOf(message, pointer);
    assert.ok(offset >= pointer, "message is present in the verifier allocation");
  } finally {
    wasm.ed25519_verify_destroy(pointer);
  }
  assert.ok(new Uint8Array(wasm.memory.buffer, offset, message.length).every(byte => byte === 0));
});
