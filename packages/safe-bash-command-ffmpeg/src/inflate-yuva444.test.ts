import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { inflate } from "./inflate.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = Buffer.from("29558fd72d91038311ad570fd5a98b7b79859fc7fd4193f361dd67ffa5591bebc9b5afb7cdf12363b10d77ef7509ab5b19e5bfa79da1b3d3013d87df45b93bcb", "hex");
// Selected 4x4 planes recorded from @ffmpeg/core 0.12.10 (FFmpeg 5.1.4).
// The inflate numerical kernel is unchanged in FFmpeg 7.0.2.
const planes = [
  [11, "34558fd738910e831cad621ad5a98b7b"],
  [13, "81909fc7fd4ea0f36edd74ffa56628eb"],
  [17, "c9b5afb7cdf13474b11e77ef751aab6c"],
  [19, "2ce5bfba9da1b3d314509adf58b94ecb"]
] as const;

const cases = planes.map(([threshold, hex], selected) => {
  const output = Buffer.from(input);
  Buffer.from(hex, "hex").copy(output, selected * 16);
  return {
    filter: `inflate=${planes.map((_, plane) => `threshold${plane}=${plane === selected ? threshold : 0}`).join(":")}`,
    output
  };
});
cases.push({ filter: "inflate=0:0:0:0", output: input }, { filter: "null", output: input });

for (const graph of [false, true]) {
  for (const { filter, output } of cases) {
    it(`preserves all YUVA444P planes for ${filter} in ${graph ? "complex" : "simple"} graphs`, async () => {
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuva444p", "-video_size", "4x4",
          "-framerate", "1", "-i", "/in", graph ? "-filter_complex" : "-vf",
          graph ? `[0:v]${filter}[out]` : filter, ...(graph ? ["-map", "[out]"] : []),
          "-pix_fmt", "yuva444p", "-bitexact", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(volume.readFileSync("/out"), output);
      assert.deepEqual(volume.readFileSync("/in"), input);
    });
  }
}

it("bypasses all-zero YUVA444P thresholds without allocating", async () => {
  const data = new Uint8Array(input.length);
  const frame = { data, width: 4, height: 4, ptsSeconds: 0, durationSeconds: 1, keyframe: true,
    native: { pixels: input, rgba: data, width: 4, height: 4, format: 79, colorspace: 5, fullRange: 0 } };
  const [output] = await inflate([frame], "0:0:0:0", "yuva444p", new MediaBudgetTracker({ maxMemoryBytes: 0 }));
  assert.equal(output, frame);
});
