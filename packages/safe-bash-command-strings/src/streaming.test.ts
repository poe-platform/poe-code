import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, type ByteSource } from "safe-bash-contracts";
import { createStringsCommand, type StringsLimits } from "./index.js";

async function run(input: (output: () => string) => ByteSource, args: string[] = [], limits: Partial<StringsLimits> = {}) {
  let stdout = "", stderr = "";
  const values = createCommandArguments(args);
  const result = await createStringsCommand({ limits }).execute({
    command: "strings", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: input(() => stdout),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// GNU binutils 2.44 print_strings emits the minimum-length prefix, then
// streams the remaining characters before adding a separator at the run's end.
test("strings emits qualifying runs before requesting more input or EOF", async () => {
  const result = await run(async function* (output) {
    yield Buffer.from("\0abc");
    assert.equal(output(), "");
    yield Buffer.from("d");
    assert.equal(output(), "{standard input}:       1 abcd");
    yield Buffer.from("ef");
    assert.equal(output(), "{standard input}:       1 abcdef");
    yield Buffer.from("\0xy\0next");
    assert.equal(output(), "{standard input}:       1 abcdef|{standard input}:       b next");
  }, ["-f", "-t", "x", "-s", "|"]);
  assert.deepEqual(result, {
    exitCode: 0, stdout: "{standard input}:       1 abcdef|{standard input}:       b next|", stderr: "",
  });
});

test("strings streams a long printable run across input chunks", async () => {
  const chunk = Buffer.alloc(32768, 65);
  const result = await run(async function* (output) {
    for (let index = 0; index < 4; index++) {
      yield chunk;
      assert.equal(output(), "A".repeat((index + 1) * chunk.length));
    }
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout.length, 4 * chunk.length + 1);
  assert.ok(result.stdout === "A".repeat(4 * chunk.length) + "\n");
});

test("streamed strings retain cumulative record and output limits", async () => {
  for (const [limits, label] of [[{ maxRecordBytes: 5 }, "record"], [{ maxOutputBytes: 5 }, "output"]] as const) {
    let reads = 0;
    const result = await run(async function* (output) {
      reads++;
      yield Buffer.from("abcd");
      assert.equal(output(), "abcd");
      reads++;
      yield Buffer.from("ef");
      reads++;
    }, [], limits);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "abcd");
    assert.ok(result.stderr.includes(`${label} limit exceeded`), result.stderr);
    assert.equal(reads, 2);
  }
});

test("wide strings stream only complete characters and keep their original offsets", async () => {
  const result = await run(async function* (output) {
    yield Buffer.from("\0abc", "utf16le");
    assert.equal(output(), "");
    yield Uint8Array.of(100);
    assert.equal(output(), "");
    yield Uint8Array.of(0);
    assert.equal(output(), "      2 abcd");
    yield Buffer.from("ef", "utf16le");
    assert.equal(output(), "      2 abcdef");
  }, ["-e", "l", "-t", "d"]);
  assert.deepEqual(result, { exitCode: 0, stdout: "      2 abcdef\n", stderr: "" });
});

test("Unicode strings wait for a complete character and stream rendered bytes", async () => {
  const result = await run(async function* (output) {
    yield Buffer.from("abc");
    assert.equal(output(), "");
    yield Uint8Array.of(0xc3);
    assert.equal(output(), "");
    yield Uint8Array.of(0xa9);
    assert.equal(output(), "abc<0xc3a9>");
    yield Buffer.from("é");
    assert.equal(output(), "abc<0xc3a9><0xc3a9>");
  }, ["-U", "hex"]);
  assert.deepEqual(result, { exitCode: 0, stdout: "abc<0xc3a9><0xc3a9>\n", stderr: "" });
});

test("historical four-byte escapes retain offsets and bounded streaming", async () => {
  const input = async function* () {
    yield Uint8Array.of(65, 0xf4, 0x8f);
    yield Uint8Array.of(0xbf, 0xbf, 66, 0xf5);
    yield Uint8Array.of(0x80, 0x80, 0x80, 90, 0);
  };
  const args = ["-n", "1", "-U", "escape", "-t", "x"];
  // Recorded GNU 2.44 output for the maximum scalar and a non-scalar sequence.
  assert.deepEqual(await run(input, args, { maxRecordBytes: 21, maxOutputBytes: 30 }), {
    exitCode: 0, stdout: "      0 A\\u103cfffB\\u1400000Z\n", stderr: "",
  });
  for (const [limits, label] of [
    [{ maxRecordBytes: 20 }, "record"], [{ maxOutputBytes: 29 }, "output"],
  ] as const) {
    const result = await run(input, args, limits);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(`${label} limit exceeded`), result.stderr);
    assert.ok(Buffer.byteLength(result.stdout) <= (limits.maxOutputBytes ?? Infinity));
  }
});


test("batched strings wait for the output sink before reading more input", async () => {
  let reads = 0, writes = 0;
  let ready!: () => void, unblock!: () => void;
  const waiting = new Promise<void>(resolve => { ready = resolve; });
  const release = new Promise<void>(resolve => { unblock = resolve; });
  const output: Uint8Array[] = [];
  const operation = createStringsCommand().execute({
    command: "strings", args: createCommandArguments([]).args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: (async function* () {
      reads++;
      yield Buffer.from("hello\0".repeat(4000));
      reads++;
      yield Buffer.from("world");
    })(),
    stdout: { async write(bytes) {
      writes++;
      assert.ok(bytes.length <= 16384);
      ready();
      await release;
      output.push(bytes.slice());
    } },
    stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
  });
  try {
    await waiting;
    assert.equal(reads, 1);
    assert.equal(writes, 1);
  } finally { unblock(); }
  assert.deepEqual(await operation, { exitCode: 0 });
  assert.equal(Buffer.concat(output).toString(), "hello\n".repeat(4000) + "world\n");
});
