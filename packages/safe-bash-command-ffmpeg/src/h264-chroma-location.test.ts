import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseH264Sps, parseMp4, probeMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const pixels = Buffer.from(Array.from({ length: 96 }, (_, i) => 16 + i * 17 % 220));

async function encode(chroma: string, options: string[]) {
  const input = Buffer.concat([Buffer.from(`YUV4MPEG2 W8 H8 F4:1 Ip A1:1 C${chroma}\nFRAME\n`), pixels]);
  const volume = Volume.fromJSON({ "/in.y4m": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-i", "/in.y4m", "-fps_mode", "passthrough", "-pix_fmt", "yuv420p",
      "-c:v", "libx264", "-qp", "0", "-bf", "0", ...options, "/out.mp4"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(volume.readFileSync("/in.y4m"), input);
  return volume.readFileSync("/out.mp4") as Buffer;
}

// FFmpeg 7.0.2 libx264 signals these locations in SPS VUI without resampling the planes.
for (const [chroma, options, location] of [
  ["420jpeg", [], "center"],
  ["420paldv", [], "topleft"],
  ...["left", "center", "topleft", "top", "bottomleft", "bottom"].map(location =>
    ["420mpeg2", ["-chroma_sample_location", location], location] as const),
  ["420jpeg", ["-chroma_sample_location", "unspecified"], "left"],
  ["420jpeg", ["-chroma_sample_location", "left", "-chroma_sample_location:v:0", "bottom",
    "-chroma_sample_location:v:1", "center", "-chroma_sample_location:a:0", "center"], "bottom"]
] as const) {
  it(`encodes ${chroma} as ${location} with ${options.join(" ") || "inherited chroma location"}`, async () => {
    const output = await encode(chroma, [...options]);
    const track = parseMp4(output, { decodeFrames: true }).tracks[0]!;
    const sps = parseH264Sps(track.codecDescriptions[0]!.avcC!.sps[0]!);
    assert.equal(sps.chromaLocation, location);
    assert.equal(probeMp4(output).streams[0]!.chroma_location, location);
    assert.deepEqual(Buffer.from(track.decodedVideoFrames![0]!.native!.pixels), pixels);
  });
}

it("changes only H.264 signaling when overriding chroma location", async () => {
  const left = parseMp4(await encode("420mpeg2", [])).tracks[0]!;
  const bottom = parseMp4(await encode("420mpeg2", ["-chroma_sample_location", "bottom"])).tracks[0]!;
  assert.notDeepEqual(left.codecDescriptions[0]!.avcC!.sps, bottom.codecDescriptions[0]!.avcC!.sps);
  assert.deepEqual(left.samples, bottom.samples);
});
