import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded @ffmpeg/core 0.12.10 WASM outputs: three asymmetric 3x3 frames,
// including horizontal reflection, repeated border rows, alpha and low gray16 bits.
const fixtures = [
  {
    format: "gbrap",
    input: "003c86de44b83aca684783cd258bff8111af8eca146cd246c858f6d5115bb3198d0f9f3d1d59a3fb61d557e78564a0ea42a81c9e2eccabe73189ef63e57513f22e78d036aa2cbc5a3a76c0187ef27404a281bd075fc539bb4be9c8044ea60c800292300f4b95ed53c749d977",
    output: "003c565944703a7d6847839d257f774011618e72146c86468758883f112b4e19450f523d1d597376618d579a8564889a427c1c5d2e5eab8f31898363a475135c2e486b36622c6f5a3a769018726a3304548165075f79397a4b7b32041e410c380245300f4b6568537f498c77"
  },
  {
    format: "gbrp",
    input: "003c86de44b83aca684783cd258bff8111af8eca146cd246c858f61d59a3fb61d557e78564a0ea42a81c9e2eccabe73189ef63e575133a76c0187ef27404a281bd075fc539bb4be9c8044ea60c80029230",
    output: "003c565944703a7d6847839d257f774011618e72146c86468758881d597376618d579a8564889a427c1c5d2e5eab8f31898363a475133a769018726a3304548165075f79397a4b7b32041e410c38024530"
  },
  {
    format: "gray16le",
    input: "00003c008600de004401b8013a02ca0268031d005900a300fb006101d5015702e70285033a007600c00018017e01f20174020403a203",
    output: "00003c008600de004401900119023d025a021d005900a300fb006101ad0136025a0277023a007600c00018017e01ca01530277029402"
  }
];

// The same independent 8-bit plane reductions also cover existing YUV and gray.
const planar = fixtures[1]!;
fixtures.push({ ...planar, format: "yuv444p" }, {
  format: "gray",
  input: [0, 1, 2].map(frame => planar.input.slice(frame * 54, frame * 54 + 18)).join(""),
  output: [0, 1, 2].map(frame => planar.output.slice(frame * 54, frame * 54 + 18)).join("")
});

async function run(format: string, input: Buffer, filter: string, expected: Buffer) {
  const fs = createMemoryFuseFileSystem();
  const errors: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
        "-video_size", "3x3", "-framerate", "4", "-i", "/in", "-vf", filter,
        "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    });
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    assert.equal(Buffer.concat(errors).toString(), "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  } finally {
    await fs.destroy();
  }
}

for (const { format, input, output } of fixtures) {
  test(`bundled ffmpeg deflates every ${format} sample including borders`, async () => {
    await run(format, Buffer.from(input, "hex"), "deflate", Buffer.from(output, "hex"));
  });
  test(`bundled ffmpeg preserves the ${format} null control`, async () => {
    await run(format, Buffer.from(input, "hex"), "null", Buffer.from(input, "hex"));
  });
}

for (let plane = 0; plane < 4; plane++) {
  test(`bundled ffmpeg applies threshold${plane} to the matching GBR alpha plane`, async () => {
    const fixture = fixtures[0]!;
    const input = Buffer.from(fixture.input, "hex"), expected = Buffer.from(input);
    const filtered = Buffer.from(fixture.output, "hex");
    for (let frame = 0; frame < 3; frame++) {
      const offset = (frame * 4 + plane) * 9;
      expected.set(filtered.subarray(offset, offset + 9), offset);
    }
    const thresholds = [0, 0, 0, 0];
    thresholds[plane] = 65535;
    await run(fixture.format, input, `deflate=${thresholds.join(":")}`, expected);
  });
}

test("bundled ffmpeg limits gray16 deflation in 16-bit sample units", async () => {
  const fixture = fixtures[2]!;
  await run(fixture.format, Buffer.from(fixture.input, "hex"), "deflate=12", Buffer.from(
    "00003c008600de004401ac012e02be025c031d005900a300fb006101c9014b02db027903" +
    "3a007600c00018017e01e6016802f8029603", "hex"));
});

test("bundled ffmpeg preserves disabled deflate frames including alpha", async () => {
  const fixture = fixtures[0]!;
  const input = Buffer.from(fixture.input, "hex");
  await run(fixture.format, input, "deflate=enable=0", input);
});
