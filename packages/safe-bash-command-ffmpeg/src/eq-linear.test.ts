import assert from "node:assert/strict";
import { it } from "node:test";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

async function run(input: Uint8Array, format: string, filter: string, stdin = false, outputFormat = format,
  maxOutputBytes = 1024) {
  const files = new Map([["/in", input], ["/out", Buffer.from("KEEP")]]);
  let stderr = "";
  const result = await executeWithFiles(createFfmpegCommand({ limits: { maxOutputBytes } }), {
    command: "ffmpeg", args: ["-y", "-f", "rawvideo", "-pixel_format", format, "-video_size", "4x2",
      "-framerate", "4", "-i", stdin ? "pipe:0" : "/in", "-vf", filter, "-fps_mode", "passthrough",
      "-pix_fmt", outputFormat, "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {
      if (stdin) for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
    })(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, files);
  return { ...result, stderr, output: Buffer.from(files.get("/out")!) };
}

const samples = Buffer.from([7, 30, 53, 76, 99, 122, 145, 168]);
for (const [filter, expected] of [
  ["eq=brightness=0.2", "3950677e95acc3da"],
  ["eq=brightness=-0.25", "0000000b22395067"],
  ["eq=contrast=-1.5", "ffffefcdaa886543"],
  ["eq=contrast=0", "7f7f7f7f7f7f7f7f"],
  ["eq=1.5:0.25", "092c4e7193b6d8fb"],
  ["eq=brightness=2", "ffffffffffffffff"],
  ["eq=brightness=-2", "0000000000000000"],
  ["eq=contrast=8", "000000000053ffff"],
  ["eq=contrast=-8", "ffffffffffac0000"],
  ["eq=contrast=1.5:brightness=0.25:gamma=2", "336b8eabc3d8ecfe"],
  ["eq=contrast=1001", "000000000000ffff"],
  ["eq=contrast=-1001", "ffffffffffff0000"]
] as const) {
  it(`matches clipping and signed rounding for ${filter}`, async () => {
    const result = await run(samples, "gray", filter);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.toString("hex"), expected);
  });
}

it("retains adjusted luma for the next planar filter", async () => {
  const input = Buffer.concat([samples, Buffer.from([0, 255, 17, 239])]);
  const result = await run(input, "yuv420p", "eq=brightness=0.25,negate=components=y");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output.toString("hex"), "b9a28b745d462f1800ff11ef");
});

it("refreshes RGB from adjusted grayscale samples", async () => {
  const result = await run(samples, "gray", "eq=brightness=0.25", false, "rgba");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, Buffer.from([70, 93, 116, 139, 162, 185, 208, 231].flatMap(y => [y, y, y, 255])));
});

it("enforces output limits without replacing the destination", async () => {
  const result = await run(samples, "gray", "eq=brightness=0.25", false, "gray", 7);
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("maxOutputBytes"), result.stderr);
  assert.equal(result.output.toString(), "KEEP");
});

// FFmpeg n7.0.2 vf_eq.h process_c reference results: 4x2, three frames, byte i = (23*i+7)%256.
// Store luma only; every chroma byte must remain identical to the input.
for (const [format, frameSize, brightness, contrast] of [
  ["gray", 8, "465d748ba2b9d0e7feffff435a71889fb6cde4fbffff4057", "00000e31537698bbddffff00000a2c4f7194b6d9fbff0000"],
  ["yuv420p", 12, "465d748ba2b9d0e75a71889fb6cde4fb6e859cb3cae1f8ff", "00000e31537698bb000a2c4f7194b6d905284a6d8fb2d4f7"],
  ["yuv422p", 16, "465d748ba2b9d0e7b6cde4fbffff4057ffff546b8299b0c7", "00000e31537698bb7194b6d9fbff0000ffff00012346688b"],
  ["yuv444p", 24, "465d748ba2b9d0e76e859cb3cae1f8ff96adc4dbf2ffffff", "00000e31537698bb05284a6d8fb2d4f7416486a9cbeeffff"],
] as const) {
  const input = Buffer.from(Array.from({ length: frameSize * 3 }, (_, i) => (23 * i + 7) % 256));
  for (const stdin of [false, true]) {
    for (const [filter, lumaHex] of [["eq=brightness=0.25", brightness], ["eq=contrast=1.5", contrast]] as const) {
      it(`adjusts ${format} luma and preserves chroma: ${filter}, ${stdin ? "stdin" : "file"}`, async () => {
        const expected = Buffer.from(input);
        const luma = Buffer.from(lumaHex, "hex");
        for (let frame = 0; frame < 3; frame++) luma.copy(expected, frame * frameSize, frame * 8, frame * 8 + 8);
        const result = await run(input, format, filter, stdin);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(result.output, expected);
      });
    }
    for (const filter of ["null", "eq", "eq=brightness=0:contrast=1", "eq=1:0:1:1:1:1:1:1:0"]) {
      it(`preserves ${format} identity bytes: ${filter}, ${stdin ? "stdin" : "file"}`, async () => {
        const result = await run(input, format, filter, stdin);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(result.output, input);
      });
    }
  }
}
