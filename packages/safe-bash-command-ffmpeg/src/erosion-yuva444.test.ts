import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { erosion } from "./erosion.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/erosion-yuva444.json" with { type: "json" };

const input = Buffer.from(Array.from({ length: 384 }, (_, i) => (31 * i + Math.floor(i / 7) + 73 * Math.floor(i / 96)) % 256));

// Complete 12x8 Y/U/V/A bytes recorded from independent @ffmpeg/core 0.12.10.
for (const { filter, output } of [...cases, { filter: "null", output: input.toString("hex") }]) {
  it(`matches all four native planes for ${filter}`, async () => {
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva444p", "-video_size", "12x8",
        "-framerate", "4", "-i", "/in", "-vf", filter, "-vsync", "0", "-pix_fmt", "yuva444p", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(volume.readFileSync("/out"), Buffer.from(output, "hex"));
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}

it("filters alpha when all color thresholds are zero and budgets both retained outputs", async () => {
  const data = new Uint8Array(384);
  const frame = { data, width: 12, height: 8, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { pixels: input, rgba: data, width: 12, height: 8, format: 79, colorspace: 5, fullRange: 0 } };
  const argument = "threshold0=0:threshold1=0:threshold2=0";
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 816 });
  const [filtered] = await erosion([frame], argument, "yuva444p", budget);
  assert.deepEqual(Buffer.from(filtered!.native!.pixels.subarray(0, 288)), input.subarray(0, 288));
  assert.deepEqual(Buffer.from(filtered!.native!.pixels.subarray(288)), Buffer.from(cases[0]!.output, "hex").subarray(288));
  assert.equal(filtered!.native!.rgba, filtered!.data);
  assert.equal(budget.getStats().currentMemoryBytes, 768);
  await assert.rejects(erosion([frame], argument, "yuva444p", new MediaBudgetTracker({ maxMemoryBytes: 767 })), /maxMemoryBytes/);
  // Output buffers fit, but the bounded kernel's three input rows and result row do not.
  await assert.rejects(erosion([frame], argument, "yuva444p", new MediaBudgetTracker({ maxMemoryBytes: 815 })), /maxMemoryBytes/);
  const [disabled] = await erosion([frame], `${argument}:threshold3=0`, "yuva444p", new MediaBudgetTracker({ maxMemoryBytes: 0 }));
  assert.equal(disabled, frame);
  const controller = new AbortController();
  const filtering = erosion([frame], argument, "yuva444p", new MediaBudgetTracker(), controller.signal);
  controller.abort(new Error("stop alpha erosion"));
  await assert.rejects(filtering, /stop alpha erosion/);
});
