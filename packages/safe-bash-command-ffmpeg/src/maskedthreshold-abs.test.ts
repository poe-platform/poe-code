import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings, four YUV444P frames per case.
const cases = ["abs", "diff"].flatMap(mode => JSON.parse(gunzipSync(readFileSync(
  new URL(`./fixtures/maskedthreshold-${mode}.json.gz`, import.meta.url))).toString()) as {
  name: string; args: string[]; files: Record<string, string>; hex: string;
}[]);
for (const sample of cases) {
  it(`matches recorded ${sample.name}`, async () => {
    const files = Object.fromEntries(Object.entries(sample.files).map(([path, hex]) => [`/${path}`, Buffer.from(hex, "hex")]));
    const volume = Volume.fromJSON(files);
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: sample.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/out"), Buffer.from(sample.hex, "hex"));
    for (const [path, bytes] of Object.entries(files)) assert.deepEqual(volume.readFileSync(path), bytes);
  });
}

for (const [graph, expected, message, maxOutputBytes] of [
  ["maskedthreshold[v]", [100, 99, 101, 100], "", 4],
  ["[0:v][1:v]maskedthreshold=threshold=8:planes=0:mode=0[v]", [100, 100, 100, 100], "", 4],
  ["[0:v][1:v]maskedthreshold=threshold=65535[v]", [98, 99, 101, 102], "", 4],
  ["[0:v][1:v]maskedthreshold[v]", [], "maxOutputBytes", 3],
  ["[0:v]maskedthreshold[v]", [], "two video inputs", 4],
  ["[0:v][2:v]maskedthreshold[v]", [], "unavailable", 4],
  ["[0:v][1:v]maskedthreshold[wrong]", [], "mapped exactly once", 4],
  ["[0:v][1:v]maskedthreshold=mode=diff[v]", [98, 99, 99, 99], "", 4],
  ["[0:v][1:v]maskedthreshold=mode=diff[v]", [], "maxOutputBytes", 3]
] as const) {
  it(`handles ${graph} with output limit ${maxOutputBytes}`, async () => {
    const volume = Volume.fromJSON({ "/0": Buffer.from([98, 99, 101, 102]),
      "/1": Buffer.from([100, 100, 100, 100]), "/out": "KEEP" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes } }), {
      command: "ffmpeg", args: ["-v", "error", "-y", ...["/0", "/1"].flatMap(path => [
        "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "4x1", "-framerate", "4", "-i", path
      ]), "-filter_complex", graph, "-map", "[v]", "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    if (message) {
      assert.notEqual(result.exitCode, 0);
      assert.ok(stderr.includes(message), stderr);
      assert.equal(volume.readFileSync("/out").toString(), "KEEP");
    } else {
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(volume.readFileSync("/out"), Buffer.from(expected));
    }
  });
}
