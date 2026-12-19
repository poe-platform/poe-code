import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function scale(filter: string, input: Buffer, format = "yuv420p", size = "8x6",
  options: Parameters<typeof createFfmpegCommand>[0] = {}) {
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
      "-video_size", size, "-framerate", "2", "-i", "/in", "-vf", filter,
      "-noautoscale", "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { ...result, stderr, volume };
}

// Recorded FFmpeg output preserves all 72 bytes for each of these expressions.
for (const filter of ["scale=eval=init", "scale=eval=frame", "scale=eval=0", "scale=eval=1", "scale=w=iw+0*n:h=ih:eval=frame"]) {
  it(`${filter} preserves the native YUV frame`, async () => {
    const input = Buffer.from(Array.from({ length: 72 }, (_, i) => 16 + (37 * i) % 216));
    const result = await scale(filter, input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.volume.readFileSync("/out"), input);
  });
}

for (const expression of ["iw*(1+n)", "iw*(1+2*t)", "iw*(1+pos/6)"]) {
  it(`reevaluates ${expression} for each frame`, async () => {
    const pixels = [[10, 20, 30], [40, 50, 60]];
    const input = Buffer.from(Array.from({ length: 3 }, () => pixels.flat()).flat());
    const result = await scale(`scale=w=${expression}:h=ih:eval=frame:flags=neighbor`, input, "rgb24", "2x1");
    assert.equal(result.exitCode, 0, result.stderr);
    const expected = Buffer.from([1, 2, 3].flatMap(repeats =>
      pixels.flatMap(pixel => Array.from({ length: repeats }, () => pixel).flat())));
    assert.deepEqual(result.volume.readFileSync("/out"), expected);
  });
}

for (const variable of ["n", "t", "pos"]) {
  for (const mode of ["", ":eval=init"]) {
    it(`rejects frame variables during initialization (${variable}, ${mode || "default"})`, async () => {
      const result = await scale(`scale=w=iw*(1+${variable}):h=ih${mode}`, Buffer.alloc(72));
      assert.equal(result.exitCode, 234, result.stderr);
      assert.equal(result.volume.existsSync("/out"), false);
    });
  }
}

it("rejects invalid evaluation modes", async () => {
  const result = await scale("scale=eval=invalid", Buffer.alloc(72));
  assert.equal(result.exitCode, 234, result.stderr);
  assert.equal(result.volume.existsSync("/out"), false);
});

it("checks geometry limits again when a later frame grows", async () => {
  const result = await scale("scale=w=iw*(1+n):h=ih:eval=frame", Buffer.alloc(144),
    "yuv420p", "8x6", { limits: { maxPixelsPerFrame: 48 } });
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /maxPixelsPerFrame/);
  assert.equal(result.volume.existsSync("/out"), false);
});
