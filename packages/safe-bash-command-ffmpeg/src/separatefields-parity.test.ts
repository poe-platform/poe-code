import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Compact FFmpeg 7.0.2 recordings: both runs agree with the independent row model.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/separatefields-parity.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; inputHex: string; expectedHex: string;
  timebase: string; frames: string[][];
}[];

for (const test of cases) {
  it(`preserves field parity and timing for recorded ${test.name}`, async () => {
    const input = Buffer.from(test.inputHex, "hex");
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: test.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), test.expectedHex);
    assert.deepEqual(volume.readFileSync("/in"), input);
    assert.ok(stderr.includes(`config in time_base: ${test.timebase},`), stderr);
    const frames = stderr.split("\n").filter(line => line.includes(" pts:"));
    assert.deepEqual(frames.map(line => ["pts:", "pts_time:", "duration:", "duration_time:", "s:", "i:"].map(key =>
      line.split(" ").find(token => token.startsWith(key))?.slice(key.length))), test.frames);
  });
}

for (const order of ["tff", "bff"]) {
  for (const progressive of [false, true]) {
    it(`preserves ${order} row ownership in all YUV444P planes with progressive reset ${progressive}`, async () => {
      const input = Buffer.from(Array.from({ length: 8 * 8 * 3 * 2 }, (_, i) =>
        (Math.floor(i / 192) * 31 + Math.floor(i % 192 / 64) * 67 + Math.floor(i % 64 / 8) * 23 + i % 8 * 11) % 256));
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
          "-video_size", "8x8", "-framerate", "4", "-i", "/in", "-vf",
          `setfield=${order},separatefields,${progressive ? "setfield=prog," : ""}separatefields`,
          "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      const rows = order === "tff" ? [[0, 4], [2, 6], [1, 5], [3, 7]] : [[3, 7], [1, 5], [2, 6], [0, 4]];
      const expected = Buffer.concat([0, 1].flatMap(frame => rows.flatMap(pair => [0, 1, 2].flatMap(plane =>
        pair.map(row => input.subarray(frame * 192 + plane * 64 + row * 8, frame * 192 + plane * 64 + (row + 1) * 8))))));
      assert.deepEqual(volume.readFileSync("/out"), expected);
      assert.deepEqual(volume.readFileSync("/in"), input);
    });
  }
}

for (const maxFrames of [34, 35]) {
  it(`accounts for decoded and separated frames with maxFrames=${maxFrames}`, async () => {
    const test = cases.find(test => test.name === "gray/8/tff/twice")!;
    const volume = Volume.fromJSON({ "/in": Buffer.from(test.inputHex, "hex") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: { maxFrames } }), {
      command: "ffmpeg", args: test.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    // Five decoded frames, ten first-pass fields and twenty second-pass fields.
    if (maxFrames === 35) {
      assert.equal(result.exitCode, 0, stderr);
      assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), test.expectedHex);
    } else {
      assert.equal(result.exitCode, 1, stderr);
      assert.ok(stderr.includes("maxFrames"), stderr);
    }
  });
}
