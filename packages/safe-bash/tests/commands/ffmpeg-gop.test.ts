import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";
import { fixture, run } from "./helpers.js";

const input = Buffer.concat(Array.from({ length: 8 }, (_, i) =>
  Buffer.concat([Buffer.alloc(1024, 16 + 12 * i), Buffer.alloc(512, 128)])));
const args = ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv420p",
  "-video_size", "32x32", "-framerate", "4", "-i", "/in"];

function box(bytes: Buffer, type: string): Buffer | undefined {
  for (let offset = 0; offset < bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    assert.ok(size >= 8 && offset + size <= bytes.length, "valid MP4 box bounds");
    if (bytes.toString("ascii", offset + 4, offset + 8) === type) return bytes.subarray(offset + 8, offset + size);
    offset += size;
  }
  return undefined;
}

function syncSamples(bytes: Uint8Array, count = 8) {
  let table: Buffer = Buffer.from(bytes);
  for (const type of ["moov", "trak", "mdia", "minf", "stbl"]) {
    const child = box(table, type);
    assert.ok(child, `missing ${type}`);
    table = child;
  }
  const sizes = box(table, "stsz");
  assert.ok(sizes, "missing sample sizes");
  assert.equal(sizes.readUInt32BE(8), count, "all video samples retained");
  const sync = box(table, "stss");
  // ISO BMFF omits stss when every sample is a sync sample.
  return sync
    ? Array.from({ length: sync.readUInt32BE(4) }, (_, i) => sync.readUInt32BE(8 + i * 4))
    : Array.from({ length: count }, (_, i) => i + 1);
}

for (const codec of ["libx264", "h264"]) {
  test(`bundled ffmpeg ${codec} bounds GOPs independently for each output`, async t => {
    const fs = await fixture({ "/in": input });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", [...args,
      "-c:v", codec, "-g", "1", "-f", "mp4", "/all.mp4",
      "-c:v", codec, "-g", "3", "-f", "mp4", "/three.mp4",
      "-c:v", codec, "-f", "mp4", "/default.mp4"],
    { fs, cwd: "/", commands: [createFfmpegCommand()] });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(syncSamples(await readFuseFile(fs, "/all.mp4")), [1, 2, 3, 4, 5, 6, 7, 8]);
    const keys = syncSamples(await readFuseFile(fs, "/three.mp4"));
    assert.equal(keys[0], 1);
    const ends = [...keys.slice(1), 9];
    assert.ok(keys.every((key, i) => ends[i]! - key <= 3), `GOPs bounded by three: ${keys}`);
    assert.ok(keys.length < 8, "-g 1 does not leak into the next output");
    assert.deepEqual(syncSamples(await readFuseFile(fs, "/default.mp4")), [1]);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}

for (const value of ["invalid", "", "2147483648"]) {
  test(`bundled ffmpeg rejects invalid -g ${value} without replacing output`, async t => {
    const fs = await fixture({ "/in": input, "/out": "keep" });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", [...args, "-c:v", "libx264", "-g", value, "-f", "mp4", "/out"],
      { fs, cwd: "/", commands: [createFfmpegCommand()] });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("g"), result.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "keep");
  });
}

test("bundled ffmpeg rejects a missing GOP size before writing output", async t => {
  const fs = await fixture({ "/in": input, "/out": "keep" });
  t.after(() => fs.destroy());
  const result = await run("ffmpeg", [...args, "-c:v", "libx264", "-f", "mp4", "/out", "-g"],
    { fs, cwd: "/", commands: [createFfmpegCommand()] });
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("option 'g'"), result.stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "keep");
});

test("bundled ffmpeg keeps frame and input limits with a GOP size", async t => {
  const fs = await fixture({ "/in": input });
  t.after(() => fs.destroy());
  const encode = [...args, "-c:v", "libx264", "-g", "3", "-frames:v", "4", "-f", "mp4", "/out"];
  const result = await run("ffmpeg", encode, { fs, cwd: "/", commands: [createFfmpegCommand()] });
  assert.equal(result.exitCode, 0, result.stderr);
  const keys = syncSamples(await readFuseFile(fs, "/out"), 4);
  assert.equal(keys[0], 1);
  assert.ok(keys.length >= 2, "four frames require at least two GOPs");
  const limited = await run("ffmpeg", encode, { fs, cwd: "/",
    commands: [createFfmpegCommand({ limits: { maxInputBytes: 1024 } })] });
  assert.notEqual(limited.exitCode, 0);
  assert.ok(limited.stderr.includes("input limit exceeded"), limited.stderr);
});
