import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2: 4x3 RGB24 at 10 fps, -vf setpts=N+floor(N/2)
// -fps_mode passthrough -enc_time_base 1:10 -c:v rawvideo -fflags +bitexact -f nut.
// Recorded output frame indices below; no native process runs in these tests.
const input = readFileSync(new URL("./fixtures/nut-half-wrap.nut", import.meta.url));
const frames = Array.from({ length: 8 }, (_, frame) => Buffer.from(Array.from({ length: 36 }, (_, i) =>
  (20 + 23 * frame + 7 * (Math.floor(i / 3) % 4) + 11 * Math.floor(i / 12) + 17 * (i % 3)) % 256)));

for (const [filter, selected] of [
  ["null", [0, 1, 2, 3, 4, 5, 6, 7]],
  ["select='gte(t,0.3)'", [2, 3, 4, 5, 6, 7]],
  ["trim=start=0.25:end=0.85", [2, 3, 4, 5]],
  ["fps=6:round=near:eof_action=round", [0, 1, 3, 3, 5, 6, 7]],
  ["fps=6:round=up:eof_action=pass", [0, 1, 2, 3, 4, 5, 7]],
  ["fps=6:round=down:eof_action=pass", [1, 2, 3, 4, 5, 6, 7]]
] as const) it(`preserves native NUT half-wrap frame selection for ${filter}`, async () => {
  const volume = Volume.fromJSON({ "/in.raw": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-y", "-v", "error", "-i", "/in.raw", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-bitexact", "-f", "rawvideo", "/out.raw"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(volume.readFileSync("/out.raw"), Buffer.concat(selected.map(index => frames[index]!)));
  assert.deepEqual(volume.readFileSync("/in.raw"), input);
});

for (const limits of [{ maxInputBytes: input.length - 1 }, { maxCpuMs: 0 }, { maxMemoryBytes: 1 }, {}]) {
  it(`preserves NUT half-wrap output on ${Object.keys(limits)[0] ?? "cancellation"} admission failure`, async (t) => {
    if ("maxCpuMs" in limits) {
      let now = 0;
      t.mock.method(Date, "now", () => now++);
    }
    const volume = Volume.fromJSON({ "/in.raw": input, "/out.raw": "KEEP" });
    const controller = new AbortController();
    if (!Object.keys(limits).length) controller.abort();
    let stderr = "";
    const execution = executeWithVolume(createFfmpegCommand({ limits }), {
      command: "ffmpeg",
      args: ["-y", "-v", "error", "-i", "/in.raw", "-vf", "select='gte(t,0.3)'",
        "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out.raw"],
      cwd: "/", env: {}, signal: controller.signal,
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected output"); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    if (controller.signal.aborted) await assert.rejects(execution, { name: "AbortError" });
    else if ("maxCpuMs" in limits) await assert.rejects(execution, { limitName: "maxCpuMs" });
    else {
      assert.notEqual((await execution).exitCode, 0, stderr);
      assert.match(stderr, /limit|EFBIG/i);
    }
    assert.equal(volume.readFileSync("/out.raw", "utf8"), "KEEP");
    assert.deepEqual(volume.readFileSync("/in.raw"), input);
  });
}
