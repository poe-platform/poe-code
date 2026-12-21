import assert from "node:assert/strict";
import { it } from "node:test";
import { createHash } from "node:crypto";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { vaguedenoiser } from "./vaguedenoiser.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/vaguedenoiser-planes.json" with { type: "json" };

async function run(input: Buffer, width: number, height: number, filter: string, maxMemoryBytes?: number) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxMemoryBytes } }), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", `${width}x${height}`,
      "-framerate", "4", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", "yuv444p",
      "-bitexact", "-f", "rawvideo", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// Recorded FFmpeg 7.0.2 outputs: four YUV444P frames for each setting and size.
for (const { width, height, input, variants } of cases) {
  for (const { filter, frameHashes, changes } of variants) {
    it(`matches ${filter} at ${width}x${height}`, async () => {
      const source = Buffer.from(input, "base64");
      const result = await run(source, width, height, filter);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.output.length, width * height * 3 * 4);
      for (let frame = 0; frame < 4; frame++) {
        const start = frame * width * height * 3, end = start + width * height * 3;
        assert.equal(createHash("sha256").update(result.output.subarray(start, end)).digest("hex"), frameHashes[frame]);
      }
      const size = width * height;
      const differences = [0, 0, 0];
      for (let i = 0; i < source.length; i++) {
        const plane = Math.floor(i / size) % 3;
        if (result.output[i] !== source[i]) differences[plane]!++;
      }
      assert.deepEqual(differences, changes);
      const mask = Number(filter.split("planes=")[1]!.split(":")[0]);
      for (let plane = 0; plane < 3; plane++) {
        if (mask & (1 << plane)) continue;
        for (let frame = 0; frame < 4; frame++) {
          const start = (frame * 3 + plane) * size;
          assert.deepEqual(result.output.subarray(start, start + size), source.subarray(start, start + size));
        }
      }
    });
  }
  it(`preserves the ${width}x${height} null control`, async () => {
    const source = Buffer.from(input, "base64");
    const result = await run(source, width, height, "null");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, source);
  });
}

function yuvFrame() {
  const { width, height, input } = cases[0]!;
  const pixels = Buffer.from(input, "base64").subarray(0, width * height * 3);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 0.25, durationSeconds: 0.25, keyframe: true,
    native: { width, height, pixels, rgba: data, format: 5, colorspace: 0, fullRange: 0 } };
}

it("accounts for wavelet scratch and all four retained YUV frames", async () => {
  const frame = yuvFrame(), original = frame.native.pixels.slice();
  const budget = new MediaBudgetTracker();
  const filter = cases[0]!.variants[0]!.filter;
  const output = await vaguedenoiser([frame, frame, frame, frame], filter.slice(filter.indexOf("=") + 1), budget);
  const retained = output.reduce((sum, frame) => sum + frame.data.byteLength + frame.native!.pixels.byteLength, 0);
  assert.equal(budget.getStats().currentMemoryBytes, retained);
  assert.ok(budget.getStats().peakMemoryBytes >= retained + frame.width * frame.height * 4);
  for (const result of output) {
    assert.equal(result.native!.rgba, result.data);
    assert.equal(result.native!.format, 5);
    assert.equal(result.ptsSeconds, frame.ptsSeconds);
    assert.equal(result.durationSeconds, frame.durationSeconds);
  }
  assert.deepEqual(frame.native.pixels, original);
});

it("rejects scratch and retained-frame allocations without leaking or changing input", async () => {
  const frame = yuvFrame(), original = frame.native.pixels.slice();
  const size = frame.width * frame.height;
  for (const maxMemoryBytes of [1, size * 5, size * 20]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    await assert.rejects(vaguedenoiser([frame, frame, frame, frame], "planes=6", budget), /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
    assert.deepEqual(frame.native.pixels, original);
  }
});

it("keeps existing command output when YUV wavelet memory exceeds the cap", async () => {
  const { input, width, height, variants } = cases[0]!;
  const result = await run(Buffer.from(input, "base64"), width, height, variants[0]!.filter, 100000);
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /maxMemoryBytes/);
  assert.equal(result.output.toString(), "KEEP");
});

it("checks cancellation and CPU while transforming selected YUV planes", async () => {
  for (const cancel of [true, false]) {
    const frame = yuvFrame(), original = frame.native.pixels.slice();
    const budget = new MediaBudgetTracker(), controller = new AbortController();
    const reason = new Error("stop YUV wavelet transform");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 40) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(vaguedenoiser([frame], "planes=6", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
    assert.deepEqual(frame.native.pixels, original);
  }
});

it("borrows unchanged YUV frames without allocating wavelet scratch when no planes are selected", async () => {
  const frame = yuvFrame(), budget = new MediaBudgetTracker({ maxMemoryBytes: 0 });
  const output = await vaguedenoiser([frame], "planes=0", budget);
  assert.equal(output[0], frame);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});
