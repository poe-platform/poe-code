import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Eight 16x16 YUV420P frames at 5 fps. Recorded FFmpeg 7.0.2 accepts both
// spellings, with identical output per bitrate and distinct output across rates.
const input = readFileSync(new URL("./fixtures/ffmpeg-bitrate-alias.yuv", import.meta.url));

test("bundled FFmpeg accepts -b as the video bitrate alias", async () => {
  const outputs: Buffer[] = [];
  for (const rate of ["2k", "20k"]) {
    const encoded: Buffer[] = [];
    for (const flag of ["-b", "-b:v"]) {
      const fs = createMemoryFuseFileSystem();
      let reserved = 0, peak = 0, checks = 0;
      try {
        await writeFuseFile(fs, "/in", input);
        let stderr = "";
        const context = {
          command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
          checkBudget() { checks++; },
          memoryBudget: { reserve(bytes: number) {
            reserved += bytes;
            peak = Math.max(peak, reserved);
            return () => { reserved -= bytes; };
          } }
        };
        const result = await createFfmpegCommand().execute({
          ...context, args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "yuv420p",
            "-video_size", "16x16", "-framerate", "5", "-i", "/in", "-c:v", "libx264",
            "-preset", "veryfast", flag, rate, "-pix_fmt", "yuv420p", "-bitexact", "-f", "mp4", "/out"]
        });
        assert.equal(result.exitCode, 0, stderr);
        encoded.push(Buffer.from(await readFuseFile(fs, "/out")));
        assert.ok(peak > input.length, "accounts for runtime and output memory");
        assert.ok(checks > 1, "checks the execution budget while encoding");
        assert.equal(reserved, 0, "releases encoding memory");

        stderr = "";
        const decoded = await createFfmpegCommand().execute({
          ...context, args: ["-v", "error", "-i", "/out", "-pix_fmt", "yuv420p", "-f", "rawvideo", "/decoded"]
        });
        assert.equal(decoded.exitCode, 0, stderr);
        assert.equal((await readFuseFile(fs, "/decoded")).length, input.length, "decodes every frame");
        assert.equal(reserved, 0, "releases decoding memory");
      } finally { await fs.destroy(); }
    }
    assert.deepEqual(encoded[0], encoded[1], `equivalent bitrate spellings at ${rate}`);
    outputs.push(encoded[0]!);
  }
  assert.notDeepEqual(outputs[0], outputs[1], "the selected bitrate affects encoded output");
});
