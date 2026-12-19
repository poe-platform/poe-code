import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const frames = 86401;
const input = Buffer.alloc(frames * 2);
for (let i = 0; i < frames; i++) {
  input.writeInt16LE(Math.round(3500 * Math.sin(i * 2 * Math.PI * 1000 / 192000)
    + 800 * Math.cos(i * 0.173)), i * 2);
}

async function run(value?: string, channels = 1) {
  const fs = createMemoryFuseFileSystem();
  try {
    const source = Buffer.alloc(input.length * channels);
    for (let i = 0; i < frames; i++) for (let c = 0; c < channels; c++) {
      source.writeInt16LE(input.readInt16LE(i * 2), (i * channels + c) * 2);
    }
    await writeFuseFile(fs, "/in", source);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "info", "-y", "-f", "s16le", "-ar", "192000", "-ac", String(channels), "-i", "/in",
        "-af", `loudnorm=print_format=json${value === undefined ? "" : `:dual_mono=${value}`}`,
        "-f", "s16le", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, source.length);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), source);
    return { output, report: JSON.parse(stderr.slice(stderr.lastIndexOf("{"), stderr.lastIndexOf("}") + 1)) };
  } finally { await fs.destroy(); }
}

test("bundled loudnorm weights both mono meters and changes PCM gain for dual_mono", async () => {
  const ordinary = await run();
  const dual = await run("true");
  // Recorded @ffmpeg/core 0.12.10 (FFmpeg 5.1.4) measurements, qualified
  // against FFmpeg 7.0.2's unchanged libebur128 mono weighting. Direct
  // 192 kHz PCM avoids resampling and this clip exceeds the 400 ms gate.
  for (const [actual, integrated, threshold, peak] of [
    [ordinary, "-21.95", "-31.95", "-19.69"],
    [dual, "-18.95", "-28.95", "-22.69"]
  ] as const) {
    assert.deepEqual(actual.report, {
      input_i: integrated, input_tp: "-17.64", input_lra: "0.00", input_thresh: threshold,
      output_i: "-24.05", output_tp: peak, output_lra: "0.00", output_thresh: "-34.05",
      normalization_type: "linear", target_offset: "0.05"
    });
    const gain = 10 ** ((-24 - Number(integrated)) / 20);
    for (let i = 0; i < frames; i++) {
      const expected = input.readInt16LE(i * 2) * gain;
      assert.ok(Math.abs(actual.output.readInt16LE(i * 2) - expected) <= 1, `PCM sample ${i}`);
    }
  }
  assert.notDeepEqual(dual.output, ordinary.output);
  for (const value of ["1", "yes", "y", "on", "TRUE"]) assert.deepEqual(await run(value), dual, value);
  for (const value of ["0", "false", "no", "n", "off", "FALSE"]) assert.deepEqual(await run(value), ordinary, value);
});

test("bundled loudnorm leaves stereo metering and PCM unchanged with dual_mono", async () => {
  const ordinary = await run(undefined, 2);
  assert.deepEqual(await run("true", 2), ordinary);
  assert.deepEqual(await run("false", 2), ordinary);
  assert.equal(ordinary.report.input_i, "-18.95");
  assert.equal(ordinary.report.input_tp, "-17.64");
  assert.equal(ordinary.report.output_i, "-24.05");
  assert.equal(ordinary.report.output_tp, "-22.69");
});
