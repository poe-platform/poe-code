import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2: 4800 alternating +16/-16 mono samples at 48 kHz.
// Read-only assignments return 234 and Invalid argument without emitting PCM.
const input = Buffer.from("1000f0ff".repeat(2400), "hex");

for (const option of ["integrated", "range", "lra_low", "lra_high", "sample_peak", "true_peak", ""]) {
  test(`bundled ebur128 ${option ? `rejects read-only ${option}` : "preserves PCM"}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "", stdoutBytes = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-f", "s16le", "-ar", "48000", "-ac", "1", "-i", "/in",
        "-af", option ? `ebur128=${option}=1` : "ebur128", "-f", "s16le", "/out"],
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdoutBytes += bytes.byteLength; } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(stdoutBytes, 0);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    if (option) {
      assert.equal(result.exitCode, 234, stderr);
      assert.ok(stderr.includes(`Error applying option '${option}' to filter 'ebur128': Invalid argument`), stderr);
      await assert.rejects(readFuseFile(fs, "/out"), { code: "ENOENT" });
    } else {
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
    }
  });
}
