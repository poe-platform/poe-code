import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2: 4800 alternating +16/-16 PCM16 samples at 48 kHz mono.
// Unknown keys return 8 and Option not found without emitting PCM.
for (const output of ["/out", "pipe:1"]) {
  test(`bundled ebur128 rejects unknown options before writing ${output}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from("1000f0ff".repeat(2400), "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "s16le", "-ar", "48000", "-ac", "1", "-i", "/in",
        "-af", "ebur128=unknown=1", "-f", "s16le", output],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 8, stderr);
    assert.ok(stderr.includes("Error applying option 'unknown' to filter 'ebur128': Option not found"), stderr);
    await assert.rejects(readFuseFile(fs, "/out"), { code: "ENOENT" });
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}
