import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const samples = [-2, -1.234567890123, -1e-8, 0, 1e-8, 0.123456789123, 1.234567890123, 2];
// FFmpeg 5.1.4 WASM reference, also checked against the 7.0.2 double kernel
// using Python math.sin and float32 contrast / 750. Includes zero crossings.
const references = [
  ["anull", samples],
  ["acontrast=0", [-1.2246467991473532e-16, -0.9328837110185461, -1.5707963267948965e-8, 0, 1.5707963267948965e-8, 0.19271225900603337, 0.9328837110185461, 1.2246467991473532e-16]],
  ["aecho=1:1:1:0.5,acontrast=0,atrim=end_sample=8", [-1, -1, -1.5707963267948965e-8, 0, 1.5707963267948965e-8, 0.19271225900603337, 1, 1]],
  ["acontrast=33.3", [-1.2246467991473532e-16, -0.9160613600353182, -1.8497697486662618e-8, 0, 1.8497697486662618e-8, 0.223121101257472, 0.9160613600353182, 1.2246467991473532e-16]],
  ["acontrast=100", [-1.2246467991473532e-16, -0.8770232312240087, -2.4085544114446604e-8, 0, 2.4085544114446604e-8, 0.2833522161794858, 0.8770232312240087, 1.2246467991473532e-16]]
] as const;

for (const [filter, expected] of references) {
  for (const format of ["dbl", "dblp"]) {
    for (const channels of [1, 2]) {
      for (const graph of [false, true]) {
        it(`${filter} retains ${format} precision (${channels} channels, graph=${graph})`, async () => {
          const input = Buffer.alloc(samples.length * channels * 8);
          for (let i = 0; i < samples.length; i++) {
            for (let c = 0; c < channels; c++) {
              input.writeDoubleLE(samples[c === 0 ? i : samples.length - 1 - i]!, (i * channels + c) * 8);
            }
          }
          const volume = Volume.fromJSON({ "/in.raw": input });
          const expression = `aformat=sample_fmts=${format},${filter},ashowinfo`;
          let stderr = "";
          const result = await executeWithVolume(createFfmpegCommand(), {
            args: ["-v", "info", "-f", "f64le", "-ar", "8000", "-ac", String(channels), "-i", "/in.raw",
              ...(graph ? ["-filter_complex", `[0:a]${expression}[out]`, "-map", "[out]"] : ["-af", expression]),
              "-f", "f64le", "/out.raw"],
            cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
          } as never, volume);
          assert.equal(result.exitCode, 0, stderr);
          const output = volume.readFileSync("/out.raw") as Buffer;
          assert.equal(output.length, input.length);
          for (let i = 0; i < samples.length; i++) {
            for (let c = 0; c < channels; c++) {
              const value = expected[c === 0 ? i : samples.length - 1 - i]!;
              const actual = output.readDoubleLE((i * channels + c) * 8);
              assert.ok(Math.abs(actual - value) <= Math.abs(value) * 1e-14,
                `channel ${c} sample ${i}: ${actual}, expected ${value}`);
            }
          }
          assert.ok(stderr.includes(`fmt:${filter.startsWith("aecho") ? "dblp" : format} `), stderr);
        });
      }
    }
  }
}
