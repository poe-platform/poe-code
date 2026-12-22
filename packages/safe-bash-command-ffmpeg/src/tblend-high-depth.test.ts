import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";

function encode(samples: readonly number[]) {
  const bytes = Buffer.alloc(samples.length * 2);
  samples.forEach((value, index) => bytes.writeUInt16LE(value, index * 2));
  return bytes;
}

async function run(input: Buffer, format: string, filter: string, size: string) {
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format, "-video_size", size,
      "-framerate", "4", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough",
      "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.deepEqual(volume.readFileSync("/in"), input);
  return volume.readFileSync("/out");
}

// Complete raw outputs derived from FFmpeg n7.0.2 vf_blend.c and blend_modes.c.
for (const [format, source, expected] of [
  ["yuv420p10le", "6400c8002c0190010002fe01900158022003e803ff010102", "2c019001f401580201000300"],
  ["yuv420p16le", "6400c8002c019001214e83bb1127234e3575479c59c36bea", "ad265b4d0974b79a3875e82e"]
] as const) {
  it(`subtracts original ${format} plane samples`, async () => {
    assert.deepEqual(await run(Buffer.from(source, "hex"), format, "tblend=all_mode=difference", "2x2"),
      Buffer.from(expected, "hex"));
  });
}

// Each 3x3 frame has nine luma samples and two 2x2 chroma planes.
// Expected samples are fixed reference results, including scalar float opacity rounding.
for (const { format, first, second, cases } of [
  {
    format: "yuv420p10le",
    first: [0, 1, 255, 256, 511, 512, 1000, 1022, 1023, 0, 257, 512, 1023, 1023, 700, 256, 1],
    second: [1023, 1022, 1000, 512, 511, 256, 255, 1, 0, 1023, 512, 257, 0, 1, 256, 700, 1023],
    cases: [
      ["all_mode=normal", [1023, 1022, 1000, 512, 511, 256, 255, 1, 0, 1023, 512, 257, 0, 1, 256, 700, 1023]],
      ["all_mode=difference", [1023, 1021, 745, 256, 0, 256, 745, 1021, 1023, 1023, 255, 255, 1023, 1022, 444, 444, 1022]],
      ["all_mode=average", [511, 511, 627, 384, 511, 384, 627, 511, 511, 511, 384, 384, 511, 512, 478, 478, 512]],
      ["all_mode=addition", [1023, 1023, 1023, 768, 1022, 768, 1023, 1023, 1023, 1023, 769, 769, 1023, 1023, 956, 956, 1023]],
      ["all_mode=multiply", [0, 0, 249, 128, 255, 128, 249, 0, 0, 0, 128, 128, 0, 1, 175, 175, 1]],
      ["all_mode=darken", [0, 1, 255, 256, 511, 256, 255, 1, 0, 0, 257, 257, 0, 1, 256, 256, 1]],
      ["all_mode=difference:all_opacity=0.3", [1023, 1021, 923, 435, 357, 256, 402, 307, 306, 1023, 434, 256, 306, 307, 312, 623, 1022]],
      ["all_expr='A*0.25+B*0.75'", [255, 256, 441, 320, 511, 448, 813, 766, 767, 255, 320, 448, 767, 767, 589, 367, 256]],
      ["all_expr='X+Y*W+W+H+SW*3+SH*3'", [12, 13, 14, 15, 16, 17, 18, 19, 20, 8, 9, 10, 11, 8, 9, 10, 11]],
      ["c0_mode=average:c1_mode=difference:c2_expr=B", [511, 511, 627, 384, 511, 384, 627, 511, 511, 1023, 255, 255, 1023, 1023, 700, 256, 1]]
    ]
  },
  {
    format: "yuv420p16le",
    first: [0, 1, 255, 256, 32767, 32768, 60001, 65534, 65535, 0, 20001, 32768, 65535, 65535, 48003, 256, 1],
    second: [65535, 65534, 60001, 32768, 32767, 256, 255, 1, 0, 65535, 32768, 20001, 0, 1, 256, 48003, 65535],
    cases: [
      ["all_mode=normal", [65535, 65534, 60001, 32768, 32767, 256, 255, 1, 0, 65535, 32768, 20001, 0, 1, 256, 48003, 65535]],
      ["all_mode=difference", [65535, 65533, 59746, 32512, 0, 32512, 59746, 65533, 65535, 65535, 12767, 12767, 65535, 65534, 47747, 47747, 65534]],
      ["all_mode=average", [32767, 32767, 30128, 16512, 32767, 16512, 30128, 32767, 32767, 32767, 26384, 26384, 32767, 32768, 24129, 24129, 32768]],
      ["all_mode=addition", [65535, 65535, 60256, 33024, 65534, 33024, 60256, 65535, 65535, 65535, 52769, 52769, 65535, 65535, 48259, 48259, 65535]],
      ["all_mode=multiply", [0, 0, 233, 128, 16383, 128, 233, 0, 0, 0, 10000, 10000, 0, 1, 187, 187, 1]],
      ["all_mode=5", [0, 1, 255, 256, 32767, 256, 255, 1, 0, 0, 20001, 20001, 0, 1, 256, 256, 1]],
      ["all_mode=difference:all_opacity=0.3", [65535, 65533, 59924, 32691, 22936, 9932, 18102, 19660, 19660, 65535, 26767, 17830, 19660, 19660, 14503, 47926, 65534]],
      ["all_expr='A*0.25+B*0.75'", [16383, 16384, 15191, 8384, 32767, 24640, 45064, 49150, 49151, 16383, 23192, 29576, 49151, 49151, 36066, 12192, 16384]],
      ["all_expr='X+Y*W+W+H+SW*3+SH*3'", [12, 13, 14, 15, 16, 17, 18, 19, 20, 8, 9, 10, 11, 8, 9, 10, 11]],
      ["c0_mode=average:c1_mode=difference:c2_expr=B", [32767, 32767, 30128, 16512, 32767, 16512, 30128, 32767, 32767, 65535, 12767, 12767, 65535, 65535, 48003, 256, 1]]
    ]
  }
] as const) {
  for (const [options, expected] of cases) {
    it(`blends odd-sized ${format} planes with ${options}`, async () => {
      assert.deepEqual(await run(encode([...first, ...second]), format, `tblend=${options}`, "3x3"),
        encode(expected));
    });
  }

  it(`retains disabled ${format} frames as the next blend input and keeps timestamps`, async () => {
    const input = encode([...first, ...second, ...first]);
    const difference = first.map((value, index) => Math.abs(value - second[index]!));
    assert.deepEqual(await run(input, format, "tblend=all_mode=difference:enable='eq(n,2)'", "3x3"),
      encode([...second, ...difference]));
    assert.deepEqual(await run(input, format, "tblend=all_expr=B:enable='eq(n,2)',select='eq(t,0.5)'", "3x3"),
      encode(second));
  });
}
