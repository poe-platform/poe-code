import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const samples = [-2, -1.234567890123, -1e-8, 0, 1e-8, 0.123456789123, 1.234567890123, 2];
// FFmpeg 5.1.4 WASM double samples with a float32 contrast option.
const contrasted = [-1.2246467991473532e-16, -0.9160613600353182, -1.8497697486662618e-8, 0,
  1.8497697486662618e-8, 0.223121101257472, 0.9160613600353182, 1.2246467991473532e-16];

for (const [format, graph] of [["dbl", false], ["dblp", true]] as const) {
  for (const [filter, expected] of [["acontrast=33.3", contrasted], ["anull", samples]] as const) {
    test(`bundled ffmpeg retains ${format} precision through ${filter} (graph=${graph})`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.alloc(samples.length * 8);
      samples.forEach((sample, i) => input.writeDoubleLE(sample, i * 8));
      await writeFuseFile(fs, "/in", input);
      const expression = `aformat=sample_fmts=${format},${filter},ashowinfo`;
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "info", "-f", "f64le", "-ar", "8000", "-ac", "1", "-i", "/in",
          ...(graph ? ["-filter_complex", `[0:a]${expression}[out]`, "-map", "[out]"] : ["-af", expression]),
          "-f", "f64le", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, input.length);
      expected.forEach((value, i) => {
        const actual = output.readDoubleLE(i * 8);
        assert.ok(Math.abs(actual - value) <= Math.abs(value) * 1e-14, `sample ${i}: ${actual}, expected ${value}`);
      });
      assert.ok(stderr.includes(`fmt:${format} `), stderr);
    });
  }
}
