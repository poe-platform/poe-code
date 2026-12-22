import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Complete clockwise YUVA444P output digests recorded with native FFmpeg 7.0.2.
for (const [width, height, frames, hash] of [
  [16, 12, 1, "c896b1fd2dab54c98e72b578df3edf268861e865aec04f4a45ca49cf852fa682"],
  [17, 13, 3, "95532284a89baf700f1bc23c583c1215fb52f0a8ac76a690dd65c290f5a1c711"]
] as const) {
  it(`preserves all four ${width}x${height} YUVA444P planes across ${frames} frames`, async () => {
    const input = Buffer.from(Array.from({ length: frames * width * height * 4 }, (_, i) => {
      const x = i % width;
      const y = Math.floor(i / width) % height;
      const plane = Math.floor(i / (width * height)) % 4;
      const frame = Math.floor(i / (width * height * 4));
      return (17 * x + 31 * y + 71 * plane + 20 + 59 * frame) % 256;
    }));
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva444p",
        "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in",
        "-vf", "transpose=clock", "-pix_fmt", "yuva444p", "-bitexact", "-f", "rawvideo", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, input.length);
    assert.equal(createHash("sha256").update(output).digest("hex"), hash);
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}

for (const failure of ["memory", "CPU", "cancellation"] as const) {
  it(`stops YUVA444P transpose on ${failure} without replacing output or retaining memory`, async t => {
    const width = 32769;
    const input = Buffer.alloc(width * 4, 100);
    const volume = Volume.fromJSON({ "/in": input, "/out": "keep" });
    const controller = new AbortController();
    const denied = new Error(`transpose ${failure} denied`);
    let liveBytes = 0, admitted = false, checks = 0;
    const allocated: Uint8Array[] = [];
    t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
      construct(target, args) {
        const array = Reflect.construct(target, args) as Uint8Array;
        if (admitted && liveBytes > 0 && args[0] === input.length) allocated.push(array);
        return array;
      }
    }));
    const execution = executeWithVolume(createFfmpegCommand(), {
      args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", "yuva444p",
        "-video_size", `${width}x1`, "-i", "/in", "-vf", "transpose=clock",
        "-pix_fmt", "yuva444p", "-f", "rawvideo", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: controller.signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
      memoryBudget: { reserve(bytes) {
        if (bytes === input.length * 2) {
          admitted = true;
          if (failure === "memory") throw denied;
        }
        liveBytes += bytes;
        return () => { liveBytes -= bytes; };
      } },
      checkBudget() {
        if (!admitted || ++checks !== 2) return;
        assert.equal(allocated.length, 1, "only native destination pixels have been allocated");
        const written = allocated[0]!.filter(value => value !== 0).length;
        assert.ok(written > 0 && written <= 16384, `CPU checkpoint after ${written} samples`);
        if (failure === "CPU") throw denied;
        controller.abort(denied);
      }
    }, volume);
    await assert.rejects(execution, error => error === denied);
    assert.equal(admitted, true, "reserve both native planes and RGBA preview before allocation");
    if (failure === "memory") assert.equal(allocated.length, 0);
    else assert.ok(checks >= 2);
    assert.equal(liveBytes, 0);
    assert.equal(volume.readFileSync("/out", "utf8"), "keep");
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}
