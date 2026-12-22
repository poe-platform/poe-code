import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings, identical with scalar and 16-thread conversion.
// Each recording contains 16 float32 samples per G, B and R plane; alpha is separate.
const recordings = [
  {
    name: "low",
    values: [0, 17, 34, 51, 68, 85, 102, 119, 136, 153, 170, 187, 204, 221, 238, 255],
    planes: [
      "8800883aaa00aa3acc00cc3aee00ee3a8700073b9900193bab002b3bbb003b3bcc004c3bde005e3bee006e3b8000803b00000000880088398c000c3acc004c3a",
      "aa002a3bbc003c3bcc004c3bde005e3bee006e3bff007f3b00000000800080398400043acc004c3a8600863aa800a83acc00cc3af000f03a8900093b9a001a3b",
      "00000000900090398800083ad000503a8800883aaa00aa3acc00cc3aec00ec3a8700073b9900193ba900293bbb003b3bcb004b3bdd005d3bee006e3bfe007e3b"
    ]
  },
  {
    name: "high",
    values: [65535, 65518, 65501, 65484, 65467, 65450, 65433, 65416, 65399, 65382, 65365, 65348, 65331, 65314, 65297, 65280],
    planes: [
      "00bf7f3f00ae7f3f009d7f3f008b7f3fff7a7f3fff697f3fff577f3fff477f3fff357f3fff247f3fff147f3fff027f3f0000803f00f27f3f00e17f3f00d07f3f",
      "ff517f3fff417f3fff2f7f3fff1e7f3fff0d7f3ffffc7e3f00fd7f3f00ed7f3f00db7f3f00ca7f3f00b97f3f00a87f3f00967f3f00847f3fff737f3fff617f3f",
      "00fd7f3f00ec7f3f00db7f3f00c97f3f00b97f3f00a87f3f00977f3f00877f3fff757f3fff637f3fff537f3fff417f3fff317f3fff1f7f3fff0f7f3ffffe7e3f"
    ]
  },
  {
    name: "ramp",
    values: [0, 1, 128, 255, 256, 257, 512, 4095, 16383, 32767, 32768, 49152, 65278, 65279, 65534, 65535],
    planes: [
      "f900793bf800783bfa00fa3bff307f3d00d97f3e00efff3e8004003fc008403fff097f3fff0b7f3f0000803f0000803fc000c038c000c0388200023bfe007e3b",
      "8000003fc0ff3f3ffffd7e3fff007f3f0000803f0000803fe0006039a800a8399600163b8680863b8700873b8400843bf080ef3bfed07d3dff7c7f3e00bfff3e",
      "e0006039b000b0399b001b3b8c008c3b8a80893b8600863bf880f83bfe807e3d00817f3e00c3ff3e00c7ff3ec0e33f3ffffe7e3fff007f3f0000803f0000803f"
    ]
  },
];

async function run(source: string, target: string, size: number, values: number[], maxOutputBytes?: number) {
  const channels = source.startsWith("rgba") ? 4 : 3;
  const input = Buffer.alloc(size * size * channels * 2 * 2);
  for (let frame = 0; frame < 2; frame++) for (let pixel = 0; pixel < size * size; pixel++) {
    for (let channel = 0; channel < channels; channel++) {
      const sample = values[(pixel + frame * 3 + [0, 4, 10, 7][channel]!) % values.length]!;
      const offset = ((frame * size * size + pixel) * channels + channel) * 2;
      if (source.endsWith("le")) input.writeUInt16LE(sample, offset);
      else input.writeUInt16BE(sample, offset);
    }
  }
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({
    limits: { maxOutputBytes: maxOutputBytes ?? size * size * (target === "gbrapf32le" ? 4 : 3) * 4 * 2 }
  }), {
    command: "ffmpeg",
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", source,
      "-video_size", `${size}x${size}`, "-framerate", "4", "-i", "/in", "-vf", "null",
      "-fps_mode", "passthrough", "-pix_fmt", target, "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

for (const source of ["rgb48le", "rgb48be", "rgba64le", "rgba64be"]) {
  for (const target of ["gbrpf32le", "gbrapf32le"]) {
    for (const size of [8, 16]) for (const recording of recordings) {
      it(`retains ${recording.name} ${source} colors in two ${size}x${size} ${target} frames`, async () => {
        const result = await run(source, target, size, recording.values);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        const channels = target === "gbrapf32le" ? 4 : 3;
        const planeBytes = size * size * 4;
        assert.equal(result.output.length, planeBytes * channels * 2);
        for (let frame = 0; frame < 2; frame++) for (const [plane, hex] of recording.planes.entries()) {
          const samples = Buffer.from(hex, "hex");
          const rotated = Buffer.concat([samples.subarray(frame * 12), samples.subarray(0, frame * 12)]);
          const expected = Buffer.concat(Array.from({ length: size * size / recording.values.length }, () => rotated));
          const start = (frame * channels + plane) * planeBytes;
          assert.deepEqual(result.output.subarray(start, start + planeBytes), expected,
            `frame ${frame}, ${["G", "B", "R"][plane]} plane`);
        }
      });
    }
    it(`admits cumulative ${source} to ${target} output before replacing the destination`, async () => {
      const channels = target === "gbrapf32le" ? 4 : 3;
      const result = await run(source, target, 8, recordings[0]!.values, 8 * 8 * channels * 4 * 2 - 1);
      assert.notEqual(result.exitCode, 0);
      assert.match(result.stderr, /maxOutputBytes/);
      assert.equal(result.output.toString(), "KEEP");
    });
  }
}
