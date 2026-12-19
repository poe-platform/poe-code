import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled loudnorm formats its summary independently of JSON without changing PCM", async () => {
  // Recorded FFmpeg 5.1.4 measurements, qualified against the unchanged
  // FFmpeg 7.0.2 af_loudnorm.c SUMMARY format. Direct 192 kHz PCM avoids
  // resampling; 86401 frames exceeds the 400 ms integrated-loudness gate.
  const input = Buffer.alloc(86401 * 2);
  for (let i = 0; i < 86401; i++) {
    input.writeInt16LE(Math.round(3500 * Math.sin(i * 2 * Math.PI * 1000 / 192000)
      + 800 * Math.cos(i * 0.173)), i * 2);
  }
  const run = async (format: string) => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "info", "-y", "-f", "s16le", "-ar", "192000", "-ac", "1", "-i", "/in",
          "-af", `loudnorm=${format}`, "-f", "s16le", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, input.length);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      return { output, stderr };
    } finally { await fs.destroy(); }
  };

  const json = await run("print_format=json");
  const summary = await run("print_format=json:print_format=summary");
  assert.deepEqual(summary.output, json.output);
  assert.notDeepEqual(json.output, input);
  const jsonStart = json.stderr.lastIndexOf("\n{\n");
  assert.notEqual(jsonStart, -1, json.stderr);
  assert.equal(json.stderr.slice(jsonStart, json.stderr.indexOf("}\n", jsonStart) + 2), '\n{\n'
    + '\t"input_i" : "-21.95",\n'
    + '\t"input_tp" : "-17.64",\n'
    + '\t"input_lra" : "0.00",\n'
    + '\t"input_thresh" : "-31.95",\n'
    + '\t"output_i" : "-24.05",\n'
    + '\t"output_tp" : "-19.69",\n'
    + '\t"output_lra" : "0.00",\n'
    + '\t"output_thresh" : "-34.05",\n'
    + '\t"normalization_type" : "linear",\n'
    + '\t"target_offset" : "0.05"\n'
    + '}\n');
  const summaryStart = summary.stderr.lastIndexOf("\nInput Integrated:");
  assert.notEqual(summaryStart, -1, summary.stderr);
  const summaryEnd = summary.stderr.indexOf("\n", summary.stderr.indexOf("Target Offset:", summaryStart));
  assert.notEqual(summaryEnd, -1, summary.stderr);
  assert.equal(summary.stderr.slice(summaryStart, summaryEnd + 1), [
    "",
    "Input Integrated:    -22.0 LUFS",
    "Input True Peak:     -17.6 dBTP",
    "Input LRA:             0.0 LU",
    "Input Threshold:     -32.0 LUFS",
    "",
    "Output Integrated:   -24.1 LUFS",
    "Output True Peak:    -19.7 dBTP",
    "Output LRA:            0.0 LU",
    "Output Threshold:    -34.1 LUFS",
    "",
    "Normalization Type:   Linear",
    "Target Offset:        +0.1 LU",
    ""
  ].join("\n"));
});
