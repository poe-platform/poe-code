import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 YUV444P recordings: four frames, all three planes, with only
// sine-table precision changing between each size's 8-bit and 10-bit pair.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-zoneplate-precision.json.gz", import.meta.url))).toString()) as {
  size: string; precision: number; args: string[]; expectedHex: string;
}[];

for (const { size, precision, args, expectedHex } of cases) {
  test(`bundled zoneplate uses ${precision}-bit sine-table precision at ${size}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(expectedHex, "hex"));
  });
}
