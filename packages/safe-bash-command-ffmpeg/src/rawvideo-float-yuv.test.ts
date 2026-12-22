import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { parseRawVideo, serializeRawVideo } from "./rawvideo.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const ramp = [0, 1, 15, 16, 17, 20, 32, 64, 100, 127, 128, 200, 234, 235, 240, 255];
// FFmpeg 7.0.2: identical float bytes with scalar, single-thread and 16-thread
// conversion, for both neutral and saturated chroma at every input depth.
const recorded = Buffer.from("8008803d87e8863de710e73deef0ed3df5d0f43d85b4043eaeec2d3e8eea8d3eccbccb3efa1afa3efcd2fb3ebcbb3b3fd9ed583fdac9593fde145e3febf56a3f", "hex");

function input(format: string, width: number, depth: number, chroma: number[]) {
  const pixels = width * width;
  const chromaPixels = format.includes("444") ? pixels : format.includes("422") ? pixels / 2 : pixels / 4;
  return Buffer.concat([0, 1].map(frame => {
    const values = [
      ...Array.from({ length: pixels }, (_, pixel) => ramp[(pixel + frame) % ramp.length]!),
      ...chroma.flatMap(value => Array<number>(chromaPixels).fill(value)),
      ...(format.startsWith("yuva") ? Array<number>(pixels).fill(frame ? 0 : 255) : [])
    ];
    if (depth === 8) return Buffer.from(values);
    const bytes = Buffer.alloc(values.length * 2);
    values.forEach((value, index) => bytes.writeUInt16LE(value << (depth - 8), index * 2));
    return bytes;
  }));
}

async function run(format: string, width: number, depth: number, chroma: number[], maxOutputBytes = width * width * 8) {
  const bytes = input(format, width, depth, chroma);
  const volume = Volume.fromJSON({ "/in": bytes, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes } }), {
    command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
      "-video_size", `${width}x${width}`, "-framerate", "4", "-color_range", "pc", "-i", "/in",
      "-vf", "null", "-fps_mode", "passthrough", "-pix_fmt", "grayf32le", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), bytes);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

for (const [format, depth] of [["yuv444p", 8], ["yuv420p", 8], ["yuv422p", 8],
  ["yuv420p10le", 10], ["yuv444p10le", 10], ["yuv420p16le", 16], ["yuv444p16le", 16],
  ["yuva420p", 8], ["yuva444p", 8]] as const) {
  it(`converts full-range ${format} luma directly to recorded float bytes`, async () => {
    for (const width of [8, 16]) {
      const expected = Buffer.concat([0, 1].flatMap(frame => Array.from({ length: width * width }, (_, pixel) => {
        const offset = (pixel + frame) % ramp.length * 4;
        return recorded.subarray(offset, offset + 4);
      })));
      for (const chroma of [[128, 128], [16, 240]]) {
        const result = await run(format, width, depth, chroma);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(result.output, expected, `${width}x${width}, chroma ${chroma}`);
      }
    }
  });
}

it("admits full-range float output before replacing the destination", async () => {
  const result = await run("yuv444p16le", 8, 16, [16, 240], 511);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /maxOutputBytes/);
  assert.equal(result.output.toString(), "KEEP");
});

it("ignores retained luma when the RGBA frame has changed", async () => {
  const track = parseRawVideo(input("yuv444p", 8, 8, [128, 128]), "8x8", "yuv444p", 4,
    new MediaBudgetTracker(), true, 1, 2).tracks[0]!;
  const output = await serializeRawVideo({ ...track, decodedVideoFrames: [
    { ...track.decodedVideoFrames![0]!, data: Buffer.from("ff0000ff".repeat(64), "hex") }
  ] }, undefined, "grayf32le", new MediaBudgetTracker());
  assert.equal(Buffer.from(output).toString("hex"), "a3f8a23e".repeat(64));
});
