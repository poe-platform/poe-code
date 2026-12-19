import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./lut-yuva-reference.json" with { type: "json" };

// Recorded @ffmpeg/core 0.12.10 output; each distinct 16x12 plane is stored once.
const input = Buffer.from(Array.from({ length: 768 }, (_, i) =>
  (37 * i + Math.floor(i / 9) + 47 * Math.floor(i / 192)) % 256));

for (const { filter, planes } of reference.cases) {
  it(`matches recorded YUVA444P bytes for ${filter}`, async () => {
    const volume = Volume.fromJSON({ "/in": input });
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva444p",
        "-video_size", "16x12", "-framerate", "4", "-i", "/in", "-vf", filter,
        "-vsync", "0", "-pix_fmt", "yuva444p", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    assert.deepEqual(volume.readFileSync("/out"),
      Buffer.from(planes.map(plane => reference.planes[plane]).join(""), "hex"));
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}

it("reuses YUVA lookup tables across frames and respects timeline enable", async () => {
  const volume = Volume.fromJSON({ "/in": Buffer.concat([input, input, input]) });
  const errors: Uint8Array[] = [];
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva444p",
      "-video_size", "16x12", "-framerate", "4", "-i", "/in", "-vf", "lut=c3=negval:enable='gte(n,1)'",
      "-vsync", "0", "-pix_fmt", "yuva444p", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
  const expected = Buffer.from(reference.cases.find(row => row.filter === "lut=c3=negval")!
    .planes.map(plane => reference.planes[plane]).join(""), "hex");
  assert.deepEqual(volume.readFileSync("/out"), Buffer.concat([input, expected, expected]));
});
