import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 RGB24 recordings, four frames per case. The three option
// comparisons share one baseline at each size; no native process runs in tests.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-mandelbrot-morph.json.gz", import.meta.url))).toString()) as {
  size: string; option: string; args: string[]; nativeHex: string;
}[];

for (const size of new Set(cases.map(entry => entry.size))) {
  test(`bundled mandelbrot applies both morph frequencies and amplitude at ${size}`, async t => {
    const [width, height] = size.split("x").map(Number);
    const frameBytes = width! * height! * 3;
    let baseline: Buffer | undefined;
    for (const { option, args, nativeHex } of cases.filter(entry => entry.size === size)) {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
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
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, frameBytes * 4);
      assert.deepEqual(output, Buffer.from(nativeHex, "hex"), option);
      if (option === "baseline") baseline = output;
      else {
        assert.ok(baseline);
        assert.notDeepEqual(output.subarray(frameBytes), baseline.subarray(frameBytes), `${option} must affect later frames`);
        if (option === "morphamp") {
          assert.notDeepEqual(output.subarray(0, frameBytes), baseline.subarray(0, frameBytes), "amplitude shifts the initial orbit");
        } else {
          assert.deepEqual(output.subarray(0, frameBytes), baseline.subarray(0, frameBytes), "frequency has no effect at time zero");
        }
      }
      assert.ok(checks > 1, "generation must keep consulting the caller budget");
      assert.ok(peak >= output.length, "frame memory must be admitted");
      assert.equal(reserved, 0);
    }
  });
}
