import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const references = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/scale-neighbor-expand444.json.gz", import.meta.url))).toString()) as {
  name: string; format: string; width: number; height: number; input: string; expected: string;
}[];

async function expand(source: typeof references[number], options: FfmpegCommandsOptions = {},
  filter = "scale=iw:ih:flags=neighbor") {
  const input = Buffer.from(source.input, "hex");
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", source.format,
      "-video_size", `${source.width}x${source.height}`, "-framerate", "4", "-i", "/in",
      "-vf", filter, "-fps_mode", "passthrough",
      "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { result, stderr, bytes: volume.readFileSync("/out") as Buffer };
}

// FFmpeg 7.0.2 default and -cpuflags 0 agree on these complete two-frame outputs.
for (const source of references) {
  it(`neighbor expands native chroma without changing luma: ${source.name}`, async () => {
    const { result, stderr, bytes } = await expand(source);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(bytes.toString("hex"), source.expected);
  });
}

for (const constraint of ["format=yuv444p", "format=pix_fmts=yuv444p"]) {
  it(`neighbor negotiates an explicit ${constraint} filter`, async () => {
    const source = references[0]!;
    const { result, stderr, bytes } = await expand(source, {}, `scale=iw:ih:flags=neighbor,${constraint}`);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(bytes.toString("hex"), source.expected);
  });
}

for (const limits of [{ maxPixelsPerFrame: 47 }, { maxOutputBytes: 287 }, { maxMemoryBytes: 1 }]) {
  it(`chroma expansion respects ${Object.keys(limits)[0]} and preserves destination`, async () => {
    const { result, stderr, bytes } = await expand(references[0]!, { limits });
    assert.notEqual(result.exitCode, 0, stderr);
    assert.ok(stderr.includes(Object.keys(limits)[0]!));
    assert.equal(bytes.toString(), "KEEP");
  });
}

for (const [format, vsub] of [["yuv420p", 2], ["yuv422p", 1]] as const) {
  it(`neighbor repeats odd ${format} chroma edges without clipping saturated samples`, async () => {
    const width = 7, height = 5, chromaWidth = 4, chromaHeight = Math.ceil(height / vsub);
    const planes = Array.from({ length: 2 }, (_, frame) => [35, chromaWidth * chromaHeight, chromaWidth * chromaHeight].map((size, plane) =>
      Array.from({ length: size }, (_, i) => [0, 255, 1, 254, 16, 235][(i + plane + frame) % 6]!)));
    const expected = planes.flatMap(frame => [frame[0]!, ...frame.slice(1).map(plane =>
      Array.from({ length: width * height }, (_, i) => plane[Math.floor(Math.floor(i / width) / vsub) * chromaWidth + Math.floor(i % width / 2)]!))]).flat();
    const source = { name: format, format, width, height, input: Buffer.from(planes.flat(2)).toString("hex"), expected: Buffer.from(expected).toString("hex") };
    const { result, stderr, bytes } = await expand(source);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(bytes.toString("hex"), source.expected);
  });
}
