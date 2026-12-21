import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 results cover two frames, three widths, and each YUV plane/rank.
const cases = JSON.parse(readFileSync(new URL("./fixtures/xmedian-planes.json", import.meta.url), "utf8")) as {
  size: string; inputs: string[]; outputs: Record<string, string>;
}[];
for (const fixture of cases) for (const [graph, expected] of Object.entries(fixture.outputs)) {
  it(`matches recorded ${fixture.size} ${graph}`, async () => {
    const files = Object.fromEntries(fixture.inputs.map((hex, index) => [`/${index}`, Buffer.from(hex, "hex")]));
    const volume = Volume.fromJSON(files);
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", ...fixture.inputs.flatMap((_, index) => [
        "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", fixture.size,
        "-framerate", "4", "-i", `/${index}`
      ]), "-filter_complex", graph, "-map", "[v]", "-fps_mode", "passthrough",
      "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.toString("hex"), expected);
    const [width, height] = fixture.size.split("x").map(Number);
    assert.equal(output.length, 2 * width! * height! * 3);
    for (const [path, bytes] of Object.entries(files)) assert.deepEqual(volume.readFileSync(path), bytes);
  });
}

it("accepts implicit grayscale inputs, default options and a downstream filter", async () => {
  const volume = Volume.fromJSON({ "/0": Buffer.from([30, 40]), "/1": Buffer.from([10, 50]), "/2": Buffer.from([20, 60]) });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", ...[0, 1, 2].flatMap(index => [
      "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "2x1", "-i", `/${index}`
    ]), "-filter_complex", "xmedian,hflip", "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(volume.readFileSync("/out"), Buffer.from([50, 20]));
});
