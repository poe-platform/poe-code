import assert from "node:assert/strict";
import { createCipheriv, createHash, createHmac, pbkdf2Sync } from "node:crypto";
import test from "node:test";
import { Volume } from "memfs";
import { createOpensslCommands, evalSyncOpenssl } from "../../src/commands/openssl/index.js";
import { createStandardCommands } from "../../src/commands/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { MemoryFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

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

for (const args of [
  ["enc", "-base64"],
  ["enc", "-aes-256-cbc", "-base64", "-pbkdf2"],
  ["enc", "-aes-256-cbc", "-base64", "-k", "password"],
  ["enc", "-aes-256-cbc", "-base64", "-pbkdf2", "-pass", "env:SECRET"],
  ["enc", "-aes-256-cbc", "-base64", "-pbkdf2", "-k", "é".repeat(513)],
  ["passwd", "-salt", "salt", "password"],
  ["passwd", "-6", "password"],
  ["passwd", "-6", "-salt", "salt", "é".repeat(513)],
  ["passwd", "-6", "-salt", "salt", "password\r"],
]) {
  test(`synchronous OpenSSL defers unsupported password semantics (${args.slice(0, 4).join(" ")}, ${args.at(-1)!.length} bytes)`, () => {
    let reads = 0, writes = 0;
    assert.equal(evalSyncOpenssl(new TextEncoder().encode("hello"), args,
      () => { reads++; return new Uint8Array(); },
      () => { writes++; return true; }), undefined);
    assert.equal(reads, 0);
    assert.equal(writes, 0);
  });
}

test("OpenSSL fallback preserves encoding and default password format in loop substitutions", async () => {
  const registry = new CommandRegistry();
  for (const command of [...createStandardCommands(), ...createOpensslCommands()]) registry.register(command);
  const shell = new Shell({ fs: new MemoryFileSystem(), commands: registry });
  try {
    const encoded = await shell.exec('for i in 1 2 3; do out=$(printf "hi\\n" | openssl enc -base64); done; printf "%s" "$out"');
    assert.equal(encoded.exitCode, 0);
    assert.equal(encoded.stdout, "aGkK");
    const hashed = await shell.exec('for i in 1 2 3; do out=$(openssl passwd -salt salt password); done; printf "%s" "$out"');
    assert.equal(hashed.exitCode, 0);
    assert.equal(hashed.stdout, "$1$salt$qJH7.N4xYta3aEG/dfqo/0");
  } finally { await shell.dispose(); }
});

test("synchronous OpenSSL treats -k literally and gives -pass precedence", () => {
  const salt = Buffer.from("0102030405060708", "hex");
  const key = pbkdf2Sync("pass:literal", salt, 25, 48, "sha256");
  const cipher = createCipheriv("aes-256-cbc", key.subarray(0, 32), key.subarray(32));
  const encrypted = Buffer.concat([Buffer.from("Salted__"), salt, cipher.update("message"), cipher.final()]);
  for (const flags of [["-k", "pass:literal"], ["-pass", "pass:pass:literal", "-k", "ignored"]]) {
    assert.equal(evalSyncOpenssl(encrypted, ["enc", "-aes-256-cbc", "-d", "-e", "-iter", "25", ...flags]), "message");
  }
});
