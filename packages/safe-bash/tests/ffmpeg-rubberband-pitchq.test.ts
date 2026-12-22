import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled Rubber Band shifts both channels with speed and consistency pitch modes", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = Buffer.alloc(13312 * 4);
  for (let frame = 0; frame < 13312; frame++) {
    for (const [channel, frequency] of [400, 640].entries()) {
      input.writeInt16LE(Math.round(12000 * Math.sin(2 * Math.PI * frequency * frame / 16000)), frame * 4 + channel * 2);
    }
  }
  await writeFuseFile(fs, "/in", input);
  const outputs: Buffer[] = [];
  for (const mode of ["", ":pitchq=speed", ":pitchq=consistency"]) {
    let stderr = "", reserved = 0, checks = 0, peakReserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "s16le", "-ar", "16000", "-ac", "2", "-i", "/in",
        "-af", `rubberband=tempo=1.1:pitch=1.25${mode}`, "-t", "0.9", "-frames:a", "64", "-bitexact", "-c:a", "pcm_s16le", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peakReserved = Math.max(peakReserved, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    outputs.push(output);
    const frames = output.length / 4;
    assert.ok(frames > 9000 && frames < 13312, `${mode}: output frames ${frames}`);
    for (const [channel, frequency] of [400, 640].entries()) {
      // Project the middle of each channel onto the original and shifted tones.
      const power = (hz: number) => {
        let real = 0, imaginary = 0;
        for (let frame = Math.floor(frames / 4); frame < Math.floor(3 * frames / 4); frame++) {
          const sample = output.readInt16LE(frame * 4 + channel * 2);
          const phase = 2 * Math.PI * hz * frame / 16000;
          real += sample * Math.cos(phase);
          imaginary += sample * Math.sin(phase);
        }
        return real * real + imaginary * imaginary;
      };
      assert.ok(power(frequency * 1.25) > 100 * power(frequency), `${mode}: channel ${channel} pitch shift`);
    }
    assert.ok(checks > 1, "processing checks the execution budget");
    assert.ok(peakReserved >= input.length + output.length, "runtime memory is reserved");
    assert.equal(reserved, 0, "runtime reservations are released");
  }
  // FFmpeg's default opitch is zero, RubberBandOptionPitchHighSpeed.
  assert.deepEqual(outputs[0], outputs[1], "speed is the upstream default");
  assert.notDeepEqual(outputs[1], outputs[2], "consistency selects a different resampling mode");
});
