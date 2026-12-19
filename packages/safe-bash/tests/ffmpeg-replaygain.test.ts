import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-replaygain.json" with { type: "json" };

// FFmpeg 5.1.4 (@ffmpeg/core 0.12.10): 256 PCM16 frames at 8000 Hz.
// Mono is remixed to stereo with center-channel gain before ReplayGain analysis.
for (const [name, channels, inputHex, filters, expectedHex] of [
  ["mono ReplayGain", 1, fixture.inputHex, ["-af", "replaygain"], fixture.stereoHex],
  ["mono ReplayGain graph", 1, fixture.inputHex,
    ["-filter_complex", "[0:a]replaygain[out]", "-map", "[out]"], fixture.stereoHex],
  ["stereo ReplayGain", 2, fixture.stereoHex, ["-af", "replaygain"], fixture.stereoHex],
  ["mono passthrough", 1, fixture.inputHex, ["-af", "anull"], fixture.inputHex]
] as const) {
  test(`bundled FFmpeg preserves reference PCM for ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(inputHex, "hex");
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", String(channels),
          "-i", "/in", ...filters, "-f", "s16le", "/out"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(expectedHex, "hex"));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await fs.destroy();
    }
  });
}
