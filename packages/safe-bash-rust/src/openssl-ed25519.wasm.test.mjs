import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import {createPrivateKey, createPublicKey, sign, verify} from "node:crypto";
import test from "node:test";
import {RustWasmBash} from "./index.js";

const privateKey = createPrivateKey({
  key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, 7)]),
  format: "der", type: "pkcs8",
});
const publicKey = createPublicKey(privateKey);
const message = Buffer.from("independent Ed25519 signature\n");

test("native OpenSSL generates fresh interoperable Ed25519 private and public keys", async t => {
  const shell = new RustWasmBash({forceNative: true});
  let calls = 0;
  t.mock.method(globalThis.crypto, "getRandomValues", bytes => {
    assert.equal(bytes.length, 32);
    return bytes.fill(++calls);
  });
  try {
    for (const format of ["PEM", "DER"]) {
      const generated = await shell.exec(`openssl genpkey -algorithm ED25519 -outform ${format} -out /private`);
      assert.equal(generated.exitCode, 0, generated.stderr);
      const exported = Buffer.from(await readFuseFile(shell.fs, "/private"));
      const parsed = createPrivateKey({key: exported, format: format.toLowerCase(), type: "pkcs8"});
      assert.equal(parsed.asymmetricKeyType, "ed25519");
      assert.deepEqual(parsed.export({format: "der", type: "pkcs8"}).subarray(-32), Buffer.alloc(32, calls));
      const pub = await shell.exec(`openssl pkey -inform ${format} -in /private -pubout -outform DER -out /public`);
      assert.equal(pub.exitCode, 0, pub.stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, "/public")), createPublicKey(parsed).export({format: "der", type: "spki"}));
    }
    assert.equal(calls, 2);
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});

test("native OpenSSL converts independently generated Ed25519 PEM and DER keys", async () => {
  const shell = new RustWasmBash({forceNative: true});
  try {
    for (const [key, type, flags] of [[privateKey, "pkcs8", ""], [publicKey, "spki", "-pubin"]]) {
      for (const format of ["PEM", "DER"]) {
        const input = key.export({format: format.toLowerCase(), type});
        await writeFuseFile(shell.fs, "/input", typeof input === "string" ? new TextEncoder().encode(input) : input);
        const result = await shell.exec(`openssl pkey ${flags} -inform ${format} -in /input -outform DER -out /output`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, "/output")), key.export({format: "der", type}));
      }
    }
  } finally { await shell.dispose(); }
});

test("native OpenSSL Ed25519 signatures interoperate with independent signing and verification", async () => {
  const shell = new RustWasmBash({forceNative: true, files: {
    "/private": privateKey.export({format: "pem", type: "pkcs8"}),
    "/public": publicKey.export({format: "pem", type: "spki"}),
    "/message": message,
    "/external-signature": sign(null, message, privateKey),
  }});
  try {
    const signed = await shell.exec("openssl pkeyutl -sign -rawin -inkey /private -in /message -out /signature");
    assert.equal(signed.exitCode, 0, signed.stderr);
    const signature = Buffer.from(await readFuseFile(shell.fs, "/signature"));
    assert.equal(signature.length, 64);
    assert.ok(verify(null, message, publicKey, signature));
    for (const filename of ["/signature", "/external-signature"]) {
      const result = await shell.exec(`openssl pkeyutl -verify -rawin -pubin -inkey /public -in /message -sigfile ${filename}`);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    const privateVerification = await shell.exec("openssl pkeyutl -verify -rawin -inkey /private -in /message -sigfile /external-signature");
    assert.equal(privateVerification.exitCode, 0, privateVerification.stderr);
    const otherKey = createPrivateKey({key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, 8)]), format: "der", type: "pkcs8"});
    await writeFuseFile(shell.fs, "/other", new TextEncoder().encode(createPublicKey(otherKey).export({format: "pem", type: "spki"})));
    const wrongKey = await shell.exec("openssl pkeyutl -verify -rawin -pubin -inkey /other -in /message -sigfile /external-signature");
    assert.equal(wrongKey.exitCode, 1);
    await writeFuseFile(shell.fs, "/message", new TextEncoder().encode("altered message"));
    const altered = await shell.exec("openssl pkeyutl -verify -rawin -pubin -inkey /public -in /message -sigfile /external-signature");
    assert.equal(altered.exitCode, 1);
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});

test("native OpenSSL Ed25519 rejects public-key signing and preserves outputs when entropy fails", async t => {
  const shell = new RustWasmBash({forceNative: true, files: {
    "/public": publicKey.export({format: "pem", type: "spki"}),
    "/message": message,
    "/output": "preserve",
  }});
  t.mock.method(globalThis.crypto, "getRandomValues", () => { throw new Error("entropy unavailable"); });
  try {
    for (const command of [
      "openssl genpkey -algorithm ED25519 -out /output",
      "openssl pkeyutl -sign -rawin -pubin -inkey /public -in /message -out /output",
    ]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 1);
      assert.equal(Buffer.from(await readFuseFile(shell.fs, "/output")).toString(), "preserve");
    }
  } finally { await shell.dispose(); }
});

test("native OpenSSL rejects malformed Ed25519 keys and incompatible signature options", async () => {
  const shell = new RustWasmBash({forceNative: true, files: {
    "/private": privateKey.export({format: "pem", type: "pkcs8"}),
    "/public": publicKey.export({format: "pem", type: "spki"}),
    "/message": message,
    "/output": "preserve",
  }});
  try {
    for (const command of [
      "openssl dgst -sha256 -sign /private -out /output /message",
      "openssl pkeyutl -sign -rawin -digest sha256 -inkey /private -in /message -out /output",
      "openssl pkey -pubin -in /private -out /output",
      "openssl pkey -in /public -out /output",
    ]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 1, command);
      assert.equal(Buffer.from(await readFuseFile(shell.fs, "/output")).toString(), "preserve");
    }
    const encoded = privateKey.export({format: "der", type: "pkcs8"});
    for (const bytes of [encoded.subarray(0, -1), Buffer.concat([encoded, Buffer.from([0])])]) {
      await writeFuseFile(shell.fs, "/malformed", bytes);
      const result = await shell.exec("openssl pkey -inform DER -in /malformed -out /output");
      assert.equal(result.exitCode, 1);
      assert.equal(Buffer.from(await readFuseFile(shell.fs, "/output")).toString(), "preserve");
    }
  } finally { await shell.dispose(); }
});
