import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// PyAV 19.1.0 / libswscale 10.5.100 recordings, independently checked against
// native gray16 levels. FFmpeg 7.0.2 introduces a green cast on this route.
const recordings = [
  {
    name: "low",
    values: [0, 17, 34, 51, 68, 85, 102, 119, 136, 153, 170, 187, 204, 221, 238, 255],
    plane: "00000000880088398800083acc004c3a8800883aaa00aa3acc00cc3aee00ee3a8800083b9900193baa002a3bbb003b3bcc004c3bdd005d3bee006e3bff007f3b"
  },
  {
    name: "high",
    values: [65535, 65518, 65501, 65484, 65467, 65450, 65433, 65416, 65399, 65382, 65365, 65348, 65331, 65314, 65297, 65280],
    plane: "0000803f00ef7f3f00de7f3f00cd7f3f00bc7f3f00ab7f3f009a7f3f00897f3fff777f3fff667f3fff557f3fff447f3fff337f3fff227f3fff117f3fff007f3f"
  },
  {
    name: "ramp",
    values: [0, 1, 128, 255, 256, 257, 512, 4095, 16383, 32767, 32768, 49152, 65278, 65279, 65534, 65535],
    plane: "00000000800080378000003bff007f3b8000803b8080803b8000003c00f17f3d00fd7f3e00ffff3e8000003fc000403ffffe7e3fffff7e3f00ff7f3f0000803f"
  }
];

async function run(target: string, size: number, values: number[], maxOutputBytes?: number) {
  const input = Buffer.alloc(size * size * 2 * 2);
  for (let frame = 0; frame < 2; frame++) for (let pixel = 0; pixel < size * size; pixel++) {
    input.writeUInt16LE(values[(pixel + frame * 3) % values.length]!, (frame * size * size + pixel) * 2);
  }
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({
    limits: { maxOutputBytes: maxOutputBytes ?? size * size * (target === "gbrapf32le" ? 4 : 3) * 4 * 2 }
  }), {
    command: "ffmpeg",
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray16le",
      "-video_size", `${size}x${size}`, "-framerate", "4", "-i", "/in", "-vf", "null",
      "-fps_mode", "passthrough", "-pix_fmt", target, "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

for (const target of ["gbrpf32le", "gbrapf32le"]) {
  const channels = target === "gbrapf32le" ? 4 : 3;
  for (const size of [8, 16]) for (const recording of recordings) {
    it(`retains ${recording.name} gray16le levels in two ${size}x${size} ${target} frames`, async () => {
      const result = await run(target, size, recording.values);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const planeBytes = size * size * 4;
      assert.equal(result.output.length, planeBytes * channels * 2);
      for (let frame = 0; frame < 2; frame++) {
        const samples = Buffer.from(recording.plane, "hex");
        const rotated = Buffer.concat([samples.subarray(frame * 12), samples.subarray(0, frame * 12)]);
        const expected = Buffer.concat(Array.from({ length: size * size / recording.values.length }, () => rotated));
        for (let plane = 0; plane < 3; plane++) {
          const start = (frame * channels + plane) * planeBytes;
          assert.deepEqual(result.output.subarray(start, start + planeBytes), expected,
            `frame ${frame}, ${["G", "B", "R"][plane]} plane`);
        }
      }
    });
  }
  it(`admits cumulative gray16le to ${target} output before replacing the destination`, async () => {
    const result = await run(target, 8, recordings[0]!.values, 8 * 8 * channels * 4 * 2 - 1);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /maxOutputBytes/);
    assert.equal(result.output.toString(), "KEEP");
  });
}
