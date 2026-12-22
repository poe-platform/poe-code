import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recorded from "./fixtures/ffmpeg-afftdn-float-rdft.json" with { type: "json" };

// FFmpeg 7.0.2 scalar recordings for 4099 stereo PCM16 frames at 48 kHz.
// The individual witnesses also agree with native SIMD dispatch. The complete
// streams follow the scalar real transform's float multiply/butterfly rounding.
for (const reference of recorded.cases) {
  test(`bundled afftdn preserves float real-transform precision in ${reference.format}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(recorded.inputBase64, "base64"));
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "48000", "-ac", "2", "-i", "/in",
        "-af", reference.format === "f32le" ? "afftdn" : "afftdn,aformat=sample_fmts=flt",
        "-f", reference.format, "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 4099 * 2 * (reference.format === "s24le" ? 3 : 4));
    if (reference.format === "f32le") assert.equal(output.readFloatLE(6775 * 4), 0.07447817176580429);
    else if (reference.format === "s32le") assert.equal(output.readInt32LE(6775 * 4), 159940656);
    else assert.equal(output.readIntLE(2405 * 3, 3), 35841);
    assert.equal(createHash("sha256").update(output).digest("hex"), reference.sha256);
  });
}
