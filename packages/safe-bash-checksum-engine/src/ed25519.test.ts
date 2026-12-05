import assert from "node:assert/strict";
import {createPrivateKey, createPublicKey, sign, verify} from "node:crypto";
import test from "node:test";
import {signEd25519} from "./ed25519.js";
import {checksumRuntime} from "./runtime.js";

test("Rust Ed25519 signatures match independent Node signing across transfer sizes", () => {
  for (const length of [0, 1, 2, 63, 64, 65, 1023, 65504]) {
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

test("Rust Ed25519 rejects oversized messages and invalid seeds before writing transfer memory", () => {
  for (const size of [0, 1, 31, 33, 64]) assert.throws(() => signEd25519(new Uint8Array(), new Uint8Array(size)), /seed length/);
  assert.throws(() => signEd25519(new Uint8Array(65505), new Uint8Array(32)), /message length/);
  assert.throws(() => signEd25519(new Uint8Array(), "seed" as unknown as Uint8Array), TypeError);
  assert.throws(() => signEd25519("message" as unknown as Uint8Array, new Uint8Array(32)), TypeError);
});
