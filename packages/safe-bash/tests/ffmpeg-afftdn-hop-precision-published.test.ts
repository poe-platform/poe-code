import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recorded from "./fixtures/ffmpeg-afftdn-hop-precision.json" with { type: "json" };

// FFmpeg 7.0.2's recorded 48 kHz PCM32 stream crosses a float rounding boundary
// at sample 2216 unless afftdn rounds the hop duration to float before smoothing.
// The 32768 Hz control has an exactly representable hop duration; its recording
// agrees between the double-precision implementation and upstream Wasm FFmpeg.
for (const reference of recorded.cases) {
  test(`bundled afftdn preserves hop precision at ${reference.rate} Hz`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(recorded.inputBase64, "base64");
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", String(reference.rate), "-ac", "1", "-i", "/in",
        "-af", "aformat=sample_fmts=dblp,afftdn,aformat=sample_fmts=flt", "-f", "s32le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, input.length * 2);
    assert.equal(output.readInt32LE(2216 * 4), reference.sample2216);
    assert.equal(createHash("sha256").update(output).digest("hex"), reference.sha256);
  });
}
