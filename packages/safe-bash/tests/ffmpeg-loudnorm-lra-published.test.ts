import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: measured LRA 5 permits linear gain at the default
// target 7, but target 2 requires dynamic processing despite a safe true peak.
// Hash all 4000 mono PCM16 samples after resampling back to 8 kHz.
const recording = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-loudnorm-lra.json.gz", import.meta.url
))).toString()) as {
  input: string;
  cases: { name: string; args: string[]; sha256: string; peak: number }[];
};

for (const fixture of recording.cases) {
  test(`bundled loudnorm selects normalization from measured LRA: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(recording.input, "base64");
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peakMemory = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peakMemory = Math.max(peakMemory, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 4000 * 2);
    assert.equal(createHash("sha256").update(output).digest("hex"), fixture.sha256);
    let peak = 0;
    for (let i = 0; i < output.length; i += 2) peak = Math.max(peak, Math.abs(output.readInt16LE(i)));
    assert.equal(peak, fixture.peak);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.ok(peakMemory > 0);
    assert.equal(reserved, 0);
  });
}
