import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { mkdirFusePath, readlinkFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { collect } from "safe-bash-io-engine/internal";
import { decodedContext, decodedInput } from "./decoded-input.js";

const plain = Buffer.from("hi\n");
const gzip = gzipSync(plain);
test("decoded contexts select raw or strict gzip inputs without changing source files", async () => {
  const fs = createMemoryFuseFileSystem();
  const context: CommandContext = {
    command: "zcmp", args: [], fs, cwd: "/", env: {}, stdin: toByteSource(gzip),
    signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write() {} },
  };
  const decoded = decodedContext(context, {}, name => name.endsWith(".bin") ? "raw" : "strict");
  try {
    await writeFuseFile(fs, "/data.bin", gzip);
    await writeFuseFile(fs, "/data.gz", gzip);
    await writeFuseFile(fs, "/plain.gz", plain);
    assert.deepEqual(await readFuseFile(decoded.fs, "/data.bin"), new Uint8Array(gzip));
    assert.deepEqual(await readFuseFile(decoded.fs, "/data.gz"), new Uint8Array(plain));
    await assert.rejects(readFuseFile(decoded.fs, "/plain.gz"), /not in gzip format/);
    assert.deepEqual(await collect(decoded.stdin, context.signal), new Uint8Array(plain));
    assert.deepEqual(await readFuseFile(fs, "/data.gz"), new Uint8Array(gzip));
  } finally { await decoded.fs.destroy(); await fs.destroy(); }
});

test("raw inputs share the decoded byte budget with gzip inputs", async () => {
  const fs = createMemoryFuseFileSystem();
  const context: CommandContext = {
    command: "zcmp", args: [], fs, cwd: "/", env: {}, stdin: toByteSource(""),
    signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write() {} },
  };
  try {
    await writeFuseFile(fs, "/data.bin", gzip);
    await writeFuseFile(fs, "/data.gz", gzip);
    const read = decodedInput(context, { maxDecodedBytes: gzip.length + plain.length - 1 }, name => name.endsWith(".bin") ? "raw" : "strict");
    assert.deepEqual(await collect(read("/data.bin"), context.signal), new Uint8Array(gzip));
    await assert.rejects(collect(read("/data.gz"), context.signal), /decompression decoded byte limit exceeded/);
    const automatic = decodedInput(context, {});
    assert.deepEqual(await collect(automatic("/data.bin"), context.signal), new Uint8Array(plain));
  } finally { await fs.destroy(); }
});

test("decoded contexts preserve raw links without reading targets when following is disabled", async () => {
  const fs = createMemoryFuseFileSystem();
  const context: CommandContext = {
    command: "zdiff", args: [], fs, cwd: "/", env: {}, stdin: toByteSource(""),
    signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write() {} },
  };
  const decoded = decodedContext(context, { maxDecodedBytes: plain.length }, name => name.endsWith(".gz") ? "auto" : "raw", () => false);
  try {
    await writeFuseFile(fs, "/data", gzip);
    await symlinkFusePath(fs, "data", "/raw");
    await symlinkFusePath(fs, "missing", "/dangling");
    await symlinkFusePath(fs, "data", "/data.gz");
    assert.equal(await readlinkFusePath(decoded.fs, "/raw"), "data");
    assert.equal(await readlinkFusePath(decoded.fs, "/dangling"), "missing");
    assert.deepEqual(await readFuseFile(decoded.fs, "/data.gz"), new Uint8Array(plain));
    assert.deepEqual(await readFuseFile(fs, "/data"), new Uint8Array(gzip));
  } finally { await decoded.fs.destroy(); await fs.destroy(); }
});

test("decoded contexts follow parent links without changing operand decoding", async () => {
  const fs = createMemoryFuseFileSystem();
  const context: CommandContext = {
    command: "zdiff", args: [], fs, cwd: "/", env: {}, stdin: toByteSource(""),
    signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write() {} },
  };
  const decoded = decodedContext(context, {}, name => name === "/alias/data.gz" ? "auto" : "raw", name => name === "/alias");
  try {
    await mkdirFusePath(fs, "/directory");
    await writeFuseFile(fs, "/directory/data.gz", gzip);
    await symlinkFusePath(fs, "directory", "/alias");
    assert.deepEqual(await readFuseFile(decoded.fs, "/alias/data.gz"), new Uint8Array(plain));
  } finally { await decoded.fs.destroy(); await fs.destroy(); }
});


test("decoded seek storage rejects denied working memory before reading or publishing", async () => {
  const core = createMemoryFuseFileSystem();
  await writeFuseFile(core, "/a", new TextEncoder().encode("admission"));
  await writeFuseFile(core, "/b", new TextEncoder().encode("admission"));
  const reason = new Error("working memory denied");
  let reads = 0, reserves = 0;
  const fs = { ...core, async read(...args: Parameters<typeof core.read>) { reads++; return core.read(...args); } };
  const decoded = decodedContext({
    command: "zcmp", args: [], fs, cwd: "/", env: {}, stdin: toByteSource(""),
    signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write() {} },
    memoryBudget: { reserve() { reserves++; throw reason; } },
  }, {});
  try {
    for (const name of ["/a", "/a", "/b"]) {
      await assert.rejects(readFuseFile(decoded.fs, name), error => error === reason);
    }
    assert.equal(reads, 0);
    assert.equal(reserves, 2, "failed and concurrent same-path loads share their result");
  } finally { await decoded.fs.destroy(); await core.destroy(); }
});
