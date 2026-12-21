import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { tmedian } from "./tmedian.js";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Complete FFmpeg 7.0.2 frames; each plane-mask/radius/percentile combination runs once per format.
const cases = JSON.parse(readFileSync(new URL("./fixtures/tmedian-planes.json", import.meta.url), "utf8")) as {
  size: string; format: string; input: string; outputs: Record<string, string>;
}[];
for (const fixture of cases) for (const [filter, expected] of Object.entries(fixture.outputs)) {
  it(`matches recorded ${fixture.size} ${fixture.format} ${filter} (${fixture.input.length} hex digits)`, async () => {
    const input = Buffer.from(fixture.input, "hex");
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", fixture.format,
        "-video_size", fixture.size, "-framerate", "4", "-i", "/in", "-vf", filter,
        "-fps_mode", "passthrough", "-pix_fmt", fixture.format, "-bitexact", "-f", "rawvideo", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.toString("hex"), expected);
    const [width, height] = fixture.size.split("x").map(Number);
    const frameBytes = width! * height! * (fixture.format === "yuva444p" ? 4 : 3);
    const radius = Number(filter.split(":")[0]!.split("=").at(-1));
    assert.equal(output.length / frameBytes, input.length / frameBytes - 2 * radius);
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}

for (const format of ["gbrp", "yuva444p"]) {
  it(`accounts for ${format} outputs and conversion scratch before allocation`, async () => {
    const frames = Array.from({ length: 7 }, (_, i) => {
      const data = Uint8Array.of(i, i, i, 255);
      return { width: 1, height: 1, data, ptsSeconds: i / 4, durationSeconds: 0.25, keyframe: true,
        ...(format === "yuva444p" ? { native: {
          rgba: data, pixels: Uint8Array.of(16 + i, 128, 128, 255), width: 1, height: 1,
          format: 79, colorspace: 5, fullRange: 0
        } } : {}) };
    });
    const before = structuredClone(frames);
    // Five retained outputs, one radius-sized sample buffer, and YUVA conversion scratch.
    const limit = format === "gbrp" ? 5 * 4 + 6 : 5 * 8 + 6 + 8 + 128;
    const output = await tmedian(frames, "1:15:0.5", format, new MediaBudgetTracker({ maxMemoryBytes: limit }));
    assert.equal(output.length, 5);
    assert.deepEqual(output.map(frame => frame.ptsSeconds), [0, 0.25, 0.5, 0.75, 1]);
    assert.deepEqual(frames, before);
    await assert.rejects(tmedian(frames, "1", format, new MediaBudgetTracker({ maxMemoryBytes: limit - 1 })), /maxMemoryBytes/);
    assert.deepEqual(await tmedian(frames.slice(0, 2), "1", format, new MediaBudgetTracker({ maxMemoryBytes: 0 })), []);
  });

  it(`checks cancellation and CPU within ${format} plane work, including disabled planes`, async () => {
    const data = new Uint8Array(128 * 128 * 4);
    const frame = { width: 128, height: 128, data, ptsSeconds: 0, durationSeconds: 1, keyframe: true,
      ...(format === "yuva444p" ? { native: {
        rgba: data, pixels: data.slice(), width: 128, height: 128, format: 79, colorspace: 5, fullRange: 0
      } } : {}) };
    for (const planes of [0, 15]) {
      const controller = new AbortController();
      const reason = new Error("cancel plane filtering");
      const budget = new MediaBudgetTracker();
      let checks = 0;
      budget.checkCpu = () => { if (++checks === 4) controller.abort(reason); };
      await assert.rejects(tmedian([frame, frame, frame], `planes=${planes}`, format, budget, controller.signal), error => error === reason);
      checks = 0;
      budget.checkCpu = () => { if (++checks === 4) throw new Error("CPU limit"); };
      await assert.rejects(tmedian([frame, frame, frame], `planes=${planes}`, format, budget), /CPU limit/);
    }
  });
}

it("validates plane masks and percentiles before processing frames", async () => {
  for (const argument of ["planes=-1", "planes=16", "planes=NaN", "percentile=-0.1", "percentile=1.1", "percentile=NaN", "percentile="]) {
    await assert.rejects(tmedian([], argument, "gbrp", new MediaBudgetTracker()), /tmedian:/);
  }
});

it("selects intermediate percentile ranks independently in GBR order", async () => {
  const frames = [[50, 10, 30], [10, 50, 40], [30, 40, 10], [20, 30, 50], [40, 20, 20]].map(([r, g, b], i) => ({
    width: 1, height: 1, data: Uint8Array.of(r!, g!, b!, 255), ptsSeconds: i, durationSeconds: 1, keyframe: true
  }));
  for (const [percentile, value] of [[0.25, 20], [0.75, 40]]) {
    const [output] = await tmedian(frames, `radius=2:planes=2:percentile=${percentile}`, "gbrp", new MediaBudgetTracker());
    // Plane 1 is blue; red and green come from the center frame.
    assert.deepEqual(Array.from(output!.data), [30, 40, value, 255]);
  }
});
