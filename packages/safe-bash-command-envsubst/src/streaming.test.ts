import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, type ByteSource, type CommandContext } from "safe-bash-contracts";
import { createEnvsubstCommand } from "./index.js";

function invocation(stdin: ByteSource, args: string[] = []) {
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const controller = new AbortController();
  const context: CommandContext = {
    command: "envsubst", args: createCommandArguments(args).args,
    cwd: "/", env: { NAME: "world", A: "alpha" },
    fs: createMemoryFuseFileSystem(), stdin,
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    signal: controller.signal,
  };
  return { context, stdout, stderr, controller };
}

test("envsubst writes complete substitutions before reading more input or EOF", async () => {
  const run = invocation({ async *[Symbol.asyncIterator]() {
    yield Buffer.from("hello ${NAME}! $");
    assert.equal(Buffer.concat(run.stdout).toString(), "hello world! ");
    yield Buffer.from("A");
    assert.equal(Buffer.concat(run.stdout).toString(), "hello world! ");
    yield Buffer.from(".");
    assert.equal(Buffer.concat(run.stdout).toString(), "hello world! alpha.");
  } });
  assert.equal((await createEnvsubstCommand().execute(run.context)).exitCode, 0);
  assert.equal(Buffer.concat(run.stdout).toString(), "hello world! alpha.");
  assert.equal(Buffer.concat(run.stderr).toString(), "");
});

test("envsubst stops and closes stdin at the first chunk exceeding its input limit", async () => {
  let reads = 0;
  let closed = false;
  const run = invocation({ async *[Symbol.asyncIterator]() {
    try {
      for (const chunk of ["ok", "1234", "must not be read"]) {
        reads++;
        yield Buffer.from(chunk);
      }
    } finally { closed = true; }
  } });
  assert.equal((await createEnvsubstCommand({ maxInputBytes: 5 }).execute(run.context)).exitCode, 1);
  assert.equal(reads, 2);
  assert.equal(closed, true);
  assert.equal(Buffer.concat(run.stdout).toString(), "ok");
  assert.equal(Buffer.concat(run.stderr).toString(), "envsubst: input byte budget exceeded\n");
});

// GNU gettext-runtime's byte syntax: incomplete/invalid braces stay literal,
// unbraced names terminate at non-identifier bytes, and values are not rescanned.
for (const [input, expected] of [
  ["$A ${NAME} $$A $1 ${A:-$NAME} ${A $A $", "alpha world $alpha $1 ${A:-world} ${A alpha $"],
  ["$A", "alpha"], ["${A", "${A"], ["${", "${"], ["$", "$"],
  ["${A}$NAME!", "alphaworld!"], ["$MISSING!", "!"],
]) {
  test(`envsubst preserves variable syntax across every split: ${input}`, async () => {
    const bytes = Buffer.from(input!);
    for (let split = 0; split <= bytes.length; split++) {
      const run = invocation({ async *[Symbol.asyncIterator]() {
        yield bytes.subarray(0, split);
        yield new Uint8Array();
        yield bytes.subarray(split);
      } });
      assert.equal((await createEnvsubstCommand().execute(run.context)).exitCode, 0);
      assert.equal(Buffer.concat(run.stdout).toString(), expected, `split ${split}`);
      assert.equal(Buffer.concat(run.stderr).length, 0);
    }
  });
}

test("envsubst preserves raw bytes and restricted references one byte at a time", async () => {
  const bytes = Buffer.concat([Buffer.from("é $A ${NAME} "), Buffer.from([0, 255])]);
  const run = invocation({ async *[Symbol.asyncIterator]() {
    for (const byte of bytes) yield Uint8Array.of(byte);
  } }, ["$A"]);
  assert.equal((await createEnvsubstCommand().execute(run.context)).exitCode, 0);
  assert.deepEqual(Buffer.concat(run.stdout), Buffer.concat([Buffer.from("é alpha ${NAME} "), Buffer.from([0, 255])]));
});

test("envsubst enforces cumulative output limits and stops consuming stdin", async () => {
  let reads = 0;
  let closed = false;
  const run = invocation({ async *[Symbol.asyncIterator]() {
    try {
      for (const chunk of ["$A!", "$A!", "unread"]) {
        reads++;
        yield Buffer.from(chunk);
      }
    } finally { closed = true; }
  } });
  assert.equal((await createEnvsubstCommand({ maxOutputBytes: 10 }).execute(run.context)).exitCode, 1);
  assert.equal(reads, 2);
  assert.equal(closed, true);
  assert.equal(Buffer.concat(run.stdout).toString(), "alpha!");
  assert.equal(Buffer.concat(run.stderr).toString(), "envsubst: output byte budget exceeded\n");
});

test("envsubst observes stdout backpressure before requesting another chunk", async () => {
  let reads = 0;
  const run = invocation({ async *[Symbol.asyncIterator]() {
    reads++;
    yield Buffer.from("${A}");
    reads++;
    yield Buffer.from("!");
  } });
  let releaseOutput!: () => void;
  let markWriting!: () => void;
  const output = new Promise<void>(resolve => { releaseOutput = resolve; });
  const writing = new Promise<void>(resolve => { markWriting = resolve; });
  run.context.stdout.write = async () => { markWriting(); await output; };
  const execution = createEnvsubstCommand().execute(run.context);
  await writing;
  const readsWhileBlocked = reads;
  releaseOutput();
  assert.equal((await execution).exitCode, 0);
  assert.equal(readsWhileBlocked, 1);
});

test("envsubst cancels a pending read without flushing an unfinished reference", async () => {
  let markWaiting!: () => void;
  const waiting = new Promise<void>(resolve => { markWaiting = resolve; });
  let reads = 0;
  let closed = false;
  const run = invocation({ [Symbol.asyncIterator]() {
    return {
      async next() {
        if (reads++ === 0) return { done: false, value: Buffer.from("ok $NA") };
        markWaiting();
        return new Promise<IteratorResult<Uint8Array>>(() => {});
      },
      async return() { closed = true; return { done: true, value: undefined }; },
    };
  } });
  const execution = createEnvsubstCommand().execute(run.context);
  await waiting;
  const reason = new Error("cancel streaming envsubst");
  run.controller.abort(reason);
  await assert.rejects(Promise.resolve(execution), (error: unknown) => error === reason);
  assert.equal(closed, true);
  assert.equal(Buffer.concat(run.stdout).toString(), "ok ");
  assert.equal(Buffer.concat(run.stderr).length, 0);
});

test("envsubst bounds writes for a large input chunk and accepts exact byte limits", async () => {
  const expected = "alpha!".repeat(2000);
  const input = Buffer.from("$A!".repeat(2000));
  const run = invocation({ async *[Symbol.asyncIterator]() { yield input; } });
  assert.equal((await createEnvsubstCommand({ maxInputBytes: input.length, maxOutputBytes: expected.length }).execute(run.context)).exitCode, 0);
  assert.equal(Buffer.concat(run.stdout).toString(), expected);
  assert.ok(run.stdout.length > 1);
  assert.ok(run.stdout.every(chunk => chunk.length <= 4096));
  assert.equal(Buffer.concat(run.stderr).length, 0);
});

test("envsubst carries a long variable name across input and cooperation boundaries", async () => {
  const name = "A".repeat(9000);
  const run = invocation({ async *[Symbol.asyncIterator]() {
    yield Buffer.from("${");
    yield Buffer.from(name.slice(0, 4500));
    yield Buffer.from(name.slice(4500));
    yield Buffer.from("}!");
  } });
  run.context.env[name] = "$NAME";
  assert.equal((await createEnvsubstCommand().execute(run.context)).exitCode, 0);
  assert.equal(Buffer.concat(run.stdout).toString(), "$NAME!");
  assert.equal(Buffer.concat(run.stderr).length, 0);
});

for (const [flag, format, maxOutputBytes, expected] of [
  ["-v", "$A", 1, undefined],
  ["-v", "$A", 2, "A\n"],
  ["--variables", "${A}", 1, undefined],
  ["--variables", "${A}", 2, "A\n"],
  ["-v", "$A ${A}", 3, undefined],
  ["--variables", "$A ${A}", 4, "A\nA\n"],
  ["-v", "", 1, ""],
  ["--variables", "é $1 ${A:-x}", 1, ""],
  ["--variables", "$A ${B} $A", Infinity, "A\nB\nA\n"],
] as const) {
  test(`envsubst ${flag} ${JSON.stringify(format)} enforces output budget ${maxOutputBytes} without reading stdin`, async () => {
    let reads = 0;
    const run = invocation({ async *[Symbol.asyncIterator]() { reads++; yield Buffer.from("unread"); } }, [flag, format]);
    const result = await createEnvsubstCommand({ maxOutputBytes }).execute(run.context);
    assert.equal(reads, 0);
    assert.equal(result.exitCode, expected === undefined ? 1 : 0);
    assert.ok(Buffer.concat(run.stdout).length <= maxOutputBytes);
    assert.equal(Buffer.concat(run.stdout).toString(), expected ?? "");
    assert.equal(Buffer.concat(run.stderr).toString(), expected === undefined ? "envsubst: output byte budget exceeded\n" : "");
  });
}

test("envsubst checks variable-list bytes before decoding an over-budget name", async (t) => {
  const decode = t.mock.method(TextDecoder.prototype, "decode");
  const run = invocation({ [Symbol.asyncIterator]() { assert.fail("stdin must remain unread"); } }, ["-v", "$A ${LONG_NAME}"]);
  assert.equal((await createEnvsubstCommand({ maxOutputBytes: 3 }).execute(run.context)).exitCode, 1);
  assert.deepEqual(decode.mock.calls.map(call => call.arguments[0]?.byteLength), [1]);
  assert.equal(Buffer.concat(run.stdout).length, 0);
});

test("envsubst budgets selected substitution output independently of the selected names", async () => {
  for (const maxOutputBytes of [1, 2]) {
    const run = invocation({ async *[Symbol.asyncIterator]() { yield Buffer.from("$LONG_NAME"); } }, ["$LONG_NAME"]);
    run.context.env.LONG_NAME = "ok";
    assert.equal((await createEnvsubstCommand({ maxOutputBytes }).execute(run.context)).exitCode, maxOutputBytes === 2 ? 0 : 1);
    assert.equal(Buffer.concat(run.stdout).toString(), maxOutputBytes === 2 ? "ok" : "");
  }
});

test("envsubst copies short literals and ASCII values without temporary encodings or views", async (t) => {
  const input = Uint8Array.from(Buffer.from("hi ${A}!${A}"));
  const run = invocation({ async *[Symbol.asyncIterator]() { yield input; } });
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  const decode = t.mock.method(TextDecoder.prototype, "decode");
  const subarray = t.mock.method(input, "subarray");
  assert.equal((await createEnvsubstCommand({ maxOutputBytes: 14 }).execute(run.context)).exitCode, 0);
  assert.equal(Buffer.concat(run.stdout).toString(), "hi alpha!alpha");
  assert.equal(encode.mock.callCount(), 0);
  assert.equal(decode.mock.callCount(), 0);
  assert.equal(subarray.mock.callCount(), 0);
});

test("envsubst looks up each short replacement and falls back after an ASCII prefix", async () => {
  const run = invocation({ async *[Symbol.asyncIterator]() { yield Buffer.from("${A}${A}${A}!"); } });
  let lookups = 0;
  Object.defineProperty(run.context.env, "A", { get() { return ["ok", "abβ", "ab\ud800"][lookups++]; } });
  const expected = "okabβab�!";
  assert.equal((await createEnvsubstCommand({ maxOutputBytes: Buffer.byteLength(expected) }).execute(run.context)).exitCode, 0);
  assert.equal(lookups, 3);
  assert.equal(Buffer.concat(run.stdout).toString(), expected);
});

for (const prefix of [4090, 4091, 4092]) {
  test(`envsubst preserves full-buffer writes for a short replacement after ${prefix} bytes`, async () => {
    const run = invocation({ async *[Symbol.asyncIterator]() { yield Buffer.from("x".repeat(prefix) + "${A}!"); } });
    run.context.stdout.write = async bytes => { run.stdout.push(bytes); };
    assert.equal((await createEnvsubstCommand().execute(run.context)).exitCode, 0);
    assert.equal(Buffer.concat(run.stdout).toString(), "x".repeat(prefix) + "alpha!");
    assert.deepEqual(run.stdout.map(bytes => bytes.length), prefix === 4090 ? [4096] : [4096, prefix - 4090]);
  });
}
