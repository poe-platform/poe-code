import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Two-frame rawvideo and framecrc recordings from FFmpeg 7.0.2.
const fixtures = JSON.parse(readFileSync(new URL("./fixtures/ffmpeg-pad-valid-edge.json", import.meta.url), "utf8")) as {
  format: string; inputHex: string; rightmostHex: string; alignedHex: string; centeredHex: string; framecrc: string;
}[];

for (const fixture of fixtures) {
  for (const [position, format, expected] of [
    ["ow-iw:oh-ih", "rawvideo", Buffer.from(fixture.rightmostHex, "hex")],
    ["5:5", "rawvideo", Buffer.from(fixture.rightmostHex, "hex")],
    ["4:4", "rawvideo", Buffer.from(fixture.alignedHex, "hex")],
    ["6:6", "rawvideo", Buffer.from(fixture.centeredHex, "hex")],
    ["ow-iw:oh-ih", "framecrc", Buffer.from(fixture.framecrc)]
  ] as const) {
    test(`bundled ffmpeg preserves odd-canvas pad placement for ${fixture.format} ${position} ${format}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = Buffer.from(fixture.inputHex, "hex");
      let reserved = 0;
      try {
        await writeFuseFile(fs, "/in", input);
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", fixture.format,
            "-video_size", "8x6", "-framerate", "4", "-i", "/in", "-vf", `pad=iw+5:ih+5:${position}`,
            "-fps_mode", "passthrough", "-pix_fmt", fixture.format, "-bitexact", "-f", format, "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
        assert.equal(reserved, 0);
      } finally { await fs.destroy(); }
    });
  }
}
