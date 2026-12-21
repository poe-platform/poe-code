import assert from "node:assert/strict";
import { it } from "node:test";
import { inflateSync } from "node:zlib";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { bm3d } from "./bm3d.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import recordings from "./fixtures/bm3d-gray.json" with { type: "json" };

async function run(input: Uint8Array, width: number, height: number, filter: string) {
  const volume = Volume.fromJSON({ "/in": Buffer.from(input), "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", `${width}x${height}`,
      "-framerate", "4", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", "gray",
      "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  } as never, volume);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// FFmpeg 7.0.2 recordings: four frames per input, compressed once per pattern/size.
for (const { width, height, pattern, input, cases } of recordings) {
  for (const { filter, output, changes } of cases) {
    it(`matches ${filter} on four ${width}x${height} ${pattern} frames`, async () => {
      const source = inflateSync(Buffer.from(input, "base64"));
      const expected = inflateSync(Buffer.from(output, "base64"));
      const result = await run(source, width, height, filter);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.output.length, width * height * 4);
      let changed = 0;
      const size = width * height;
      for (let frame = 0; frame < 4; frame++) {
        const offset = frame * size;
        const actualPlane = result.output.subarray(offset, offset + size);
        const expectedPlane = expected.subarray(offset, offset + size);
        assert.ok(actualPlane.equals(expectedPlane), `frame ${frame}: ${actualPlane.filter((v, i) => v !== expectedPlane[i]).length} differences`);
        for (let i = 0; i < size; i++) if (actualPlane[i] !== source[offset + i]) changed++;
      }
      assert.deepEqual([changed], changes);
    });
  }
}

it("preserves the grayscale null control", async () => {
  const { width, height, input } = recordings[0]!;
  const source = inflateSync(Buffer.from(input, "base64"));
  const result = await run(source, width, height, "null");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, source);
});

function grayFrame() {
  const { width, height, input } = recordings[0]!;
  const pixels = new Uint8Array(inflateSync(Buffer.from(input, "base64")).subarray(0, width * height));
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 0.25, durationSeconds: 0.25, keyframe: true,
    native: { width, height, pixels, rgba: data, format: 8, colorspace: 5, fullRange: 1 } };
}

it("retains grayscale pixels and RGBA with timing and color metadata", async () => {
  const frame = grayFrame(), original = frame.native.pixels.slice(), budget = new MediaBudgetTracker();
  const output = await bm3d([frame, frame], recordings[0]!.cases[0]!.filter.slice("bm3d=".length), budget);
  for (const value of output) {
    assert.equal(value.ptsSeconds, frame.ptsSeconds);
    assert.equal(value.durationSeconds, frame.durationSeconds);
    assert.equal(value.native!.format, 8);
    assert.equal(value.native!.fullRange, 1);
    assert.equal(value.native!.colorspace, 5);
    assert.equal(value.native!.rgba, value.data);
    assert.notEqual(value.native!.pixels, frame.native.pixels);
    for (let i = 0; i < frame.width * frame.height; i++) {
      assert.deepEqual(value.data.subarray(4 * i, 4 * i + 4), new Uint8Array([
        value.native!.pixels[i]!, value.native!.pixels[i]!, value.native!.pixels[i]!, 255
      ]));
    }
  }
  assert.deepEqual(frame.native.pixels, original);
  assert.deepEqual(frame.data, new Uint8Array(frame.data.length));
  assert.equal(budget.getStats().currentMemoryBytes, 2 * frame.width * frame.height * 5);
});

it("admits grayscale scratch and each retained frame, releasing failed reservations", async () => {
  const frame = grayFrame(), filter = recordings[0]!.cases[1]!.filter.slice("bm3d=".length), measured = new MediaBudgetTracker();
  await bm3d([frame], filter, measured);
  const { peakMemoryBytes, currentMemoryBytes } = measured.getStats();
  const scratch = peakMemoryBytes - currentMemoryBytes;
  for (const available of [scratch - 1, peakMemoryBytes - 1, peakMemoryBytes + currentMemoryBytes - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 100 + available });
    budget.allocateMemory(100);
    await assert.rejects(bm3d([frame, frame], filter, budget), /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 100);
  }
});

it("bypasses absent grayscale chroma planes without allocating", async () => {
  const frame = grayFrame(), budget = new MediaBudgetTracker({ maxMemoryBytes: 0 });
  const output = await bm3d([frame], "block=8:planes=6", budget);
  assert.equal(output[0], frame);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("checks CPU limits and yields to cancellation during grayscale block matching", async () => {
  const frame = grayFrame(), filter = recordings[0]!.cases[1]!.filter.slice("bm3d=".length);
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop BM3D");
    budget.allocateMemory(100);
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 12) {
        if (cancel) setImmediate(() => controller.abort(reason));
        else throw reason;
      }
    };
    await assert.rejects(bm3d([frame], filter, budget, controller.signal), error => error === reason);
    assert.ok(checks >= 12);
    assert.equal(budget.getStats().currentMemoryBytes, 100);
  }
});
