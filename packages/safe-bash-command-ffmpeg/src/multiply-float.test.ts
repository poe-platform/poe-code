import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: four float GBR frames, widths 8/16/32, masks 1/2/4/5/7.
const cases = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/multiply-float.json.gz", import.meta.url))).toString()) as {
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

for (const [graph, message, maxOutputBytes] of [
  ["multiply=0.5:0.25:1[v]", "", 3072],
  ["[0:v][1:v]multiply=0.5:0.25:1[v]", "maxOutputBytes", 3071],
  ["[0:v]multiply[v]", "two video inputs", 3072],
  ["[0:v][2:v]multiply[v]", "unavailable", 3072],
  ["[0:v][1:v]multiply[wrong]", "mapped exactly once", 3072]
] as const) {
  it(`validates ${graph} and output limit ${maxOutputBytes}`, async () => {
    const sample = cases[0]!;
    const volume = Volume.fromJSON({ ...Object.fromEntries(Object.entries(sample.files)
      .map(([path, hex]) => [`/${path}`, Buffer.from(hex, "hex")])), "/out": "KEEP" });
    const args = ["-y", ...sample.args];
    args[args.indexOf("-filter_complex") + 1] = graph;
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes } }), {
      command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    if (message) {
      assert.notEqual(result.exitCode, 0);
      assert.ok(stderr.includes(message), stderr);
      assert.equal(volume.readFileSync("/out").toString(), "KEEP");
    } else {
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(volume.readFileSync("/out"), Buffer.from(sample.hex, "hex"));
    }
  });
}
