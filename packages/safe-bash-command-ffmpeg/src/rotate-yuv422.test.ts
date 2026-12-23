import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Complete rawvideo output recorded from upstream FFmpeg 8.0.1 WASM.
// Two frames at 4 fps; even/odd geometry, interpolation and disabled rotation.
for (const [width, height, filter, expected] of [
  [8, 6, "rotate=0", "55f954e5323af86272a1ccb5ed41eda2e55e847f9782947d56a3879f2d020455"],
  [8, 6, "rotate=PI/2", "be0e587e198c7ac5810faa5a24253554a64a3e7e937f944e8281d7cc6da9cb9a"],
  [8, 6, "rotate=PI/6", "4717ab76f4ae9b9b27f8eee8d9fcac6598d39a58ba4ce65d6ff9ba5c30e77edb"],
  [8, 6, "rotate=PI/6:bilinear=0", "56214c1336ecd95c4aa1389a35b19d0cea1b9a3f28022b1a6e12d7c2f4fc4aa2"],
  [8, 6, "rotate=PI/6:enable=0", "55f954e5323af86272a1ccb5ed41eda2e55e847f9782947d56a3879f2d020455"],
  [8, 6, "null", "ce6400e1c4bec21a0c78757697ba5bd92f0ab32e6a46ce6dc4d5ff51ab3ab7ec"],
  [8, 6, "format=yuv444p,rotate=0", "55f954e5323af86272a1ccb5ed41eda2e55e847f9782947d56a3879f2d020455"],
  [7, 5, "rotate=0", "11001b48efbb63455abacd4b2dc5ca18bac76793a45c5f81dce107325f6fa363"],
  [7, 5, "rotate=PI/2", "d005cd71bad0b947eedf93685f0f13f8ba7816058c18054cb23409fcd5c1f585"],
  [7, 5, "rotate=PI/6", "01b1a16d8b708687b35b97153cd63417ec117cff6ff0878c09feb7deab45f896"],
  [7, 5, "rotate=PI/6:bilinear=0", "dd5eb9c7df21c4b41514e8353eda7ad78310515ee06379c5344d5548ad933ee4"],
  [7, 5, "rotate=PI/6:enable=0", "11001b48efbb63455abacd4b2dc5ca18bac76793a45c5f81dce107325f6fa363"],
  [7, 5, "null", "62d26beb93d85966ef7edd9a0a16afc88acbe5d7d141756255ff798868a4ee44"],
  [7, 5, "format=yuv444p,rotate=0", "11001b48efbb63455abacd4b2dc5ca18bac76793a45c5f81dce107325f6fa363"]
] as const) {
  it(`negotiates native YUV422 rotation for ${width}x${height} ${filter}`, async () => {
    const input = Buffer.from(Array.from({ length: 2 }, (_, t) => [0, 1, 2].flatMap(plane =>
      Array.from({ length: height }, (_, y) => Array.from({ length: plane === 0 ? width : Math.ceil(width / 2) }, (_, x) =>
        plane === 0 ? 23 + (13 * x + 29 * y + 17 * t) % 200
          : 40 + (37 * x + 19 * y + 23 * t + 31 * plane) % 170)).flat())).flat());
    const volume = Volume.fromJSON({ "/in.raw": input, "/out.raw": "KEEP" });
    let stderr = "", checks = 0;
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", "yuv422p",
        "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in.raw", "-vf", filter,
        "-fps_mode", "passthrough", "-pix_fmt", "yuv422p", "-bitexact", "-f", "rawvideo", "/out.raw"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out.raw") as Buffer;
    assert.equal(output.length, input.length);
    assert.equal(createHash("sha256").update(output).digest("hex"), expected);
    assert.deepEqual(volume.readFileSync("/in.raw"), input);
    assert.ok(checks > 0);
    if (filter === "null") assert.deepEqual(output, input);
    if (filter === "rotate=0") {
      assert.deepEqual(output.subarray(0, width * height), input.subarray(0, width * height));
      assert.equal(output[width * height], width === 8 ? 73 : 72);
      assert.notDeepEqual(output, input);
    }
  });
}

for (const failure of ["memory", "CPU", "cancellation"] as const) {
  it(`stops YUV422 working-format conversion on ${failure} without replacing output`, async () => {
    const input = Buffer.alloc(8 * 6 * 2, 100);
    const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
    const controller = new AbortController();
    const denied = new Error(`rotate ${failure} denied`);
    let liveBytes = 0, admitted = false;
    const execution = executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", "yuv422p",
        "-video_size", "8x6", "-i", "/in", "-vf", "rotate=PI/6", "-pix_fmt", "yuv422p", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: controller.signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
      memoryBudget: { reserve(bytes) {
        if (bytes === 8 * 6 * 7) {
          admitted = true;
          if (failure === "memory") throw denied;
          if (failure === "cancellation") controller.abort(denied);
        }
        liveBytes += bytes;
        return () => { liveBytes -= bytes; };
      } },
      checkBudget() {
        if (admitted && failure === "CPU") throw denied;
      }
    }, volume);
    await assert.rejects(execution, error => error === denied);
    assert.equal(admitted, true, "admit YUV444 planes and RGBA preview before conversion");
    assert.equal(liveBytes, 0);
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}
