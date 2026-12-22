import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// First 32 mono PCM16 samples from the FFmpeg 7.0.2 recording, volume=0.5.
// Stable input covers option admission, not dynamic format-change reinitialization.
const input = Buffer.from(
  "000010050b0ada0e6913a417791bd71eb021f823a425ad260f27c926db254a241b22" +
  "5a1f111c4e182314a10fdb0ae605d800c6fbc6f6eff154ed09e922e5afe1", "hex");
const expected = Buffer.from(
  "0000880206056d07b409d20bbc0d6c0fd810fc11d212561388136413ee1225120e11" +
  "ad0f080e270c120ad0076e05f3026c00e3fd63fbf8f8aaf684f491f2d8f0", "hex");

for (const option of [[], ["-reinit_filter", "0"], ["-reinit_filter", "1"]]) {
  test(`bundled ffmpeg filters stable PCM with ${option.join(" ") || "default reinitialization"}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "", checks = 0, reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", ...option, "-f", "s16le", "-ar", "8000", "-ac", "1",
        "-i", "/in", "-af", "volume=0.5", "-t", "1.7", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 0);
    assert.equal(reserved, 0);
  });
}
