import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type ByteSource } from "safe-bash-contracts";
import { createColrmCommand, type ColrmCommandsOptions } from "./index.js";

async function run(args: string[], input: string | Uint8Array | ByteSource, options: ColrmCommandsOptions = {}, signal = new AbortController().signal) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createColrmCommand(options).execute({
    command: "colrm", args, cwd: "/", env: { LC_ALL: "C.UTF-8" }, fs: createMemoryFuseFileSystem(),
    stdin: typeof input === "string" || input instanceof Uint8Array ? toByteSource(input) : input,
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal,
  });
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

test("colrm inherits the shared argument quota by default", async () => {
  assert.deepEqual(await run(["0".repeat(65536) + "2", "4"], "aé界z\n"),
    { exitCode: 0, stdout: Buffer.from("az\n"), stderr: "" });
});

for (const [name, boundary] of [
  ["maxInputBytes", 7], ["maxOutputBytes", 4],
  ["maxChunkBytes", 7], ["maxArgumentBytes", 2],
] as const) test(`colrm accepts the ${name} boundary and rejects one byte beyond`, async () => {
  assert.deepEqual(await run(["2", "4"], "abcdef\n", { limits: { [name]: boundary } }),
    { exitCode: 0, stdout: Buffer.from("aef\n"), stderr: "" });
  const rejected = await run(["2", "4"], "abcdef\n", { limits: { [name]: boundary - 1 } });
  assert.equal(rejected.exitCode, 1);
  assert.match(rejected.stderr, /limit exceeded/u);
});

test("colrm cancels an unlimited stream and closes its input", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel colrm");
  let closed = false;
  const input: ByteSource = { async *[Symbol.asyncIterator]() {
    try {
      yield Buffer.from("aé界z\n");
      controller.abort(reason);
      yield Buffer.from("unread\n");
      assert.fail("read after cancellation");
    } finally { closed = true; }
  } };
  await assert.rejects(run(["2", "4"], input, {}, controller.signal), error => error === reason);
  assert.ok(closed);
});

for (const [args, input, expected] of [
  [["2", "4"], "abcdef\n", "aef\n"],
  [["2"], "abcdef\nabc", "a\na"],
  [[], "ab\bc\t\n", "ab\bc\t\n"],
  [["0"], "abc\n", "abc\n"],
  [["2", "0"], "abc\n", "a\n"],
  [["20", "30"], "abc\n", "abc\n"],
  [["2", "4"], "a\tZ\n", "a    Z\n"],
  [["2", "4"], "abc\bXdef\n", "aef\n"],
  [["2", "4"], "aé界z\n", "az\n"],
  [["2", "4"], "界a\n", " \n"],
  [["1", "1"], "界a\n", " a\n"],
  [["2", "4"], "\n\n", "\n\n"],
] as const) test(`colrm ${args.join(" ")} ${JSON.stringify(input)}`, async () => {
  assert.deepEqual(await run([...args], input), { exitCode: 0, stdout: Buffer.from(expected), stderr: "" });
});

// util-linux 2.41 colrm.c emits right padding only before another
// non-newline character. Left padding is still retained at line end.
for (const [args, input, expected] of [
  [["2", "4"], "a\t\n", "a\n"],
  [["2", "4"], "a\t", "a"],
  [["1", "1"], "界\n", "\n"],
  [["1", "1"], "界", ""],
  [["2", "4"], "a\t\nabcde\n", "a\nae\n"],
  [["1", "1"], "界ab\n", " ab\n"],
  [["2", "4"], "a\tXY\n", "a    XY\n"],
  [["2", "4"], "界\n", " \n"],
] as const) test(`colrm defers right padding: ${args.join(" ")} ${JSON.stringify(input)}`, async () => {
  assert.deepEqual(await run([...args], input),
    { exitCode: 0, stdout: Buffer.from(expected), stderr: "" });
});

test("colrm retains pending padding across input chunks", async () => {
  const input: ByteSource = { async *[Symbol.asyncIterator]() {
    for (const text of ["a\t", "", "XY\na\t", "\na\t"]) yield Buffer.from(text);
  } };
  assert.deepEqual(await run(["2", "4"], input),
    { exitCode: 0, stdout: Buffer.from("a    XY\na\na"), stderr: "" });
});

test("colrm charges only emitted padding against its output limit", async () => {
  assert.deepEqual(await run(["2", "4"], "a\t\n", { limits: { maxOutputBytes: 2 } }),
    { exitCode: 0, stdout: Buffer.from("a\n"), stderr: "" });
  const result = await run(["2", "4"], "a\tX", { limits: { maxOutputBytes: 2 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /limit exceeded/u);
});

test("colrm without operands preserves arbitrary bytes", async () => {
  const bytes = Uint8Array.of(255, 0, 128, 10);
  assert.deepEqual((await run([], bytes)).stdout, Buffer.from(bytes));
});

test("colrm handles UTF-8 split across reused chunks", async () => {
  const bytes = Buffer.from("aé界z\n");
  const chunk = new Uint8Array(1);
  const input: ByteSource = { async *[Symbol.asyncIterator]() {
    try { for (const byte of bytes) { chunk[0] = byte; yield chunk; } }
    finally { chunk.fill(0); }
  } };
  assert.equal((await run(["2", "4"], input)).stdout.toString(), "az\n");
});

// util-linux 2.41 colrm.c reads with fgetwc_or_err: valid preceding
// characters are emitted before malformed UTF-8 terminates the command.
for (const invalid of [[0xff], [0xc3, 0x28], [0xed, 0xa0, 0x80], [0xf4, 0x90, 0x80, 0x80], [0xe7, 0x95]]) {
  test(`colrm retains valid text before invalid UTF-8 ${invalid.join(" ")}`, async () => {
    const bytes = Buffer.concat([Buffer.from("ab\né界z"), Buffer.from(invalid)]);
    for (const size of [bytes.length, 1, 2, 4]) {
      let closed = false;
      const input: ByteSource = { async *[Symbol.asyncIterator]() {
        try {
          for (let offset = 0; offset < bytes.length; offset += size) yield bytes.subarray(offset, offset + size);
        } finally { closed = true; }
      } };
      const result = await run(["2"], input);
      assert.equal(result.stdout.toString(), "a\né", `chunk size ${size}`);
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.startsWith("colrm: "));
      assert.ok(closed);
    }
  });
}

test("colrm stops at the malformed byte without reading another chunk", async () => {
  let closed = false, readAfterError = false;
  const input: ByteSource = { async *[Symbol.asyncIterator]() {
    try {
      yield Uint8Array.of(0x61, 0x62, 0xff, 0x0a);
      readAfterError = true;
      yield Buffer.from("unread\n");
    } finally { closed = true; }
  } };
  const result = await run(["2"], input);
  assert.equal(result.stdout.toString(), "a");
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.startsWith("colrm: "));
  assert.ok(closed);
  assert.equal(readAfterError, false);
});

test("colrm preserves valid replacement characters, BOMs and split Unicode", async () => {
  const bytes = Buffer.from("\ufeffa\ufffdé界\u{1f600}z\n");
  for (const size of [bytes.length, 1, 3]) {
    const input: ByteSource = { async *[Symbol.asyncIterator]() {
      for (let offset = 0; offset < bytes.length; offset += size) yield bytes.subarray(offset, offset + size);
    } };
    assert.deepEqual(await run(["99"], input), { exitCode: 0, stdout: bytes, stderr: "" });
  }
});

for (const limits of [{ maxInputBytes: 2 }, { maxOutputBytes: 2 }, { maxSteps: 2 }]) {
  test(`colrm enforces ${JSON.stringify(limits)}`, async () => {
    const result = await run(["8"], "abc\n", { limits });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /limit exceeded/u);
  });
}

test("colrm rejects malformed operands", async () => {
  for (const args of [["-1"], ["x"], ["1.5"]]) assert.equal((await run(args, "")).exitCode, 1);
  assert.equal((await run(["--help"], "")).exitCode, 0);
});

// util-linux 2.41 colrm.c reads only two operands, using strtoul_or_err
// (64-bit unsigned long on Linux). Expected results are recorded here.
for (const [args, expected] of [
  [["2", "4", "3"], "aef\n"],
  [["2", "4", "ignored", "18446744073709551616"], "aef\n"],
  [["+2", "+4"], "aef\n"],
  [["9007199254740991"], "abcdef\n"],
  [["9007199254740992"], "abcdef\n"],
  [["9007199254740993"], "abcdef\n"],
  [["18446744073709551615"], "abcdef\n"],
  [["2", "9007199254740992"], "a\n"],
  [["2", "+18446744073709551615"], "a\n"],
  [["0", "18446744073709551615"], "abcdef\n"],
] as const) test(`colrm accepts operands ${args.join(" ")}`, async () => {
  assert.deepEqual(await run([...args], "abcdef\n"),
    { exitCode: 0, stdout: Buffer.from(expected), stderr: "" });
});

for (const operand of ["18446744073709551616", "999999999999999999999", "", "+", "0x10", "2e1", "2 "]) {
  test(`colrm rejects invalid column operand ${JSON.stringify(operand)} before reading input`, async () => {
    let reads = 0;
    const input: ByteSource = { async *[Symbol.asyncIterator]() { reads++; yield Buffer.from("unread\n"); } };
    for (const args of [[operand], ["2", operand]]) {
      const result = await run(args, input);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout.length, 0);
      assert.ok(result.stderr.startsWith("colrm: "));
    }
    assert.equal(reads, 0);
  });
}

// Recorded util-linux numeric parsing: ASCII whitespace is allowed only
// before the optional sign, in either of the two column operands.
for (const whitespace of [" ", "\t", "\n", "\v", "\f", "\r", " \t\n\v\f\r"]) {
  test(`colrm accepts leading ASCII whitespace ${JSON.stringify(whitespace)}`, async () => {
    for (const [args, expected] of [
      [[`${whitespace}2`], "a\n"],
      [[`${whitespace}+2`, `${whitespace}3`], "adef\n"],
      [["2", `${whitespace}+3`], "adef\n"],
      [[`${whitespace}0`], "abcdef\n"],
      [[`${whitespace}+18446744073709551615`], "abcdef\n"],
    ] as const) {
      assert.deepEqual(await run([...args], "abcdef\n"),
        { exitCode: 0, stdout: Buffer.from(expected), stderr: "" });
    }
  });

  test(`colrm rejects misplaced whitespace ${JSON.stringify(whitespace)} before reading input`, async () => {
    const input: ByteSource = { async *[Symbol.asyncIterator]() {
      assert.fail("read before validating operands");
      yield Buffer.from("unread\n");
    } };
    for (const operand of [whitespace, `${whitespace}+`, `2${whitespace}`, `+${whitespace}2`,
      `${whitespace}-2`, `${whitespace}18446744073709551616`]) {
      for (const args of [[operand], ["2", operand]]) {
        const result = await run(args, input);
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout.length, 0);
        assert.ok(result.stderr.startsWith("colrm: invalid number "), result.stderr);
      }
    }
  });
}

for (const operand of ["\u00a02", "\u20032", "\ufeff2"]) {
  test(`colrm rejects non-ASCII whitespace ${JSON.stringify(operand)}`, async () => {
    const result = await run([operand], "abcdef\n");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout.length, 0);
  });
}

test("colrm counts ignored operands toward its argument limit", async () => {
  const result = await run(["2", "4", "ignored"], "abcdef\n", { limits: { maxArgumentBytes: 2 } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout.length, 0);
  assert.match(result.stderr, /limit exceeded/u);
});

// util-linux 2.41 text-utils/colrm.c exits inside getopt_long's h/V cases.
// Keep Safe Bash's implementation-specific help and version text.
for (const [args, option] of [
  [["--help", "--bad"], "--help"],
  [["--version", "--help"], "--version"],
  [["--help", "--version"], "--help"],
  [["--version", "--bad"], "--version"],
  [["-hV"], "--help"],
  [["-Vh"], "--version"],
  [["-hZ"], "--help"],
  [["-VZ"], "--version"],
  [["--he", "--bad"], "--help"],
  [["--ver", "--bad"], "--version"],
  [["invalid", "--version"], "--version"],
] as const) test(`colrm exits at the first information option: ${args.join(" ")}`, async () => {
  let reads = 0;
  const input: ByteSource = { async *[Symbol.asyncIterator]() {
    reads++;
    yield Buffer.from("unread\n");
  } };
  const expected = await run([option], "");
  assert.equal(expected.exitCode, 0);
  assert.equal(expected.stderr, "");
  assert.ok(expected.stdout.toString().startsWith(option === "--help" ? "Usage: colrm " : "colrm (safe-bash"));
  assert.deepEqual(await run([...args], input), expected);
  assert.equal(reads, 0);
});

for (const args of [["--bad", "--help"], ["-Zh"], ["--help=value"], ["--", "--help"]]) {
  test(`colrm still rejects ${args.join(" ")}`, async () => {
    const result = await run(args, "");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout.length, 0);
    assert.ok(result.stderr.startsWith("colrm: "));
  });
}

for (const limits of [{ maxArgumentBytes: 5 }, { maxOutputBytes: 1 }]) {
  test(`colrm information preserves ${JSON.stringify(limits)}`, async () => {
    const result = await run(["--help", "--bad"], "", { limits });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout.length, 0);
    assert.match(result.stderr, /limit exceeded/u);
  });
}
