import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";
import { fixture, run } from "./helpers.js";

const input = Buffer.concat(Array.from({ length: 8 }, (_, i) =>
  Buffer.concat([Buffer.alloc(1024, 16 + 12 * i), Buffer.alloc(512, 128)])));
const args = ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv420p",
  "-video_size", "32x32", "-framerate", "4", "-i", "/in"];

function box(bytes: Buffer, type: string): Buffer {
  for (let offset = 0; offset < bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    assert.ok(size >= 8 && offset + size <= bytes.length, "valid MP4 box bounds");
    if (bytes.toString("ascii", offset + 4, offset + 8) === type) return bytes.subarray(offset + 8, offset + size);
    offset += size;
  }
  assert.fail(`missing ${type}`);
}

function video(bytes: Uint8Array) {
  let table: Buffer = Buffer.from(bytes);
  for (const type of ["moov", "trak", "mdia", "minf", "stbl"]) table = box(table, type);
  const samples = box(table, "stsz").readUInt32BE(8);
  const description = box(table, "stsd");
  assert.equal(description.toString("ascii", 12, 16), "avc1");
  const avcC = box(description.subarray(8 + 8 + 78), "avcC");
  const sps = avcC.subarray(8, 8 + avcC.readUInt16BE(6));
  // Remove the NAL header and emulation-prevention bytes before reading SPS syntax.
  const rbsp = sps.subarray(1).filter((byte, i) => !(byte === 3 && i >= 2 && sps[i] === 0 && sps[i - 1] === 0));
  let bit = 0;
  const read = (count: number): number => {
    assert.ok(bit + count <= rbsp.length * 8, "SPS bounds");
    let value = 0;
    while (count-- > 0) { value = value * 2 + ((rbsp[bit >> 3]! >> (7 - bit % 8)) & 1); bit++; }
    return value;
  };
  const ue = (): number => {
    let zeros = 0;
    while (read(1) === 0) { zeros++; assert.ok(zeros < 32, "bounded Exp-Golomb value"); }
    return 2 ** zeros - 1 + read(zeros);
  };
  const profile = read(8);
  read(16); // constraint flags and level_idc
  ue(); // seq_parameter_set_id
  if (profile === 100) {
    assert.equal(ue(), 1, "4:2:0 chroma");
    assert.equal(ue(), 0, "8-bit luma");
    assert.equal(ue(), 0, "8-bit chroma");
    read(1);
    assert.equal(read(1), 0, "default scaling lists");
  } else assert.ok([66, 77].includes(profile), `expected baseline, main or high profile: ${profile}`);
  ue(); // log2_max_frame_num_minus4
  const poc = ue();
  if (poc === 0) ue(); // log2_max_pic_order_cnt_lsb_minus4
  else assert.equal(poc, 2);
  return { samples, refs: ue() };
}

for (const codec of ["libx264", "h264"]) {
  test(`bundled ffmpeg ${codec} applies reference limits to each output's SPS`, async t => {
    const fs = await fixture({ "/in": input });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", [...args,
      "-c:v", codec, "-refs", "1", "-f", "mp4", "/reported.mp4",
      "-c:v", codec, "-bf", "0", "-refs", "1", "-f", "mp4", "/one.mp4",
      "-c:v", codec, "-bf", "0", "-refs", "5", "-f", "mp4", "/five.mp4",
      "-c:v", codec, "-bf", "0", "-f", "mp4", "/default.mp4"],
    { fs, cwd: "/", commands: [createFfmpegCommand()] });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(video(await readFuseFile(fs, "/reported.mp4")).samples, 8);
    assert.deepEqual(video(await readFuseFile(fs, "/one.mp4")), { samples: 8, refs: 1 });
    assert.deepEqual(video(await readFuseFile(fs, "/five.mp4")), { samples: 8, refs: 5 });
    assert.deepEqual(video(await readFuseFile(fs, "/default.mp4")), { samples: 8, refs: 3 });
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}

for (const value of ["invalid", "", "2147483648"]) {
  test(`bundled ffmpeg rejects invalid -refs ${JSON.stringify(value)} without replacing output`, async t => {
    const fs = await fixture({ "/in": input, "/out": "KEEP" });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", [...args, "-c:v", "libx264", "-refs", value, "-f", "mp4", "/out"],
      { fs, cwd: "/", commands: [createFfmpegCommand()] });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("refs"), result.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "KEEP");
  });
}

test("bundled ffmpeg rejects missing refs before replacing output", async t => {
  const fs = await fixture({ "/in": input, "/out": "KEEP" });
  t.after(() => fs.destroy());
  const result = await run("ffmpeg", [...args, "-c:v", "libx264", "-f", "mp4", "/out", "-refs"],
    { fs, cwd: "/", commands: [createFfmpegCommand()] });
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("refs"), result.stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "KEEP");
});

test("bundled ffmpeg retains frame and input limits with explicit references", async t => {
  const fs = await fixture({ "/in": input });
  t.after(() => fs.destroy());
  const encode = [...args, "-c:v", "libx264", "-refs", "1", "-bf", "0", "-frames:v", "4", "-f", "mp4", "/out"];
  const result = await run("ffmpeg", encode, { fs, cwd: "/", commands: [createFfmpegCommand()] });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(video(await readFuseFile(fs, "/out")), { samples: 4, refs: 1 });
  const limited = await run("ffmpeg", encode, { fs, cwd: "/", commands: [createFfmpegCommand({ limits: { maxInputBytes: 1024 } })] });
  assert.notEqual(limited.exitCode, 0);
  assert.ok(limited.stderr.includes("input limit exceeded"), limited.stderr);
});
