import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

it("bundled subtitles apply Fontsize with canvas scaling, color, alignment and cue timing", async (t) => {
  const dimensions: number[][] = [];
  for (const [width, height] of [[192, 144], [384, 288]] as const) {
    const fs = createMemoryFuseFileSystem();
    const frameBytes = width * height * 3;
    const bounds: number[][] = [];
    try {
      await writeFuseFile(fs, "/in", new Uint8Array(3 * frameBytes));
      await writeFuseFile(fs, "/captions.srt", new TextEncoder().encode(
        "1\n00:00:01,000 --> 00:00:02,000\nHello\n"));
      await writeFuseFile(fs, "/DejaVuSans.ttf", readFileSync(new URL(
        "../../safe-bash-command-imagemagick/src/fixtures/DejaVuSans.ttf", import.meta.url)));
      for (const style of ["Fontsize=16", "Fontsize=32", "Fontsize=32,PrimaryColour=&H000000FF,Alignment=5"]) {
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", "rgb24",
            "-video_size", `${width}x${height}`, "-framerate", "1", "-i", "/in",
            "-vf", `subtitles=/captions.srt:fontsdir=/:force_style='Fontname=DejaVu Sans,${style}'`,
            "-frames:v", "3", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        const output = await readFuseFile(fs, "/out");
        assert.equal(output.length, 3 * frameBytes);
        assert.ok(output.subarray(0, frameBytes).every(value => value === 0), "cue must not appear before its start");
        assert.ok(output.subarray(2 * frameBytes).every(value => value === 0), "cue must disappear at its end");
        const active = output.subarray(frameBytes, 2 * frameBytes);
        let left: number = width, top: number = height, right = -1, bottom = -1;
        for (let offset = 0; offset < active.length; offset += 3) {
          if (active[offset]! <= 30) continue;
          const x = offset / 3 % width, y = Math.floor(offset / 3 / width);
          left = Math.min(left, x); right = Math.max(right, x);
          top = Math.min(top, y); bottom = Math.max(bottom, y);
          if (style.includes("PrimaryColour")) {
            assert.ok(active[offset]! > 2 * active[offset + 1]! && active[offset]! > 2 * active[offset + 2]!, "glyphs must be red");
          }
        }
        assert.ok(right >= left && bottom >= top, "cue must appear at its start");
        bounds.push([left, top, right, bottom]);
        t.diagnostic(`${width}x${height} ${style}: bounds ${bounds.at(-1)}`);
      }
      const [small, large, styled] = bounds as [number[], number[], number[]];
      const smallWidth = small[2]! - small[0]! + 1, smallHeight = small[3]! - small[1]! + 1;
      const largeWidth = large[2]! - large[0]! + 1, largeHeight = large[3]! - large[1]! + 1;
      assert.ok(largeWidth > smallWidth * 1.5 && largeHeight > smallHeight * 1.5, "Fontsize=32 must enlarge both caption dimensions");
      assert.ok(styled[2]! < width / 2 && styled[3]! < height / 2, "Alignment=5 must place the caption at top left");
      assert.ok(large[1]! > height / 2, "default alignment must remain at the bottom");
      dimensions.push([smallWidth, smallHeight, largeWidth, largeHeight]);
    } finally { await fs.destroy(); }
  }
  for (let index = 0; index < 4; index++) {
    assert.ok(Math.abs(dimensions[1]![index]! - 2 * dimensions[0]![index]!) <= 3,
      "doubling the reference canvas must approximately double caption dimensions");
  }
});
