import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { removegrain } from "./removegrain.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

function fixture(width: number, height: number, frames: number, bytes: number): Buffer {
  const input = Buffer.alloc(width * height * frames * bytes);
  for (let n = 0; n < frames; n++) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const value = x * 37 + y * 53 + x * y * 29 + n * 81;
    const index = (n * width * height + y * width + x) * bytes;
    if (bytes === 2) input.writeUInt16LE(value * 257 & 65535, index);
    else input[index] = value & 255;
  }
  return input;
}

async function run(filter: string, width = 8, height = 6, frames = 2, bytes = 1) {
  const input = fixture(width, height, frames, bytes);
  const format = bytes === 2 ? "gray16le" : "gray";
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format, "-video_size", `${width}x${height}`,
      "-framerate", "4", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough",
      "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  return { ...result, stderr, input, output: volume.readFileSync("/out") as Buffer };
}

// Native FFmpeg 7.0.2 references. High-depth output includes conversion to/from gray8.
const references = [
  [8, 6, 2, 1, 1, "1fa987833e6d53d6e1cb4dcd3f1764481d0905a09f1dc7ae2f15ea46882dd02c"],
  [8, 6, 2, 1, 4, "2413883017b7caa4e4edec69a93245f15a03c0f1ec8a644fc6a0de11439fccb5"],
  [8, 6, 2, 2, 1, "e63999f512dfcebe30d06c1de42d8bce4c570a4a5c5e98a73950ddde140bfc9a"],
  [8, 6, 2, 2, 4, "db320cc87a80e65a580dcac1bad1b3044b38cda7cdc8ca08c6cc89111bd20308"],
  [32, 24, 2, 1, 1, "ac2203e0ad5fe24e3468f87698d4e666498576bb699efb298cc8d1110f5d7dd6"],
  [32, 24, 2, 1, 4, "4d80c1d3e4ec42c332470de365d3c5dcbb4f1ccb95c7324de9193b57ca00b3d1"],
  [32, 24, 2, 2, 1, "a8a41eb46c14a7f8becb229e71a09e52604224eee3923770b1bdd6001abdcee7"],
  [32, 24, 2, 2, 4, "228a76763310e01c2c79a3c038c7dee8e1934187b6cd3f00076f0c2ee169f318"],
  [32, 24, 8, 1, 1, "545a8832daf92049934a1c849bcef4ddab486da20e00184701906d564cd7df93"],
  [32, 24, 8, 1, 4, "98ff14ccf1e5da88f229505ee8e826eef0626bf2138265f5b3c2c0ba92e79fde"],
  [32, 24, 8, 2, 1, "86e7ad3d16e0c4eccdfe7f38cff60e9d58f542d4827cc7b9c7839050e7f4655f"],
  [32, 24, 8, 2, 4, "fa53ae141aa3b20447e39d405a2e0e0c2b0876c0d33713928602c2d88721cb70"],
] as const;
for (const [width, height, frames, bytes, mode, hash] of references) {
  it(`matches removegrain mode ${mode} on ${width}x${height}, ${frames} gray${bytes * 8} frames`, async () => {
    const result = await run(`removegrain=m0=${mode}`, width, height, frames, bytes);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.length, result.input.length);
    assert.equal(createHash("sha256").update(result.output).digest("hex"), hash);
    if (bytes === 1) {
      for (let n = 0; n < frames; n++) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        if (x !== 0 && y !== 0 && x !== width - 1 && y !== height - 1) continue;
        const index: number = n * width * height + y * width + x;
        assert.equal(result.output[index], result.input[index]);
      }
    }
  });
}

it("preserves raw grayscale null controls", async () => {
  for (const bytes of [1, 2]) {
    const result = await run("null", 8, 6, 2, bytes);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, result.input);
  }
});

it("preserves disabled frames, default mode and tiny borders", async () => {
  for (const filter of ["removegrain", "removegrain=m0=0", "removegrain=m0=4:enable=0", "removegrain=m1=4"]) {
    const result = await run(filter);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, result.input);
  }
  for (const [width, height] of [[1, 1], [2, 6], [8, 2]]) {
    const result = await run("removegrain=4", width, height);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, result.input);
  }
});

it("enables rank clipping by frame timestamp", async () => {
  const result = await run("removegrain=4:enable=gte(t\\,0.25)");
  const filtered = await run("removegrain=4");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, Buffer.concat([result.input.subarray(0, 48), filtered.output.subarray(48)]));
});

it("converts high-depth borders before filtering, including dither rows", async () => {
  const result = await run("removegrain=0", 8, 6, 2, 2);
  assert.equal(result.exitCode, 0, result.stderr);
  // Unfiltered native border rows recorded alongside the two rank modes.
  assert.equal(result.output.subarray(80, 96).toString("hex"), "0a0abfbf77772e2ee4e49b9b52520909");
  assert.equal(result.output.subarray(176).toString("hex"), "5b5b1111c8c87f7f3636ececa3a35a5a");
});

it("rejects unsupported options before replacing output", async () => {
  for (const options of ["m0=2", "m0=-1", "m0=25", "m0=nan", "m0=0.5", "m4=1", "unknown=1", "1:0:0:0:1"]) {
    const result = await run(`removegrain=${options}`);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /removegrain/);
    assert.equal(result.output.toString(), "KEEP");
  }
});

it("retains frame metadata and source pixels with constant rank scratch memory", async () => {
  const data = new Uint8Array(32 * 24 * 4).fill(20);
  data[(12 * 32 + 16) * 4] = 255;
  const original = data.slice();
  const frame = { data, width: 32, height: 24, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true, offset: 1024 };
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 32 * 24 * 5 + 8 });
  const [filtered] = await removegrain([frame], "4", "gray", budget);
  assert.equal(filtered!.ptsSeconds, frame.ptsSeconds);
  assert.equal(filtered!.durationSeconds, frame.durationSeconds);
  assert.equal(filtered!.offset, frame.offset);
  assert.equal(filtered!.keyframe, frame.keyframe);
  assert.equal(filtered!.data[(12 * 32 + 16) * 4], 20);
  assert.deepEqual(data, original);
  await assert.rejects(removegrain([frame], "4", "gray", new MediaBudgetTracker({ maxMemoryBytes: 32 * 24 * 5 + 7 })), /maxMemoryBytes/);
  await assert.rejects(removegrain([frame], "4", "gray", new MediaBudgetTracker({ maxCpuMs: -1 })), /maxCpuMs/);
  await assert.rejects(removegrain([frame], "4", "rgb24", new MediaBudgetTracker()), /requires grayscale/);
});

it("checks cancellation inside a wide row", async () => {
  const controller = new AbortController();
  const budget = new MediaBudgetTracker();
  const checkCpu = budget.checkCpu.bind(budget);
  let checks = 0;
  budget.checkCpu = () => { checkCpu(); if (++checks === 2) controller.abort(); };
  const frame = { data: new Uint8Array(8192 * 3 * 4), width: 8192, height: 3,
    ptsSeconds: 0, durationSeconds: 0.25, keyframe: true };
  await assert.rejects(removegrain([frame], "4", "gray", budget, controller.signal), { name: "AbortError" });
});
