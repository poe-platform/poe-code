import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, renameFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createTacCommand, type TacLimits } from "./index.js";

async function run(fs: CommandContext["fs"], args = ["/input"], limits: Partial<TacLimits> = {}, context: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const decoder = new TextDecoder();
  const values = createCommandArguments(args);
  const result = await createTacCommand({ limits }).execute({
    command: "tac", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += decoder.decode(bytes, { stream: true }); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...context,
  });
  return { ...result, stdout: stdout + decoder.decode(), stderr };
}

async function measuredFile(input: string) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode(input));
  const reads: { offset: bigint; requested: number; size: number }[] = [];
  const read = fs.read.bind(fs), release = fs.release.bind(fs);
  let releases = 0;
  fs.read = async (ino, fh, offset, requested, controls) => {
    const bytes = await read(ino, fh, offset, requested, controls);
    reads.push({ offset, requested, size: bytes.length });
    return bytes;
  };
  fs.release = async (...args) => { releases++; await release(...args); };
  return { fs, reads, releases: () => releases };
}

for (const records of [10_000, 100_000]) {
  test(`tac stops backward reads when a consumer closes on a ${records * 52}-byte file`, async () => {
    const record = "x".repeat(51) + "\n";
    const input = record.repeat(records);
    const { fs, reads, releases } = await measuredFile(input);
    let first = "";
    const result = await run(fs, ["/input"], {}, { stdout: { async write(bytes) {
      first ||= new TextDecoder().decode(bytes).slice(0, 52);
      throw new FsError("EPIPE");
    } } });
    assert.equal(result.exitCode, 141);
    assert.equal(result.stderr, "");
    assert.equal(first, record);
    assert.ok(reads.reduce((sum, read) => sum + read.size, 0) <= 65_536, JSON.stringify(reads, (_, value) => typeof value === "bigint" ? String(value) : value));
    assert.equal(releases(), 1);
    assert.deepEqual(await readFuseFile(fs, "/input"), new TextEncoder().encode(input));
  });
}

for (const size of [1_048_576, 8_388_608]) {
  test(`tac stops snapshot reads after accepting output and closing the consumer in a ${size}-byte file`, async () => {
    const input = "START\n" + "x".repeat(size - 11) + "\nEND\n";
    const { fs, reads, releases } = await measuredFile(input);
    const consumer = new AbortController(), invocation = new AbortController();
    const writes: string[] = [];
    let readsAfterClose = 0;
    const read = fs.read.bind(fs);
    fs.read = (...args) => {
      if (consumer.signal.aborted) readsAfterClose++;
      return read(...args);
    };
    const write = async (bytes: Uint8Array) => {
      consumer.signal.throwIfAborted();
      writes.push(new TextDecoder().decode(bytes));
      consumer.abort(new FsError("EPIPE"));
    };
    const result = await run(fs, ["/input"], {}, {
      signal: invocation.signal,
      stdout: { write, ownedOutput: { write, consumerClosed: consumer.signal } },
    });
    assert.equal(result.exitCode, 141);
    assert.equal(result.stderr, "");
    assert.deepEqual(writes, ["END\n"]);
    assert.equal(invocation.signal.aborted, false);
    assert.equal(releases(), 1);
    assert.equal(readsAfterClose, 0);
    assert.deepEqual(reads, [{ offset: BigInt(size - 65_536), requested: 65_536, size: 65_536 }]);
  });

  test(`tac emits a completed final record before scanning a long preceding record in a ${size}-byte file`, async () => {
    const input = "START\n" + "x".repeat(size - 11) + "\nEND\n";
    const { fs, reads, releases } = await measuredFile(input);
    const writes: string[] = [];
    const result = await run(fs, ["/input"], {}, { stdout: { async write(bytes) {
      writes.push(new TextDecoder().decode(bytes));
      throw new FsError("EPIPE");
    } } });
    assert.equal(result.exitCode, 141);
    assert.equal(result.stderr, "");
    assert.deepEqual(reads, [{ offset: BigInt(size - 65_536), requested: 65_536, size: 65_536 }]);
    assert.deepEqual(writes, ["END\n"]);
    assert.equal(releases(), 1);
  });
}

test("tac batches completed records within a reverse window before reading the next", async () => {
  const { fs, reads, releases } = await measuredFile("x".repeat(131_072) + "\nfirst\nsecond\nthird\n");
  const writes: string[] = [];
  const result = await run(fs, ["/input"], {}, { stdout: { async write(bytes) {
    writes.push(new TextDecoder().decode(bytes));
    throw new FsError("EPIPE");
  } } });
  assert.equal(result.exitCode, 141);
  assert.equal(result.stderr, "");
  assert.deepEqual(writes, ["third\nsecond\nfirst\n"]);
  assert.equal(reads.length, 1);
  assert.equal(reads[0]!.size, 65_536);
  assert.equal(releases(), 1);
});

// Compact recorded GNU tac results; small windows force separators and records
// across read boundaries without invoking a native reference tool in tests.
for (const [separator, input, after, before] of [
  ["\n", "", "", ""],
  ["\n", "one", "one", "one"],
  ["\n", "one\ntwo\n", "two\none\n", "\n\ntwoone"],
  ["\n", "one\ntwo", "twoone\n", "\ntwoone"],
  ["::", "::a::::b::", "b::::a::::", "::::b::::a"],
  ["aba", "1ababa2aba3", "32aba1ababa", "aba3aba21ab"],
  ["é", "AéBéC", "CBéAé", "éCéBA"],
  ["", "a\0b\0", "b\0a\0", "\0\0ba"],
] as const) {
  for (const leading of [false, true]) test(`tac literal window boundaries ${JSON.stringify([separator, input, leading])}`, async () => {
    const { fs, reads, releases } = await measuredFile(input);
    const result = await run(fs, [...(leading ? ["-b"] : []), "-s", separator, "/input"], { maxChunkBytes: 1 });
    assert.deepEqual(result, { exitCode: 0, stdout: leading ? before : after, stderr: "" });
    assert.ok(reads.every(read => read.requested === 1));
    assert.equal(releases(), 1);
  });
}

for (const leading of [false, true]) test(`tac reverses long records and separators crossing 64 KiB windows: before=${leading}`, async () => {
  const a = "a".repeat(131_073), b = "b".repeat(65_534), c = "c".repeat(65_535);
  const { fs, reads } = await measuredFile(a + "::" + b + "::" + c);
  assert.deepEqual(await run(fs, [...(leading ? ["-b"] : []), "-s", "::", "/input"]), {
    exitCode: 0, stdout: leading ? "::" + c + "::" + b + a : c + b + "::" + a + "::", stderr: "",
  });
  assert.ok(reads[0]!.offset > 0n);
  assert.equal(reads.reduce((sum, read) => sum + read.size, 0), a.length + b.length + c.length + 4);
});

test("tac scans enough windows for a long final record before early closure", async () => {
  const last = "z".repeat(131_073);
  const { fs, reads, releases } = await measuredFile("x\n".repeat(100_000) + last);
  let first = "";
  assert.equal((await run(fs, ["/input"], {}, { stdout: { async write(bytes) {
    first ||= new TextDecoder().decode(bytes).slice(0, 52);
    throw new FsError("EPIPE");
  } } })).exitCode, 141);
  assert.equal(first, last.slice(0, 52));
  assert.equal(reads.reduce((sum, read) => sum + read.size, 0), 3 * 65_536);
  assert.equal(releases(), 1);
});

test("tac fills short reads and copies borrowed storage before reuse", async () => {
  const input = "first::" + "x".repeat(65_531) + "::last";
  const { fs, reads, releases } = await measuredFile(input);
  const read = fs.read.bind(fs), borrowed = new Uint8Array(127);
  fs.read = async (ino, fh, offset, size, controls) => {
    const bytes = await read(ino, fh, offset, Math.min(size, borrowed.length), controls);
    borrowed.set(bytes);
    return borrowed.subarray(0, bytes.length);
  };
  const totals: number[] = [];
  assert.deepEqual(await run(fs, ["-s", "::", "/input"], {}, {
    inputBudget: { maxBytes: input.length, check(total) { totals.push(total); } },
  }), { exitCode: 0, stdout: "last" + "x".repeat(65_531) + "::first::", stderr: "" });
  assert.equal(totals.at(-1), input.length);
  assert.equal(totals.length, reads.length);
  assert.equal(releases(), 1);
});

for (const capability of ["no-snapshot", "no-info", "unsupported-snapshot", "unsupported-info", "nonseekable"] as const) {
  test(`tac retains sequential fallback for ${capability}`, async () => {
    const { fs, reads } = await measuredFile("a\nb\n");
    if (capability === "no-snapshot") delete fs.openSnapshot;
    if (capability === "no-info") delete fs.fileInfo;
    if (capability === "unsupported-snapshot") fs.openSnapshot = async () => { throw new FsError("ENOTSUP"); };
    if (capability === "unsupported-info") fs.fileInfo = async () => { throw new FsError("ENOTSUP"); };
    if (capability === "nonseekable") fs.fileInfo = async () => ({ seekable: false });
    assert.deepEqual(await run(fs), { exitCode: 0, stdout: "b\na\n", stderr: "" });
    assert.equal(reads[0]!.offset, 0n);
    assert.equal(reads.at(-1)!.size, 0);
  });
}

test("tac keeps regex and repeated stdin fallback in operand order", async () => {
  const { fs, reads } = await measuredFile("a\nb\n");
  assert.deepEqual(await run(fs, ["-r", "-", "/input", "-"], {}, { stdin: toByteSource("c\nd\n") }), {
    exitCode: 0, stdout: "d\nc\nb\na\n", stderr: "",
  });
  assert.equal(reads.at(-1)!.size, 0);
});

for (const change of ["mutate", "replace"] as const) test(`tac retains snapshot identity and bytes on ${change}`, async () => {
  const { fs } = await measuredFile("a\nb\n");
  const snapshot = fs.openSnapshot!.bind(fs), read = fs.read.bind(fs);
  let retained: Awaited<ReturnType<typeof snapshot>> | undefined;
  fs.openSnapshot = async (ino, controls) => {
    retained = await snapshot(ino, controls);
    await writeFuseFile(fs, change === "mutate" ? "/input" : "/replacement", new TextEncoder().encode("changed"));
    if (change === "replace") await renameFusePath(fs, "/replacement", "/input");
    return retained;
  };
  fs.read = async (ino, handle, ...rest) => {
    assert.equal(handle, retained);
    return read(ino, handle, ...rest);
  };
  assert.deepEqual(await run(fs), { exitCode: 0, stdout: "b\na\n", stderr: "" });
});

for (const [limit, maximum, expected] of [
  ["maxInputBytes", 51, 1], ["maxInputBytes", 52, 0],
  ["maxRecordBytes", 25, 1], ["maxRecordBytes", 26, 0],
  ["maxOutputBytes", 51, 1], ["maxOutputBytes", 52, 0],
  ["maxSteps", 1, 1], ["maxFiles", 1, 1],
] as const) test(`tac enforces ${limit}=${maximum}`, async () => {
  const { fs, releases } = await measuredFile(("x".repeat(25) + "\n").repeat(2));
  const result = await run(fs, limit === "maxFiles" ? ["/input", "/input"] : ["/input"], { [limit]: maximum });
  assert.equal(result.exitCode, expected);
  assert.equal(result.stdout, expected ? "" : ("x".repeat(25) + "\n").repeat(2));
  assert.equal(result.stderr.includes("limit exceeded"), expected === 1);
  assert.equal(releases(), limit === "maxFiles" ? 0 : 1);
});

for (const args of [["/input", "-"], ["-", "/input"], ["/input", "/input"]]) {
  for (const maximum of [7, 8]) test(`tac shares input limits across ${JSON.stringify(args)} at ${maximum}`, async () => {
    const { fs } = await measuredFile("a\nb\n");
    const result = await run(fs, args, { maxInputBytes: maximum }, { stdin: toByteSource("c\nd\n") });
    assert.equal(result.exitCode, maximum === 7 ? 1 : 0);
    if (maximum === 8) assert.equal(result.stdout, args.map(arg => arg === "-" ? "d\nc\n" : "b\na\n").join(""));
  });
}

for (const operation of ["openSnapshot", "fileInfo", "getattr", "read"] as const) test(`tac reports ${operation} errors and continues operands`, async () => {
  const { fs, releases } = await measuredFile("a\nb\n");
  const original = fs[operation];
  Object.assign(fs, { [operation]: async () => {
    Object.assign(fs, { [operation]: original });
    throw new FsError("EACCES");
  } });
  const result = await run(fs, ["/input", "/input"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "b\na\n");
  assert.ok(result.stderr.includes("EACCES"));
  assert.ok(releases() >= 1);
});

for (const invalid of ["empty", "oversized"] as const) test(`tac rejects ${invalid} snapshot reads and releases the handle`, async () => {
  const { fs, releases } = await measuredFile("a\nb\n");
  fs.read = async (_ino, _fh, _offset, size) => new Uint8Array(invalid === "empty" ? 0 : size + 1);
  const result = await run(fs);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("EIO"));
  assert.equal(releases(), 1);
});

for (const phase of ["before", "open", "read"] as const) test(`tac cancellation during ${phase} cleans up`, async () => {
  const { fs, releases } = await measuredFile("a\nb\n");
  const controller = new AbortController();
  if (phase === "before") controller.abort();
  if (phase === "open") {
    const open = fs.openSnapshot!.bind(fs);
    fs.openSnapshot = async (...args) => { const handle = await open(...args); controller.abort(); return handle; };
  }
  if (phase === "read") {
    const read = fs.read.bind(fs);
    fs.read = async (...args) => { const bytes = await read(...args); controller.abort(); return bytes; };
  }
  await assert.rejects(run(fs, ["/input"], {}, { signal: controller.signal }), { name: "AbortError" });
  assert.equal(releases(), phase === "before" ? 0 : 1);
});

test("tac keeps batched output admission before an early consumer", async () => {
  const { fs, releases } = await measuredFile(("x".repeat(51) + "\n").repeat(100));
  let writes = 0;
  const result = await run(fs, ["/input"], { maxOutputBytes: 52 }, { stdout: { async write() { writes++; } } });
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("output limit exceeded"));
  assert.equal(writes, 0);
  assert.equal(releases(), 1);
});

test("tac enforces parent input admission on each short read", async () => {
  const { fs, releases } = await measuredFile("a\nb\n");
  const read = fs.read.bind(fs);
  fs.read = (ino, fh, offset, size, controls) => read(ino, fh, offset, Math.min(size, 1), controls);
  const totals: number[] = [];
  const result = await run(fs, ["/input"], {}, { inputBudget: { maxBytes: 2, check(total) {
    totals.push(total);
    if (total > 2) throw new FsError("EFBIG");
  } } });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(totals, [1, 2, 3]);
  assert.equal(result.stdout, "");
  assert.equal(releases(), 1);
});

for (const phase of ["open", "read"] as const) test(`tac cleanup waits for a pending ${phase} and releases exactly once`, async () => {
  const { fs, releases } = await measuredFile("a\nb\n");
  let resume!: () => void, started!: () => void;
  const pending = new Promise<void>(resolve => { resume = resolve; });
  const entered = new Promise<void>(resolve => { started = resolve; });
  if (phase === "open") {
    const open = fs.openSnapshot!.bind(fs);
    fs.openSnapshot = async (...args) => { const handle = await open(...args); started(); await pending; return handle; };
  } else {
    const read = fs.read.bind(fs);
    fs.read = async (...args) => { const bytes = await read(...args); started(); await pending; return bytes; };
  }
  let close!: () => void | Promise<void>;
  const running = run(fs, ["/input"], {}, { registerCleanup(cleanup) { close = cleanup; } });
  await entered;
  const closing = close();
  assert.equal(releases(), 0);
  resume();
  const result = await running;
  await closing;
  await close();
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(releases(), 1);
});

test("tac fully reverses a multi-window file without rereading its bytes", async () => {
  const records = Array.from({ length: 10_000 }, (_, index) => String(index).padStart(8, "0") + "x".repeat(43) + "\n");
  const input = records.join("");
  const { fs, reads, releases } = await measuredFile(input);
  assert.deepEqual(await run(fs), { exitCode: 0, stdout: records.reverse().join(""), stderr: "" });
  assert.equal(reads.reduce((sum, read) => sum + read.size, 0), input.length);
  assert.equal(releases(), 1);
});
