import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { createFfmpegCommand, type FfmpegLimits } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: 500ms|1250000us splits eight gray frames at
// 4 fps into [0,2), [2,5), [5,8), preserving packet times and zero-seeded CRCs.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/segment-duration-units.json.gz", import.meta.url))).toString()) as {
  inputHex: string; limits: FfmpegLimits;
  cases: { name: string; args: string[]; expected: string }[];
};

for (const entry of fixture.cases) {
  it(entry.name, async () => {
    const files = new Map<string, Uint8Array>([["/in", Buffer.from(fixture.inputHex, "hex")]]);
    let stderr = "";
    const result = await executeWithFiles(createFfmpegCommand({ limits: fixture.limits }), {
      command: "ffmpeg", args: entry.args, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, files);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(new TextDecoder().decode(files.get("/out")), entry.expected);
  });
}
