import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { createFfmpegCommand, type FfmpegLimits } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: equal PTS stay together at timestamp boundaries
// (indices 2 and 6), but frame boundaries split pairs (indices 1 and 3).
// Each selected pad resets PTS with setpts=N; framecrc proves frame membership.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/segment-ties.json.gz", import.meta.url))).toString()) as {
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
    assert.equal(new TextDecoder().decode(files.get("/out")!), entry.expected);
  });
}
