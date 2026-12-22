import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 YUV444P recordings, four frames per case. Nonzero quadratic
// coefficients expose spatial and temporal offsets; zero offsets share a baseline.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-zoneplate-offsets.json.gz", import.meta.url))).toString()) as {
  size: string; offset: string; args: string[]; expectedHex: string;
}[];

for (const { size, offset, args, expectedHex } of cases) {
  test(`bundled zoneplate applies ${offset} at ${size}`, async t => {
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
    assert.deepEqual(output, Buffer.from(expectedHex, "hex"));
    assert.ok(checks > 1, "generation must keep consulting the caller budget");
    assert.ok(peak >= output.length, "frame storage must be admitted");
    assert.equal(reserved, 0);
  });
}
