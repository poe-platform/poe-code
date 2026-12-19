import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function blend(input: Buffer, format: string, size: string, options: string) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
        "-video_size", size, "-framerate", "4", "-i", "/in", "-vf", `tblend=${options}`,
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

// Recorded from FFmpeg n7.0.2 vf_blend.c and blend_modes.c: current frame is A,
// previous frame is B, and the first frame produces no output. No RGB conversion.
for (const [format, input, expected] of [
  ["yuva420p", "075099e22b74bd06367f65ae94dd266fb8014a9362abf43d86cf186191dac009ef3881ca135ca5ee",
    "5b5b5ba55b5ba55b5b5b5ba55ba55b5ba55b5b5b"],
  ["yuva444p", "075099e22b74bd06367fc8115aa3ec3565aef74089d21b6494dd266fb8014a9362abf43d86cf186191da236cb5fe4790c009529be42d76bfef3881ca135ca5ee",
    "5b5b5ba55b5ba55b5b5ba55b5b5ba55b5ba5a55b5ba55b5b5ba55b5ba55b5b5b"]
] as const) {
  it(`bundled tblend subtracts all four ${format} planes`, async () => {
    assert.deepEqual(await blend(Buffer.from(input, "hex"), format, "4x2", "all_mode=difference"),
      Buffer.from(expected, "hex"));
  });
}

// Compact recorded whole-output hashes cover six output frames with varying
// samples, ceil-rounded chroma dimensions and full-resolution alpha at 5x3.
for (const [format, options, expected] of [
  ["yuva420p", "all_mode=normal:all_opacity=0.5", "99fd1ac4e833b5e5e1b1592d3f59b23225d4c57ed45ace9bce1fabd42c861452"],
  ["yuva420p", "all_mode=addition", "ad69a7a81a31e6080ff0117de9f4e2053aed6c5e49df692445da15cb905d3f0f"],
  ["yuva420p", "all_mode=average", "99fd1ac4e833b5e5e1b1592d3f59b23225d4c57ed45ace9bce1fabd42c861452"],
  ["yuva420p", "all_mode=difference:all_opacity=0.5", "f99c8137c4b9031d668ea412a5bfd7c6e93fda61ae05d064d6bd7ea89b334ac9"],
  ["yuva420p", "c0_mode=difference:c1_mode=average:c2_mode=addition:c3_mode=normal:all_opacity=0.5",
    "f07a18c4d389a337efaafcae47cd0831124ba8346b0e30b2b18a01164c3da57e"],
  ["yuva444p", "all_mode=normal:all_opacity=0.5", "0b1b39815434557f8b12786ed83080b14477acac69976cafd2531c73dfe4e0b3"],
  ["yuva444p", "all_mode=addition", "6e687844bc49c319c4112224b967e3084344cf473d9f0a974cec914a432a92fa"],
  ["yuva444p", "all_mode=average", "0b1b39815434557f8b12786ed83080b14477acac69976cafd2531c73dfe4e0b3"],
  ["yuva444p", "all_mode=difference:all_opacity=0.5", "bda1aae5f9ed230a7876696e79063b8100fe26d733e17e4f315692c0f81e228f"],
  ["yuva444p", "c0_mode=difference:c1_mode=average:c2_mode=addition:c3_mode=normal:all_opacity=0.5",
    "a45a246e27d45d827bd521ee986325e5d9a43aa8e09547754de99810cb9cad27"]
] as const) {
  it(`bundled tblend preserves odd-size ${format} samples with ${options}`, async () => {
    const sizes = format === "yuva420p" ? [15, 6, 6, 15] : [15, 15, 15, 15];
    const input = Buffer.concat(Array.from({ length: 7 }, (_, frame) => sizes.map((size, plane) =>
      Buffer.from(Array.from({ length: size }, (_, i) => (i * 73 + plane * 47 + frame * 91 + 7) % 256)))).flat());
    const output = await blend(input, format, "5x3", options);
    assert.equal(output.length, input.length / 7 * 6);
    assert.equal(createHash("sha256").update(output).digest("hex"), expected);
  });
}

for (const format of ["yuva420p", "yuva444p"]) {
  for (const [options, alpha] of [
    ["c3_mode=addition", [120, 200, 255]],
    ["c3_expr=A", [80, 120, 160]],
    ["c3_opacity=0.5", [60, 100, 140]]
  ] as const) {
    it(`bundled tblend applies ${options} to native ${format} alpha`, async () => {
      const sizes = format === "yuva420p" ? [1024, 256, 256, 1024] : [1024, 1024, 1024, 1024];
      const input = Buffer.concat([40, 80, 120, 160].flatMap(value =>
        [100, 90, 140, value].map((sample, plane) => Buffer.alloc(sizes[plane]!, sample))));
      const expected = Buffer.concat(alpha.flatMap(value =>
        [100, 90, 140, value].map((sample, plane) => Buffer.alloc(sizes[plane]!, sample))));
      assert.deepEqual(await blend(input, format, "32x32", options), expected);
    });
  }
}
