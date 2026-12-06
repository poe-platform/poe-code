import assert from "node:assert/strict";
import {createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify} from "node:crypto";
import {readFileSync} from "node:fs";
import test from "node:test";
import {RustSigningKey} from "./signatures.js";

function signatureOperation(bytes: Uint8Array, message: Uint8Array, digest: string, publicKey: boolean): Uint8Array;
function signatureOperation(bytes: Uint8Array, message: Uint8Array, digest: string, publicKey: boolean, signature: Uint8Array): boolean;
function signatureOperation(bytes: Uint8Array, message: Uint8Array, digest: string, publicKey: boolean, signature?: Uint8Array): Uint8Array | boolean {
  const key = new RustSigningKey(bytes, publicKey);
  try { return signature ? key.execute(message, digest, signature) : key.execute(message, digest); }
  finally { key.close(); }
}

for (const algorithm of ["rsa", "prime256v1", "secp384r1", "secp521r1", "ed25519"]) {
  test(`Rust/Wasm ${algorithm} signatures interoperate in both directions`, () => {
    const {privateKey, publicKey} = algorithm === "rsa"
      ? generateKeyPairSync("rsa", {modulusLength: 1024})
      : algorithm === "ed25519" ? generateKeyPairSync("ed25519")
        : generateKeyPairSync("ec", {namedCurve: algorithm});
    const message = Uint8Array.from({length: 65537}, (_, index) => index % 256);
    const privateFormats = algorithm === "rsa" ? ["pkcs8", "pkcs1"] as const
      : algorithm === "ed25519" ? ["pkcs8"] as const : ["pkcs8", "sec1"] as const;
    const publicFormats = algorithm === "rsa" ? ["spki", "pkcs1"] as const : ["spki"] as const;
    for (const digest of algorithm === "ed25519" ? ["sha256"] : ["md5", "sha1", "sha256", "sha384", "sha512"]) {
      const hash = algorithm === "ed25519" ? null : digest;
      const native = sign(hash, message, privateKey);
      for (const type of privateFormats) {
        const key = privateKey.export({format: "der", type});
        const actual = signatureOperation(key, message, digest, false);
        assert.equal(verify(hash, message, publicKey, actual), true, `${type}/${digest} sign`);
        assert.equal(signatureOperation(key, message, digest, false, native), true, `${type}/${digest} private verify`);
        assert.throws(() => signatureOperation(key, message, digest, true, native), /incompatible key/);
      }
      for (const type of publicFormats) {
        const key = publicKey.export({format: "der", type});
        assert.equal(signatureOperation(key, message, digest, true, native), true, `${type}/${digest} verify`);
        assert.equal(signatureOperation(key, message.subarray(1), digest, true, native), false);
        assert.equal(signatureOperation(key, message, digest, true, native.subarray(1)), false);
        assert.throws(() => signatureOperation(key, message, digest, false), /incompatible key/);
      }
    }
  });
}

test("malformed keys fail without preventing subsequent Wasm signatures", () => {
  const {privateKey, publicKey} = generateKeyPairSync("ed25519");
  const privateDer = privateKey.export({format: "der", type: "pkcs8"});
  const publicDer = publicKey.export({format: "der", type: "spki"});
  const message = new Uint8Array([0, 255, 128]);
  for (const bytes of [new Uint8Array(), privateDer.subarray(0, 20), new Uint8Array(16385), Buffer.concat([privateDer, Buffer.from([0])])]) {
    assert.throws(() => signatureOperation(bytes, message, "sha256", false), /supported key/);
    const signature = signatureOperation(privateDer, message, "sha256", false);
    assert.equal(signatureOperation(publicDer, message, "sha256", true, signature), true);
  }
});

test("Ed25519 signing and verification do not require host entropy", t => {
  const {privateKey, publicKey} = generateKeyPairSync("ed25519");
  const message = new Uint8Array([1, 255]);
  const privateDer = privateKey.export({format: "der", type: "pkcs8"});
  const publicDer = publicKey.export({format: "der", type: "spki"});
  t.mock.method(crypto, "getRandomValues", () => { throw new Error("host entropy unavailable"); });
  const signature = signatureOperation(privateDer, message, "sha256", false);
  assert.equal(verify(null, message, publicKey, signature), true);
  assert.equal(signatureOperation(publicDer, message, "sha256", true, signature), true);
});

test("portable RSA imports retain signing and verification above 4096 bits", () => {
  const privateKey = createPrivateKey(readFileSync(new URL("../tests/rsa-4104.pem", import.meta.url)));
  const publicKey = createPublicKey(privateKey);
  const message = new Uint8Array([0, 255, 7]);
  const native = sign("sha256", message, privateKey);
  for (const type of ["pkcs1", "pkcs8"] as const) {
    const signature = signatureOperation(privateKey.export({type, format: "der"}), message, "sha256", false);
    assert.equal(verify("sha256", message, publicKey, signature), true);
  }
  for (const type of ["pkcs1", "spki"] as const) {
    assert.equal(signatureOperation(publicKey.export({type, format: "der"}), message, "sha256", true, native), true);
  }
});

for (const curve of ["prime256v1", "secp384r1", "secp521r1"]) {
  test(`Wasm signing retains ${curve} SEC1 keys without optional curve/public fields`, () => {
    const {privateKey, publicKey} = generateKeyPairSync("ec", {namedCurve: curve});
    const scalar = Buffer.from(privateKey.export({format: "jwk"}).d!, "base64url");
    const sec1 = Buffer.concat([Buffer.from([0x30, scalar.length + 5, 0x02, 0x01, 0x01, 0x04, scalar.length]), scalar]);
    const message = new Uint8Array([1, 255, 0]);
    const signature = signatureOperation(sec1, message, "sha256", false);
    assert.equal(verify("sha256", message, publicKey, signature), true);
  });
}

test("Ed25519 PKCS#8 public-key fields must agree with the private seed", () => {
  const {privateKey, publicKey} = generateKeyPairSync("ed25519");
  const seed = privateKey.export({type: "pkcs8", format: "der"}).subarray(-32);
  const publicBytes = publicKey.export({type: "spki", format: "der"}).subarray(-32);
  const encoded = Buffer.concat([Buffer.from("3051020101300506032b657004220420", "hex"), seed, Buffer.from("812100", "hex"), publicBytes]);
  const message = new Uint8Array([0, 255, 1]);
  assert.equal(verify(null, message, publicKey, signatureOperation(encoded, message, "sha256", false)), true);
  encoded[encoded.length - 1]! ^= 1;
  assert.throws(() => signatureOperation(encoded, message, "sha256", false), /public key does not match private seed/);
});

test("Ed25519 PKCS#8 attributes retain unknown OIDs but reject malformed fields", () => {
  const {privateKey, publicKey} = generateKeyPairSync("ed25519");
  const original = privateKey.export({type: "pkcs8", format: "der"});
  const message = new Uint8Array([0, 255, 1]);
  for (const [suffix, valid] of [["a000", true], ["a00b300906022a0331030c0178", true], ["a000a000", false], ["a001ff", false], ["8000", false]] as const) {
    const encoded = Buffer.concat([original, Buffer.from(suffix, "hex")]);
    encoded[1] = encoded.length - 2;
    if (valid) assert.equal(verify(null, message, publicKey, signatureOperation(encoded, message, "sha256", false)), true);
    else assert.throws(() => signatureOperation(encoded, message, "sha256", false));
  }
});
