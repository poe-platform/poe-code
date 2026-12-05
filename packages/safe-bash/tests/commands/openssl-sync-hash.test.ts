import assert from "node:assert/strict";
import { createCipheriv, createHash, createHmac, pbkdf2Sync } from "node:crypto";
import test from "node:test";
import { Volume } from "memfs";
import { evalSyncOpenssl } from "../../src/commands/openssl/index.js";

for (const algorithm of ["sha1", "sha256", "sha384", "sha512"]) {
  test(`synchronous OpenSSL ${algorithm} retains binary and text digests`, () => {
    const bytes = Uint8Array.from({ length: 65539 }, (_, index) => index % 256).subarray(3);
    const expected = createHash(algorithm).update(bytes).digest();
    assert.equal(evalSyncOpenssl(bytes, [algorithm, "-r"]), `${expected.toString("hex")} *stdin\n`);
    const fs = Volume.fromJSON({ "/input": Buffer.from(bytes) });
    let reads = 0;
    assert.equal(evalSyncOpenssl(undefined, ["dgst", `-${algorithm}`, "-binary", "-out", "/hash", "/input"],
      filename => { reads++; return fs.readFileSync(filename) as Buffer; },
      (filename, data) => { fs.writeFileSync(filename, data); return true; }), "");
    assert.equal(reads, 1);
    assert.deepEqual(fs.readFileSync("/hash"), expected);
  });

  test(`synchronous OpenSSL ${algorithm} HMAC handles empty and long Unicode keys`, () => {
    const bytes = new TextEncoder().encode("café 😀");
    for (const key of ["", "k".repeat(65), "é".repeat(131073)]) {
      const expected = createHmac(algorithm, key).update(bytes).digest("hex");
      assert.equal(evalSyncOpenssl(bytes, [algorithm, "-hmac", key, "-r"]), `${expected} *stdin\n`);
    }
  });
}

test("synchronous OpenSSL retains PBKDF2 encryption compatibility", () => {
  const salt = Buffer.from("0102030405060708", "hex");
  const key = pbkdf2Sync("café", salt, 25, 48, "sha256");
  const cipher = createCipheriv("aes-256-cbc", key.subarray(0, 32), key.subarray(32));
  const encrypted = Buffer.concat([Buffer.from("Salted__"), salt, cipher.update("retained ciphertext 😀"), cipher.final()]);
  assert.equal(evalSyncOpenssl(encrypted, ["enc", "-aes-256-cbc", "-pbkdf2", "-d", "-iter", "25", "-pass", "pass:café"]), "retained ciphertext 😀");
});

test("synchronous OpenSSL retains SHA512 crypt output", () => {
  assert.equal(evalSyncOpenssl(undefined, ["passwd", "-6", "-salt", "rounds=1000$salt", "password"]),
    "$6$rounds=1000$salt$O0nhCLTaysO7YRx7RhswA9LUudDbe8n/29Fg0mCv48MlTSygeX82/gn5a5m7.zIERei.MTm0LX6AbQbQLYGS5.\n");
});
