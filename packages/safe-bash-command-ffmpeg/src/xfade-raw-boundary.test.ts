import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { parseRawVideo } from "./rawvideo.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import { createXfadeTransition } from "./xfade.js";

// Full-output hashes verified against FFmpeg n7.0.2 for direct, alignment-1
// rawvideo packets. Distinct rows/planes also detect reads into the next frame
// instead of the decoder's zero packet padding. No native tool runs in tests.
for (const [width, height, transition, hash] of [
  [32, 32, "slideleft", "250852a03e39d74dbafe0f5055bad4869b856ac376c918935e95df9a9f3fe044"],
  [32, 32, "slideup", "f291dabd678d331cafd301cc9320bce48d821e2112092b9a763393a7c8229fcf"],
  [11, 9, "slideleft", "d6dbd6580d7472a4ed85030e819d1e0c6b7e8f0c7b88f47c1990a5e4466d9708"],
  [11, 9, "slideup", "c3f9a6cde990626cddf976ac29bd5c110c7b58031d250b239adaac009b5f6fdd"],
  [16, 11, "slideleft", "eeeca725c581ffadbc1361fb34174f05cb730187f53214d348a49923a65bb4ae"],
  [16, 11, "slideup", "da791937e7428e3b0ab8cea70372db02436382214d1b582ae1452c85936fd9bd"],
  [13, 12, "slideleft", "ac248954a4e728bf1ec250f12dfd199991dff4d01dd485476368719a3612ee90"],
  [13, 12, "slideup", "aa24b7fbb2868807fe2dccd901ad496c51e0abfd4d0a39e42c022fc619617a10"],
] as const) {
  it(`${transition} preserves packet boundary samples and timing at ${width}x${height}`, async () => {
    const frameBytes = width * height * 3;
    const first = Buffer.from(Array.from({ length: frameBytes * 8 }, (_, i) => (19 * i + 11) % 256));
    const second = Buffer.from(first.map((_, i) => (13 * i + 95) % 256));
    const output = await run(first, second, "gbrp", `${width}x${height}`, transition, 0.5);
    assert.equal(output.length, frameBytes * 10);
    assert.deepEqual(output.subarray(0, frameBytes * 2), first.subarray(0, frameBytes * 2));
    const onset = output.subarray(frameBytes * 2, frameBytes * 3);
    if (width === 11) assert.equal(onset[0], transition === "slideleft" ? 242 : 122);
    if (transition === "slideleft") assert.equal(onset[frameBytes - width], 0, "last plane reads packet padding");
    else assert.deepEqual(onset.subarray(frameBytes - width * height, frameBytes - width * height + width), Buffer.alloc(width));
    assert.equal(createHash("sha256").update(output).digest("hex"), hash);
  });
}

// Compact 9x7 spatial ramps and full-output hashes recorded from FFmpeg 7.0.2.
const grayFirst = Buffer.from("14212e3b4855626f7c25323f4c596673808d3643505d6a7784919e4754616e7b8895a2af5865727f8c99a6b3c0697683909daab7c41d7a8794a1aebb14212e", "hex");
const graySecond = Buffer.from("dcd5cec7c0b9b2aba4d1cac3bcb5aea7a099c6bfb8b1aaa39c958ebbb4ada69f98918a83b0a9a29b948d867f78a59e979089827b746d9a938c857e77706962", "hex");
for (const [transition, hash] of [
  ["revealleft", "9c04b2f8ef4a1a2a949017f64d3414bed42b3abb1df9695526894cc8bd1c50f4"],
  ["revealup", "28e6b338be50a5d74bda93d54fc7965a8f26b219033a0d1f2309bb653a3626a9"],
  ["slideleft", "8f49f1981ef531db4afa77cb1a3afb30592117526b4568946ffd82d97ee62d97"],
  ["slideup", "302da028855942665d9e25eb383c07128fde159215300641f2cf16a526656a97"],
] as const) {
  it(`${transition} preserves direct gray packet boundaries`, async () => {
    const output = await run(Buffer.concat(Array(5).fill(grayFirst)), Buffer.concat(Array(5).fill(graySecond)), "gray", "9x7", transition, 0);
    assert.equal(output.length, 315);
    assert.equal(createHash("sha256").update(output).digest("hex"), hash);
  });
}

for (const transition of ["slideleft", "slideup", "revealleft", "revealup"]) {
  it(`${transition} does not assume direct packet storage for packed or replaced frames`, async () => {
    const budget = new MediaBudgetTracker();
    const bytes = Uint8Array.from({ length: 18 }, (_, i) => i * 11 + 3);
    const frame = parseRawVideo(bytes, "3x2", "gbrp", 4, budget).tracks[0]!.decodedVideoFrames![0]!;
    const packed = parseRawVideo(bytes, "3x2", "rgb24", 4, budget).tracks[0]!.decodedVideoFrames![0]!;
    const render = createXfadeTransition(transition);
    // Filters replace frame objects/data; their storage does not inherit raw packet padding.
    const replaced = { ...frame, data: frame.data.slice() };
    assert.deepEqual(await render(replaced, replaced, 1, budget), replaced.data);
    assert.deepEqual(await render(packed, packed, 1, budget), packed.data);
    // Mixed pixel formats require negotiation rather than direct packet sampling.
    assert.deepEqual(await render(frame, packed, 1, budget), frame.data);
  });
}

async function run(first: Buffer, second: Buffer, format: string, size: string, transition: string, offset: number): Promise<Buffer> {
  const volume = Volume.fromJSON({ "/in": first, "/in2": second });
  const options = ["-f", "rawvideo", "-pixel_format", format, "-video_size", size, "-framerate", "4"];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", ...options, "-i", "/in", ...options, "-i", "/in2",
      "-filter_complex", `[0:v][1:v]xfade=duration=1:offset=${offset}:transition=${transition}[out]`,
      "-map", "[out]", "-vsync", "0", "-pix_fmt", format, "-f", "rawvideo", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  return volume.readFileSync("/out") as Buffer;
}
