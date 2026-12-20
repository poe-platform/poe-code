import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 5.1.4 recordings cover black/white, primaries, mixed colors and reversed eyes.
// Fractional luminance truncates without rounding; these matrices remain in [0, 255].
for (const [pixelFormat, order, input, expected, checksums] of [
  ["rgb24", "arch", "ffffff000000ff000000ff00000000ffffff00ffffff00ff0000ff010203113d71fe7f01ffff00040506e395530180fe000000ffffff00ffffff00ffffffff000000ff000000ff00ffff00040506e395530180fe0000ff010203113d71fe7f01", "ff000000ffff4cffff9500ff1dff000105063595539680fe00ffffff0000b2000069ff00e100ff040203a43d71687f01", [2424638260, 2150238522]],
  ["rgb24", "agmh", "ffffff000000ff000000ff00000000ffffff00ffffff00ff0000ff010203113d71fe7f01ffff00040506e395530180fe000000ffffff00ffffff00ffffffff000000ff000000ff00ffff00040506e395530180fe0000ff010203113d71fe7f01", "00ff00ff00ff004cffff95ffff1d00040106e335530196feff00ff00ff00ffb20000690000e1ff01040311a471fe6801", [2401504002, 2185496972]],
  ["rgb24", "aybh", "ffffff000000ff000000ff00000000ffffff00ffffff00ff0000ff010203113d71fe7f01ffff00040506e395530180fe000000ffffff00ffffff00ffffffff000000ff000000ff00ffff00040506e395530180fe0000ff010203113d71fe7f01", "0000ffffff0000ff4cff0095ffff1d040501e39535018096ffff000000ffff00b200ff690000e1010204113da4fe7f68", [2381843141, 2207844821]],
  ["gbrp", "arch", "ff0000ff00ffff0000023d7fff059580ff00000000ffffffff037101000653feff00ff0000ff00ff000111feff04e30100ffff00ff0000ffff05958000023d7f00ffffffff000000000653feff03710100ff00ffff00ff00ff04e301000111fe", "00ffff00ff05958000ffffff000653feff004c951d013596ff0000ff00023d7fff000000ff03710100ffb269e104a468", [2558266164, 1822165306]],
  ["gbrp", "agmh", "ff0000ff00ffff0000023d7fff059580ff00000000ffffffff037101000653feff00ff0000ff00ff000111feff04e30100ffff00ff0000ffff05958000023d7f00ffffffff000000000653feff03710100ff00ffff00ff00ff04e301000111fe", "ff004c951d01359600ffffff000653fe00ff00ffff04e30100ffb269e104a468ff000000ff037101ff00ff00000111fe", [2193033986, 2192509324]],
  ["gbrp", "aybh", "ff0000ff00ffff0000023d7fff059580ff00000000ffffffff037101000653feff00ff0000ff00ff000111feff04e30100ffff00ff0000ffff05958000023d7f00ffffffff000000000653feff03710100ff00ffff00ff00ff04e301000111fe", "00ffff00ff059580ff004c951d01359600ff00ffff04e301ff0000ff00023d7f00ffb269e104a468ff00ff00000111fe", [2319649477, 2073102805]]
] as const) {
  for (const format of ["rawvideo", "framecrc"]) {
    it(`stereo3d sbsl:${order} preserves ${pixelFormat} samples and timing in ${format}`, async () => {
      const volume = Volume.fromJSON({ "/in": Buffer.from(input, "hex") });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand({ limits: {
        maxCpuMs: 1000, maxMemoryBytes: 65536, maxFrames: 32, maxPixelsPerFrame: 64,
        maxInputBytes: 4096, maxOutputBytes: 4096, maxDurationSeconds: 4
      } }), {
        command: "ffmpeg",
        args: ["-hide_banner", "-nostats", "-v", "info", "-f", "rawvideo", "-pix_fmt", pixelFormat,
          "-s", "8x2", "-r", "5", "-i", "/in", "-vf",
          format === "rawvideo" ? `stereo3d=in=sbsl:out=${order}` : `stereo3d=sbsl:${order}`,
          "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", format, "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      const output = volume.readFileSync("/out") as Buffer;
      if (format === "rawvideo") {
        assert.deepEqual(output, Buffer.from(expected, "hex"));
      } else {
        const lines = output.toString().trim().split("\n");
        assert.ok(lines.includes("#dimensions 0: 4x2"), output.toString());
        assert.ok(lines.includes("#tb 0: 1/5"), output.toString());
        assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number)),
          checksums.map((checksum, index) => [0, index, index, 1, 24, checksum]));
      }
    });
  }
}

for (const [width, memory, filter, error] of [
  [4, 240, "null", ""],
  [4, 240, "stereo3d=sbsl:aybh", "maxMemoryBytes"],
  [4, 240, "stereo3d=sbsl:arch", "maxMemoryBytes"],
  [4, 240, "stereo3d=sbsl:agmh", "maxMemoryBytes"],
  [3, 65536, "stereo3d=sbsl:arch", "input width must be even"],
  [3, 65536, "stereo3d=sbsl:agmh", "input width must be even"]
] as const) {
  it(`${filter} with width ${width} and memory ${memory} ${error || "succeeds"}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.alloc(width * 4 * 3), "/out": "keep" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: { maxMemoryBytes: memory } }), {
      command: "ffmpeg",
      args: ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${width}x4`,
        "-r", "5", "-i", "/in", "-vf", filter, "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, error ? 1 : 0, stderr);
    if (error) {
      assert.ok(stderr.includes(error), stderr);
      assert.equal(volume.readFileSync("/out", "utf8"), "keep");
    }
  });
}

it("cancels half-color anaglyph conversion before replacing output", async t => {
  const volume = Volume.fromJSON({ "/in": Buffer.alloc(4 * 4 * 3), "/out": "keep" });
  const controller = new AbortController();
  const reason = new Error("cancel half-color anaglyph conversion");
  const recordFrame = MediaBudgetTracker.prototype.recordFrame;
  t.mock.method(MediaBudgetTracker.prototype, "recordFrame", function (this: MediaBudgetTracker, width: number, height: number) {
    recordFrame.call(this, width, height);
    if (width === 2 && height === 4) controller.abort(reason);
  });
  await assert.rejects(executeWithVolume(createFfmpegCommand(), {
    args: ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "4x4",
      "-r", "5", "-i", "/in", "-vf", "stereo3d=sbsl:agmh", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  }, volume), reason);
  assert.equal(volume.readFileSync("/out", "utf8"), "keep");
});
