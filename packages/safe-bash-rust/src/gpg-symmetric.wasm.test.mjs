import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import {createCipheriv, createDecipheriv, createHmac, pbkdf2Sync, randomBytes} from "node:crypto";
import test from "node:test";
import {RustWasmBash} from "./index.js";

const plaintext = Buffer.from("cross-runtime symmetric payload\n");
const password = "portable secret";

function envelope(message = plaintext) {
  const salt = randomBytes(16), nonce = randomBytes(12);
  const key = pbkdf2Sync(password, salt, 10000, 32, "sha256");
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  return Buffer.concat([Buffer.from("PGPSYM1\0"), salt, nonce, cipher.update(message), cipher.final(), cipher.getAuthTag()]);
}

test("native GPG symmetric output uses fresh entropy and the existing AES-GCM envelope", async () => {
  const shell = new RustWasmBash({forceNative: true, files: {"/input": plaintext}});
  try {
    const results = [];
    for (const output of ["/first", "/second"]) {
      const result = await shell.exec(`gpg --batch --passphrase '${password}' -c -o ${output} /input`);
      assert.equal(result.exitCode, 0, result.stderr);
      results.push(Buffer.from(await readFuseFile(shell.fs, output)));
    }
    assert.notDeepEqual(results[0].subarray(8, 24), results[1].subarray(8, 24));
    assert.notDeepEqual(results[0].subarray(24, 36), results[1].subarray(24, 36));
    for (const output of results) {
      const key = pbkdf2Sync(password, output.subarray(8, 24), 10000, 32, "sha256");
      const decipher = createDecipheriv("aes-256-gcm", key, output.subarray(24, 36));
      decipher.setAuthTag(output.subarray(-16));
      assert.deepEqual(Buffer.concat([decipher.update(output.subarray(36, -16)), decipher.final()]), plaintext);
    }
  } finally { await shell.dispose(); }
});

test("native GPG decrypts independently generated binary and armored AES-GCM envelopes", async () => {
  const bytes = envelope();
  const shell = new RustWasmBash({forceNative: true, files: {
    "/binary": bytes,
    "/armored": `-----BEGIN PGP MESSAGE-----\n\n${bytes.toString("base64")}\n-----END PGP MESSAGE-----\n`,
  }});
  try {
    for (const input of ["/binary", "/armored"]) {
      const result = await shell.exec(`gpg --batch --passphrase '${password}' -d -o /output ${input}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, "/output")), plaintext);
    }
  } finally { await shell.dispose(); }
});

test("native GPG rejects changed nonces without replacing existing output", async () => {
  const shell = new RustWasmBash({forceNative: true, files: {"/input": plaintext, "/output": "preserve"}});
  try {
    const encrypted = await shell.exec(`gpg --batch --passphrase '${password}' -c -o /encrypted /input`);
    assert.equal(encrypted.exitCode, 0, encrypted.stderr);
    const bytes = await readFuseFile(shell.fs, "/encrypted");
    bytes[24] ^= 1;
    await writeFuseFile(shell.fs, "/encrypted", bytes);
    const result = await shell.exec(`gpg --batch --passphrase '${password}' -d -o /output /encrypted`);
    assert.equal(result.exitCode, 2);
    assert.equal(Buffer.from(await readFuseFile(shell.fs, "/output")).toString(), "preserve");
  } finally { await shell.dispose(); }
});

test("native GPG preserves existing output when host entropy is unavailable", async t => {
  const shell = new RustWasmBash({forceNative: true, files: {"/input": plaintext, "/output": "preserve"}});
  t.mock.method(globalThis.crypto, "getRandomValues", () => { throw new Error("entropy unavailable"); });
  try {
    const result = await shell.exec(`gpg --batch --passphrase '${password}' -c -o /output /input`);
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /entropy/);
    assert.equal(Buffer.from(await readFuseFile(shell.fs, "/output")).toString(), "preserve");
  } finally { await shell.dispose(); }
});


test("native GPG retains read compatibility with its former fixed-header CTR format", async () => {
  const salt = Buffer.from("0123456789abcdef"), iv = Buffer.from("1234567890123456");
  const key = pbkdf2Sync(password, salt, 10000, 32, "sha256");
  const cipher = createCipheriv("aes-256-ctr", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = createHmac("sha256", key).update(ciphertext).digest().subarray(0, 16);
  const bytes = Buffer.concat([Buffer.from("PGPSYM1\0"), salt, iv.subarray(0, 12), ciphertext, tag]);
  const shell = new RustWasmBash({forceNative: true, files: {"/legacy": bytes}});
  try {
    const result = await shell.exec(`gpg --batch --passphrase '${password}' -d -o /output /legacy`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, "/output")), plaintext);
    for (const offset of [8, 24, 36, bytes.length - 1]) {
      const altered = Buffer.from(bytes);
      altered[offset] ^= 1;
      await writeFuseFile(shell.fs, "/legacy", altered);
      const rejected = await shell.exec(`gpg --batch --passphrase '${password}' -d -o /output /legacy`);
      assert.equal(rejected.exitCode, 2);
      assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, "/output")), plaintext);
    }
  } finally { await shell.dispose(); }
});


test("native GPG AES-GCM authenticates empty, partial-block and large binary messages", async () => {
  const shell = new RustWasmBash({forceNative: true});
  try {
    for (const length of [0, 1, 15, 16, 17, 65537]) {
      const message = Buffer.from(Uint8Array.from({length}, (_, index) => index * 197 + 11));
      const bytes = envelope(message);
      await writeFuseFile(shell.fs, "/encrypted", bytes);
      const result = await shell.exec(`gpg --batch --passphrase '${password}' -d -o /output /encrypted`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, "/output")), message);
      for (const offset of [8, 24, bytes.length - 1]) {
        const altered = Buffer.from(bytes);
        altered[offset] ^= 1;
        await writeFuseFile(shell.fs, "/encrypted", altered);
        const rejected = await shell.exec(`gpg --batch --passphrase '${password}' -d -o /output /encrypted`);
        assert.equal(rejected.exitCode, 2);
        assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, "/output")), message);
      }
    }
  } finally { await shell.dispose(); }
});
