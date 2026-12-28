import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type ByteSource } from "safe-bash-contracts";
import { createColCommand, type ColCommandsOptions } from "./index.js";
import optionCases from "./options-cases.json" with { type: "json" };

async function run(args: string[], input: string | ByteSource, options: ColCommandsOptions = {}, signal = new AbortController().signal) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createColCommand(options).execute({
    command: "col", args, cwd: "/", env: { LC_ALL: "C.UTF-8" }, fs: createMemoryFuseFileSystem(),
    stdin: typeof input === "string" ? toByteSource(input) : input,
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal,
  });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

test("col inherits the shared argument quota by default", async () => {
  assert.deepEqual(await run(["-l", " ".repeat(65536) + "1"], "ab\bc\n"),
    { exitCode: 0, stdout: "ab\bc\n", stderr: "" });
});

for (const [name, boundary] of [
  ["maxInputBytes", 4], ["maxOutputBytes", 4], ["maxRecordBytes", 3],
  ["maxChunkBytes", 4], ["maxArgumentBytes", 2],
] as const) test(`col accepts the ${name} boundary and rejects one byte beyond`, async () => {
  assert.deepEqual(await run(["-b"], "abc\n", { limits: { [name]: boundary } }),
    { exitCode: 0, stdout: "abc\n", stderr: "" });
  const rejected = await run(["-b"], "abc\n", { limits: { [name]: boundary - 1 } });
  assert.equal(rejected.exitCode, 1);
  assert.match(rejected.stderr, /limit exceeded/u);
});

test("col cancels an unlimited stream and closes its input", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel col");
  let closed = false;
  const input: ByteSource = { async *[Symbol.asyncIterator]() {
    try {
      yield Buffer.from("ab\bc\n");
      controller.abort(reason);
      yield Buffer.from("unread\n");
      assert.fail("read after cancellation");
    } finally { closed = true; }
  } };
  await assert.rejects(run([], input, {}, controller.signal), error => error === reason);
  assert.ok(closed);
});

for (const [args, input, expected] of [
  [["-bx"], "a\u000eb\u000fc\n", "a\u000eb\u000fc\n"],
  [["-bx"], "\u000ea\n", "\u000ea\u000f\n"],
  [["-bx"], "a\u000e\u000fb\n", "ab\n"],
  [["-bx"], "a\u000eb\u000f\bc\n", "ac\n"],
  [["-bx"], "a\nb\u000ec\u000f\u000bd\n", "a d\nb\u000ec\u000f\n"],
  [["-bx"], "a\nb\x1b\x07c\n", "ac\nb\n"],
  [["-bfx"], "a\x1b\x08b\n", " b\x1b9\ra\n"],
  [["-bfx"], "a\x1b\x09b\n", "a\x1b9\r b\n\x1b9"],
  [["-b"], "ab\bc\n", "ac\n"],
  [["-bx"], "ab\bc\tZ\n", "ac      Z\n"],
  [[], "ab\bc\n", "ab\bc\n"],
  [["-b"], "abc\rX\n", "Xbc\n"],
  [["-b"], "a\nb\vc\n", "ac\nb\n"],
  [["-bx"], "a\nb\x1b7c\n", "ac\nb\n"],
  [["-bx"], "a\x1b7b\n", ""],
  [["-b"], "        x   \n", "\tx\n"],
  [["-b"], "plain", "plain\n"],
  [["-b"], "\n\n", "\n\n"],
  [["-b"], "", ""],
  [["-b"], "aé\bZ\n", "aZ\n"],
  [["-bx"], "界\tZ\n", "界      Z\n"],
  [["--no-backspaces", "--spaces"], "a\ta\bX\n", "a       X\n"],
  [["-p"], "a\x01b\n", "a\x01b\n"],
  [[], "a\0b\n", "ab\n"],
  [["-p"], "a\0b\n", "a\0b\n"],
  [["-bx"], "a\x1b9b\n", "a\n b\n"],
  [["-bx"], "a\x1b8b\n", "ab\n"],
  [["-bx"], "a\x1b9b\x1b9c\n", "a\n bc\n"],
  [["-bx"], "a\x1b8b\x1b8c\n", ""],
  [["-bx"], "a\x1b9b\x1b8c\n", "a c\n b\n"],
  [["-bx"], "\x1b8\na", "\na"],
  [["-bx"], "\x1b8\x1b8\x1b8a", "a\n"],
  [["-bx"], "a\x1b9b", "a\n b"],
  [["-bx"], "\x1b9\x1b9\x1b9", "\n\n"],
  [["-bx"], "\x1b8\x1b8\x1b8", ""],
  [["-bfx"], "a\x1b9b\n", "a\x1b9\r b\n\x1b9"],
  [["-bfx"], "a\x1b9b", "a\x1b9\r b\x1b9\r"],
  [["-bfx"], "a\x1b8b\n", " b\x1b9\ra\n"],
  [["-bfx"], "a\x1b9b\x1b9c\n", "a\x1b9\r b\x1b9\r  c\n"],
  [["-bfx"], "a\x1b9b\x1b8c\n", "a c\x1b9\r b\x1b9\r"],
  [["-bfx"], "a\n\n\x1b8b", "a\n\x1b9b\x1b9\r"],
  [["-bfx"], "\x1b9a", "\x1b9\ra\x1b9\r"],
  [["-bfx"], "\x1b8\x1b8\x1b8a", "a\n"],
  [["-bfx"], "a\x1b9\n", "a\n\n"],
  [["-bfx"], "", ""],
  [["--fine", "--spaces"], "a\x1b9b\n", "a\x1b9\r b\n\x1b9"],
  [["--fi", "-x"], "a\x1b9b\n", "a\x1b9\r b\n\x1b9"],
] as const) test(`col ${JSON.stringify(args)} ${JSON.stringify(input)}`, async () => {
  assert.deepEqual(await run([...args], input), { exitCode: 0, stdout: expected, stderr: "" });
});

test("col carries UTF-8 and cursor state across reused input chunks", async () => {
  const bytes = Buffer.from("aé\bZ\tX\n");
  const chunk = new Uint8Array(1);
  const input: ByteSource = { async *[Symbol.asyncIterator]() {
    try { for (const byte of bytes) { chunk[0] = byte; yield chunk; } }
    finally { chunk.fill(0); }
  } };
  assert.equal((await run(["-bx"], input)).stdout, "aZ      X\n");
});

test("col -b retains plain columns when later input requires wide cells and shifts", async () => {
  const input: ByteSource = { async *[Symbol.asyncIterator]() {
    for (const text of ["abcdefghij\nsecond\n", "\x1b7\r界", "Z\n\x0ealt\n", "\x0fplain\n"]) {
      yield Buffer.from(text);
    }
  } };
  assert.deepEqual(await run(["-b"], input), {
    exitCode: 0, stdout: "abcdefghij\n界\n\x0ealt\n\x0fplain\n", stderr: "",
  });
});

test("col carries reverse line feed escape sequences across input chunks", async () => {
  const input: ByteSource = { async *[Symbol.asyncIterator]() {
    yield new TextEncoder().encode("a\nb\x1b");
    yield new TextEncoder().encode("7c\n");
  } };
  assert.deepEqual(await run(["-bx"], input), { exitCode: 0, stdout: "ac\nb\n", stderr: "" });
});

test("col carries half-line positions across split escape sequences", async () => {
  const input: ByteSource = { async *[Symbol.asyncIterator]() {
    for (const text of ["a\x1b", "9b\x1b", "8c\n"]) yield new TextEncoder().encode(text);
  } };
  assert.deepEqual(await run(["-bx"], input), { exitCode: 0, stdout: "a c\n b\n", stderr: "" });
  assert.deepEqual(await run(["-bfx"], input), { exitCode: 0, stdout: "a c\x1b9\r b\x1b9\r", stderr: "" });
});

for (const limits of [{ maxInputBytes: 2 }, { maxOutputBytes: 2 }, { maxRecordBytes: 2 }, { maxSteps: 2 }]) {
  test(`col enforces ${JSON.stringify(limits)}`, async () => {
    const result = await run(["-b"], "abc\n", { limits });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /limit exceeded/u);
    const fine = await run(["-bf"], "a\x1b9bc\n", { limits });
    assert.equal(fine.exitCode, 1);
    assert.match(fine.stderr, /limit exceeded/u);
  });
}

test("col rejects unsupported arguments and describes its supported flags", async () => {
  for (const args of [["--bad"], ["file"]]) assert.equal((await run(args, "")).exitCode, 1);
  const help = await run(["--help"], "");
  assert.equal(help.exitCode, 0);
  assert.match(help.stdout, /--no-backspaces/u);
  assert.match(help.stdout, /--fine/u);
});

test("col accepts unambiguous long options and help before operand validation", async () => {
  assert.deepEqual(await run(["--sp"], "a\tb\n"), { exitCode: 0, stdout: "a       b\n", stderr: "" });
  for (const args of [["--he"], ["--help", "file"], ["--ver"]]) {
    const result = await run(args, "");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, /col/u);
  }
});

test("col carries native escape-control motions across chunk boundaries", async () => {
  const input: ByteSource = {async *[Symbol.asyncIterator]() {
    for (const part of ["a\nb\x1b", "\x07c\n"]) yield new TextEncoder().encode(part);
  }};
  assert.deepEqual(await run(["-bx"],input),{exitCode:0,stdout:"ac\nb\n",stderr:""});
});

test("col carries character-set state across input chunks", async () => {
  const input: ByteSource = {async *[Symbol.asyncIterator]() {
    for (const part of ["a\x0e", "b\x0f", "c\n"]) yield new TextEncoder().encode(part);
  }};
  assert.deepEqual(await run(["-bx"], input), {exitCode: 0, stdout: "a\x0eb\x0fc\n", stderr: ""});
});

test("col counts emitted character-set shifts against the output limit", async () => {
  const result = await run(["-bx"], "\x0ea\n", {limits: {maxOutputBytes: 3}});
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /limit exceeded/u);
  assert.deepEqual(await run(["-bx"], "\x0ea\n", {limits: {maxOutputBytes: 4}}),
    {exitCode: 0, stdout: "\x0ea\x0f\n", stderr: ""});
});

// Recorded from util-linux col 2.39.3, LC_ALL=C.UTF-8.
for (const args of [[], ["-b"], ["-x"], ["-bx"], ["-f"], ["-bfx"]]) {
  for (const [input, normal, fine] of [
    ["\x1b\tX\v", "\nX", "\x1b9\rX\x1b9\r"],
    ["\x1b\tX\v\n", "\nX", "\x1b9\rX\x1b9\r"],
    ["\x1b\tX\vY\n", " Y\nX", " Y\nX\x1b9\r"],
    ["A\x1b\tX\vY\n", "A Y\n X", "  Y\x1b9\rA\x1b9\r X\x1b9\r"],
    ["\x1b\tX\v\n\n", "\nX\n", "\x1b9\rX\n\x1b9"],
  ] as const) test(`col half-line EOF: ${JSON.stringify(args)} ${JSON.stringify(input)}`, async () => {
    const expected = { exitCode: 0, stdout: args.some(arg => arg.includes("f")) ? fine : normal, stderr: "" };
    for (const size of [1, 3, 4096]) {
      const bytes = Buffer.from(input);
      const chunks: ByteSource = { async *[Symbol.asyncIterator]() {
        for (let offset = 0; offset < bytes.length; offset += size) yield bytes.subarray(offset, offset + size);
      } };
      assert.deepEqual(await run(args, chunks), expected);
    }
  });
}

// Recorded from util-linux col 2.39.3, LC_ALL=C.UTF-8.
for (const args of [[], ["-f"]]) {
  for (const [input, stdout] of [
    ["", ""], ["\x07", ""], ["\r", ""], ["\0\b\v\x0e\x0f\x1b", ""],
    [" \r", ""], ["\t\r", ""], ["x\r", ""], ["x\b", ""], ["\u0301", ""],
    [" ", "\n"], ["\t", "\n"], ["x", "x\n"], ["\n\r", "\n"], ["x\n\r", "x\n"],
  ] as const) test(`col end of input: ${JSON.stringify(args)} ${JSON.stringify(input)}`, async () => {
    const expected = { exitCode: 0, stdout, stderr: "" };
    assert.deepEqual(await run(args, input), expected);
    const chunks: ByteSource = { async *[Symbol.asyncIterator]() {
      for (const byte of new TextEncoder().encode(input)) yield Uint8Array.of(byte);
    } };
    assert.deepEqual(await run(args, chunks), expected);
  });
}

// Recorded with util-linux col 2.39.3, LC_ALL=C.UTF-8.
for (const { args, ...expected } of optionCases) test(`col option order: ${args.join(" ")}`, async () => {
  const input: ByteSource = expected.exitCode !== 0 || expected.stdout !== "a\tZ\n" && expected.stdout !== "a       Z\n" ? {
    [Symbol.asyncIterator]() { assert.fail("argument handling must not consume stdin"); },
  } : toByteSource("a\tZ\n");
  assert.deepEqual(await run(args, input), expected);
});

test("col information output respects output quotas", async () => {
  const result = await run(["--help", "--bad"], "", { limits: { maxOutputBytes: 1 } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /output limit exceeded/u);
});

// Recorded with util-linux col 2.39.3, LC_ALL=C.UTF-8.
for (const [input, stdout] of [
  ["a\u2003b\n", "a b\n"],
  ["a\u2003\n", "a\n"],
  ["a\fb\n", "ab\n"],
  ["a\f\n", "a\n"],
  ["a\u3000b\n", "a  b\n"],
  ["a\u2028b\u2029c\n", "abc\n"],
  ["\u2003".repeat(8) + "Z\u2003\n", "\tZ\n"],
  ["界\u2003\bZ\n", "界Z\n"],
  ["a\u00a0b\u2007c\u202fd\n", "a\u00a0b\u2007c\u202fd\n"],
  ["a b  \n", "a b\n"],
] as const) test(`col whitespace: ${JSON.stringify(input)}`, async () => {
  const expected = { exitCode: 0, stdout, stderr: "" };
  for (const args of [[], ["-p"]]) {
    assert.deepEqual(await run(args, input), expected);
    const chunks: ByteSource = { async *[Symbol.asyncIterator]() {
      for (const byte of new TextEncoder().encode(input)) yield Uint8Array.of(byte);
    } };
    assert.deepEqual(await run(args, chunks), expected);
  }
});

test("col expands Unicode cursor spacing with -x and bounds the resulting output", async () => {
  const input = "\u3000".repeat(4) + "Z\n";
  assert.deepEqual(await run(["-x"], input), { exitCode: 0, stdout: "        Z\n", stderr: "" });
  for (const limits of [{ maxOutputBytes: 9 }, { maxRecordBytes: 8 }, { maxSteps: 4 }]) {
    const result = await run(["-x"], input, { limits });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /limit exceeded/u);
  }
});

test("col keeps shared ASCII independent across columns, rows and executions", async () => {
  const command = createColCommand();
  for (const [input, expected] of [
    ["aaa\bX\rY\naaa\n", "a\bYaa\bX\naaa\n"],
    ["a\x0ea\x0fa\bZ\n", "a\x0ea\x0fa\bZ\n"],
    ["aaa\n", "aaa\n"],
  ]) {
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await command.execute({
      command: "col", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      stdin: toByteSource(input!),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: new AbortController().signal,
    });
    assert.deepEqual({ ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() },
      { exitCode: 0, stdout: expected, stderr: "" });
  }
});
