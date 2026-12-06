import assert from "node:assert/strict";
import {createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify} from "node:crypto";
import test from "node:test";
import {readFileSync} from "node:fs";
import {der} from "./io.js";
import {importKey, publicPart} from "./keys.js";
import {normalizeKey, RustSigningKey} from "./signatures.js";

test("PKCS8 v2 imports preserve keys without an optional public field", async () => {
  for (const algorithm of ["rsa", "prime256v1", "secp384r1", "secp521r1", "ed25519"]) {
    const {privateKey, publicKey} = algorithm === "rsa" ? generateKeyPairSync("rsa", {modulusLength: 512})
      : algorithm === "ed25519" ? generateKeyPairSync("ed25519") : generateKeyPairSync("ec", {namedCurve: algorithm});
    const encoded = privateKey.export({type: "pkcs8", format: "der"});
    const offset = encoded[1]! < 128 ? 2 : 2 + (encoded[1]! & 127);
    encoded[offset + 2] = 1;
    const imported = await importKey(encoded, "DER");
    assert.equal((await crypto.subtle.exportKey("jwk", imported)).d, privateKey.export({format: "jwk"}).d);
    const key = new RustSigningKey(encoded, false), message = new Uint8Array([0, 255, 1]);
    try { assert.equal(verify(algorithm === "ed25519" ? null : "sha256", message, publicKey, key.execute(message, "sha256")), true); }
    finally { key.close(); }
    encoded[offset + 2] = 2;
    await assert.rejects(importKey(encoded, "DER"));
  }
});

test("PKCS8 imports preserve accepted attributes and reject malformed fields", () => {
  for (const algorithm of ["rsa", "prime256v1", "secp384r1", "secp521r1", "ed25519"]) {
    const {privateKey, publicKey} = algorithm === "rsa" ? generateKeyPairSync("rsa", {modulusLength: 512})
      : algorithm === "ed25519" ? generateKeyPairSync("ed25519") : generateKeyPairSync("ec", {namedCurve: algorithm});
    const original = privateKey.export({type: "pkcs8", format: "der"});
    const offset = original[1]! < 128 ? 2 : 2 + (original[1]! & 127);
    for (const [suffix, valid] of [["a000a000", false], ["a001ff", false], ["8000", true], ["800b300906022a0331030c0178", true], ["a016300906022a0331030c0178300906022a0331030c0178", true]] as const) {
      const body = Buffer.concat([original.subarray(offset), Buffer.from(suffix, "hex")]);
      const length = body.length < 128 ? [body.length] : body.length < 256 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 255];
      const encoded = Buffer.concat([Buffer.from([0x30, ...length]), body]);
      if (valid) {
        assert.deepEqual(normalizeKey(encoded, false).bytes, new Uint8Array(encoded));
        const key = new RustSigningKey(encoded, false);
        const message = new Uint8Array([0, 255, 1]);
        try { assert.equal(verify(algorithm === "ed25519" ? null : "sha256", message, publicKey, key.execute(message, "sha256")), true); }
        finally { key.close(); }
      } else {
        assert.throws(() => normalizeKey(encoded, false));
        assert.throws(() => {
          const key = new RustSigningKey(encoded, false);
          key.close();
        });
      }
    }
  }
});

for (const algorithm of ["rsa", "prime256v1", "secp384r1", "secp521r1", "ed25519"]) {
  test(`Rust DER normalization retains ${algorithm} key material and role`, async () => {
    const {privateKey, publicKey} = algorithm === "rsa"
      ? generateKeyPairSync("rsa", {modulusLength: 512})
      : algorithm === "ed25519" ? generateKeyPairSync("ed25519")
        : generateKeyPairSync("ec", {namedCurve: algorithm});
    const privateFormats = algorithm === "rsa" ? ["pkcs8", "pkcs1"] as const
      : algorithm === "ed25519" ? ["pkcs8"] as const : ["pkcs8", "sec1"] as const;
    for (const type of privateFormats) {
      const bytes = privateKey.export({format: "der", type});
      const normalized = normalizeKey(bytes, false);
      const actual = createPrivateKey({key: Buffer.from(normalized.bytes), format: "der", type: "pkcs8"});
      assert.deepEqual(actual.export({format: "jwk"}), privateKey.export({format: "jwk"}));
      const imported = await importKey(bytes, "DER", false, "SHA-384");
      assert.equal((await crypto.subtle.exportKey("jwk", imported)).d, privateKey.export({format: "jwk"}).d);
      await assert.rejects(importKey(bytes, "DER", true));
    }
    for (const type of algorithm === "rsa" ? ["pkcs1", "spki"] as const : ["spki"] as const) {
      const bytes = publicKey.export({format: "der", type});
      const normalized = normalizeKey(bytes, true);
      const actual = createPublicKey({key: Buffer.from(normalized.bytes), format: "der", type: "spki"});
      assert.deepEqual(actual.export({format: "jwk"}), publicKey.export({format: "jwk"}));
      assert.equal((await importKey(bytes, "DER", true)).type, "public");
      await assert.rejects(importKey(bytes, "DER", false));
    }
  });
}

for (const [namedCurve, expected] of [["prime256v1", "P-256"], ["secp384r1", "P-384"], ["secp521r1", "P-521"]] as const) {
  test(`key imports preserve explicit ${namedCurve} parameters`, async () => {
    const {privateKey, publicKey} = generateKeyPairSync("ec", {namedCurve, paramEncoding: "explicit"});
    for (const type of ["pkcs8", "sec1"] as const) {
      const bytes = privateKey.export({type, format: "der"});
      const imported = await importKey(bytes, "DER");
      assert.equal((imported.algorithm as EcKeyAlgorithm).namedCurve, expected);
      assert.deepEqual(await crypto.subtle.exportKey("jwk", imported), {
        ...privateKey.export({format: "jwk"}), key_ops: ["sign"], ext: true,
      });
    }
    const imported = await importKey(publicKey.export({type: "spki", format: "der"}), "DER", true);
    assert.equal((imported.algorithm as EcKeyAlgorithm).namedCurve, expected);
    assert.deepEqual(await crypto.subtle.exportKey("jwk", imported), {
      ...publicKey.export({format: "jwk"}), key_ops: ["verify"], ext: true,
    });
  });
}

test("explicit EC parameters still require a supported curve", async () => {
  const {privateKey, publicKey} = generateKeyPairSync("ec", {namedCurve: "secp256k1", paramEncoding: "explicit"});
  for (const type of ["pkcs8", "sec1"] as const)
    await assert.rejects(importKey(privateKey.export({type, format: "der"}), "DER"));
  await assert.rejects(importKey(publicKey.export({type: "spki", format: "der"}), "DER", true));
});

// Fixed test-only keys cover valid imports outside the native signing bounds:
// a 66-bit RSA exponent, three RSA primes, and a large PKCS#8 friendlyName.
for (const fixture of ["rsa-large-exponent", "rsa-multiprime", "ec-attributes", "rsa-4104"]) {
  test(`key imports preserve ${fixture} compatibility`, async () => {
    const pem = readFileSync(new URL(`../tests/${fixture}.pem`, import.meta.url));
    const original = createPrivateKey(pem);
    const publicKey = createPublicKey(original);
    const ec = fixture === "ec-attributes";
    const message = new Uint8Array([0, 255, 65]);
    const algorithm = ec ? {name: "ECDSA", hash: "SHA-256"} : {name: "RSASSA-PKCS1-v1_5"};
    for (const format of ["PEM", "DER"]) {
      const input = format === "PEM" ? pem : der(pem, "PEM");
      const imported = await importKey(input, format);
      const publicDer = await crypto.subtle.exportKey("spki", await publicPart(imported));
      assert.deepEqual(Buffer.from(publicDer), publicKey.export({type: "spki", format: "der"}));
      const signature = await crypto.subtle.sign(algorithm, imported, message);
      assert.equal(verify("sha256", message, {key: publicKey, dsaEncoding: "ieee-p1363"}, Buffer.from(signature)), true);
    }
    if (!ec) {
      const traditional = original.export({type: "pkcs1", format: "der"});
      const imported = await importKey(traditional, "DER");
      const signature = await crypto.subtle.sign(algorithm, imported, message);
      assert.equal(verify("sha256", message, publicKey, Buffer.from(signature)), true);
      const nativeSignature = sign("sha256", message, original);
      for (const type of ["pkcs1", "spki"] as const) {
        const importedPublic = await importKey(publicKey.export({type, format: "der"}), "DER", true);
        assert.equal(await crypto.subtle.verify(algorithm, importedPublic, nativeSignature, message), true);
      }
    }
  });
}
