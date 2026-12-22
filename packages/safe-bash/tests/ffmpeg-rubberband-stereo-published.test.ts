import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-rubberband-stereo.json" with { type: "json" };

for (const frames of [6144, 9216, 13312]) {
  test(`bundled rubberband shifts both nonzero channels and bursts in ${frames} frames`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")).subarray(0, frames * 4));
    let control: Buffer | undefined;
    for (const detector of ["", ":detector=percussive", ":detector=soft"]) {
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "s16le", "-ar", "16000", "-ac", "2", "-i", "/in",
          "-af", `rubberband=tempo=1.1:pitch=1.25${detector}`, "-t", "0.9", "-frames:a", "64",
          "-bitexact", "-c:a", "pcm_s16le", "-f", "s16le", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(reserved, 0, "release memory after processing");
      assert.ok(peak > 0, "reserve processing memory");
      assert.ok(checks > 0, "meter processing");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length / 4, Math.round(frames / 1.1), "retain tempo-adjusted duration");
      if (control) {
        assert.equal(Buffer.compare(output, control), 0, "detector controls agree for these signals");
        continue;
      }
      control = output;
      // Native recordings establish these spectral bounds, independently of PCM
      // rounding, resampler choice and buffering in a particular Rubber Band build.
      const start = Math.floor(output.length / 16), end = Math.floor(output.length * 3 / 16);
      for (const [channel, original] of [400, 640].entries()) {
        const power = (frequency: number) => {
          let real = 0, imaginary = 0;
          for (let i = start; i < end; i++) {
            const sample = output.readInt16LE(i * 4 + channel * 2);
            const angle = 2 * Math.PI * frequency * i / 16000;
            real += sample * Math.cos(angle);
            imaginary += sample * Math.sin(angle);
          }
          return real * real + imaginary * imaginary;
        };
        let peakFrequency = 0, peakPower = 0;
        for (let frequency = original * 1.25 - 10; frequency <= original * 1.25 + 10; frequency++) {
          const energy = power(frequency);
          if (energy > peakPower) { peakFrequency = frequency; peakPower = energy; }
        }
        assert.ok(Math.abs(peakFrequency - original * 1.25) <= 6, `channel ${channel}: ${peakFrequency} Hz`);
        assert.ok(peakPower > 100 * power(original), `channel ${channel}: shifted tone dominates original`);
      }
    }
  });
}
