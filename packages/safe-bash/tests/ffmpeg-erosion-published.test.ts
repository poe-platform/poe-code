import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function run(input: Buffer, format: string, filter = "erosion", size = "3x3") {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
        "-video_size", size, "-framerate", "4", "-i", "/in", "-vf", filter,
        "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally {
    await fs.destroy();
  }
}

// Recorded @ffmpeg/core 0.12.10 WASM output: three frames, including all borders.
const cases: [string, string, string][] = [
  ["gbrap",
    "003c86de44b83aca684783cd258bff8111af8eca146cd246c858f6d5115bb3198d0f9f3d1d59a3fb61d557e78564a0ea42a81c9e2eccabe73189ef63e57513f22e78d036aa2cbc5a3a76c0187ef27404a281bd075fc539bb4be9c8044ea60c800292300f4b95ed53c749d977",
    "00003c00003c3a3a442525831111111111116c14145814145846461111110f0f110f0f191d1d591d1d59575761421c1c2e1c1c2e1c1c8931317513137513132e2e2e2c2c2e2c2c361818760404040404045f07074b07074b393904040402020402020c0f0f4b0f0f4b494953"],
  ["gbrp",
    "003c86de44b83aca684783cd258bff8111af8eca146cd246c858f61d59a3fb61d557e78564a0ea42a81c9e2eccabe73189ef63e575133a76c0187ef27404a281bd075fc539bb4be9c8044ea60c80029230",
    "00003c00003c3a3a442525831111111111116c14145814145846461d1d591d1d59575761421c1c2e1c1c2e1c1c8931317513137513131818760404040404045f07074b07074b393904040402020402020c"],
  ["gray16le",
    "00003c008600de004401b8013a02ca0268031d005900a300fb006101d5015702e70285033a007600c00018017e01f20174020403a203",
    "000000003c00000000003c00de00de0044011d001d0059001d001d005900fb00fb0061013a003a0076003a003a007600180118017e01"]
];

// Identical plane reductions cover the existing gray8 and YUV444 support.
const planar = cases[1]!;
cases.push(["yuv444p", planar[1]!, planar[2]!], ["gray",
  [0, 1, 2].map(frame => planar[1]!.slice(frame * 54, frame * 54 + 18)).join(""),
  [0, 1, 2].map(frame => planar[2]!.slice(frame * 54, frame * 54 + 18)).join("")]);

for (const [format, inputHex, outputHex] of cases) {
  const input = Buffer.from(inputHex, "hex");
  it(`erodes ${format} without losing depth or alpha`, async () => {
    assert.equal((await run(input, format)).toString("hex"), outputHex);
  });
  it(`preserves disabled ${format} frames and null controls`, async () => {
    for (const filter of ["null", "erosion=coordinates=0", "erosion=threshold0=0:threshold1=0:threshold2=0:threshold3=0", "erosion=enable=0"]) {
      assert.deepEqual(await run(input, format, filter), input, filter);
    }
  });
}

it("applies GBR thresholds in plane order and can filter only alpha", async () => {
  const input = Buffer.from([10, 30, 50, 70, 20, 40, 60, 80, 90, 110, 130, 150, 100, 120, 140, 160]);
  assert.deepEqual(await run(input, "gbrap", "erosion=threshold0=1:threshold1=2:threshold2=3:threshold3=4", "2x2"),
    Buffer.from([10, 29, 49, 69, 20, 38, 58, 78, 90, 107, 127, 147, 100, 116, 136, 156]));
  assert.deepEqual(await run(input, "gbrap", "erosion=threshold0=0:threshold1=0:threshold2=0", "2x2"),
    Buffer.concat([input.subarray(0, 12), Buffer.from([100, 100, 100, 100])]));
});

it("honors alternating coordinate masks on each RGB and alpha plane", async () => {
  const input = Buffer.from([10, 30, 50, 70, 20, 40, 60, 80, 90, 110, 130, 150, 100, 120, 140, 160]);
  for (const [mask, expected] of [
    [85, [10, 10, 30, 10, 20, 20, 40, 20, 90, 90, 110, 90, 100, 100, 120, 100]],
    [170, [10, 10, 10, 30, 20, 20, 20, 40, 90, 90, 90, 110, 100, 100, 100, 120]]
  ] as const) {
    assert.deepEqual(await run(input, "gbrap", `erosion=coordinates=${mask}`, "2x2"), Buffer.from(expected));
  }
});

for (const format of ["gray16le", "gray16be"]) {
  it(`uses full-width samples and thresholds for ${format}`, async () => {
    const input = Buffer.from("0100ff000001ffff", "hex");
    const expected = Buffer.from("010001000100bff9", "hex");
    if (format === "gray16be") { input.swap16(); expected.swap16(); }
    assert.deepEqual(await run(input, format, "erosion=threshold0=1600", "2x2"), expected);
  });
}
