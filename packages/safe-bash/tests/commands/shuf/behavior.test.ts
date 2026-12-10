import { mkdirFusePath, readFuseFile, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { CommandRegistry, createCommandArguments, FsError, type ByteSource, type CommandContext } from "../../../src/contracts/index.js";
import { shellValueFromBytes } from "../../../src/contracts/value.js";
import { Shell } from "../../../src/shell/shell.js";
import { createShufCommand, createShufCommands, shufCommands } from "../../../src/commands/shuf/index.js";

import { entropy, native, nativeOptions, randomPath, run } from "./helpers.js";

test("opt-in definitions, plugin collision preflight and explicit replacement", async () => {
  const commands = createShufCommands();
  assert.deepEqual(commands.map(command => command.name), ["shuf"]);
  assert.ok(Object.isFrozen(commands));
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) });
  assert.equal(shell.commands.has("shuf"), false);
  shell.use(shufCommands());
  await shell.exec("shuf -e only");
  assert.throws(() => shufCommands().setup(shell), { message: "Command already registered: shuf" });
  shell.use(shufCommands({ replace: true }));
  const result = await shell.exec("shuf -e only");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "only\n");
  assert.equal(result.stderr, "");
  const registry = new CommandRegistry(commands);
  assert.equal(registry.get("shuf")?.name, "shuf");
});

test("Shell pipeline, virtual redirection, stdin and output file", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(shufCommands());
  assert.equal((await shell.exec("shuf -e a a a | shuf -n2 > /result")).exitCode, 0);
  assert.equal(Buffer.from(await readFuseFile(fs, "/result")).toString(), "a\na\n");
  assert.equal((await shell.exec("shuf -o /result /result")).exitCode, 0);
  assert.equal(Buffer.from(await readFuseFile(fs, "/result")).toString(), "a\na\n");
});

test("VFS input and in-place output preserve bytes and use regular-file sampling", async context => {
  const fs = createMemoryFuseFileSystem();
  const bytes = Buffer.from([255, 0, 10, 128, 10, 10, 254]);
  await writeFuseFile(fs, "/input", bytes);
  await writeFuseFile(fs, "/entropy", entropy);
  const actual = await run(["--random-source=/entropy", "-n2", "-o/input", "/input"], undefined, undefined, { fs: fs });
  assert.equal(actual.exitCode, 0);
  assert.equal(actual.stdout.length, 0);
  await context.test("GNU record selection", nativeOptions, async () => {
    const oracle = await native([`--random-source=${randomPath}`, "-en2", "first", "second", "third", "fourth"]);
    const records = [Buffer.from([255, 0, 10]), Buffer.from([128, 10]), Buffer.from([10]), Buffer.from([254, 10])];
    const names = ["first", "second", "third", "fourth"];
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), Buffer.concat(oracle.stdout.toString().trim().split("\n").map(name => records[names.indexOf(name)]!)));
  });
});

for (const args of [["-e", "a", "b", "c"], ["-ern10", "a", "b"], ["-n0"], ["-er"]]) {
  test(`GNU output stream ${args}`, async context => {
    const seeded = [`--random-source=${randomPath}`, "-o/dev/fd/4", ...args];
    const actual = await run(seeded);
    await context.test("GNU output file bytes", nativeOptions, async () => {
      let expectedFile: Buffer = Buffer.alloc(0);
      const expected = await native(seeded, undefined, undefined, undefined, bytes => { expectedFile = bytes; });
      assert.deepEqual({ exitCode: actual.exitCode, stdout: actual.stdout, stderr: actual.stderr, stderrHex: actual.stderrHex }, expected);
      assert.deepEqual(Buffer.from(await readFuseFile(actual.fs, "/dev/fd/4")), expectedFile);
    });
  });
}

test("output errors and random-source exhaustion do not truncate input before permutation", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("a\nb\nc\n"));
  await writeFuseFile(fs, "/empty", new Uint8Array());
  assert.equal((await run(["--random-source=/empty", "-o/input", "/input"], undefined, undefined, { fs: fs })).exitCode, 1);
  assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), "a\nb\nc\n");
  assert.equal((await run(["-n0", "-o/input", "/missing"], undefined, undefined, { fs: fs })).exitCode, 0);
  assert.equal((await readFuseFile(fs, "/input")).length, 0);
});

test("native handles serve records and entropy and unsupported opens are rejected", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/in", Buffer.from("a\nb\nc\n"));
  await writeFuseFile(memory, "/random", entropy);
  const actual = await run(["--random-source=/random", "/in"], undefined, undefined, { fs: memory });
  assert.equal(actual.exitCode, 0);
  assert.equal(actual.stdout.length, 6);
  memory.open = async () => { throw new FsError("ENOTSUP"); };
  const unsupported = await run(["--random-source=/random", "/in"], undefined, undefined, { fs: memory });
  assert.equal(unsupported.exitCode, 1);
  assert.match(unsupported.stderr, /Operation not supported/);
});

test("owned byte argv preserve distinct invalid UTF-8 and embedded delimiters", async () => {
  const carrier = createCommandArguments(["-e", shellValueFromBytes(Uint8Array.of(255)), shellValueFromBytes(Uint8Array.of(254)), "x\ny", ""]);
  const actual = await run(carrier.args, undefined, undefined, { argumentValues: carrier });
  assert.equal(actual.exitCode, 0);
  assert.deepEqual([...actual.stdout].sort((left, right) => left - right), [10, 10, 10, 10, 10, 120, 121, 254, 255]);
});

test("input producer buffer reuse and finalization cannot corrupt records", async () => {
  const buffer = Buffer.alloc(2);
  const stdin: ByteSource = (async function* () {
    try {
      for (const text of ["a\n", "b\n", "c\n"]) { buffer.write(text); yield buffer; }
    } finally { buffer.fill(0); }
  })();
  const actual = await run([`--random-source=${randomPath}`], undefined, undefined, { stdin });
  assert.deepEqual(actual.stdout.toString().trim().split("\n").sort(), ["a", "b", "c"]);
});

for (const args of [["-re", "x"], ["-re", "x", "-n1000000000000000"], ["-ri0-18446744073709551614"], ["-i0-18446744073709551614", "-n500000"]]) {
  test(`cooperative timer cancellation ${args}`, { timeout: 1500 }, async () => {
    const controller = new AbortController();
    const reason = new Error("cancel shuf");
    const timer = setTimeout(() => controller.abort(reason), 5);
    try {
      await assert.rejects(run(args, undefined, undefined, { signal: controller.signal, stdout: { async write() {} } }), error => error === reason);
    } finally { clearTimeout(timer); }
  });
}

test("cancellation survives errno-shaped reasons and blocked writes", async () => {
  const controller = new AbortController();
  const reason = new FsError("ENOENT");
  await assert.rejects(run(["-re", "x"], undefined, undefined, {
    signal: controller.signal,
    stdout: { async write() { controller.abort(reason); return new Promise(() => {}); } },
  }), error => error === reason);
});

test("Math.random is never used", async () => {
  const original = Math.random;
  Math.random = () => { throw new Error("insecure randomness"); };
  try {
    const actual = await run(["-i0-99", "-n20"]);
    assert.equal(actual.exitCode, 0);
    assert.equal(new Set(actual.stdout.toString().trim().split("\n")).size, 20);
  } finally { Math.random = original; }
});

test("resource limits are validated, bounded and configurable", async () => {
  assert.throws(() => createShufCommand({ maxSampleSize: 0 }), RangeError);
  assert.doesNotThrow(() => createShufCommand({ maxInputBytes: Infinity }));
  const capture: Uint8Array[] = [];
  const context: CommandContext = {
    command: "shuf", args: ["-i0-18446744073709551614"], cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected output"); } },
    stderr: { async write(bytes) { capture.push(new Uint8Array(bytes)); } },
  };
  assert.equal((await createShufCommand({ maxSampleSize: 3 }).execute(context)).exitCode, 1);
  assert.equal(Buffer.concat(capture).toString(), "shuf: maxSampleSize limit exceeded\n");
});

test("GNU unknown-size reservoir read errors retain read-error diagnostics", async () => {
  const stdin: ByteSource = (async function* () { yield Buffer.from("a\n"); throw new FsError("EIO"); })();
  const result = await run(["-n1", `--random-source=${randomPath}`], undefined, undefined, { stdin });
  assert.equal(result.stderr, "shuf: read error: Input/output error\n");
});

test("cancellation waits for cooperative source cleanup", async () => {
  const controller = new AbortController();
  const reason = new Error("source cancelled");
  let closed = false;
  const stdin: ByteSource = {
    [Symbol.asyncIterator]() {
      return {
        async next() { controller.abort(reason); return { done: false, value: Buffer.from("a\n") }; },
        async return() { await new Promise<void>(resolve => setImmediate(resolve)); closed = true; return { done: true, value: undefined }; },
      };
    },
  };
  await assert.rejects(run([], undefined, undefined, { stdin, signal: controller.signal }), error => error === reason);
  assert.equal(closed, true);
});

test("entropy failures are not replaced by insecure fallback", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/random", entropy);
  fs.read = async () => { throw new FsError("EIO"); };
  const actual = await run(["-e", "a", "b", "--random-source=/random"], undefined, undefined, { fs: fs });
  assert.equal(actual.exitCode, 1);
  assert.equal(actual.stderr, "shuf: '/random': read error: Input/output error\n");
});

test("retained entropy is copied before the producer advances", async context => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/random", entropy);
  const chunk = Buffer.alloc(1), release = fs.release;
  fs.read = async (_ino, _handle, position) => {
    if (position >= BigInt(entropy.length)) return new Uint8Array();
    chunk[0] = entropy[Number(position)]!; return chunk;
  };
  fs.release = async (...args) => { chunk.fill(0); await release(...args); };
  const args = ["-i0-9999999999999", "-n20"];
  const actual = await run(["--random-source=/random", ...args], undefined, undefined, { fs: fs });
  await context.test("GNU retained entropy selection", nativeOptions, async () => {
    assert.deepEqual(actual.stdout, (await native([`--random-source=${randomPath}`, ...args])).stdout);
  });
});

test("all 255 accepted one-byte values produce exactly uniform three-way choices", async () => {
  const counts = [0, 0, 0];
  for (let value = 0; value < 255; value++) {
    const actual = await run([`--random-source=${randomPath}`, "-i0-2", "-n1"], undefined, Uint8Array.of(value));
    const chosen = Number(actual.stdout.toString().trim());
    assert.equal(actual.exitCode, 0);
    counts[chosen] = counts[chosen]! + 1;
  }
  assert.deepEqual(counts, [85, 85, 85]);
  const rejected = await run([`--random-source=${randomPath}`, "-i0-2", "-n1"], undefined, Uint8Array.of(255, 2));
  assert.equal(rejected.stdout.toString(), "2\n");
});

test("large regular-file sampling uses the GNU reservoir threshold", async context => {
  const fs = createMemoryFuseFileSystem();
  const large = Buffer.alloc(8 * 1024 * 1024 + 1, 120);
  large[large.length - 1] = 10;
  const input = Buffer.concat([large, Buffer.from("tail\n")]);
  await writeFuseFile(fs, "/large", input);
  const zeroEntropy = new Uint8Array(32);
  await writeFuseFile(fs, "/random", zeroEntropy);
  const actual = await run(["--random-source=/random", "-n1", "/large"], undefined, undefined, { fs: fs });
  assert.equal(actual.exitCode, 0);
  await context.test("GNU reservoir selection", nativeOptions, async () => {
    const expected = await native([`--random-source=${randomPath}`, "-n1"], input, zeroEntropy);
    assert.deepEqual(actual.stdout, expected.stdout);
  });
});

test("VFS symlink/parent components are not lexically erased", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/a");
  await mkdirFusePath(fs, "/b/sub", { recursive: true });
  await symlinkFusePath(fs, "/b/sub", "/a/link");
  await writeFuseFile(fs, "/a/in", Buffer.from("wrong\n"));
  await writeFuseFile(fs, "/b/in", Buffer.from("right\n"));
  const result = await run(["link/../in", "-o", "link/../out"], undefined, undefined, { fs: fs, cwd: "/a" });
  assert.equal(result.exitCode, 0);
  assert.equal(Buffer.from(await readFuseFile(fs, "/b/out")).toString(), "right\n");
});

test("secure system entropy is used and its failure is propagated", async context => {
  const failure = new Error("secure entropy unavailable");
  const mock = context.mock.method(globalThis.crypto, "getRandomValues", () => { throw failure; });
  try {
    await assert.rejects(run(["-i0-9", "-n1"]), error => error === failure);
    assert.equal(mock.mock.callCount(), 1);
    assert.equal(mock.mock.calls[0]!.this, globalThis.crypto);
    const seed = mock.mock.calls[0]!.arguments[0];
    assert.ok(seed instanceof Uint8Array);
    assert.equal(seed.length, 4096);
  } finally { mock.mock.restore(); }
});

test("GNU broken output pipe terminates repeat with status 141 and no diagnostic", async context => {
  const args = ["-re", "x"];
  const actual = await run(args, undefined, undefined, { stdout: { async write() { throw new FsError("EPIPE"); } } });
  assert.equal(actual.exitCode, 141);
  assert.equal(actual.stderr, "");
  await context.test("GNU broken pipe status", nativeOptions, async () => {
    const expected = await native(args, undefined, undefined, undefined, undefined, true);
    assert.equal(expected.exitCode, 141);
    assert.equal(actual.exitCode, expected.exitCode);
    assert.equal(actual.stderr, expected.stderr);
  });
});

test("empty stdin chunks remain timer-cancellable", { timeout: 1500 }, async () => {
  const controller = new AbortController(), reason = new Error("stop empty chunks");
  let closed = false;
  const stdin: ByteSource = (async function* () {
    try { while (true) yield new Uint8Array(); }
    finally { closed = true; }
  })();
  const timer = setTimeout(() => controller.abort(reason), 5);
  try {
    await assert.rejects(run([], undefined, undefined, { stdin, signal: controller.signal }), error => error === reason);
    assert.equal(closed, true);
  } finally { clearTimeout(timer); }
});

test("empty native entropy reaches EOF and releases the handle", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/random", new Uint8Array());
  const release = fs.release; let closed = 0;
  fs.release = async (...args) => { closed++; await release(...args); };
  const result = await run(["--random-source=/random", "-i0-9", "-n1"], undefined, undefined, { fs: fs });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /end of file/u);
  assert.equal(closed, 1);
});

test("repeat cancellation preserves a completed file write", async () => {
  const controller = new AbortController();
  const reason = new Error("stop output file");
  const fs = createMemoryFuseFileSystem();
  const write = fs.write!;
  let completed = new Uint8Array();
  fs.write = async (ino, handle, offset, bytes, options) => {
    const count = await write(ino, handle, offset, bytes, options);
    if (count) { completed = bytes.slice(0, count); controller.abort(reason); }
    return count;
  };
  await assert.rejects(run(["-re", "x", "-o/result"], undefined, undefined, { fs: fs, signal: controller.signal }), error => error === reason);
  assert.ok(completed.length > 0);
  assert.deepEqual(await readFuseFile(fs, "/result"), completed);
});

test("Shell closes an infinite upstream repeat when the downstream consumer finishes", { timeout: 1500 }, async () => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("pipeline did not close")), 1000);
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(shufCommands());
  shell.register({
    name: "take",
    async execute(context) {
      for await (const chunk of context.stdin) {
        await context.stdout.write(chunk.subarray(0, chunk.indexOf(10) + 1));
        break;
      }
      return { exitCode: 0 };
    },
  });
  try {
    const result = await shell.exec("shuf -re x | take", { signal: controller.signal });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "x\n");
    assert.equal(result.stderr, "");
  } finally { clearTimeout(timer); }
});

test("dash output/random-source names are VFS files rather than standard streams", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/-", entropy);
  const result = await run(["-e", "a", "b", "c", "--random-source=-", "-o-"], undefined, undefined, { fs: fs });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout.length, 0);
  assert.equal(Buffer.from(await readFuseFile(fs, "/-")).toString(), "b\na\nc\n");
});

test("shuf streams range permutations into stdout budget without prebuilding full sample array", async () => {
  let writtenBytes = 0;
  let writeCount = 0;
  const budgetError = new Error("maxOutputBytes limit exceeded");
  const context: CommandContext = {
    command: "shuf",
    args: ["-i1-1000000", "-n200000"],
    cwd: "/",
    env: {},
    fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: {
      async write(bytes) {
        writeCount++;
        writtenBytes += bytes.byteLength;
        if (writtenBytes > 1024) throw budgetError;
      },
    },
    stderr: { async write() {} },
  };
  await assert.rejects(async () => createShufCommand().execute(context), error => error === budgetError);
  assert.ok(writeCount < 512, `expected stdout budget to stop shuf early, got ${writeCount} writes`);
});

test("shuf samples stdin beyond the former million-line ceiling", async () => {
  const result = await run(["-n", "1"], Buffer.from("x\n".repeat(1024 * 1024 + 1)));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString(), "x\n");
  assert.equal(result.stderr, "");
});
