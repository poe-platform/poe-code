import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings, with independently checked video checksums.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ssim360-tape.json.gz", import.meta.url))).toString()) as {
  args: string[]; inputHex: string; secondHex: string; framecrc: string; stats: string;
}[];

for (const fixture of fixtures) {
  for (const tape of [true, false]) {
    it(`matches recorded ssim360 tape=${tape} at ${fixture.args[fixture.args.indexOf("-video_size") + 1]}`, async () => {
      const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputHex, "hex"),
        "/in2": Buffer.from(fixture.secondHex, "hex") });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg", args: fixture.args.map(arg => tape ? arg : arg.replace("use_tape=1", "use_tape=0")),
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(data) { stderr += new TextDecoder().decode(data); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(volume.readFileSync("/out", "utf8"), fixture.framecrc);
      assert.equal(volume.readFileSync("/stats", "utf8"), tape ? fixture.stats : "");
    });
  }
}

it("uses the default non-tape route and validates projection options before publishing", async () => {
  const fixture = fixtures[0]!;
  for (const options of ["f=stats", "f=stats:use_tape=2", "f=stats:ref_projection=c3x2", "f=stats:main_stereo=tb"]) {
    const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputHex, "hex"),
      "/in2": Buffer.from(fixture.secondHex, "hex"), "/out": "KEEP", "/stats": "KEEP" });
    const args = [...fixture.args, "-y"];
    args[args.indexOf("-filter_complex") + 1] = `[0:v][1:v]ssim360=${options}[out]`;
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
    }, volume);
    assert.equal(result.exitCode === 0, options === "f=stats");
    assert.equal(volume.readFileSync("/out", "utf8"), options === "f=stats" ? fixture.framecrc : "KEEP");
    assert.equal(volume.readFileSync("/stats", "utf8"), options === "f=stats" ? "" : "KEEP");
  }
});

it("numbers reports for repeated frames and writes f=- to stdout", async () => {
  const fixture = fixtures[0]!;
  const input = Buffer.from(fixture.inputHex, "hex"), reference = Buffer.from(fixture.secondHex, "hex");
  const volume = Volume.fromJSON({ "/in": Buffer.concat([input, input]), "/in2": Buffer.concat([reference, reference]) });
  const args = [...fixture.args];
  args[args.indexOf("-filter_complex") + 1] = "[0:v][1:v]ssim360=f=-:use_tape=1, null[out]";
  args[args.lastIndexOf("-f") + 1] = "rawvideo";
  let stdout = "", stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write(data) { stdout += new TextDecoder().decode(data); } },
    stderr: { async write(data) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, fixture.stats + fixture.stats.replace("n:1", "n:2"));
  assert.deepEqual(volume.readFileSync("/out"), Buffer.concat([input, input]));
});
