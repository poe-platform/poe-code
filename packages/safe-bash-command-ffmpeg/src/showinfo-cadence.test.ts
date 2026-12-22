import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixture from "./showinfo-cadence.json" with { type: "json" };

for (const sample of fixture.cases) {
  it(`reports the current link clock after ${sample.filter}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputBase64, "base64") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-hide_banner", "-v", "info", "-f", "rawvideo", "-pixel_format", "yuv444p",
        "-video_size", "16x16", "-framerate", "6", "-i", "/in", "-vf", sample.filter,
        "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, sample.outputBytes);
    assert.equal(createHash("sha256").update(output).digest("hex"), sample.outputSHA256);
    const timing = Array.from(stderr.matchAll(/\bn:\s*(\d+) pts:\s*(-?\d+) pts_time:(\S+)\s+duration:\s*(\d+) duration_time:(\S+)/g),
      row => row.slice(1).map(Number));
    assert.deepEqual(timing, sample.timing);
    assert.equal(stderr.split("\n")[0], `[showinfo] config in time_base: ${sample.timeBase}, frame_rate: ${sample.frameRate}`);
  });
}
