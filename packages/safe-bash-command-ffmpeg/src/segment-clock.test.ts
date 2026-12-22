import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { createFfmpegCommand, type FfmpegLimits } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";
import { parseVideoSegmentGraph } from "./video-segment.js";

// FFmpeg 7.0.2 recordings: quoted, escaped clock timestamps cut eight
// gray frames at 4 fps into [0,2), [2,5), [5,8), preserving packet times.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/segment-clock.json.gz", import.meta.url))).toString()) as {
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

it("decodes graph escaping before clock option escaping", () => {
  const points = String.raw`00\\:00\\:00.500|00\\:00\\:01.250`;
  const graph = `[0:v]segment=timestamps=${points}[s0][s1][s2];[s0]nullsink;[s2]nullsink`;
  assert.deepEqual(parseVideoSegmentGraph(graph, new Set(["[s1]"]))?.points, [0.5, 1.25]);
});

it("rejects clock separators that are unprotected at the option layer", () => {
  const graph = "[0:v]segment=timestamps='00:00:00.500'[s0][s1];[s0]nullsink";
  assert.throws(() => parseVideoSegmentGraph(graph, new Set(["[s1]"])), /unexpected option separator/);
});
