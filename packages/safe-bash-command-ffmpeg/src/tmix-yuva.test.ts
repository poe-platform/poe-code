import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/tmix-yuva.json" with { type: "json" };

// Recorded from the independent FFmpeg n7.0.2 vf_mix.c oracle: integer means,
// binary32 weighted accumulation, ties-to-even rounding and depth clipping.
// All seven frames include startup padding; Y/U/V values span the full byte range.
for (const fixture of cases) {
  const { format, width, height, frames, filter } = fixture;
  const input = Buffer.from(fixture.input, "hex");
  const chroma = format === "yuva444p" ? width * height : Math.ceil(width / 2) * Math.ceil(height / 2);
  const sizes = [width * height, chroma, chroma, width * height];
  const frameSize = sizes.reduce((sum, size) => sum + size, 0);
  for (const mask of [null, 0, 1, 2, 4, 8, 15]) {
    const selected = mask === null ? "null" : `${filter}:planes=${mask}`;
    it(`preserves ${format} ${width}x${height} native planes with ${selected}`, async () => {
      const expected = mask === null ? input : Buffer.from(fixture.mixed, "hex");
      if (mask !== null) {
        for (let n = 0; n < input.length / frameSize; n++) {
          let offset = 0;
          for (const [plane, size] of sizes.entries()) {
            if ((mask & (1 << plane)) === 0) {
              const oldest = Math.max(0, n - frames + 1) * frameSize + offset;
              input.copy(expected, n * frameSize + offset, oldest, oldest + size);
            }
            offset += size;
          }
        }
      }
      const volume = Volume.fromJSON({ "/in.raw": input });
      const stdout: Buffer[] = [];
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in.raw",
          "-vf", selected, "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "pipe:1"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(data: Uint8Array) { stdout.push(Buffer.from(data)); } },
        stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(Buffer.concat(stdout), expected);
    });
  }
}
