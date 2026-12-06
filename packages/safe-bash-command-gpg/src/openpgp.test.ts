import assert from "node:assert/strict";
import {createHash, createPrivateKey, createPublicKey, sign} from "node:crypto";
import test from "node:test";
import {verifyMessage} from "./openpgp.js";

for (const [id, algorithm] of [[8, "sha256"], [9, "sha384"], [10, "sha512"]] as const) {
  test(`OpenPGP verifies independent ${algorithm} signatures across Rust transfer boundaries`, async t => {
    t.mock.method(crypto.subtle, "digest", () => { throw new Error("WebCrypto hashing unavailable"); });
    const key = createPrivateKey({key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, 19)]), format: "der", type: "pkcs8"});
    const publicKey = createPublicKey(key).export({format: "der", type: "spki"}).subarray(-32);
    const fingerprint = Buffer.alloc(20, 42);
    const head = Buffer.concat([Buffer.from([4, 0, 22, id, 0, 29, 5, 2, 0, 0, 0, 1, 22, 33, 4]), fingerprint]);
    const trailer = Buffer.from([4, 255, 0, 0, 0, head.length]);
    const mpi = (half: Buffer) => {
      const start = half.findIndex(byte => byte !== 0);
      const bytes = half.subarray(start < 0 ? half.length : start);
      const bits = bytes.length * 8 - (bytes.length ? Math.clz32(bytes[0]!) - 24 : 0);
      return Buffer.concat([Buffer.from([bits >> 8, bits & 255]), bytes]);
    };
    for (const length of [0, 65535, 65536, 65537]) {
      const payload = Buffer.alloc(length + 2, 197).subarray(1, -1);
      const digest = createHash(algorithm).update(payload).update(head).update(trailer).digest();
      const signature = sign(null, digest, key);
      const body = Buffer.concat([head, Buffer.from([0, 10, 9, 16]), fingerprint.subarray(12), digest.subarray(0, 2), mpi(signature.subarray(0, 32)), mpi(signature.subarray(32))]);
      const packet = Buffer.concat([Buffer.from([194, body.length]), body]);
      assert.deepEqual(await verifyMessage(packet, fingerprint, publicKey, payload), {time: 1, hashAlgorithm: id, lifetime: undefined});
      assert.equal(await verifyMessage(packet, fingerprint, publicKey, Buffer.from("tampered")), undefined);
      packet[5] = 99;
      assert.equal(await verifyMessage(packet, fingerprint, publicKey, payload), undefined);
    }
  });
}
