import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function render(inputFormat: string, filter: string, outputFormat = "rgb24") {
  const input = new Uint8Array(32 * 24 * 3);
  for (let y = 0; y < 24; y++) for (let x = 0; x < 32; x++) for (let c = 0; c < 3; c++) {
    input[inputFormat === "rgb24" ? (y * 32 + x) * 3 + c : c * 32 * 24 + y * 32 + x] =
      (x * 7 + y * 11 + c * 71) % 256;
  }
  const volume = Volume.fromJSON({ "/in": Buffer.from(input) });
  const errors: Uint8Array[] = [];
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", inputFormat,
      "-video_size", "32x24", "-framerate", "4", "-i", "/in", "-vf", filter,
      "-frames:v", "1", "-fps_mode", "passthrough", "-pix_fmt", outputFormat,
      "-f", "rawvideo", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { errors.push(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
  return { input, output: volume.readFileSync("/out") as Buffer };
}

// Recorded FFmpeg 5.1.4 WASM outputs. The sample picker and color/mono renderers
// are unchanged in FFmpeg n7.0.2/libavfilter/vf_datascope.c, SHA-256:
// 05bd31d77be755b87ba3fd707a855d8557781adf0e4a2ea057cc82a4c0492089.
for (const [inputFormat, mode, hash] of [
  ["rgb24", "", "e2202e7de0d3599ca9c93cad18357cf67ddeb3e412ce2f9bd3ab53bbff78ff5e"],
  ["rgb24", ":mode=color", "5c24d292db6f9137a2d721c924a421fa251519a2599a612ad986ca0e5b092ac7"],
  ["yuv444p", "", "e2202e7de0d3599ca9c93cad18357cf67ddeb3e412ce2f9bd3ab53bbff78ff5e"],
  ["yuv444p", ":mode=color", "d998b9773784c709ffe541f994ca9caef57cc39804a25eb7bd38a01bc2d47179"]
]) {
  it(`datascope ${inputFormat}${mode} matches recorded glyphs and colors`, async () => {
    const { output } = await render(inputFormat!, `datascope=s=160x120${mode}`);
    assert.equal(output.length, 160 * 120 * 3);
    assert.equal(createHash("sha256").update(output).digest("hex"), hash);
  });
}

it("datascope preserves native YUV monochrome samples", async () => {
  const { output } = await render("yuv444p", "datascope=s=160x120", "yuv444p");
  assert.equal(createHash("sha256").update(output).digest("hex"),
    "46320130edd26733f3f0f10540ba51600e3a42da09ffc0ecb5e6dfb00c5b753a");
});

for (const format of ["rgb24", "yuv444p"]) {
  it(`null preserves all ${format} input bytes`, async () => {
    const { input, output } = await render(format, "null", format);
    assert.deepEqual(output, Buffer.from(input));
  });
}

for (const [filter, hash] of [
  ["datascope=160x120:mode=1", "5c24d292db6f9137a2d721c924a421fa251519a2599a612ad986ca0e5b092ac7"],
  ["datascope=mode=0:size=160x120", "e2202e7de0d3599ca9c93cad18357cf67ddeb3e412ce2f9bd3ab53bbff78ff5e"],
  ["datascope=mode=mono:s=160x120", "e2202e7de0d3599ca9c93cad18357cf67ddeb3e412ce2f9bd3ab53bbff78ff5e"]
]) {
  it(`datascope accepts ${filter}`, async () => {
    const { output } = await render("rgb24", filter!);
    assert.equal(createHash("sha256").update(output).digest("hex"), hash);
  });
}

it("datascope color retains native YUV glyph samples and black background", async () => {
  const { output } = await render("yuv444p", "datascope=s=160x120:mode=color", "yuv444p");
  const size = 160 * 120;
  assert.equal(output.length, size * 3);
  assert.deepEqual([output[0], output[size], output[size * 2]], [16, 128, 128]);
  // The first source pixel is (0, 71, 142). Its first '0' glyph begins at x=3.
  for (const row of [2, 12, 22]) {
    const offset = row * 160 + (row === 12 ? 5 : 3);
    assert.deepEqual([output[offset], output[size + offset], output[size * 2 + offset]], [0, 71, 142]);
  }
});
