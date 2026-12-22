import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 RGB24 recordings, four frames per palette and paired iteration_count control.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-mandelbrot-outer.json.gz", import.meta.url))).toString()) as {
  size: string; outer: string; args: string[]; expected: string;
}[];

for (const { size, outer, args, expected } of cases) {
  test(`bundled mandelbrot selects ${outer} exterior colors at ${size}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, Buffer.from(expected, "hex"));
    assert.ok(checks > 1, "generation must keep consulting the caller budget");
    assert.equal(reserved, 0);
    if (outer !== "iteration_count") {
      const control = cases.find(entry => entry.size === size && entry.outer === "iteration_count")!;
      assert.notDeepEqual(output, Buffer.from(control.expected, "hex"));
    }
  });
}
