import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Native FFmpeg 7.0.2 leaves audio-only output unchanged by -apad, even with
// -shortest. These PCM samples and the half-volume result are recorded bytes.
const input = Buffer.from("000010050b0ada0e6913a417791bd71eb021f823a425ad260f27c926db254a241b225a1f111c4e182314a10fdb0ae605d800c6fbc6f6eff154ed09e922e5afe1", "hex");
const expected = Buffer.from("0000880206056d07b409d20bbc0d6c0fd810fc11d212561388136413ee1225120e11ad0f080e270c120ad0076e05f3026c00e3fd63fbf8f8aaf684f491f2d8f0", "hex");

for (const padding of [false, true]) {
  test(`bundled ffmpeg accepts audio-only shortest output with apad=${padding}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    let reservations = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
          "-shortest", ...(padding ? ["-apad", "pad_dur=0.2"] : []),
          "-af", "volume=0.5", "-t", "1.7", "-f", "s16le", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) {
          reservations++;
          reserved += bytes;
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(reservations > 0);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
