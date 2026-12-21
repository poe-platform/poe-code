import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/varblur-planes.json" with { type: "json" };

async function run(size: string, graph: string) {
  const inputs = Object.fromEntries(Object.entries(reference.inputs[size as keyof typeof reference.inputs])
    .map(([path, hex]) => [`/${path}`, Buffer.from(hex, "hex")]));
  const volume = Volume.fromJSON(inputs);
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", ...Object.keys(inputs).flatMap(path => ["-f", "rawvideo", "-pixel_format", "yuv444p",
      "-video_size", size, "-framerate", "4", "-i", path]), "-filter_complex", graph, "-map", "[v]",
    "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  for (const [path, bytes] of Object.entries(inputs)) assert.deepEqual(volume.readFileSync(path), bytes);
  return volume.readFileSync("/out") as Buffer;
}

// Recorded FFmpeg 7.0.2 output: textured YUV444P and per-plane radius maps, four frames at 4 fps.
for (const { size, graph, hex } of reference.cases) {
  it(`matches recorded selected-plane ${graph} at ${size}`, async () => {
    assert.equal((await run(size, graph)).toString("hex"), hex);
  });
}

for (const size of Object.keys(reference.inputs)) {
  for (const graph of ["[0:v]null[v]", "[0:v][1:v]varblur=planes=0[v]"]) {
    it(`preserves all YUV samples with ${graph} at ${size}`, async () => {
      assert.equal((await run(size, graph)).toString("hex"), reference.inputs[size as keyof typeof reference.inputs]["0"]);
    });
  }
}
