import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded @ffmpeg/core 0.12.10 WASM outputs: three asymmetric 3x3 frames.
const fixtures = [
  {
    format: "gbrap",
    input: "003c86de44b83aca684783cd258bff8111af8eca146cd246c858f6d5115bb3198d0f9f3d1d59a3fb61d557e78564a0ea42a81c9e2eccabe73189ef63e57513f22e78d036aa2cbc5a3a76c0187ef27404a281bd075fc539bb4be9c8044ea60c800292300f4b95ed53c749d977",
    output: "dedeb8dedecadedeca8bffff8bffff8bffffd2d2d2d2f6f6d2f6f6d5d58dd5d59fb3b39ffbfbd5fbfbe7fbfbe7a8eaeaa8eaeaa8ccccefefefefefefefefeff2f2aaf2f2bcd0d0bc7ef2f27ef2f27ef2f2c5c5c5c5e9e9c5e9e9c8c880c8c892a6a692ededc7ededd9ededd9"
  },
  {
    format: "gbrp",
    input: "003c86de44b83aca684783cd258bff8111af8eca146cd246c858f61d59a3fb61d557e78564a0ea42a81c9e2eccabe73189ef63e575133a76c0187ef27404a281bd075fc539bb4be9c8044ea60c80029230",
    output: "dedeb8dedecadedeca8bffff8bffff8bffffd2d2d2d2f6f6d2f6f6fbfbd5fbfbe7fbfbe7a8eaeaa8eaeaa8ccccefefefefefefefefef7ef2f27ef2f27ef2f2c5c5c5c5e9e9c5e9e9c8c880c8c892a6a692"
  }
];

// The same independent 8-bit plane reductions also cover existing YUV and gray.
const planar = fixtures[1]!;
fixtures.push({ ...planar, format: "yuv444p" }, {
  format: "gray",
  input: [0, 1, 2].map(frame => planar.input.slice(frame * 54, frame * 54 + 18)).join(""),
  output: [0, 1, 2].map(frame => planar.output.slice(frame * 54, frame * 54 + 18)).join("")
});

async function run(format: string, input: Buffer, filter: string, expected: Buffer, size = "3x3") {
  const fs = createMemoryFuseFileSystem();
  const errors: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
        "-video_size", size, "-framerate", "4", "-i", "/in", "-vf", filter,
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
  test(`bundled ffmpeg dilates every ${format} sample including borders`, async () => {
    await run(format, Buffer.from(input, "hex"), "dilation", Buffer.from(output, "hex"));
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
    await run(fixture.format, input, `dilation=255:${thresholds.join(":")}`, expected);
  });
}

for (const filter of ["dilation=coordinates=0", "dilation=enable=0", "dilation=255:0:0:0:0"]) {
  test(`bundled ffmpeg preserves every RGB and alpha plane for ${filter}`, async () => {
    const { format, input } = fixtures[0]!;
    await run(format, Buffer.from(input, "hex"), filter, Buffer.from(input, "hex"));
  });
}

// Right-neighbor dilation reflects the horizontal edge; thresholds use sample units.
for (const format of ["gbrp16le", "gbrp16be"]) {
  test(`bundled ffmpeg retains ${format} depth and per-plane thresholds`, async () => {
    const input = Buffer.alloc(24), expected = Buffer.alloc(24);
    const samples = [1, 513, 1025, 65535, 170, 32768, 42, 8192, 255, 16384, 0, 32769];
    const filtered = [13, 513, 1037, 65535, 170, 32768, 42, 8192, 555, 16384, 300, 32769];
    for (let i = 0; i < samples.length; i++) {
      if (format.endsWith("le")) {
        input.writeUInt16LE(samples[i]!, i * 2);
        expected.writeUInt16LE(filtered[i]!, i * 2);
      } else {
        input.writeUInt16BE(samples[i]!, i * 2);
        expected.writeUInt16BE(filtered[i]!, i * 2);
      }
    }
    await run(format, input, "dilation=16:12:0:300", expected, "2x2");
  });
}

for (const [coordinates, expected] of [
  [85, [3, 4, 4, 4, 30, 40, 40, 40, 70, 80, 80, 80, 110, 120, 120, 120]],
  [170, [4, 3, 4, 4, 40, 30, 40, 40, 80, 70, 80, 80, 120, 110, 120, 120]]
] as const) {
  test(`bundled ffmpeg reflects RGB and alpha borders with coordinates=${coordinates}`, async () => {
    await run("gbrap", Buffer.from([1, 2, 3, 4, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120]),
      `dilation=coordinates=${coordinates}`, Buffer.from(expected), "2x2");
  });
}

// Recorded @ffmpeg/core 0.12.10 output: four asymmetric 12x8 YUVA planes.
const yuvaInput = Buffer.from(Array.from({ length: 384 }, (_, i) =>
  (31 * i + Math.floor(i / 7) + 73 * Math.floor(i / 96)) % 256));
const yuvaOutput = Buffer.from("94b4d3f2f2f2daf9f9f9ccccebebd3f2f2f2daf9f9f9ccccebebd3f2fcfcfce4e4e4ccccf6f6f6ddfcfcfce4efefefb7f6f6f6ddfcfcfcd0efefefb7f6f6f6c9e8e8e8d0eff9f9f9e1e1e1c9e8f2f2f2daf9f9f9e1e1e1b4d3f2f2f2daf9f9f9f6f6c9e9e9e9d0efefefc3c3f6f6c9e9e9e9d0effafafac3e2e2c9e9f3f3f3dbfafafac3ecececd4f3f3f3dbfafafaaeecececd4f3fefefee5e5e5aeecf7f7f7dffefefee5f0f0f0d8f7f7f7dffefefed1f0f0f0d8f7f7f7cae9e9e9d1f0f0f0ededc0dffefefee6e6e6b9b9f8f8f8dffefefee6f1f1f1b9f8f8f8dffefefed2f1f1f1b9f8f8f8cbeaeaead2f1fbfbfbe3e3e3cbeaf4f4f4dcfbfbfbe3eeeeeed5f4f4f4dcfbfbfbceeeeeeed5f4ffffffe7e7e7ceeeeeeec1e0ffffffe7e7e7e4e4b7d6f5f5f5ddfcfcfcb0eeeeeed6f5f5f5ddfcfcfcb0eeeeeed6f5f5f5c8e7e7e7b0eef9f9f9e1e1e1c8e7f2f2f2daf9f9f9e1ebebebd3f2f2f2daf9f9f9ccebebebd3f2fdfdc5e4e4e4ccebf6f6f6ddfdfdc5e4e4e4b7d7f6f6f6ddfdfd", "hex");

for (const [filter, alpha] of [
  ["dilation", yuvaOutput.subarray(288)],
  ["dilation=threshold3=0", yuvaInput.subarray(288)],
  ["dilation=threshold3=23", Buffer.from("e41a39587796b6d5f4fc32517090afceedf52b4a6a89a8b0e6ee24446382a1c0dfe71e3d5c7b9ab9d8e11736557493b2d2f1f92f4e6d8caccbeaf228476686a5c4e3eb2140607f9ebddce41a3a597897b6d5f4fd33527190afceeef62c4b6a89", "hex")],
] as const) {
  test(`bundled ffmpeg retains all YUVA444 planes for ${filter}`, async () => {
    const expected = Buffer.from(yuvaOutput);
    expected.set(alpha, 288);
    await run("yuva444p", yuvaInput, filter, expected, "12x8");
  });
}

for (const filter of ["null", "dilation=coordinates=0"]) {
  test(`bundled ffmpeg preserves YUVA444 bytes for ${filter}`, async () => {
    await run("yuva444p", yuvaInput, filter, yuvaInput, "12x8");
  });
}
