import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 RGB24 recordings: 32 versus 64 orbit iterations with
// inner=convergence, outer=iteration_count, zoom and morph over four frames.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-mandelbrot-maxiter.json.gz", import.meta.url))).toString()) as {
  size: string; maxiter: number; args: string[]; expectedHex: string;
}[];

for (const size of new Set(cases.map(entry => entry.size))) {
  test(`bundled mandelbrot applies maxiter to orbit and convergence coloring at ${size}`, async t => {
    const outputs: Buffer[] = [];
    for (const { maxiter, args, expectedHex } of cases.filter(entry => entry.size === size)) {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      let stderr = "", reserved = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          assert.ok(checks > 0, "check the caller budget before admitting memory");
          assert.ok(bytes >= 512 * 1024 * 1024, "admit the bounded WASM heap for orbit history and frames");
          reserved += bytes;
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.deepEqual(output, Buffer.from(expectedHex, "hex"), `maxiter=${maxiter}`);
      outputs.push(output);
      assert.ok(checks > 1, "generation must keep consulting the caller budget");
      assert.equal(reserved, 0);
    }
    assert.equal(outputs.length, 2);
    assert.notDeepEqual(outputs[0], outputs[1], "maxiter must change convergence colors");
  });
}
