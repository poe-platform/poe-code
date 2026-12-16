import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts";
import { createOpensslCommand } from "./index.js";

// Recorded with OpenSSL 3.0.13; no native process is needed to replay these cases.
const ciphers: { cipher: string; key: string; iv: string; ciphertext: string }[] = JSON.parse(readFileSync(new URL("enc-ciphers.json", import.meta.url), "utf8"));
const passwords: { args: string[]; ciphertext: string; parameters: string }[] = JSON.parse(readFileSync(new URL("enc-passwords.json", import.meta.url), "utf8"));
const input = Uint8Array.from({ length: 33 }, (_, i) => i);

async function run(args: string[], bytes = new Uint8Array(), maxBufferedBytes = 1e6) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", bytes);
  await writeFuseFile(fs, "/output", new TextEncoder().encode("unchanged"));
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context: CommandContext = { command: "openssl", args, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () { yield bytes; })(),
    stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
    stderr: { async write(chunk) { stderr.push(chunk.slice()); } } };
  const { exitCode } = await createOpensslCommand({ maxBufferedBytes }).execute(context);
  return { exitCode, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString(), output: await readFuseFile(fs, "/output") };
}

for (const fixture of ciphers) {
  test(`enc matches recorded ${fixture.cipher} encryption and decryption`, async () => {
    const args = ["enc", `-${fixture.cipher}`, "-K", fixture.key, ...(fixture.iv ? ["-iv", fixture.iv] : [])];
    const encrypted = await run(args, input);
    assert.equal(encrypted.exitCode, 0, encrypted.stderr);
    assert.equal(encrypted.stderr, "");
    assert.equal(encrypted.stdout.toString("hex"), fixture.ciphertext);
    const decrypted = await run([...args, "-d"], Buffer.from(fixture.ciphertext, "hex"));
    assert.equal(decrypted.exitCode, 0, decrypted.stderr);
    assert.deepEqual(new Uint8Array(decrypted.stdout), input);
  });
}

for (const fixture of passwords) {
  test(`enc derives recorded parameters: ${fixture.args.join(" ")}`, async () => {
    const printed = await run([...fixture.args, "-P", "-out", "/output"]);
    assert.equal(printed.exitCode, 0, printed.stderr);
    assert.equal(printed.stdout.toString(), fixture.parameters);
    assert.equal(new TextDecoder().decode(printed.output), "unchanged");
    const encrypted = await run([...fixture.args, "-p", "-out", "/output"], Buffer.from("hello\n"));
    assert.equal(encrypted.exitCode, 0, encrypted.stderr);
    assert.equal(encrypted.stdout.toString(), fixture.parameters);
    assert.equal(Buffer.from(encrypted.output).toString("hex"), fixture.ciphertext);
    const decrypted = await run([...fixture.args, "-d"], Buffer.from(fixture.ciphertext, "hex"));
    assert.equal(decrypted.exitCode, 0, decrypted.stderr);
    assert.equal(decrypted.stdout.toString(), "hello\n");
  });
}

test("enc lists supported ciphers without requiring input or a password", async () => {
  for (const flag of ["-list", "-ciphers"]) {
    const result = await run(["enc", flag]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.stdout.toString().startsWith("Supported ciphers:\n"));
    for (const { cipher } of ciphers) assert.ok(result.stdout.toString().includes(`-${cipher}`));
  }
});

test("enc honors no-padding and preserves output on incomplete blocks", async () => {
  const args = ["enc", "-aes-192-cbc", "-K", "00".repeat(24), "-iv", "00".repeat(16), "-nopad"];
  const encrypted = await run(args, new Uint8Array(16));
  assert.equal(encrypted.exitCode, 0, encrypted.stderr);
  assert.equal(encrypted.stdout.toString("hex"), "aae06992acbf52a3e8f4a96ec9300bd7");
  const decrypted = await run([...args, "-d"], encrypted.stdout);
  assert.equal(decrypted.exitCode, 0, decrypted.stderr);
  assert.deepEqual(decrypted.stdout, Buffer.alloc(16));
  const failed = await run([...args, "-out", "/output"], new Uint8Array(15));
  assert.equal(failed.exitCode, 1);
  assert.equal(failed.stdout.length, 0);
  assert.equal(new TextDecoder().decode(failed.output), "unchanged");
});

test("enc normalizes explicit salts like OpenSSL 3.0", async () => {
  for (const [salt, normalized, warning] of [
    ["01", "0100000000000000", "hex string is too short, padding with zero bytes to length\n"],
    ["123", "1230000000000000", "hex string is too short, padding with zero bytes to length\n"],
    ["0102030405060708090a0b0c", "0102030405060708", "hex string is too long, ignoring excess\n"],
  ]) {
    const args = ["enc", "-aes-192-cbc", "-k", "password", "-pbkdf2", "-iter", "10", "-P", "-S"];
    const actual = await run([...args, salt!]);
    const expected = await run([...args, normalized!]);
    assert.equal(actual.exitCode, 0, actual.stderr);
    assert.deepEqual(actual.stdout, expected.stdout);
    assert.equal(actual.stderr, warning);
  }
});

test("enc rejects invalid digests, salt sizes and excessive work without replacing output", async () => {
  for (const options of [["-md", "unknown"], ["-saltlen", "17"], ["-iter", "999999999"]]) {
    const result = await run(["enc", "-aes-192-cbc", "-k", "password", "-out", "/output", ...options], input);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout.length, 0);
    assert.equal(new TextDecoder().decode(result.output), "unchanged");
  }
});

test("enc preserves cipher state and counters across transfer boundaries", async () => {
  const { createHash } = await import("node:crypto");
  const fixtures: { cipher: string; length: number; key: string; iv: string; sha256: string }[] = JSON.parse(readFileSync(new URL("enc-streams.json", import.meta.url), "utf8"));
  for (const fixture of fixtures) {
    const bytes = Uint8Array.from({ length: fixture.length }, (_, i) => i);
    const args = ["enc", `-${fixture.cipher}`, "-K", fixture.key, "-iv", fixture.iv];
    const encrypted = await run(args, bytes);
    assert.equal(encrypted.exitCode, 0, encrypted.stderr);
    assert.equal(createHash("sha256").update(encrypted.stdout).digest("hex"), fixture.sha256, fixture.cipher);
    const decrypted = await run([...args, "-d"], encrypted.stdout);
    assert.equal(decrypted.exitCode, 0, decrypted.stderr);
    assert.deepEqual(new Uint8Array(decrypted.stdout), bytes, fixture.cipher);
  }
});

test("enc cipher aliases and direct commands share the canonical implementation", async () => {
  for (const [alias, canonical] of [["aes192", "aes-192-cbc"], ["aria128", "aria-128-cbc"], ["camellia256", "camellia-256-cbc"], ["sm4", "sm4-cbc"], ["des-ede3", "des-ede3-ecb"], ["des3", "des-ede3-cbc"]]) {
    const fixture = ciphers.find(({ cipher }) => cipher === canonical)!;
    const args = ["-K", fixture.key, ...(fixture.iv ? ["-iv", fixture.iv] : [])];
    for (const command of [[alias!], ["enc", `-${alias}`]]) {
      const result = await run([...command, ...args], input);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout.toString("hex"), fixture.ciphertext);
    }
  }
});

test("enc reads PBKDF2 artifacts with explicit sixteen-byte salts", async () => {
  const args = ["enc", "-aes-192-cbc", "-k", "password", "-pbkdf2", "-iter", "10", "-saltlen", "16"];
  const salt = "000102030405060708090a0b0c0d0e0f";
  const explicit = await run([...args, "-S", salt], Buffer.from("hello\n"));
  assert.equal(explicit.exitCode, 0, explicit.stderr);
  const { pbkdf2Sync, createCipheriv } = await import("node:crypto");
  const keyIv = pbkdf2Sync("password", Buffer.from(salt, "hex"), 10, 40, "sha256");
  const cipher = createCipheriv("aes-192-cbc", keyIv.subarray(0, 24), keyIv.subarray(24));
  assert.deepEqual(explicit.stdout, Buffer.concat([cipher.update("hello\n"), cipher.final()]));
  const artifact = Buffer.concat([Buffer.from("Salted__"), Buffer.from(salt, "hex"), explicit.stdout]);
  const decrypted = await run([...args, "-d"], artifact);
  assert.equal(decrypted.exitCode, 0, decrypted.stderr);
  assert.equal(decrypted.stdout.toString(), "hello\n");
  const generated = await run(args, input);
  assert.equal(generated.exitCode, 0, generated.stderr);
  assert.equal(generated.stdout.subarray(0, 8).toString(), "Salted__");
  assert.equal(generated.stdout.length, 8 + 16 + 48);
  assert.deepEqual((await run([...args, "-d"], generated.stdout)).stdout, Buffer.from(input));
});

test("enc rejects malformed blocks and limits output for the added cipher families", async () => {
  for (const cipher of ["aria-128-cbc", "des-ede3-cbc", "sm4-ecb"]) {
    const fixture = ciphers.find(row => row.cipher === cipher)!;
    const args = ["enc", `-${cipher}`, "-K", fixture.key, ...(fixture.iv ? ["-iv", fixture.iv] : []), "-out", "/output"];
    for (const [options, bytes, limit] of [
      [["-d"], new Uint8Array(7), 100],
      [["-d"], new Uint8Array(), 100],
      [["-nopad"], new Uint8Array(7), 100],
      [[], new Uint8Array(16), 16],
    ] as const) {
      const result = await run([...args, ...options], bytes, limit);
      assert.equal(result.exitCode, 1, cipher);
      assert.equal(result.stdout.length, 0);
      assert.equal(new TextDecoder().decode(result.output), "unchanged");
    }
  }
});
