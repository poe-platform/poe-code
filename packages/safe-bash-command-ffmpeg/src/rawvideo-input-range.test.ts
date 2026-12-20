import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { parseRawVideo } from "./rawvideo.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const luma = [[0, 16, 235, 255], [255, 235, 16, 0]];
// Complete bytes recorded with FFmpeg 5.1.4 for neutral full-range 2x2 frames.
const rgb = Buffer.from("000000101010ebebebffffffffffffebebeb101010000000", "hex");
const inputArgs = ["-f", "rawvideo", "-video_size", "2x2", "-framerate", "2"];
const outputArgs = ["-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo"];

async function run(files: Record<string, Buffer>, args: string[]) {
  const volume = Volume.fromJSON(files);
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: ["-v", "info", ...args], cwd: "/", env: {},
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  return { volume, stderr };
}

for (const format of ["yuv420p", "yuv444p"]) {
  const frames = luma.map(values => Buffer.from([...values, ...Array<number>(format === "yuv420p" ? 2 : 8).fill(128)]));
  const raw = Buffer.concat(frames);
  for (const range of ["pc", "2"]) {
    it(`decodes both ${format} frames with input -color_range ${range}`, async () => {
      const { volume } = await run({ "/in": raw }, [...inputArgs, "-pixel_format", format,
        "-color_range", range, "-i", "/in", "-vf", "showinfo", ...outputArgs, "/rgb",
        "-vf", "null", "-pix_fmt", format, "-f", "rawvideo", "/raw"]);
      assert.deepEqual(volume.readFileSync("/rgb"), rgb);
      assert.deepEqual(volume.readFileSync("/raw"), raw);
    });
  }
  it(`matches the full-range Y4M control for ${format}`, async () => {
    const y4m = Buffer.concat([Buffer.from(`YUV4MPEG2 W2 H2 F2:1 Ip C${format === "yuv420p" ? "420jpeg" : "444"} XCOLORRANGE=FULL\n`),
      ...frames.flatMap(frame => [Buffer.from("FRAME\n"), frame])]);
    const { volume } = await run({ "/in": y4m }, ["-i", "/in", ...outputArgs, "/rgb"]);
    assert.deepEqual(volume.readFileSync("/rgb"), rgb);
  });
}

for (const [specifier, full] of [["v:0", true], ["0", true], ["v:1", false], ["a:0", false]] as const) {
  it(`applies input color range only to matching stream ${specifier}`, async () => {
    const raw = Buffer.from([16, 16, 16, 16, 128, 128]);
    const { volume } = await run({ "/in": raw }, [...inputArgs, "-pixel_format", "yuv420p",
      `-color_range:${specifier}`, "pc", "-i", "/in", ...outputArgs, "/rgb"]);
    assert.deepEqual(volume.readFileSync("/rgb"), Buffer.alloc(12, full ? 16 : 0));
  });
}

it("keeps input ranges independent and output range out of input conversion", async () => {
  const raw = Buffer.from([16, 16, 16, 16, 128, 128]);
  const input = [...inputArgs, "-pixel_format", "yuv420p"];
  const { volume } = await run({ "/in": raw }, [...input, "-color_range", "pc", "-i", "/in",
    ...input, "-i", "/in", "-map", "0:v", "-color_range", "tv", ...outputArgs, "/full",
    "-map", "1:v", "-color_range", "pc", ...outputArgs, "/limited"]);
  assert.deepEqual(volume.readFileSync("/full"), Buffer.alloc(12, 16));
  assert.deepEqual(volume.readFileSync("/limited"), Buffer.alloc(12, 0));
});

it("retains full-range native planes and codec metadata for later conversions", () => {
  const raw = Buffer.from([0, 16, 235, 255, 128, 128]);
  const track = parseRawVideo(raw, "2x2", "yuv420p", 2, new MediaBudgetTracker(), true, Infinity, 2).tracks[0]!;
  assert.equal(track.codecDescriptions[0]!.colorRange, "pc");
  assert.equal(track.codecDescriptions[0]!.colorMetadata!.range, 2);
  const frame = track.decodedVideoFrames![0]!;
  assert.equal(frame.native!.fullRange, 1);
  assert.deepEqual(frame.native!.pixels, raw);
  assert.deepEqual(frame.data, Uint8Array.from(luma[0]!.flatMap(value => [value, value, value, 255])));
});
