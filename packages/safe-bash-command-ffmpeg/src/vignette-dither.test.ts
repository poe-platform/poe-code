import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { vignette } from "./vignette.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";
import fixtures from "./fixtures/vignette-dither.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 output, three grayscale frames for each size and dither setting.
for (const fixture of fixtures) {
  for (const dither of [0, 1]) {
    it(`matches every vignette byte across three ${fixture.size} frames with dither=${dither}`, async () => {
      const [width, height] = fixture.size.split("x").map(Number);
      const files = new Map([["/in", Buffer.from(fixture.input, "hex")]]);
      let stderr = "";
      const result = await executeWithFiles(createFfmpegCommand(), {
        command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", fixture.size,
          "-framerate", "4", "-i", "/in", "-vf",
          `vignette=a=PI/5:x0=${width! / 2}:y0=${height! / 2}:mode=forward:eval=frame:dither=${dither}:aspect=1/1`,
          "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }, files);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(files.get("/out")!.length, width! * height! * 3);
      assert.deepEqual(Buffer.from(files.get("/out")!), Buffer.from(fixture.outputs[dither]!, "hex"));
    });
  }
}

it("checks the CPU budget before processing the next frame", async () => {
  const data = new Uint8Array(16).fill(128);
  const frame = { width: 2, height: 2, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true };
  const budget = new MediaBudgetTracker();
  const reason = new Error("stop next vignette frame");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 2) throw reason; };
  await assert.rejects(vignette([frame, frame], "eval=frame", "gray", budget, 1, 4), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 20);
  assert.ok(data.every(value => value === 128));
});
