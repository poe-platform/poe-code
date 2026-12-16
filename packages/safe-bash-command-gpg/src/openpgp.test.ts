import assert from "node:assert/strict";
import {createHash, createPrivateKey, createPublicKey, sign} from "node:crypto";
import test from "node:test";
import {readFileSync} from "node:fs";
import {certify, readCertificates, sign as signPacket, verifyMessage} from "./openpgp.js";

test("OpenPGP hashes large payloads through bounded Wasm transfer buffers", async t => {
  const Instance = WebAssembly.Instance, memories: WebAssembly.Memory[] = [];
  t.mock.method(WebAssembly, "Instance", class extends Instance {
    constructor(module: WebAssembly.Module, imports?: WebAssembly.Imports) {
      super(module, imports);
      memories.push(this.exports.memory as WebAssembly.Memory);
    }
  });
  const seed = Buffer.alloc(32, 19), fp = Buffer.alloc(20, 42);
  const key = createPrivateKey({key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8"});
  const publicKey = createPublicKey(key).export({format: "der", type: "spki"}).subarray(-32);
  await signPacket(0, fp, 1, seed, new Uint8Array());
  assert.equal(memories.length, 1);
  const before = memories[0]!.buffer.byteLength;
  const payload = Buffer.alloc(8 * 1024 * 1024, 197);
  const signature = await signPacket(0, fp, 1, seed, payload);
  assert.equal((await verifyMessage(signature, fp, publicKey, payload))?.time, 1);
  assert.ok(memories[0]!.buffer.byteLength - before <= 256 * 1024, "payload copies must not grow Wasm memory with the input length");
});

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
      assert.deepEqual(await verifyMessage(packet, fingerprint, publicKey, payload), {kind: 0, time: 1, hashAlgorithm: id, lifetime: undefined});
      assert.equal(await verifyMessage(packet, fingerprint, publicKey, Buffer.from("tampered")), undefined);
      packet[5] = 99;
      assert.equal(await verifyMessage(packet, fingerprint, publicKey, payload), undefined);
    }
  });
}


test("OpenPGP certificate and signature bytes survive shared Rust parsing", async () => {
  const cases = readFileSync(new URL("../tests/openpgp.txt", import.meta.url), "utf8").trim().split("\n").filter(line => !line.startsWith("#"));
  await Promise.all(cases.map(async line => {
    const fields = line.split(" ");
    const bytes = (index: number) => Buffer.from(fields[index]!, "hex");
    const uid = bytes(0).toString(), time = Number(fields[1]), seed = bytes(2), publicKey = bytes(3), fp = bytes(4), certificate = bytes(5), payload = bytes(6), signature = bytes(7);
    const generated = await certify(uid, publicKey, seed, time);
    assert.deepEqual(Buffer.from(generated.fp), fp);
    assert.deepEqual(Buffer.from(generated.bytes), certificate);
    assert.deepEqual(Buffer.from(await signPacket(0, fp, time + 1, seed, payload)), signature);
    const certs = await readCertificates(Buffer.concat([certificate, certificate]));
    assert.equal(certs.length, 2);
    for (const cert of certs) {
      assert.equal(cert.uid, uid);
      assert.equal(cert.created, time);
      assert.equal(cert.certified, time);
      assert.equal(cert.expires, undefined);
      assert.deepEqual(Buffer.from(cert.fp), fp);
      assert.deepEqual(Buffer.from(cert.publicKey), publicKey);
      assert.deepEqual(Buffer.from(cert.bytes), certificate);
    }
    for (const end of [0, 1, 10, certificate.length - 1]) await assert.rejects(readCertificates(certificate.subarray(0, end)));
    const tampered = Buffer.from(certificate); tampered[tampered.length - 1]! ^= 1;
    await assert.rejects(readCertificates(tampered));
    assert.equal(await verifyMessage(Buffer.concat([signature, Buffer.from([0])]), fp, publicKey, payload), undefined);
    assert.deepEqual(seed, bytes(2));
  }));
});

test("OpenPGP accepts omitted issuer metadata and unknown noncritical subpackets", async () => {
  const key = createPrivateKey({key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, 19)]), format: "der", type: "pkcs8"});
  const publicKey = createPublicKey(key).export({format: "der", type: "spki"}).subarray(-32);
  const fp = Buffer.alloc(20, 42), payload = Buffer.from("issuer metadata is optional");
  const mpi = (half: Buffer) => {
    const start = half.findIndex(byte => byte !== 0), bytes = half.subarray(start < 0 ? half.length : start);
    const bits = bytes.length * 8 - (bytes.length ? Math.clz32(bytes[0]!) - 24 : 0);
    return Buffer.concat([Buffer.from([bits >> 8, bits & 255]), bytes]);
  };
  for (const [extra, unhashed, expected] of [
    [Buffer.alloc(0), Buffer.alloc(0), true],
    [Buffer.from([3, 100, 1, 2]), Buffer.from([2, 101, 3]), true],
    [Buffer.from([3, 228, 1, 2]), Buffer.alloc(0), false],
    [Buffer.alloc(0), Buffer.from([2, 229, 3]), false],
    [Buffer.concat([Buffer.from([9, 16]), Buffer.alloc(8)]), Buffer.alloc(0), false],
    [Buffer.alloc(0), Buffer.concat([Buffer.from([9, 16]), fp.subarray(12), Buffer.from([2, 101, 3])]), true],
  ] as const) {
    const subs = Buffer.concat([Buffer.from([5, 2, 0, 0, 0, 1]), extra]);
    const head = Buffer.concat([Buffer.from([4, 0, 22, 8, 0, subs.length]), subs]);
    const digest = createHash("sha256").update(payload).update(head).update(Buffer.from([4, 255, 0, 0, 0, head.length])).digest();
    const sig = sign(null, digest, key);
    const body = Buffer.concat([head, Buffer.from([0, unhashed.length]), unhashed, digest.subarray(0, 2), mpi(sig.subarray(0, 32)), mpi(sig.subarray(32))]);
    const packet = Buffer.concat([Buffer.from([194, body.length]), body]);
    assert.equal(Boolean(await verifyMessage(packet, fp, publicKey, payload)), expected);
  }
});
