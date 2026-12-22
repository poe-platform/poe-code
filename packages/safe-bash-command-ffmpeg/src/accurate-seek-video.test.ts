import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Native FFmpeg 7.0.2: sixteen lossless 16x16 YUV420P pictures at 5 fps,
// with keyframes at indices 0 and 8 and no B frames.
const fixture = JSON.parse(gunzipSync(readFileSync(
  new URL("./fixtures/accurate-seek-video.json.gz", import.meta.url))).toString()) as {
  inputHex: string; rawHex: string;
};
const input = Buffer.from(fixture.inputHex, "hex");
const raw = Buffer.from(fixture.rawHex, "hex");

for (const seek of [undefined, "0.6", "2"]) {
  for (const flag of [undefined, "-accurate_seek", "-noaccurate_seek"]) {
    it(`retains the preceding H.264 GOP for seek=${seek}, mode=${flag ?? "default"}`, async () => {
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand({ limits: {
        maxCpuMs: 1000, maxMemoryBytes: 8388608
      } }), {
        args: ["-v", "error", ...(seek === undefined ? [] : ["-ss", seek]),
          ...(flag ? [flag] : []), "-i", "/in", "-fps_mode", "passthrough",
          "-pix_fmt", "yuv420p", "-bitexact", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      const firstFrame = seek === undefined ? 0 : flag === "-noaccurate_seek"
        ? seek === "0.6" ? 0 : 8 : Number(seek) * 5;
      const output = volume.readFileSync("/out") as Buffer;
      assert.equal(output.length, raw.length - firstFrame * 384);
      assert.deepEqual(output, raw.subarray(firstFrame * 384));
      assert.deepEqual(volume.readFileSync("/in"), input);
    });
  }
}

for (const mode of ["timestamps", "frames", "cancel"]) {
  it(`keeps H.264 preroll ${mode} handling when accurate seeking is disabled`, async () => {
    const volume = Volume.fromJSON({ "/in": input });
    const controller = new AbortController();
    let turns = 0;
    if (mode === "cancel") registerYieldCheckpoint(controller.signal, () => {
      if (++turns === 4) controller.abort(new Error("cancel seek"));
    });
    let stderr = "";
    try {
      const result = await executeWithVolume(createFfmpegCommand({ limits: {
        maxCpuMs: 1000, maxMemoryBytes: 8388608,
        ...(mode === "frames" ? { maxFrames: 15 } : {})
      } }), {
        args: ["-v", "info", "-ss", "0.6", "-noaccurate_seek", "-i", "/in",
          "-vf", "showinfo", "-fps_mode", "passthrough", "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: controller.signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode === 0, mode === "timestamps", stderr);
    } catch (error) {
      assert.equal(mode, "cancel");
      assert.ok(String(error).includes("cancel seek"), String(error));
    }
    if (mode === "timestamps") {
      assert.ok(stderr.includes("pts_time:-0.6"), stderr);
      assert.deepEqual(volume.readFileSync("/out"), raw);
    } else {
      assert.equal(volume.existsSync("/out"), false);
      if (mode === "cancel") assert.ok(turns >= 4);
      else assert.ok(stderr.includes("maxFrames"), stderr);
    }
  });
}
