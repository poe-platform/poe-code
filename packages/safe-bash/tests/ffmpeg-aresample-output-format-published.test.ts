import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: 64 stereo float64 frames [0.125, 0.125] at 8 kHz.
// Integer filter output normalizes the mono mix; double output keeps equal-power gain.
const input = Buffer.from("000000000000c03f".repeat(128), "hex");

for (const [options, format, sampleHex] of [
  ["ochl=mono", "s16le", "0010"],
  ["ochl=mono", "f64le", "cd3b7f669ea0c63f"],
  ["ochl=mono:osf=dbl", "s16le", "a116"],
  ["ochl=mono:osf=dbl", "f64le", "cd3b7f669ea0c63f"],
  ["ochl=mono:osf=s16", "s16le", "0010"],
  ["ochl=mono:osf=s16", "f64le", "000000000000c03f"],
  ["out_chlayout=mono:out_sample_fmt=dbl", "s16le", "a116"],
  ["out_chlayout=mono:out_sample_fmt=s16", "f64le", "000000000000c03f"],
  ["ochl=mono:osf=dbl:out_sample_fmt=s16", "s16le", "0010"],
  ["ochl=mono:out_sample_fmt=s16:osf=dbl", "s16le", "a116"]
] as const) {
  test(`bundled aresample=${options} negotiates normalization before ${format} encoding`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-af", `aresample=${options}`, "-f", format, "/out"],
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(sampleHex.repeat(64), "hex"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}
