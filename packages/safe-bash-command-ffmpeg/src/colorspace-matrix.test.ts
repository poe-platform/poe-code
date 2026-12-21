import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { colorspace } from "./colorspace.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings, with independently calculated 14-bit YUV matrices.
const recordings = JSON.parse(readFileSync(new URL("./fixtures/colorspace-matrix.json", import.meta.url), "utf8")) as {
  name: string; args: string[]; inputHex: string; expectedHex: string; packets: number[][]; matrix: number[][];
}[];

for (const recording of recordings) {
  for (const format of ["rawvideo", "framecrc"]) {
    it(`converts colorspace ${recording.name} to recorded ${format}`, async () => {
      const volume = Volume.fromJSON({ "/in": Buffer.from(recording.inputHex, "hex") });
      const args = [...recording.args];
      args[args.length - 2] = format;
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      const output = volume.readFileSync("/out") as Buffer;
      if (format === "rawvideo") assert.equal(output.toString("hex"), recording.expectedHex);
      else {
        const text = output.toString();
        assert.ok(text.includes("#tb 0: 1/4"), text);
        assert.deepEqual(text.split("\n").filter(line => line && !line.startsWith("#"))
          .map(line => line.split(",").map(Number)), recording.packets);
      }
      assert.equal((volume.readFileSync("/in") as Buffer).toString("hex"), recording.inputHex);
    });
  }
}

for (const recording of recordings) {
  it(`matches the independent fixed-point matrix at clipped ${recording.name} extremes`, async () => {
    const pixels = Uint8Array.from([0, 16, 235, 255, 0, 255, 0, 255, 255, 0, 0, 255]);
    const data = new Uint8Array(16);
    const input = { width: 4, height: 1, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
      native: { pixels, rgba: data, width: 4, height: 1, format: 5, colorspace: 5, fullRange: 0 } };
    const argument = recording.args[recording.args.indexOf("-vf") + 1]!.slice("colorspace=".length);
    const [output] = await colorspace([input], argument, new MediaBudgetTracker());
    const expected = new Uint8Array(12);
    for (let plane = 0; plane < 3; plane++) {
      for (let i = 0; i < 4; i++) {
        const value = recording.matrix[plane]!.reduce((sum, coefficient, channel) =>
          sum + coefficient * (pixels[channel * 4 + i]! - (channel ? 128 : 16)), 8192);
        expected[plane * 4 + i] = Math.max(0, Math.min(255, (value >> 14) + (plane ? 128 : 16)));
      }
    }
    assert.deepEqual(output!.native!.pixels, expected);
    assert.notEqual(output!.native!.pixels, pixels);
  });
}
