import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { owdenoise } from "./owdenoise.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixtures from "./fixtures/owdenoise.json" with { type: "json" };

async function run(filter: string, fixture = fixtures[0]!, maxMemoryBytes?: number) {
  const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.input, "hex"), "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxMemoryBytes } }), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", fixture.size,
      "-framerate", "4", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough",
      "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// Recorded FFmpeg 7.0.2 outputs: three frames per size, hashed independently.
for (const fixture of fixtures) {
  it(`preserves the ${fixture.size} grayscale null control`, async () => {
    const result = await run("null", fixture);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, Buffer.from(fixture.input, "hex"));
  });
  for (const strength of [0, 5] as const) {
    for (const chroma of [0, 6]) {
      for (const aliases of [true, false]) {
        const filter = `owdenoise=depth=8:${aliases ? "ls" : "luma_strength"}=${strength}:${aliases ? "cs" : "chroma_strength"}=${chroma}`;
        it(`matches every native ${fixture.size} frame for ${filter}`, async () => {
          const result = await run(filter, fixture);
          assert.equal(result.exitCode, 0, result.stderr);
          const size = fixture.size.split("x").map(Number).reduce((a, b) => a * b);
          assert.equal(result.output.length, size * 3);
          assert.deepEqual([0, 1, 2].map(n => createHash("sha256")
            .update(result.output.subarray(n * size, (n + 1) * size)).digest("hex")), fixture.hashes[strength]);
        });
      }
    }
  }
}

function grayFrame() {
  const [width, height] = fixtures[0]!.size.split("x").map(Number) as [number, number];
  const pixels = Buffer.from(fixtures[0]!.input, "hex").subarray(0, width * height);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 0.25, durationSeconds: 0.25, keyframe: true,
    native: { width, height, pixels, rgba: data, format: 8, colorspace: 0, fullRange: 1 } };
}

it("does not reserve wavelet scratch for chroma-only grayscale filtering", async () => {
  const source = grayFrame();
  const original = source.native.pixels.slice();
  const budget = new MediaBudgetTracker({ maxMemoryBytes: source.width * source.height * 5 * 3 });
  const output = await owdenoise([source, source, source], "ls=0:cs=1000", budget);
  assert.equal(output.length, 3);
  assert.equal(budget.getStats().peakMemoryBytes, source.width * source.height * 5 * 3);
  assert.equal(budget.getStats().currentMemoryBytes, budget.getStats().peakMemoryBytes);
  for (const frame of output) {
    assert.equal(frame.ptsSeconds, source.ptsSeconds);
    assert.equal(frame.durationSeconds, source.durationSeconds);
    assert.equal(frame.native!.rgba, frame.data);
    assert.equal(frame.native!.format, 8);
  }
  assert.deepEqual(source.native.pixels, original);
});

it("keeps existing output when grayscale wavelet scratch exceeds the memory limit", async () => {
  const result = await run("owdenoise=ls=5:cs=0", fixtures[0]!, 100000);
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /maxMemoryBytes/);
  assert.equal(result.output.toString(), "KEEP");
});

it("checks cancellation and CPU during zero-strength grayscale conversion", async () => {
  for (const cancel of [true, false]) {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error("stop grayscale conversion");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 3) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(owdenoise([grayFrame()], "ls=0:cs=6", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
