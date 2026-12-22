import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 RGB24 recordings: bailout 2 versus 4 with iteration_count
// coloring, black interiors, zoom and morph across four frames.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-mandelbrot-bailout.json.gz", import.meta.url))).toString()) as {
  size: string; bailout: number; args: string[]; expectedHex: string;
}[];

for (const size of new Set(cases.map(entry => entry.size))) {
  test(`bundled mandelbrot selects the first escaped iteration for each bailout at ${size}`, async t => {
    const outputs: Buffer[] = [];
    for (const { bailout, args, expectedHex } of cases.filter(entry => entry.size === size)) {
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
      assert.deepEqual(output, Buffer.from(expectedHex, "hex"), `bailout=${bailout}`);
      outputs.push(output);
      assert.ok(checks > 1, "generation must keep consulting the caller budget");
      assert.ok(peak >= 512 * 1024 * 1024, "admit the bounded WASM heap for orbit history and frames");
      assert.equal(reserved, 0);
    }
    assert.equal(outputs.length, 2);
    assert.notDeepEqual(outputs[0], outputs[1], "the escape radius must change iteration coloring");
  });
}
