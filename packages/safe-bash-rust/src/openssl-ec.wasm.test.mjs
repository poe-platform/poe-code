import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import {createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify} from "node:crypto";
import test from "node:test";
import {RustWasmBash} from "./index.js";

const message = Buffer.from("independent ECDSA signature\n");

for (const curve of ["prime256v1", "secp384r1", "secp521r1"]) {
  const {privateKey, publicKey} = generateKeyPairSync("ec", {namedCurve: curve});

  test(`native OpenSSL generates fresh interoperable ${curve} keys`, async () => {
    const shell = new RustWasmBash({forceNative: true});
    const keys = [];
    try {
      for (const command of [
        `openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:${curve} -out /private`,
        `openssl ecparam -name ${curve} -genkey -out /private`,
        `openssl req -new -newkey ec:${curve} -subj /CN=example.test -keyout /private -out /request`,
      ]) {
        const result = await shell.exec(command);
        assert.equal(result.exitCode, 0, result.stderr);
        const key = createPrivateKey(Buffer.from(await readFuseFile(shell.fs, "/private")));
        assert.equal(key.asymmetricKeyType, "ec");
        assert.equal(key.asymmetricKeyDetails.namedCurve, curve);
        keys.push(key.export({format: "der", type: "pkcs8"}));
        const pub = await shell.exec("openssl pkey -in /private -pubout -outform DER -out /public");
        assert.equal(pub.exitCode, 0, pub.stderr);
        assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, "/public")), createPublicKey(key).export({format: "der", type: "spki"}));
      }
      assert.notDeepEqual(keys[0], keys[1]);
      assert.equal(shell._companion, null);
    } finally { await shell.dispose(); }
  });

  test(`native OpenSSL imports ${curve} SEC1, PKCS8 and SPKI keys`, async () => {
    const shell = new RustWasmBash({forceNative: true});
    try {
      for (const [key, type, flags] of [[privateKey, "sec1", ""], [privateKey, "pkcs8", ""], [publicKey, "spki", "-pubin"]]) {
        for (const format of ["PEM", "DER"]) {
          const input = key.export({format: format.toLowerCase(), type});
          await writeFuseFile(shell.fs, "/input", typeof input === "string" ? new TextEncoder().encode(input) : input);
          const result = await shell.exec(`openssl ec ${flags} -inform ${format} -in /input -pubout -outform DER -out /output`);
          assert.equal(result.exitCode, 0, result.stderr);
          assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, "/output")), publicKey.export({format: "der", type: "spki"}));
          if (type !== "spki") {
            const converted = await shell.exec(`openssl pkey -inform ${format} -in /input -outform DER -out /output`);
            assert.equal(converted.exitCode, 0, converted.stderr);
            assert.deepEqual(createPrivateKey({key: Buffer.from(await readFuseFile(shell.fs, "/output")), format: "der", type: "pkcs8"}).export({format: "jwk"}), privateKey.export({format: "jwk"}));
          }
        }
      }
    } finally { await shell.dispose(); }
  });

  test(`native OpenSSL ${curve} signatures interoperate for all supported SHA digests`, async () => {
    const shell = new RustWasmBash({forceNative: true, files: {
      "/private": privateKey.export({format: "pem", type: "pkcs8"}),
      "/public": publicKey.export({format: "pem", type: "spki"}),
      "/message": message,
    }});
    try {
      for (const algorithm of ["sha1", "sha256", "sha384", "sha512"]) {
        await writeFuseFile(shell.fs, "/external-signature", sign(algorithm, message, privateKey));
        for (const command of [
          `openssl dgst -${algorithm} -sign /private -out /signature /message`,
          `openssl pkeyutl -sign -rawin -digest ${algorithm} -inkey /private -in /message -out /signature`,
        ]) {
          const result = await shell.exec(command);
          assert.equal(result.exitCode, 0, result.stderr);
          assert.ok(verify(algorithm, message, publicKey, await readFuseFile(shell.fs, "/signature")));
        }
        for (const command of [
          `openssl dgst -${algorithm} -verify /public -signature /external-signature /message`,
          `openssl pkeyutl -verify -rawin -digest ${algorithm} -pubin -inkey /public -in /message -sigfile /external-signature`,
        ]) {
          const result = await shell.exec(command);
          assert.equal(result.exitCode, 0, result.stderr);
        }
      }
      await writeFuseFile(shell.fs, "/external-signature", sign("sha256", message, privateKey));
      const privateVerify = await shell.exec("openssl dgst -sha256 -prverify /private -signature /external-signature /message");
      assert.equal(privateVerify.exitCode, 0, privateVerify.stderr);
      const other = generateKeyPairSync("ec", {namedCurve: curve});
      await writeFuseFile(shell.fs, "/wrong-public", new TextEncoder().encode(other.publicKey.export({format: "pem", type: "spki"})));
      const wrong = await shell.exec("openssl dgst -sha256 -verify /wrong-public -signature /external-signature /message");
      assert.equal(wrong.exitCode, 1);
      await writeFuseFile(shell.fs, "/message", new TextEncoder().encode("altered message"));
      const altered = await shell.exec("openssl dgst -sha256 -verify /public -signature /external-signature /message");
      assert.equal(altered.exitCode, 1);
      assert.equal(shell._companion, null);
    } finally { await shell.dispose(); }
  });

  test(`native OpenSSL ${curve} generation and signing preserve outputs without entropy`, async t => {
    const shell = new RustWasmBash({forceNative: true, files: {
      "/private": privateKey.export({format: "pem", type: "pkcs8"}), "/message": message, "/output": "preserve",
      "/public": publicKey.export({format: "pem", type: "spki"}),
      "/signature": sign("sha256", message, privateKey),
    }});
    t.mock.method(globalThis.crypto, "getRandomValues", () => { throw new Error("entropy unavailable"); });
    try {
      for (const command of [
        `openssl ecparam -name ${curve} -genkey -out /output`,
        "openssl dgst -sha256 -sign /private -out /output /message",
      ]) {
        const result = await shell.exec(command);
        assert.equal(result.exitCode, 1);
        assert.match(result.stderr, /entropy/);
        assert.equal(Buffer.from(await readFuseFile(shell.fs, "/output")).toString(), "preserve");
      }
      const verified = await shell.exec("openssl dgst -sha256 -verify /public -signature /signature /message");
      assert.equal(verified.exitCode, 0, verified.stderr);
    } finally { await shell.dispose(); }
  });

  test(`native OpenSSL ${curve} rejects public-key signing and incompatible key flags`, async () => {
    const shell = new RustWasmBash({forceNative: true, files: {
      "/private": privateKey.export({format: "pem", type: "pkcs8"}),
      "/public": publicKey.export({format: "pem", type: "spki"}),
      "/message": message, "/output": "preserve",
    }});
    try {
      for (const command of [
        "openssl dgst -sha256 -sign /public -out /output /message",
        "openssl pkeyutl -sign -rawin -pubin -inkey /public -in /message -out /output",
        "openssl pkey -in /public -out /output",
        "openssl pkey -pubin -in /private -out /output",
      ]) {
        const result = await shell.exec(command);
        assert.equal(result.exitCode, 1, command);
        assert.equal(Buffer.from(await readFuseFile(shell.fs, "/output")).toString(), "preserve");
      }
    } finally { await shell.dispose(); }
  });
}

function der(tag, content) {
  return Buffer.concat([Buffer.from(content.length < 128 ? [tag, content.length] : [tag, 0x81, content.length]), content]);
}

test("native OpenSSL rejects conflicting EC parameters, malformed points and legacy placeholder keys", async () => {
  const {privateKey} = generateKeyPairSync("ec", {namedCurve: "prime256v1"});
  const sec1 = privateKey.export({format: "der", type: "sec1"});
  const p256Oid = Buffer.from("06082a8648ce3d030107", "hex");
  const p384Oid = Buffer.from("06052b81040022", "hex");
  const ecAlgorithmOid = Buffer.from("06072a8648ce3d0201", "hex");
  const oidOffset = sec1.indexOf(p256Oid);
  const conflictingSec1 = der(0x30, Buffer.concat([
    sec1.subarray(2, oidOffset - 2), der(0xa0, p384Oid), sec1.subarray(oidOffset + p256Oid.length),
  ]));
  const conflictingPkcs8 = der(0x30, Buffer.concat([
    Buffer.from([2, 1, 0]), der(0x30, Buffer.concat([ecAlgorithmOid, p256Oid])), der(4, conflictingSec1),
  ]));
  const unknownCurve = Buffer.from(sec1);
  unknownCurve[unknownCurve.indexOf(p256Oid) + p256Oid.length - 1] = 8;
  const invalidPoint = Buffer.from(sec1);
  invalidPoint[invalidPoint.length - 1] ^= 1;
  const shell = new RustWasmBash({forceNative: true, files: {"/output": "preserve"}});
  try {
    for (const bytes of [conflictingPkcs8, unknownCurve, invalidPoint, sec1.subarray(0, -1), Buffer.alloc(1025), Buffer.from("SBKEY:EC:PRIVATE:prime256v1:00")]) {
      await writeFuseFile(shell.fs, "/input", bytes);
      const result = await shell.exec("openssl ec -inform DER -in /input -out /output");
      assert.equal(result.exitCode, 1);
      assert.equal(Buffer.from(await readFuseFile(shell.fs, "/output")).toString(), "preserve");
    }
  } finally { await shell.dispose(); }
});
