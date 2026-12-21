import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings, four YUV444P frames per case.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/maskedclamp.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; files: Record<string, string>; hex: string;
}[];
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

for (const [graph, message] of [
  ["maskedclamp[v]", ""],
  ["[0:v][1:v][2:v]maskedclamp=planes=0[v]", ""],
  ["[0:v][1:v]maskedclamp[v]", "three video inputs"],
  ["[0:v][1:v][3:v]maskedclamp[v]", "unavailable"],
  ["[0:v][1:v][2:v]maskedclamp[wrong]", "mapped exactly once"],
  ["[0:v][1:v][2:v]maskedclamp=undershoot=-1[v]", "invalid undershoot"]
]) {
  it(`handles graph ${graph} without overwriting output on rejection`, async () => {
    const volume = Volume.fromJSON({ "/0": Buffer.from([0, 255]), "/1": Buffer.from([30, 30]),
      "/2": Buffer.from([210, 210]), "/out": "KEEP" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: ["-v", "error", "-y", ...["/0", "/1", "/2"].flatMap(path => [
        "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "2x1", "-framerate", "4", "-i", path
      ]), "-filter_complex", graph!, "-map", "[v]", "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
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
      assert.deepEqual(volume.readFileSync("/out"), Buffer.from(graph!.includes("planes=0") ? [0, 255] : [30, 210]));
    }
  });
}
