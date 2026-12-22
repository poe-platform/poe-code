import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-acrossover-precision.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: fourth-order, 500 Hz split, 129 mono PCM16 samples
// at 8 kHz. Native float/double outputs differ by at most 1.77e-8.
for (const inspectState of [false, true]) {
  test(`bundled acrossover honors double precision ${inspectState ? "across frames before packing" : "with float32 output"}`, async t => {
    const outputs: Buffer[] = [];
    for (const { precision, args: recordedArgs, expectedHex } of fixture.cases) {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from(fixture.inputHex, "hex");
      await writeFuseFile(fs, "/in", input);
      const args = [...recordedArgs];
      if (inspectState) {
        args[args.indexOf("-v") + 1] = "info";
        args[args.indexOf("-filter_complex") + 1] =
          `[0:a]asetnsamples=n=31:p=0,acrossover=split=500${precision ? ":precision=double" : ""}[low][high];` +
          "[low]ashowinfo[out];[high]anullsink";
        args[args.lastIndexOf("-f") + 1] = "f64le";
      }
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      const expected = Buffer.from(expectedHex, "hex");
      const sampleBytes = inspectState ? 8 : 4;
      assert.equal(output.length, input.length / 2 * sampleBytes);
      assert.equal(expected.length, input.length * 2);
      const samples = Array.from({ length: output.length / sampleBytes }, (_, index) =>
        inspectState ? output.readDoubleLE(index * 8) : output.readFloatLE(index * 4));
      for (const [index, value] of samples.entries()) {
        // Compare numerically: scalar/SIMD rounding need not have identical bits.
        assert.ok(Math.abs(value - expected.readFloatLE(index * 4)) <= 2e-7,
          `${precision ? "double" : "auto"} sample ${index}: ${value} != ${expected.readFloatLE(index * 4)}`);
      }
      if (inspectState) {
        const frames = stderr.split("\n").filter(line => line.includes("Parsed_ashowinfo_") && line.includes("fmt:"));
        assert.equal(frames.length, Math.ceil(samples.length / 31), stderr);
        assert.ok(frames.every(line => line.includes(precision ? "fmt:dblp " : "fmt:fltp ")), stderr);
        // f64le exposes the filter's values without rounding them to float32.
        assert.equal(samples.some(value => value !== Math.fround(value)), precision);
      } else {
        assert.equal(stderr, "");
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 1);
      assert.ok(peak > 0);
      assert.equal(reserved, 0);
      outputs.push(output);
    }
    assert.notDeepEqual(outputs[0], outputs[1], "precision must change the filtering arithmetic");
  });
}
