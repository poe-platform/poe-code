import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 output: mono s16le at 8 kHz, 0.5 linear gain.
const recordings: { case: { name: string; inputHex: string; args: string[] }; reference: { hex: string; tags: string } }[] =
  JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-firequalizer-dump.json.gz", import.meta.url))).toString());

for (const { case: input, reference } of recordings) test(`bundled ${input.name} writes the complete impulse and frequency tables`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from(input.inputHex, "hex"));
  let stderr = "", reserved = 0, checks = 0;
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: input.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    checkBudget() { checks++; },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), reference.hex);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/tags")), reference.tags);
  assert.equal(Buffer.from(await readFuseFile(fs, "/in")).toString("hex"), input.inputHex);
  assert.ok(checks > 1);
  assert.equal(reserved, 0);
});

for (const boundary of ["dump only", "one byte short", "exact"]) {
  test(`bundled firequalizer charges dump and PCM writes together: ${boundary}`, async t => {
    const { case: input, reference } = recordings[0]!;
    const dumpBytes = Buffer.byteLength(reference.tags);
    const totalBytes = dumpBytes + reference.hex.length / 2;
    const maxFileBytes = boundary === "dump only" ? dumpBytes - 1 : totalBytes - (boundary === "one byte short" ? 1 : 0);
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(input.inputHex, "hex"));
    let stderr = "", reserved = 0;
    const result = await createFfmpegCommand({ limits: { maxFileBytes } }).execute({
      command: "ffmpeg", args: input.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    if (boundary === "exact") {
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/tags")), reference.tags);
      assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), reference.hex);
    } else {
      assert.notEqual(result.exitCode, 0);
      assert.ok(stderr.includes("file write limit exceeded"), stderr);
    }
    assert.equal(reserved, 0);
  });
}

test("bundled firequalizer refuses memory before allocating dump or frame buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const { case: input } = recordings[0]!;
  await writeFuseFile(fs, "/in", Buffer.from(input.inputHex, "hex"));
  await writeFuseFile(fs, "/tags", new TextEncoder().encode("KEEP"));
  const reason = new Error("firequalizer memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: input.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/tags")), "KEEP");
  await assert.rejects(readFuseFile(fs, "/out"));
});

for (const stop of ["cancel", "budget"]) test(`bundled firequalizer preserves its dump and releases memory on active ${stop}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const { case: input, reference } = recordings[0]!;
  await writeFuseFile(fs, "/in", Buffer.from(input.inputHex, "hex"));
  const controller = new AbortController();
  const reason = new Error(`stop firequalizer dump: ${stop}`);
  let reserved = 0, writes = 0;
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: [...input.args.slice(0, -1), "pipe:1"], fs, cwd: "/", env: {},
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
    stdin: (async function* () {})(),
    stdout: { async write(bytes) {
      assert.ok(bytes.length > 0);
      assert.ok(reserved > 0);
      writes++;
      if (stop === "cancel") controller.abort(reason);
    } },
    stderr: { async write() {} },
    checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  })), error => error === reason);
  assert.ok(writes > 0);
  assert.equal(reserved, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/tags")), reference.tags);
});
