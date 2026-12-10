import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, createHash, createHmac, pbkdf2Sync } from "node:crypto";
import test, { mock } from "node:test";
import { RustAes } from "safe-bash-checksum-engine/aes";
import { RustHash } from "safe-bash-checksum-engine";
import { Volume } from "memfs";
import { createOpensslCommands, evalSyncOpenssl } from "../../src/commands/openssl/index.js";
import { evalSyncSshKeygen } from "../../src/commands/ssh/index.js";
import { createStandardCommands } from "../../src/commands/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("synchronous OpenSSL Base64 preserves padding and 64-column wrapping", () => {
  for (const length of [0, 1, 2, 3, 47, 48, 49, 65535, 65536]) {
    const input = Uint8Array.from({length}, (_, i) => i * 197 + 11);
    const expected = Buffer.from(input).toString("base64");
    assert.equal(evalSyncOpenssl(input, ["base64", "-A"]), expected);
    assert.equal(evalSyncOpenssl(input, ["base64"]), (expected.match(/.{1,64}/g) ?? []).join("\n") + "\n");
  }
});

test("synchronous SSH fingerprints preserve unpadded Base64 hashes", () => {
  const blob = Buffer.concat([
    Buffer.from("0000000b7373682d6564323535313900000020", "hex"),
    Buffer.from(Array.from({length: 32}, (_, i) => i))
  ]);
  const publicKey = Buffer.from(`ssh-ed25519 ${blob.toString("base64")} fixture\n`);
  const fingerprint = createHash("sha256").update(blob).digest("base64").replace(/=+$/, "");
  assert.equal(evalSyncSshKeygen(undefined, ["-l", "-f", "/key"], () => publicKey),
    `256 SHA256:${fingerprint} fixture (ED25519)\n`);
});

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

test("synchronous OpenSSL shares Rust AES and clears derived keys on every exit", () => {
  const derive = mock.method(RustHash, "pbkdf2"), destroy = mock.method(RustAes.prototype, "destroy");
  try {
    const args = ["enc", "-aes-256-cbc", "-pbkdf2", "-iter", "2", "-k", "café"];
    for (const length of [0, 1, 15, 16, 17, 65536]) {
      const input = Uint8Array.from({ length }, (_, i) => i * 197 + 11);
      let wire: Uint8Array | undefined;
      assert.equal(evalSyncOpenssl(input, [...args, "-out", "/cipher"], undefined,
        (_, bytes) => { wire = bytes; return true; }), "");
      assert.ok(wire);
      assert.equal(new TextDecoder().decode(wire.subarray(0, 8)), "Salted__");
      const key = pbkdf2Sync("café", wire.subarray(8, 16), 2, 48, "sha256");
      const cipher = createDecipheriv("aes-256-cbc", key.subarray(0, 32), key.subarray(32));
      assert.deepEqual(new Uint8Array(Buffer.concat([cipher.update(wire.subarray(16)), cipher.final()])), input);
      if (wire.length <= 65536) {
        let plain: Uint8Array | undefined;
        assert.equal(evalSyncOpenssl(wire, [...args, "-d", "-out", "/plain"], undefined,
          (_, bytes) => { plain = bytes; return true; }), "");
        assert.deepEqual(plain, input);
      }
    }
    const salt = Buffer.from("0102030405060708", "hex"), key = pbkdf2Sync("café", salt, 2, 48, "sha256");
    for (const input of [Buffer.from("text"), Buffer.from([0, 255]), Buffer.alloc(16)]) {
      const cipher = createCipheriv("aes-256-cbc", key.subarray(0, 32), key.subarray(32));
      const wire = Buffer.concat([Buffer.from("Salted__"), salt, cipher.update(input), cipher.final()]);
      assert.equal(evalSyncOpenssl(wire, [...args, "-d"]), input.equals(Buffer.from("text")) ? "text" : undefined);
      if (input.length === 16) {
        wire[31] = wire[31]! ^ 16;
        assert.equal(evalSyncOpenssl(wire, [...args, "-d", "-out", "/plain"], undefined,
          () => { assert.fail("invalid padding must not be published"); }), undefined);
      }
    }
    assert.equal(evalSyncOpenssl(new Uint8Array(), [...args, "-out", "/cipher"], undefined,
      () => { throw new Error("write failed"); }), undefined);
    assert.equal(destroy.mock.callCount(), derive.mock.callCount());
    assert.ok(destroy.mock.callCount() > 0);
    for (const call of derive.mock.calls) {
      assert.ok(call.result!.every(byte => byte === 0));
      assert.ok(call.arguments[1].every(byte => byte === 0));
    }
    for (const call of destroy.mock.calls) {
      const aes = call.this;
      assert.ok(aes instanceof RustAes);
      assert.throws(() => aes.encryptCbc(new Uint8Array(), new Uint8Array(16)), /destroyed/);
    }
  } finally { derive.mock.restore(); destroy.mock.restore(); }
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
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), commands: registry });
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
