import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { midequalizer } from "./midequalizer.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: main (13*x+29*y+37*t)%256,
// reference (61*x+17*y+43*t)%256, both gray at 4 fps.
for (const [width, height, count, filteredHash, nullHash] of [
  [64, 32, 4, "10f49901b9b55efd5cdb940da45e0b35fff8fc69b54f7f9d4f8b10f3fb3e4f9a", "0ff4c88006176c63fee3ef241f49e7fa74dfd4bbaa7a0b61087df84773bec8b5"],
  [128, 64, 4, "23ec559a060d6f0f13635799d9e1805164891f0cd77ac500edda928a032216c2", "23ec559a060d6f0f13635799d9e1805164891f0cd77ac500edda928a032216c2"],
  [128, 64, 12, "e4dd5bae308b2fecfc0b4007e8313431730972185a058b28281bb83f874f5f93", "e4dd5bae308b2fecfc0b4007e8313431730972185a058b28281bb83f874f5f93"]
] as const) {
  for (const filter of ["midequalizer", "null"]) {
    it(`${filter} matches recorded ${width}x${height}/${count} frames and preserves timing`, async () => {
      const inputs = [[13, 29, 37], [61, 17, 43]].map(([x, y, t]) =>
        Buffer.from(Array.from({ length: width * height * count }, (_, i) =>
          (x! * (i % width) + y! * (Math.floor(i / width) % height) + t! * Math.floor(i / (width * height))) % 256)));
      const volume = Volume.fromJSON({ "/in": inputs[0]!, "/in2": inputs[1]! });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "info", ...["/in", "/in2"].flatMap(path => ["-f", "rawvideo", "-pixel_format", "gray",
          "-video_size", `${width}x${height}`, "-framerate", "4", "-i", path]),
        "-filter_complex", `${filter === "midequalizer" ? "[0:v][1:v]" : "[0:v]"}${filter},showinfo[out]`,
        "-map", "[out]", "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
        command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      const bytes = volume.readFileSync("/out") as Buffer;
      assert.equal(bytes.length, width * height * count);
      assert.equal(createHash("sha256").update(bytes).digest("hex"), filter === "null" ? nullHash : filteredHash);
      const lines = stderr.split("\n").filter(line => line.includes("pts_time:"));
      assert.equal(lines.length, count, stderr);
      for (const [index, line] of lines.entries()) {
        assert.equal(Number(line.split("pts_time:")[1]!.trim().split(" ")[0]), index / 4);
      }
    });
  }
}

for (const [graph, expected, error] of [
  ["[0:v][1:v]midequalizer[out]", [0, 0, 137, 137], ""],
  ["[1:v:0][0:v:0]midequalizer,negate[out]", [245, 245, 245, 118], ""],
  ["[0:v]midequalizer[out]", [], "two video inputs"],
  ["[0:v][2:v]midequalizer[out]", [], "unavailable"],
  ["[0:v][1:v]midequalizer[wrong]", [], "mapped exactly once"],
  ["[0:v][1:v]midequalizer=unknown=1[out]", [], "options are not supported"]
] as const) {
  it(`handles paired grayscale graph ${graph}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from([0, 0, 20, 20]), "/in2": Buffer.from([0, 0, 0, 255]), "/out": "KEEP" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-y", ...["/in", "/in2"].flatMap(path => ["-f", "rawvideo", "-pixel_format", "gray",
        "-video_size", "2x2", "-framerate", "4", "-i", path]),
      "-filter_complex", graph, "-map", "[out]", "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
    }, volume);
    if (error) {
      assert.notEqual(result.exitCode, 0);
      assert.ok(stderr.includes(error), stderr);
      assert.equal(volume.readFileSync("/out").toString(), "KEEP");
    } else {
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(volume.readFileSync("/out"), Buffer.from(expected));
    }
  });
}

function frame(width = 2, height = 2) {
  const pixels = new Uint8Array(width * height).fill(37);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 8, colorspace: 0, fullRange: 1 } };
}

it("rejects unmatched streams and unsupported native formats", async () => {
  const main = frame();
  for (const [reference, message] of [
    [[], "matching frame counts"],
    [[frame(4, 2)], "matching dimensions"],
    [[{ ...main, ptsSeconds: 0.25 }], "matching timestamps"],
    [[{ ...main, durationSeconds: 0.5 }], "matching timestamps"],
    [[{ ...main, native: { ...main.native, format: 2 } }], "8-bit grayscale"],
    [[{ ...main, native: { ...main.native, rgba: new Uint8Array(0) } }], "8-bit grayscale"]
  ] as const) {
    await assert.rejects(midequalizer([main], [...reference], "", new MediaBudgetTracker()),
      error => error instanceof Error && error.message.includes(message));
  }
});

it("charges histogram scratch and output buffers before allocating and releases scratch", async () => {
  const main = frame();
  for (const limit of [2303, 2323]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: limit });
    await assert.rejects(midequalizer([main], [main], "", budget), { limitName: "maxMemoryBytes" });
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 2324 });
  const [output] = await midequalizer([main], [main], "", budget);
  assert.deepEqual(output!.native!.pixels, main.native.pixels);
  assert.notEqual(output!.native!.pixels, main.native.pixels);
  assert.equal(output!.native!.rgba, output!.data);
  assert.equal(budget.getStats().peakMemoryBytes, 2324);
  assert.equal(budget.getStats().currentMemoryBytes, 20);
});

it("honors CPU limits and cancellation within a frame", async () => {
  for (const cancel of [false, true]) {
    const main = frame(128, 128);
    const reason = new Error("stop midequalizer");
    const controller = new AbortController();
    const budget = new MediaBudgetTracker();
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 3) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(midequalizer([main], [main], "", budget, controller.signal), error => error === reason);
    assert.equal(checks, 3);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
