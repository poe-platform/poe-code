import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { decodeImage } from "@poe-code/image-ast/portable";
import { nutAst } from "@poe-code/mp4-ast";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2: eight 4x3 RGB24 frames at 20 fps, -vf setpts=N+6
// -fps_mode passthrough -enc_time_base 1:20 -c:v rawvideo -fflags +bitexact -f nut.
// Frame selections were recorded with native FFmpeg; tests run only in memory.
const input = readFileSync(new URL("./fixtures/nut-shifted.nut", import.meta.url));
const frames = Array.from({ length: 8 }, (_, frame) => Buffer.from(Array.from({ length: 36 }, (_, i) =>
  (20 + 23 * frame + 7 * (Math.floor(i / 3) % 4) + 11 * Math.floor(i / 12) + 17 * (i % 3)) % 256)));

it("demuxes the shifted NUT clock independently of input normalization", () => {
  const track = nutAst().parse(input).tracks[0]!;
  assert.deepEqual(track.samples.map(sample => sample.pts / track.timescale),
    [0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65]);
  assert.deepEqual(track.samples.map(sample => sample.duration / track.timescale), Array(8).fill(0.05));
});

for (const flags of [[], ["-copyts"], ["-copyts", "-start_at_zero"]]) {
  for (const seek of [false, true]) {
    for (const filter of ["null", "select='gte(t,0.3)'", "trim=start=0.25:end=0.85"]) {
      it(`normalizes NUT ${flags.join(" ")} seek=${seek} ${filter}`, async () => {
        const volume = Volume.fromJSON({ "/in.nut": input });
        const args = ["-y", "-v", "error", ...flags, ...(seek ? ["-ss", "0.1"] : []),
          "-i", "/in.nut", "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", "rgb24",
          "-bitexact", "-f", "rawvideo", "/out.raw"];
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, 0, stderr);
        const preserved = flags.length === 1;
        const first = filter === "null" || preserved ? seek ? 2 : 0
          : filter.startsWith("select") ? seek && !flags.length ? 8 : 6
          : seek && !flags.length ? 7 : 5;
        assert.deepEqual(volume.readFileSync("/out.raw"), Buffer.concat(frames.slice(first)));
        assert.deepEqual(volume.readFileSync("/in.nut"), input);
      });
    }
  }
}

// Remux the fixture twice with -copyts, offsetting the second input by 0.1 seconds.
for (const flags of [[], ["-copyts"], ["-copyts", "-start_at_zero"]]) {
  for (const stream of [0, 1]) {
    it(`preserves relative NUT track alignment for stream ${stream} ${flags.join(" ")}`, async () => {
      const volume = Volume.fromJSON({ "/in.nut": readFileSync(new URL("./fixtures/nut-shifted-tracks.nut", import.meta.url)) });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-y", "-v", "error", ...flags, "-i", "/in.nut", "-map", `0:v:${stream}`,
          "-vf", "select='gte(t,0.3)'", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out.raw"],
        command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(volume.readFileSync("/out.raw"), Buffer.concat(frames.slice(flags.length === 1 ? 0 : 6 - stream * 2)));
    });
  }
}

for (const limits of [{ maxCpuMs: -1 }, { maxMemoryBytes: 1 }, { maxOutputBytes: 71 }, {}]) {
  it(`retains shifted NUT output on ${Object.keys(limits)[0] ?? "cancellation"}`, async () => {
    const volume = Volume.fromJSON({ "/in.nut": input, "/out.raw": "KEEP" });
    const controller = new AbortController();
    let checkpoints = 0;
    if (!Object.keys(limits).length) registerYieldCheckpoint(controller.signal, () => {
      if (++checkpoints === 2) controller.abort(new Error("cancel shifted NUT"));
    });
    let stderr = "";
    try {
      const result = await executeWithVolume(createFfmpegCommand({ limits }), {
        args: ["-y", "-v", "error", "-i", "/in.nut", "-vf", "select='gte(t,0.3)'",
          "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out.raw"],
        command: "ffmpeg", cwd: "/", env: {}, signal: controller.signal,
        stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected output"); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.notEqual(result.exitCode, 0, stderr);
      assert.ok(stderr.includes(Object.keys(limits)[0] ?? "cancel shifted NUT"), stderr);
    } catch (error) {
      if (controller.signal.aborted) assert.equal(error, controller.signal.reason);
      else assert.equal((error as { limitName?: string }).limitName, Object.keys(limits)[0]);
    }
    if (!Object.keys(limits).length) assert.ok(checkpoints >= 2);
    assert.equal(volume.readFileSync("/out.raw", "utf8"), "KEEP");
    assert.deepEqual(volume.readFileSync("/in.nut"), input);
  });
}

for (const flags of [[], ["-copyts"], ["-copyts", "-start_at_zero"]]) {
  it(`normalizes synchronous NUT frame timestamps ${flags.join(" ")}`, () => {
    const volume = Volume.fromJSON({ "/in.nut": input });
    assert.equal(evalSyncFfmpeg(["-y", ...flags, "-i", "/in.nut", "-ss", "0.3", "-frames:v", "1", "-c:v", "png", "-f", "image2", "/out"], undefined,
      path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
      (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
    const pixels = decodeImage(volume.readFileSync("/out") as Buffer).data;
    const rgb = frames[flags.length === 1 ? 0 : 6]!;
    assert.deepEqual([...pixels], Array.from({ length: 48 }, (_, i) =>
      i % 4 === 3 ? 255 : rgb[Math.floor(i / 4) * 3 + i % 4]));
  });
}
