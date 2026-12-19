import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function render(filter: string, format: string, value = 64) {
  const fs = createMemoryFuseFileSystem();
  const input = Uint8Array.of(value, value, value);
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgb24",
        "-video_size", "1x1", "-framerate", "1", "-i", "/in", "-vf", filter,
        "-frames:v", "1", "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally { await fs.destroy(); }
}

// FFmpeg n7.0.2's neutral Rec709 input lands at (79,171). An occupied bin
// contains trunc(intensity * 65535), with opaque alpha. These independent
// selected-bin values do not establish full-chart rendering parity.
for (const [intensity, sample, byte] of [
  [0.001, 65, 0], [0.25, 16383, 64], [0.5, 32767, 128], [1, 65535, 255]
] as const) {
  for (const [format, channels, values] of [
    ["rgba64le", 4, [64]], ["rgb48le", 3, [64, 128, 255]], ["rgb24", 3, [64]]
  ] as const) for (const value of values) {
    test(`bundled ciescope retains intensity ${intensity} from ${value} in ${format}`, async () => {
      const output = await render(`ciescope=s=256:fill=0:i=${intensity}`, format, value);
      const depth = format === "rgb24" ? 1 : 2;
      assert.equal(output.length, 256 * 256 * channels * depth);
      const offset = (171 * 256 + 79) * channels * depth;
      const samples = Array.from({ length: channels }, (_, c) => depth === 1
        ? output[offset + c] : output.readUInt16LE(offset + c * 2));
      assert.deepEqual(samples, channels === 4 ? [sample, sample, sample, 65535]
        : Array(3).fill(depth === 1 ? byte : sample));
    });
  }
}

// Independently qualified n7.0.2 background points outside the primary gamut;
// intensity zero excludes input contributions. No whole-image hashes are used.
for (const [options, x, y, expected] of [
  ["", 15, 42, [0, 49151, 31301]],
  [":system=ntsc", 12, 46, [0, 49151, 21778]],
  [":cie=luv", 12, 109, [0, 49151, 29832]],
  [":system=rec2020", 12, 46, [0, 49151, 22356]]
] as const) {
  test(`bundled ciescope retains 16-bit background samples${options}`, async () => {
    const output = await render(`ciescope=s=256:i=0${options}`, "rgb48le");
    assert.equal(output.length, 256 * 256 * 6);
    assert.deepEqual([0, 1, 2].map(c => output.readUInt16LE((y * 256 + x) * 6 + c * 2)), expected);
  });
}

for (const [options, x, y, expected] of [
  ["", 15, 42, [0, 192, 122]],
  [":cie=ucs:fill=0:showwhite=1", 0, 168, [171, 171, 171]]
] as const) {
  test(`bundled ciescope converts retained background samples to RGB24${options}`, async () => {
    const output = await render(`ciescope=s=256:i=0${options}`, "rgb24");
    assert.equal(output.length, 256 * 256 * 3);
    const offset = (y * 256 + x) * 3;
    assert.deepEqual([...output.subarray(offset, offset + 3)], expected);
  });
}

for (const system of ["ntsc", "rec2020"]) {
  test(`bundled ciescope converts the ${system} background to YUV444P without losing depth`, async () => {
    const output = await render(`ciescope=s=256:i=0:system=${system}`, "yuv444p");
    assert.equal(output.length, 256 * 256 * 3);
    assert.equal(output[48 * 256 + 16], 121);
  });

  test(`bundled ciescope inverts the ${system} white marker at 16-bit precision`, async () => {
    const plain = await render(`ciescope=s=256:i=0:system=${system}:showwhite=0`, "rgba64le");
    const marked = await render(`ciescope=s=256:i=0:system=${system}:showwhite=1`, "rgba64le");
    assert.equal(plain.length, 256 * 256 * 8);
    assert.equal(marked.length, plain.length);
    const offset = (170 * 256 + 79) * 8;
    for (let c = 0; c < 3; c++) {
      assert.equal(plain.readUInt16LE(offset + c * 2) + marked.readUInt16LE(offset + c * 2), 65535);
    }
    assert.equal(marked.readUInt16LE(offset + 6), 65535);
  });
}
