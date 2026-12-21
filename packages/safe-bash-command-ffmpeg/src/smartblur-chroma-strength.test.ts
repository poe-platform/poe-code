import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixtures from "./fixtures/smartblur-chroma-strength.json" with { type: "json" };

async function run(input: Buffer, width: number, height: number, filter: string) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", `${width}x${height}`,
      "-framerate", "4", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", "yuv444p",
      "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// Three-frame FFmpeg 7.0.2 recordings with independent chroma blur/sharpening.
for (const { width, height, input, outputs } of fixtures) {
  for (const [index, strength] of [1, -0.5].entries()) {
    it(`matches every Y/U/V plane with chroma strength ${strength} at ${width}x${height}`, async () => {
      const source = Buffer.from(input, "base64"), expected = Buffer.from(outputs[index]!, "base64");
      const result = await run(source, width, height, `smartblur=lr=1:ls=0:lt=0:cr=1.5:cs=${strength}:ct=0`);
      assert.equal(result.exitCode, 0, result.stderr);
      const planeSize = width * height;
      assert.equal(result.output.length, planeSize * 9);
      for (let plane = 0; plane < 9; plane++) {
        const start = plane * planeSize;
        assert.deepEqual(result.output.subarray(start, start + planeSize),
          (plane % 3 === 0 ? source : expected).subarray(start, start + planeSize), `plane ${plane}`);
      }
    });
  }
}

for (const strength of [1, -0.5]) {
  it(`accepts long names and positional chroma strength ${strength}`, async () => {
    const { width, height, input, outputs } = fixtures[0]!;
    for (const options of [
      `luma_radius=1:luma_strength=0:luma_threshold=0:chroma_radius=1.5:chroma_strength=${strength}:chroma_threshold=0`,
      `1:0:0:1.5:${strength}:0`
    ]) {
      const result = await run(Buffer.from(input, "base64"), width, height, `smartblur=${options}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(result.output, Buffer.from(outputs[strength === 1 ? 0 : 1]!, "base64"));
    }
  });
}

for (const filter of ["null", "smartblur=ls=0", "smartblur=ls=0:cr=1.5:cs=1:enable=0"]) {
  it(`preserves all planes for ${filter}`, async () => {
    const { width, height, input } = fixtures[0]!;
    const source = Buffer.from(input, "base64");
    const result = await run(source, width, height, filter);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, source);
  });
}

for (const options of ["cr=0", "cr=6", "cs=-2", "cs=2", "ct=-31", "ct=31", "ct=1.5"]) {
  it(`rejects invalid chroma ${options} before replacing output`, async () => {
    const result = await run(Buffer.alloc(48, 64), 4, 4, `smartblur=${options}`);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /smartblur/);
    assert.equal(result.output.toString(), "KEEP");
  });
}
