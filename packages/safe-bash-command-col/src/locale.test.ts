import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type ByteSource } from "safe-bash-contracts";
import { createColCommand, type ColCommandsOptions } from "./index.js";

async function run(env: Record<string, string>, input: string | ByteSource, args = ["-bx"], options: ColCommandsOptions = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createColCommand(options).execute({
    command: "col", args, cwd: "/", env, fs: createMemoryFuseFileSystem(),
    stdin: typeof input === "string" ? toByteSource(input) : input,
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: new AbortController().signal,
  });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

// Recorded with util-linux col 2.39.3 under C and C.UTF-8.
for (const [locale, input, stdout] of [
  ["C", "aé\tZ\n", "a\\xc3\\xa9       Z\n"],
  ["C", "界\bX\n", "\\xe7\\x95\\x8X\n"],
  ["C.UTF-8", "aé\tZ\n", "aé      Z\n"],
  ["C.UTF-8", "界\bX\n", "X\n"],
  ["C", "a\x7fb\n", "ab\n"],
  ["C.UTF-8", "a\x7fb\n", "ab\n"],
] as const) test(`col locale ${locale}: ${JSON.stringify(input)}`, async () => {
  const expected = { exitCode: 0, stdout, stderr: "" };
  assert.deepEqual(await run({ LC_ALL: locale }, input), expected);
  const chunks: ByteSource = { async *[Symbol.asyncIterator]() {
    const chunk = new Uint8Array(1);
    for (const byte of new TextEncoder().encode(input)) { chunk[0] = byte; yield chunk; }
  } };
  assert.deepEqual(await run({ LC_ALL: locale }, chunks), expected);
});

test("col selects the first nonempty character locale and keeps the UTF-8 default", async () => {
  for (const env of [
    { LC_ALL: "C", LC_CTYPE: "C.UTF-8", LANG: "C.UTF-8" },
    { LC_ALL: "", LC_CTYPE: "POSIX", LANG: "C.UTF-8" },
    { LC_ALL: "", LC_CTYPE: "", LANG: "C" },
  ]) assert.deepEqual(await run(env, "é\n"), { exitCode: 0, stdout: "\\xc3\\xa9\n", stderr: "" });
  for (const env of [{}, { LANG: "en_US.utf8" }, { LC_ALL: "C.UTF-8", LC_CTYPE: "C" }]) {
    assert.deepEqual(await run(env, "é\n"), { exitCode: 0, stdout: "é\n", stderr: "" });
  }
});

test("col C locale escapes undecodable bytes and charges the expanded text to quotas", async () => {
  const input: ByteSource = { async *[Symbol.asyncIterator]() { yield Uint8Array.of(255, 8, 88, 10); } };
  assert.deepEqual(await run({ LC_ALL: "C" }, input), { exitCode: 0, stdout: "\\xfX\n", stderr: "" });
  for (const limits of [{ maxOutputBytes: 4 }, { maxRecordBytes: 3 }, { maxInputBytes: 3 }, { maxSteps: 4 }]) {
    const result = await run({ LC_ALL: "C" }, input, ["-bx"], { limits });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /limit exceeded/u);
  }
});

test("col rejects unavailable encodings before reading stdin", async () => {
  const input: ByteSource = { [Symbol.asyncIterator]() { assert.fail("unsupported locale must not consume stdin"); } };
  for (const locale of ["en_US.ISO-8859-1", "ja_JP.SJIS", "unknown"]) {
    assert.deepEqual(await run({ LC_ALL: locale }, input), {
      exitCode: 1, stdout: "", stderr: `col: unsupported character locale: ${locale}; expected C, POSIX, or UTF-8\n`,
    });
  }
});

test("col retains explicit malformed UTF-8 failure", async () => {
  const input: ByteSource = { async *[Symbol.asyncIterator]() { yield Uint8Array.of(255); } };
  const result = await run({ LC_ALL: "C.UTF-8" }, input);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.notEqual(result.stderr, "");
});
