import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 RGB24 frames for identical seeded fields with both edge modes.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-life-stitch.json.gz", import.meta.url))).toString()) as {
  size: string; stitch: number; args: string[]; nativeHex: string;
}[];

for (const size of new Set(cases.map(entry => entry.size))) {
  test(`bundled life wraps both edges only with stitch=1 at ${size}`, async t => {
    const outputs: Buffer[] = [];
    for (const { args, stitch, nativeHex } of cases.filter(entry => entry.size === size)) {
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
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      const expected = Buffer.from(nativeHex, "hex");
      assert.equal(output.length, expected.length);
      assert.equal(output.findIndex((byte, index) => byte !== expected[index]), -1,
        `first differing native byte for stitch=${stitch}`);
      assert.ok(checks > 1, "generation must consult the caller budget");
      assert.ok(peak >= output.length, "live frames must be admitted");
      assert.equal(reserved, 0);
      outputs.push(output);
    }
    assert.equal(outputs.length, 2);
    const [width, height] = size.split("x").map(Number);
    const frameBytes = width! * height! * 3;
    assert.deepEqual(outputs[0]!.subarray(0, frameBytes), outputs[1]!.subarray(0, frameBytes),
      "stitch must not change the initial field");
    assert.notDeepEqual(outputs[0]!.subarray(frameBytes), outputs[1]!.subarray(frameBytes),
      "edge wrapping must change subsequent generations");
  });
}
