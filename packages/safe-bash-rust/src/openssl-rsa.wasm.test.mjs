import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import {createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify} from "node:crypto";
import test from "node:test";
import {RustWasmBash} from "./index.js";

const {privateKey, publicKey} = generateKeyPairSync("rsa", {modulusLength: 1024});
const message = Buffer.from("independent RSA signature\n");

test("native OpenSSL generates fresh interoperable RSA keys through genpkey and genrsa", async () => {
  const shell = new RustWasmBash({forceNative: true});
  const keys = [];
  try {
    for (const command of ["openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:1024 -out /private", "openssl genrsa -out /private 1024"]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      const bytes = Buffer.from(await readFuseFile(shell.fs, "/private"));
      const key = createPrivateKey(bytes);
      assert.equal(key.asymmetricKeyType, "rsa");
      assert.equal(key.asymmetricKeyDetails.modulusLength, 1024);
      keys.push(key.export({format: "der", type: "pkcs8"}));
      const exported = await shell.exec("openssl pkey -in /private -pubout -outform DER -out /public");
      assert.equal(exported.exitCode, 0, exported.stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, "/public")), createPublicKey(key).export({format: "der", type: "spki"}));
    }
    assert.notDeepEqual(keys[0], keys[1]);
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});

test("native OpenSSL imports PKCS1, PKCS8 and SPKI RSA keys in PEM and DER", async () => {
  const shell = new RustWasmBash({forceNative: true});
  try {
    for (const [key, type, flags] of [[privateKey, "pkcs1", ""], [privateKey, "pkcs8", ""], [publicKey, "pkcs1", "-pubin"], [publicKey, "spki", "-pubin"]]) {
      for (const format of ["PEM", "DER"]) {
        const input = key.export({format: format.toLowerCase(), type});
        await writeFuseFile(shell.fs, "/input", typeof input === "string" ? new TextEncoder().encode(input) : input);
        const result = await shell.exec(`openssl pkey ${flags} -inform ${format} -in /input -pubout -outform DER -out /output`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, "/output")), publicKey.export({format: "der", type: "spki"}));
      }
    }
    await writeFuseFile(shell.fs, "/input", new TextEncoder().encode(privateKey.export({format: "pem", type: "pkcs8"})));
    const modulus = await shell.exec("openssl rsa -in /input -modulus -noout");
    assert.equal(modulus.exitCode, 0, modulus.stderr);
    assert.equal(modulus.stdout, `Modulus=${Buffer.from(publicKey.export({format: "jwk"}).n, "base64url").toString("hex").toUpperCase()}\n`);
  } finally { await shell.dispose(); }
});

test("native OpenSSL RSA signatures interoperate with independent signing and verification", async () => {
  const shell = new RustWasmBash({forceNative: true, files: {
    "/private": privateKey.export({format: "pem", type: "pkcs8"}),
    "/public": publicKey.export({format: "pem", type: "spki"}),
    "/message": message,
    "/external-signature": sign("sha256", message, privateKey),
  }});
  try {
    for (const algorithm of ["md5", "sha1", "sha256", "sha384", "sha512"]) {
      await writeFuseFile(shell.fs, "/external-signature", sign(algorithm, message, privateKey));
      const signCommands = [`openssl dgst -${algorithm} -sign /private -out /signature /message`];
      const verifyCommands = [`openssl dgst -${algorithm} -verify /public -signature /external-signature /message`];
      if (algorithm !== "md5") {
        signCommands.push(`openssl pkeyutl -sign -rawin -digest ${algorithm} -inkey /private -in /message -out /signature`);
        verifyCommands.push(`openssl pkeyutl -verify -rawin -digest ${algorithm} -pubin -inkey /public -in /message -sigfile /external-signature`);
      }
      for (const command of signCommands) {
        const result = await shell.exec(command);
        assert.equal(result.exitCode, 0, result.stderr);
        const signature = Buffer.from(await readFuseFile(shell.fs, "/signature"));
        assert.equal(signature.length, 128);
        assert.ok(verify(algorithm, message, publicKey, signature));
      }
      for (const command of verifyCommands) {
        const result = await shell.exec(command);
        assert.equal(result.exitCode, 0, result.stderr);
      }
    }
    await writeFuseFile(shell.fs, "/external-signature", sign("sha256", message, privateKey));
    const other = generateKeyPairSync("rsa", {modulusLength: 1024}).publicKey;
    await writeFuseFile(shell.fs, "/other", new TextEncoder().encode(other.export({format: "pem", type: "spki"})));
    const wrongKey = await shell.exec("openssl dgst -sha256 -verify /other -signature /external-signature /message");
    assert.equal(wrongKey.exitCode, 1);
    await writeFuseFile(shell.fs, "/message", new TextEncoder().encode("altered message"));
    const altered = await shell.exec("openssl dgst -sha256 -verify /public -signature /external-signature /message");
    assert.equal(altered.exitCode, 1);
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});

test("native OpenSSL RSA key generation and signing fail closed when host entropy is unavailable", async t => {
  const shell = new RustWasmBash({forceNative: true, files: {
    "/output": "preserve", "/message": message,
    "/private": privateKey.export({format: "pem", type: "pkcs8"}),
  }});
  t.mock.method(globalThis.crypto, "getRandomValues", () => { throw new Error("entropy unavailable"); });
  try {
    for (const command of [
      "openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:1024 -out /output",
      "openssl dgst -sha256 -sign /private -out /output /message",
    ]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /entropy/);
      assert.equal(Buffer.from(await readFuseFile(shell.fs, "/output")).toString(), "preserve");
    }
  } finally { await shell.dispose(); }
});

test("native OpenSSL rejects malformed, oversized and incompatible RSA keys before output writes", async () => {
  const oversized = createPublicKey({format: "jwk", key: {kty: "RSA", e: "AQAB", n: Buffer.alloc(513, 0x81).toString("base64url")}});
  const encoded = privateKey.export({format: "der", type: "pkcs8"});
  const modulus = Buffer.from(publicKey.export({format: "jwk"}).n, "base64url");
  const corrupted = Buffer.from(encoded);
  const offset = corrupted.indexOf(modulus);
  assert.ok(offset >= 0);
  corrupted[offset + 1] ^= 1;
  const shell = new RustWasmBash({forceNative: true, files: {
    "/output": "preserve", "/message": message,
    "/private": privateKey.export({format: "pem", type: "pkcs8"}),
    "/public": publicKey.export({format: "pem", type: "spki"}),
  }});
  try {
    for (const [bytes, flags] of [[encoded.subarray(0, -1), ""], [corrupted, ""], [oversized.export({format: "der", type: "spki"}), "-pubin"]]) {
      await writeFuseFile(shell.fs, "/invalid", bytes);
      const result = await shell.exec(`openssl pkey ${flags} -inform DER -in /invalid -out /output`);
      assert.equal(result.exitCode, 1);
      assert.equal(Buffer.from(await readFuseFile(shell.fs, "/output")).toString(), "preserve");
    }
    for (const command of [
      "openssl dgst -sha256 -sign /public -out /output /message",
      "openssl pkeyutl -sign -rawin -pubin -inkey /public -in /message -out /output",
      "openssl pkey -pubin -in /private -out /output",
    ]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 1);
      assert.equal(Buffer.from(await readFuseFile(shell.fs, "/output")).toString(), "preserve");
    }
  } finally { await shell.dispose(); }
});
