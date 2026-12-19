import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePcm, encodeWav, probeAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

function report(stderr: string): Record<string, string> {
  return JSON.parse(stderr.slice(stderr.lastIndexOf("{"), stderr.lastIndexOf("}") + 1));
}

for (const transient of [true, false]) {
  test(`bundled loudnorm preserves linked float stereo with ${transient ? "measured second-pass correction" : "ordinary one-pass normalization"}`, async () => {
    const rate = 48000, frames = rate * (transient ? 8 : 3);
    const left = Float64Array.from({ length: frames }, (_, i) => {
      if (transient && (i < rate / 2 || i >= frames - rate / 2)) return 0;
      const t = i / rate;
      return transient
        ? (0.012 * Math.sin(2 * Math.PI * 997 * t) + 0.007 * Math.sin(2 * Math.PI * 233 * t + 0.3))
          * (1 + 0.4 * Math.sin(2 * Math.PI * 0.7 * t))
        : 0.125 * Math.sin(2 * Math.PI * 997 * t);
    });
    if (transient) for (const start of [rate * 2 + 3, rate * 4 + 11, rate * 6 + 17]) {
      for (const [i, sample] of [0.2, 0.6, 0.85, 0.63, 0.18, -0.4, -0.7, -0.3].entries()) left[start + i]! += sample;
    }
    const fs = createMemoryFuseFileSystem();
    const run = async (args: string[]) => {
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      return stderr;
    };
    try {
      await writeFuseFile(fs, "/source.wav", encodeWav({ sampleRate: rate,
        channels: [left, left.map(sample => sample / 2)] }, { float: true, bitsPerSample: 32 }));
      const first = await run(["-y", "-i", "/source.wav", "-af", "loudnorm=I=-16:TP=-1:LRA=11:print_format=json",
        "-ar", "48000", "-c:a", "pcm_f32le", "/first.wav"]);
      let measured = report(first);
      let path = "/first.wav";
      if (transient) {
        // Recorded native FFmpeg 7.0.2 controls; the same first-pass values
        // are fed back to the bundled command, including its target_offset.
        assert.deepEqual([measured.input_i, measured.input_tp, measured.input_lra, measured.input_thresh,
          measured.output_i, measured.target_offset], ["-37.92", "-1.23", "1.80", "-47.92", "-17.42", "1.42"]);
        const second = await run(["-y", "-i", "/source.wav", "-af", `loudnorm=I=-16:TP=-1:LRA=11:measured_I=${measured.input_i}:measured_TP=${measured.input_tp}:measured_LRA=${measured.input_lra}:measured_thresh=${measured.input_thresh}:offset=${measured.target_offset}:linear=false:print_format=json`,
          "-ar", "48000", "-c:a", "pcm_f32le", "/second.wav"]);
        measured = report(second);
        assert.deepEqual(measured, {
          input_i: "-37.92", input_tp: "-1.23", input_lra: "1.80", input_thresh: "-47.92",
          output_i: "-16.00", output_tp: "-1.00", output_lra: "0.90", output_thresh: "-26.06",
          normalization_type: "dynamic", target_offset: "0.00"
        });
        path = "/second.wav";
      }
      assert.ok(Math.abs(Number(measured.output_i) + 16) <= 0.3, JSON.stringify(measured));
      assert.ok(Number(measured.output_tp) <= -0.9, JSON.stringify(measured));
      const bytes = await readFuseFile(fs, path);
      const stream = probeAudio(bytes).streams[0]!;
      assert.equal(stream.codec, "pcm_float");
      assert.equal(stream.bitsPerSample, 32);
      const audio = decodePcm(bytes);
      assert.equal(audio.sampleRate, rate);
      assert.equal(audio.channels.length, 2);
      assert.equal(audio.channels[0]!.length, frames);
      for (let i = 0; i < frames; i++) {
        const l = audio.channels[0]![i]!, r = audio.channels[1]![i]!;
        assert.ok(Number.isFinite(l) && Math.abs(l) < 1);
        assert.equal(r, l / 2);
        if (transient && (i < rate * 0.49 || i > frames - rate * 0.49)) assert.equal(l, 0);
      }
      // Remeasure the written 48 kHz WAV with both meters, rather than only
      // trusting the normalization report from the oversampled filter.
      const loudness = await run(["-i", path, "-af", "loudnorm=print_format=json", "-f", "null", "-"]);
      const written = report(loudness);
      assert.ok(Math.abs(Number(written.input_i) + 16) <= 0.3, loudness);
      assert.ok(Number(written.input_tp) <= -0.9, loudness);
      const ebur = await run(["-i", path, "-af", "ebur128=peak=true", "-f", "null", "-"]);
      const summary = ebur.slice(ebur.lastIndexOf("Summary:")).split("\n").map(line => line.trim());
      const integrated = Number.parseFloat(summary.find(line => line.startsWith("I:"))!.slice(2));
      const peak = Number.parseFloat(summary.find(line => line.startsWith("Peak:"))!.slice(5));
      assert.ok(Math.abs(integrated + 16) <= 0.3, ebur);
      assert.ok(peak <= -0.9, ebur);
    } finally {
      await fs.destroy();
    }
  });
}
