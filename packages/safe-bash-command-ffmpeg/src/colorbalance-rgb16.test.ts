import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import { colorbalance } from "./colorbalance.js";
import { parseRawVideo } from "./rawvideo.js";

// Recorded independent float32 FFmpeg n7.0.2 colorbalance reference, including low alpha bits.
const packed = {
  source: "7b00c90115034d01ba1f5015da35a61cf93ed7289f68ff37385e5e3c649b5853777de54f29ceb16eb69c6c63ee000a8af5bbf376b33363a534db7a8a7866bcc0",
  adjust: "2948c90115034d01dc4e0000da35a61cf93e0000526dff37385e5e3c31c85853777de54ff6fab16eb69c3737270e0a8af5bbf376806063a534db7a8a4593bcc0",
  preserve: "f824000000004d01952595259525a61cbb48bb48bb48ff37d247f825cab1585311677f398fe4b16e19969b308b070a8a8fa58d60194a63a533c979784481bcc0"
};
const planar = {
  source: "0115283c4f63768a0335689bce003366001f3e5e7d9cbbdb011c37536e8aa5c0",
  adjust: "0100003c4f36768a03356cc8fb0c6093474f3e5e7d9cbbdb011c37536e8aa5c0",
  preserve: "0000482639306078003248b1e4064981254c48486796a5c9011c37536e8aa5c0"
};

function encode(hex: string, format: string): Buffer {
  let bytes = Buffer.from(hex, "hex");
  if (format === "gbrp") return bytes.subarray(0, 24);
  if (format.startsWith("rgb48")) {
    bytes = Buffer.concat(Array.from({ length: 8 }, (_, pixel) => bytes.subarray(pixel * 8, pixel * 8 + 6)));
  }
  return format.endsWith("be") ? bytes.swap16() : bytes;
}

async function render(input: Buffer, format: string, filter: string, stdin: boolean) {
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format, "-video_size", "4x2",
      "-framerate", "4", "-i", stdin ? "pipe:0" : "/in", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {
      if (stdin) for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
    })(),
    stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return volume.readFileSync("/out");
}

for (const format of ["rgb48le", "rgb48be", "rgba64le", "rgba64be", "gbrp", "gbrap"]) {
  const reference = format.startsWith("gbr") ? planar : packed;
  for (const [filter, expected] of [
    ["null", reference.source],
    ["colorbalance", reference.source],
    ["colorbalance=rs=0.4:gm=-0.35:bh=0.25", reference.adjust],
    ["colorbalance=rs=0.4:gm=-0.35:bh=0.25:pl=1", reference.preserve]
  ] as const) {
    for (const stdin of [false, true]) {
      it(`matches ${format} reference for ${filter} from ${stdin ? "13-byte stdin chunks" : "a file"}`, async () => {
        const output = await render(encode(reference.source, format), format, filter, stdin);
        assert.deepEqual(output, encode(expected, format));
      });
    }
  }
}

it("retains 16-bit samples through chained filters across frames", async () => {
  const input = Buffer.from(packed.source.repeat(2), "hex");
  const output = await render(input, "rgba64le", "colorbalance,colorbalance=rs=0.4:gm=-0.35:bh=0.25,colorbalance", true);
  assert.deepEqual(output, Buffer.from(packed.adjust.repeat(2), "hex"));
});

for (const format of ["rgb48le", "rgba64be"]) {
  it(`admits retained ${format} output and its preview before allocating`, async t => {
    const frame = parseRawVideo(encode(packed.source, format), "4x2", format, 4,
      new MediaBudgetTracker()).tracks[0]!.decodedVideoFrames![0]!;
    const budget = new MediaBudgetTracker({ maxMemoryBytes: frame.native!.pixels.byteLength + frame.data.byteLength - 1 });
    const arrays = t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {}));
    await assert.rejects(colorbalance([frame], "", budget), /maxMemoryBytes/);
    assert.equal(arrays.mock.callCount(), 0);
  });
}
