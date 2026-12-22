import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-xstack-depth.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: three primary frames and two secondary frames at 4 fps.
for (const fixture of fixtures) {
  for (const shortest of [0, 1]) {
    test(`bundled ffmpeg fills ${fixture.format} xstack gaps at native depth, shortest=${shortest}`, async () => {
      const fs = createMemoryFuseFileSystem();
      let reserved = 0;
      try {
        await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
        await writeFuseFile(fs, "/in2", Buffer.from(fixture.secondHex, "hex"));
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", ...["/in", "/in2"].flatMap(path => [
            "-f", "rawvideo", "-pixel_format", fixture.format, "-video_size", "8x6",
            "-framerate", "4", "-i", path
          ]), "-filter_complex", `[0:v][1:v]xstack=inputs=2:layout=0_0|10_0:fill=black:shortest=${shortest}[o]`,
          "-map", "[o]", "-fps_mode", "passthrough", "-pix_fmt", fixture.format,
          "-bitexact", "-f", "rawvideo", "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
        });
        assert.equal(result.exitCode, 0, stderr);
        const output = Buffer.from(await readFuseFile(fs, "/out"));
        const subsampled = fixture.format.includes("420");
        const frameBytes = subsampled ? 324 : 648;
        const black = fixture.format.includes("10le") ? [64, 514, 514] : [4112, 32896, 32896];
        assert.equal(output.length, frameBytes * (shortest ? 2 : 3));
        for (let frame = 0; frame < (shortest ? 2 : 3); frame++) {
          let offset = frame * frameBytes;
          for (let plane = 0; plane < 3; plane++) {
            const sub = plane && subsampled ? 2 : 1;
            for (let row = 0; row < 6 / sub; row++) {
              for (let x = 8 / sub; x < 10 / sub; x++) {
                assert.equal(output.readUInt16LE(offset + (row * 18 / sub + x) * 2), black[plane],
                  `frame ${frame}, plane ${plane}, gap (${x}, ${row})`);
              }
            }
            offset += (18 / sub) * (6 / sub) * 2;
          }
        }
        assert.equal(createHash("sha256").update(output).digest("hex"), fixture.sha256[shortest]);
        assert.equal(reserved, 0);
      } finally { await fs.destroy(); }
    });
  }
}
