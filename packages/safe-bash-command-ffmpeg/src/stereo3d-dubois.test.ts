import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 5.1.4 recordings, cross-checked against n7.0.2 integer matrices.
// Two frames reverse the eyes and exercise negative/overflow clipping and truncation.
for (const [pixelFormat, order, input, expected, checksums] of [
  ["rgb24", "arcd", "ffffff000000ff000000ff00000000ffffff00ffffff00ff0000ff010203113d71fe7f01ffff00040506e395530180fe000000ffffff00ffffff00ffffffff000000ff000000ff00ffff00040506e395530180fe0000ff010203113d71fe7f01", "ff000000ffff5dacff7452ff0bff0001040623bc42a74aff00ffffff0000a152008aac00f300ff050103ba217b57b400", [2377911024, 2197686658]],
  ["rgb24", "agmd", "ffffff000000ff000000ff00000000ffffff00ffffff00ff0000ff010203113d71fe7f01ffff00040506e395530180fe000000ffffff00ffffff00ffffffff000000ff000000ff00ffff00040506e395530180fe0000ff010203113d71fe7f01", "00ff00ff00ffaa34fe6495eaff1c1a050106d4325b3d8af0ff00ff00ff0054ca009a691400e2e40005020da768c1740e", [2425424661, 2148927838]],
  ["rgb24", "aybd", "ffffff000000ff000000ff00000000ffffff00ffffff00ff0000ff010203113d71fe7f01ffff00040506e395530180fe000000ffffff00ffffff00ffffffff000000ff000000ff00ffff00040506e395530180fe0000ff010203113d71fe7f01", "fff200000dffeb04ff00e4d428224c0002060f4773df70df000dfffff20013fa00ff1a2bd6dcb2040402e188531f8e1f", [2281310776, 2297956932]],
  ["gbrp", "arcd", "ff0000ff00ffff0000023d7fff059580ff00000000ffffffff037101000653feff00ff0000ff00ff000111feff04e30100ffff00ff0000ffff05958000023d7f00ffffffff000000000653feff03710100ff00ffff00ff00ff04e301000111fe", "00ffac52ff04bc4a00ffffff000642ffff005d740b0123a7ff0052ac000121b4ff000000ff037b0000ffa18af305ba57", [2515405552, 1867712898]],
  ["gbrp", "agmd", "ff0000ff00ffff0000023d7fff059580ff00000000ffffffff037101000653feff00ff0000ff00ff000111feff04e30100ffff00ff0000ffff05958000023d7f00ffffffff000000000653feff03710100ff00ffff00ff00ff04e301000111fe", "ff0034951c01328a00fffeea1a065bf000ffaa64ff05d43d00ffca69e205a774ff000014e402680eff00549a00000dc1", [2157054741, 2221934942]],
  ["gbrp", "aybd", "ff0000ff00ffff0000023d7fff059580ff00000000ffffffff037101000653feff00ff0000ff00ff000111feff04e30100ffff00ff0000ffff05958000023d7f00ffffffff000000000653feff03710100ff00ffff00ff00ff04e301000111fe", "f20d04e42202477000ffffd44c0673dfff00eb0028000fdf0df2fa1adc04888eff00002bb202531f00ff13ffd604e11f", [2164787768, 2207976004]]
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
  [4, 240, "stereo3d=sbsl:arcd", "maxMemoryBytes"],
  [4, 240, "stereo3d=sbsl:agmd", "maxMemoryBytes"],
  [4, 240, "stereo3d=sbsl:aybd", "maxMemoryBytes"],
  [3, 65536, "stereo3d=sbsl:arcd", "input width must be even"],
  [3, 65536, "stereo3d=sbsl:agmd", "input width must be even"]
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

it("cancels Dubois anaglyph conversion before replacing output", async t => {
  const volume = Volume.fromJSON({ "/in": Buffer.alloc(4 * 4 * 3), "/out": "keep" });
  const controller = new AbortController();
  const reason = new Error("cancel Dubois anaglyph conversion");
  const recordFrame = MediaBudgetTracker.prototype.recordFrame;
  t.mock.method(MediaBudgetTracker.prototype, "recordFrame", function (this: MediaBudgetTracker, width: number, height: number) {
    recordFrame.call(this, width, height);
    if (width === 2 && height === 4) controller.abort(reason);
  });
  await assert.rejects(executeWithVolume(createFfmpegCommand(), {
    args: ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "4x4",
      "-r", "5", "-i", "/in", "-vf", "stereo3d=sbsl:agmd", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  }, volume), reason);
  assert.equal(volume.readFileSync("/out", "utf8"), "keep");
});
