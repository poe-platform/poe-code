import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseH264Sps, parseMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const pixels = Uint8Array.from({ length: 144 }, (_, i) => (i * 37 + 16) % 256);

async function encode(options: string[], range = "LIMITED", settings = ["-pix_fmt", "yuv420p", "-qp", "0", "-bf", "0"]) {
  const input = Buffer.concat([Buffer.from(`YUV4MPEG2 W8 H6 F1:1 Ip C420jpeg XCOLORRANGE=${range}\n`),
    ...[0, 1].flatMap(i => [Buffer.from("FRAME\n"), pixels.subarray(i * 72, (i + 1) * 72)])]);
  const volume = Volume.fromJSON({ "/in.y4m": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-i", "/in.y4m", "-fps_mode", "passthrough", "-c:v", "libx264", ...settings, ...options, "/out.mp4"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(volume.readFileSync("/in.y4m"), input);
  return parseMp4(volume.readFileSync("/out.mp4") as Buffer, { decodeFrames: true }).tracks[0]!;
}

// FFmpeg 7.0.2/libx264: individual color flags write VUI, without requiring colr.
for (const [name, options, range, expected] of [
  ["full range", ["-color_range", "pc"], "LIMITED", ["pc", undefined, undefined, undefined]],
  ["BT.709 primaries", ["-color_primaries", "bt709"], "LIMITED", ["tv", "bt709", undefined, undefined]],
  ["BT.2020 primaries", ["-color_primaries", "bt2020"], "LIMITED", ["tv", "bt2020", undefined, undefined]],
  ["BT.709 transfer", ["-color_trc", "bt709"], "LIMITED", ["tv", undefined, "bt709", undefined]],
  ["PQ transfer", ["-color_trc", "smpte2084"], "LIMITED", ["tv", undefined, "smpte2084", undefined]],
  ["BT.709 matrix", ["-colorspace", "bt709"], "LIMITED", ["tv", undefined, undefined, "bt709"]],
  ["BT.2020 matrix", ["-colorspace", "bt2020nc"], "LIMITED", ["tv", undefined, undefined, "bt2020nc"]],
  ["inherited full range", [], "FULL", ["pc", undefined, undefined, undefined]],
  ["range override", ["-color_range", "tv"], "FULL", [undefined, undefined, undefined, undefined]],
  ["unspecified range override", ["-color_range", "unknown"], "FULL", [undefined, undefined, undefined, undefined]],
  ["unselected stream", ["-color_primaries:v:1", "bt2020"], "LIMITED", [undefined, undefined, undefined, undefined]],
  ["HDR bundle", ["-color_primaries", "bt2020", "-color_trc", "smpte2084", "-colorspace", "bt2020nc", "-color_range", "pc"], "LIMITED", ["pc", "bt2020", "smpte2084", "bt2020nc"]]
] as const) {
  it(`encodes ${name} in the SPS and preserves lossless samples`, async () => {
    const track = await encode([...options], range);
    const codec = track.codecDescriptions[0]!;
    const sps = parseH264Sps(codec.avcC!.sps[0]!);
    assert.deepEqual([sps.colorRange, sps.colorPrimaries, sps.colorTransfer, sps.colorSpace], expected);
    // Container color tags may explicitly retain limited range even when x264 omits default VUI.
    assert.deepEqual([codec.colorPrimaries, codec.colorTransfer, codec.colorSpace], expected.slice(1));
    assert.deepEqual(Buffer.concat(track.decodedVideoFrames!.map(frame => frame.native!.pixels)), Buffer.from(pixels));
  });
}

for (const [options, range] of [[[], "FULL"], [["-color_range", "pc"], "LIMITED"]] as const) {
  it(`signals full range with default encoder settings (${range} input)`, async () => {
    const track = await encode([...options], range, []);
    assert.equal(parseH264Sps(track.codecDescriptions[0]!.avcC!.sps[0]!).colorRange, "pc");
  });
}
