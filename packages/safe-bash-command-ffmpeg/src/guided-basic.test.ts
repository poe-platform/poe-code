import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 output: two YUV444P frames per case.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/guided-basic.json.gz", import.meta.url))).toString()) as {
  size: string; input: string; cases: { filter: string; output: string }[];
}[];

async function run(fixture = fixtures[0]!, filter = fixture.cases[0]!.filter) {
  const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.input, "hex"), "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv444p",
      "-video_size", fixture.size, "-framerate", "4", "-i", "/in", "-filter_complex", `[0:v]${filter}[v]`,
      "-map", "[v]", "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { ...result, stderr, output: volume.readFileSync("/out") };
}

for (const fixture of fixtures) {
  for (const entry of fixture.cases) {
    it(`matches both recorded ${fixture.size} frames for ${entry.filter}`, async () => {
      const result = await run(fixture, entry.filter);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(result.output, Buffer.from(entry.output, "hex"));
    });
  }
  it(`preserves ${fixture.size} null and unselected planes`, async () => {
    for (const filter of ["null", "guided=planes=0"]) {
      const result = await run(fixture, filter);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(result.output, Buffer.from(fixture.input, "hex"));
    }
  });
}

it("accepts positional options and named filter instances", async () => {
  const result = await run(undefined, "guided@color=4:0.001:basic:4:off:1");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, Buffer.from(fixtures[0]!.cases[0]!.output, "hex"));
});

for (const option of ["radius=0", "radius=22", "eps=-1", "eps=NaN", "planes=16", "unknown=1"]) {
  it(`rejects invalid guided ${option} before replacing output`, async () => {
    const result = await run(undefined, `guided=${option}`);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("guided:"), result.stderr);
    assert.equal(result.output.toString(), "KEEP");
  });
}
