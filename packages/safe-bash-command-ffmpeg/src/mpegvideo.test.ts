import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, type MediaResourceLimits } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { parseMpegVideo } from "./mpegvideo.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recording: ten 32x32 intra pictures at 25 fps.
const input = readFileSync(new URL("./fixtures/mpegvideo.m1v", import.meta.url));
const boundaries = [0, 1108, 2214, 3320, 4425, 5530, 6635, 7739, 8844, 9950, 11053];

async function run(sync: boolean, format: string, bytes = input, limits?: MediaResourceLimits) {
  const volume = Volume.fromJSON({ "/in": bytes, "/out": "KEEP" });
  const args = ["-y", "-v", "error", "-f", "mpegvideo", "-i", "/in", "-c", "copy", "-f", format, "/out"];
  let stderr = "";
  const success = sync ? evalSyncFfmpeg(args, undefined,
    path => path === "/in" ? bytes : undefined,
    (path, data) => { volume.writeFileSync(path, data); return true; }) === "" :
    (await executeWithVolume(createFfmpegCommand({ limits }), {
      command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
    }, volume)).exitCode === 0;
  return { success, stderr, output: volume.readFileSync("/out") as Buffer };
}

it("reads elementary MPEG-1 dimensions, cadence and exact packets independently of muxing", () => {
  const track = parseMpegVideo(input).tracks[0]!;
  assert.equal(track.codecDescriptions[0]!.codecName, "mpeg1video");
  assert.equal(track.width, 32);
  assert.equal(track.height, 32);
  assert.equal(track.samples.length, 10);
  for (const [index, sample] of track.samples.entries()) {
    assert.equal(sample.duration / track.timescale, 1 / 25);
    assert.equal(sample.pts / track.timescale, index / 25);
    assert.deepEqual(Buffer.from(sample.data), input.subarray(boundaries[index], boundaries[index + 1]));
  }
});

it("retains sequence/GOP bytes on their picture and reads fractional frame cadence", () => {
  const bytes = Buffer.concat([input.subarray(0, 1108), input.subarray(1128, 2214)]);
  bytes[7] = 0x11; // 24000/1001 fps.
  const track = parseMpegVideo(bytes).tracks[0]!;
  assert.equal(track.samples.length, 2);
  assert.equal(track.samples[0]!.duration, 50050);
  assert.equal(track.timescale, 1200000);
  assert.deepEqual(Buffer.from(track.samples[0]!.data), bytes.subarray(0, 1108));
  assert.deepEqual(Buffer.from(track.samples[1]!.data), bytes.subarray(1108));
  assert.equal(track.samples[1]!.pts, 50050);
  assert.equal(track.samples[0]!.data.buffer, bytes.buffer);
});

for (const [name, bytes] of [
  ["missing sequence", input.subarray(20)],
  ["short sequence", input.subarray(0, 11)],
  ["short picture", input.subarray(0, 27)],
  ["missing slice", input.subarray(0, 28)],
  ["empty slice", input.subarray(0, 32)],
  ["reserved frame rate", Buffer.from(input).fill(0x10, 7, 8)],
  ["zero width", Buffer.from(input).fill(0, 4, 6)],
  ["MPEG-2 extension", Buffer.concat([input, Buffer.from([0, 0, 1, 0xb5, 0x10])])],
  ["reordered picture", Buffer.from(input).fill(0x1f, 25, 26)],
  ["changing dimensions", Buffer.from(input).fill(3, 1112, 1113)]
] as const) {
  it(`rejects ${name} before publishing output`, async () => {
    assert.throws(() => parseMpegVideo(bytes));
    const result = await run(false, "avi", bytes);
    assert.equal(result.success, false);
    assert.equal(result.output.toString(), "KEEP");
  });
}

for (const limits of [
  { maxInputBytes: input.length - 1 }, { maxStreams: 0 },
  { maxSamplesPerTrack: 9 }, { maxDurationSeconds: 0.39 }, { maxMemoryBytes: 512 }
]) {
  it(`meters MPEG-1 input ${Object.keys(limits)[0]}`, async () => {
    assert.throws(() => parseMpegVideo(input, { limits }), new RegExp(Object.keys(limits)[0]!));
    const result = await run(false, "avi", input, limits);
    assert.equal(result.success, false);
    assert.equal(result.output.toString(), "KEEP");
    assert.ok(result.stderr.includes("maxInputBytes" in limits ? "EFBIG" : Object.keys(limits)[0]!), result.stderr);
  });
}

it("checks CPU while scanning picture payloads", () => {
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 3) throw new Error("CPU exhausted"); };
  assert.throws(() => parseMpegVideo(input, { budget }), /CPU exhausted/);
});

for (const sync of [false, true]) {
  it(`copies MPEG-1 to a program stream with native first PTS (sync=${sync})`, async () => {
    const result = await run(sync, "mpeg");
    assert.equal(result.success, true, result.stderr);
    const payload: Buffer[] = [];
    const pts: number[] = [];
    let systems = 0;
    for (let offset = 0; offset < result.output.length;) {
      assert.equal(result.output.readUIntBE(offset, 3), 1);
      const code = result.output[offset + 3];
      if (code === 0xba) { offset += 12; continue; }
      const end = offset + 6 + result.output.readUInt16BE(offset + 4);
      assert.ok(end <= result.output.length);
      if (code === 0xe0) {
        let start = offset + 6;
        while (result.output[start] === 255) start++;
        const prefix = result.output[start]! >> 4;
        if (prefix === 2) {
          const time = result.output.subarray(start, start + 5);
          assert.ok([0, 2, 4].every(index => time[index]! & 1));
          pts.push((time[0]! & 14) * 536870912 + time[1]! * 4194304 +
            (time[2]! & 254) * 16384 + time[3]! * 128 + (time[4]! >> 1));
          start += 5;
        } else assert.equal(result.output[start++], 15);
        payload.push(result.output.subarray(start, end));
      } else if (code === 0xbb) {
        systems++;
        assert.deepEqual([...result.output.subarray(offset + 9, end)], [0, 0x21, 0xff, 0xe0, 0xe0, 12]);
      } else assert.equal(code, 0xbe);
      offset = end;
    }
    assert.equal(systems, 1);
    assert.equal(pts[0], 45000); // Recorded FFmpeg 7.0.2 first video PTS.
    assert.ok(pts.every(value => (value - 45000) % 3600 === 0));
    assert.deepEqual(Buffer.concat(payload), input);
  });
}

it("checks MPEG-1 output allocation before replacing the destination", async () => {
  const result = await run(false, "mpeg", input, { maxOutputBytes: 2048 });
  assert.equal(result.success, false);
  assert.ok(result.stderr.includes("maxOutputBytes"), result.stderr);
  assert.equal(result.output.toString(), "KEEP");
});
