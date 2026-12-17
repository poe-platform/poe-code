import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, type CommandContext } from "safe-bash-contracts";
import { createGhInput } from "./input.js";
import { DEFAULT_GH_LIMITS } from "./types.js";

function context(fs: CommandContext["fs"], stdin = ""): CommandContext {
  return {
    command: "gh", args: [], cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () { yield new TextEncoder().encode(stdin); })(),
    stdout: { async write() {} }, stderr: { async write() {} },
  };
}

test("rejects oversized files before reading and retains swallowed budget failure", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/large", new TextEncoder().encode("12345"));
  fs.read = async () => assert.fail("oversized file was materialized");
  const input = createGhInput(context(fs), { ...DEFAULT_GH_LIMITS, maxInputBytes: 4 });
  await assert.rejects(readFuseFile(input.fs, "/large"), /input byte limit exceeded/u);
  assert.throws(input.assertWithinLimits, /input byte limit exceeded/u);
});

test("stdin is memoized and byte accounting includes repeated file reads", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new TextEncoder().encode("ab"));
  const input = createGhInput(context(fs, "cd"), { ...DEFAULT_GH_LIMITS, maxInputBytes: 4, maxFiles: 1 });
  assert.equal(new TextDecoder().decode(await input.readStdinBytes()), "cd");
  assert.equal(await input.readStdinBytes(), await input.readStdinBytes());
  await readFuseFile(input.fs, "/file");
  await assert.rejects(readFuseFile(input.fs, "/file"), /input byte limit exceeded/u);
});

test("missing optional files do not consume the file budget", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new Uint8Array());
  const input = createGhInput(context(fs), { ...DEFAULT_GH_LIMITS, maxFiles: 1 });
  await assert.rejects(readFuseFile(input.fs, "/missing"));
  await readFuseFile(input.fs, "/file");
  input.assertWithinLimits();
});

test("Git worktree traversal shares input byte and file limits", async () => {
  const { readWorktreeFiles } = await import("./git-vfs.js");
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/repo/src", { recursive: true });
  await writeFuseFile(fs, "/repo/a", new TextEncoder().encode("ab"));
  await writeFuseFile(fs, "/repo/src/b", new TextEncoder().encode("cd"));
  for (const limits of [{ maxInputBytes: 3 }, { maxFiles: 1 }]) {
    const ctx = context(fs);
    const input = createGhInput(ctx, { ...DEFAULT_GH_LIMITS, ...limits });
    await assert.rejects(readWorktreeFiles(input.fs, "/repo", ctx.signal), /limit exceeded/u);
  }
});


test("stdin snapshots reused buffers before the next chunk and EOF", async () => {
  for (const [size, width] of [[0, 1], [1, 1], [9, 3], [8193, 1], [65537, 65536]] as const) {
    const expected = Uint8Array.from({ length: size }, (_, i) => i % 256);
    const buffer = new Uint8Array(65536);
    let reads = 0;
    const ctx = context(createMemoryFuseFileSystem());
    const stdin = (async function* () {
      reads++;
      for (let offset = 0; offset < expected.length; offset += width) {
        const chunk = expected.subarray(offset, offset + width);
        buffer.set(chunk);
        yield buffer.subarray(0, chunk.length);
        yield new Uint8Array();
      }
      buffer.fill(255);
    })();
    const input = createGhInput({ ...ctx, stdin }, { ...DEFAULT_GH_LIMITS, maxInputBytes: expected.length });
    assert.equal(reads, 0);
    const pending = input.readStdinBytes();
    assert.equal(input.readStdinBytes(), pending);
    const actual = await pending;
    assert.deepEqual(actual, expected);
    assert.equal(await input.readStdinBytes(), actual);
    assert.equal(reads, 1);
    assert.notEqual(actual.buffer, buffer.buffer);
    assert.equal(actual.buffer.byteLength, expected.length);
  }
});

test("stdin failures stay memoized and close the producer", async () => {
  for (const failProducer of [false, true]) {
    const failure = new Error("producer failed");
    const ctx = context(createMemoryFuseFileSystem());
    let closed = false;
    const stdin = (async function* () {
      try {
        yield Uint8Array.of(1);
        if (failProducer) throw failure;
        yield Uint8Array.of(2);
        assert.fail("read past the input budget");
      } finally {
        closed = true;
      }
    })();
    const input = createGhInput({ ...ctx, stdin }, { ...DEFAULT_GH_LIMITS, maxInputBytes: 1 });
    const pending = input.readStdinBytes();
    await assert.rejects(pending, failProducer ? failure : /input byte limit exceeded/u);
    assert.equal(closed, true);
    assert.equal(input.readStdinBytes(), pending);
    if (!failProducer) assert.throws(input.assertWithinLimits, /input byte limit exceeded/u);
  }
});
