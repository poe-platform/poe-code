import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type ByteSource } from "safe-bash-contracts";
import { createColCommand, type ColCommandsOptions } from "./index.js";
import cases from "./lines-cases.json" with { type: "json" };
import whitespaceCases from "./line-whitespace-cases.json" with { type: "json" };

async function run(args: string[], input: string | ByteSource, options: ColCommandsOptions = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createColCommand(options).execute({
    command: "col", args, cwd: "/", env: { LC_ALL: "C.UTF-8" }, fs: createMemoryFuseFileSystem(),
    stdin: typeof input === "string" ? toByteSource(input) : input,
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: new AbortController().signal,
  });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

// Byte-for-byte output captured from util-linux col 2.39.3 and BSD col, UTF-8 locales.
for (const c of cases) test(`col line buffer: ${c.name}`, async () => {
  const expected = {exitCode: 0, stdout: c.stdout, stderr: c.stderr};
  assert.deepEqual(await run(c.args, c.input), expected);
  const input: ByteSource = {async *[Symbol.asyncIterator]() {
    for (const byte of new TextEncoder().encode(c.input)) yield Uint8Array.of(byte);
  }};
  assert.deepEqual(await run(c.args, input), expected);
});

test("col validates every line count", async () => {
  for (const args of [["-l"], ["--lines"], ["--lines="], ["-l-1"], ["-l1.5"], ["-lno"], ["-l4294967296"], ["-l", "1 "], ["-lbad", "-l1"]]) {
    assert.equal((await run(args, "ab\bc\n")).exitCode, 1, args.join(" "));
  }
});

// Native BSD col rejects non-ASCII whitespace in its integer argument.
for (const item of whitespaceCases) test(`col line-count whitespace: ${item.name}`, async () => {
  for (const args of [["-l", item.value], [`-l${item.value}`], [`--lines=${item.value}`]]) {
    const input: ByteSource = item.exitCode === 0 ? toByteSource("x\n") : {
      [Symbol.asyncIterator]() { assert.fail("invalid arguments must not consume input"); },
    };
    const result = await run(args, input);
    assert.deepEqual([result.exitCode, result.stdout], [item.exitCode, item.stdout]);
    if (item.exitCode === 0) assert.equal(result.stderr, "");
    else assert.ok(result.stderr.startsWith("col: bad -l argument"));
  }
});

test("col releases flushed and overwritten bytes but keeps independent total limits", async () => {
  const input = "abcdef\n".repeat(100);
  assert.deepEqual(await run(["-l1"], input, {limits: {maxRecordBytes: 110}}), {exitCode: 0, stdout: input, stderr: ""});
  assert.equal((await run(["-l1000"], input, {limits: {maxRecordBytes: 110}})).exitCode, 1);
  assert.deepEqual(await run(["-bl1"], "a\r".repeat(200) + "Z", {limits: {maxRecordBytes: 2}}), {exitCode: 0, stdout: "Z\n", stderr: ""});
  for (const limits of [{maxInputBytes: 600}, {maxOutputBytes: 600}, {maxSteps: 600}]) {
    const chunks: ByteSource = {async *[Symbol.asyncIterator]() {
      for (let line = 0; line < 100; line++) yield new TextEncoder().encode("abcdef\n");
    }};
    const result = await run(["-l1"], chunks, {limits: {...limits, maxRecordBytes: 110}});
    assert.equal(result.exitCode, 1);
    assert.ok(result.stdout.length > 0, "the total limit is enforced after forward flushing");
    assert.match(result.stderr, /limit exceeded/u);
  }
});

test("col emits forward output before requesting more input", async () => {
  let written = false;
  const result = await createColCommand().execute({
    command: "col", args: ["-l1"], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: {async *[Symbol.asyncIterator]() {
      yield new TextEncoder().encode("a\n".repeat(40));
      assert.equal(written, true);
      yield new TextEncoder().encode("é\bZ\n");
    }},
    stdout: {async write() {written = true;}}, stderr: {async write() {}}, signal: new AbortController().signal,
  });
  assert.equal(result.exitCode, 0);
});
