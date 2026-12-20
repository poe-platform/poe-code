import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 5.1.4 WASM and n7.0.2 vf_pad/drawutils agree on these native black
// samples: round(16 * max / 255) for Y, round(128 * max / 255) for U and V.
for (const [format, depth, subsampling, black] of [
  ["yuv420p10le", 10, 2, [64, 514, 514]],
  ["yuv420p16le", 16, 2, [4112, 32896, 32896]],
  ["yuv444p10le", 10, 1, [64, 514, 514]],
  ["yuv444p16le", 16, 1, [4112, 32896, 32896]],
  ["yuv420p", 8, 2, [16, 128, 128]]
] as const) {
  const sampleBytes = depth === 8 ? 1 : 2;
  const planes = [48, 48 / subsampling ** 2, 48 / subsampling ** 2];
  const samples = Array.from({ length: 3 }, (_, frame) => planes.flatMap((count, plane) =>
    Array.from({ length: count }, (_, index) => (index * 173 + plane * 317 + frame * 197 + 19) % 2 ** depth)));
  const input = Buffer.alloc(samples.flat().length * sampleBytes);
  samples.flat().forEach((value, index) => input.writeUIntLE(value, index * sampleBytes, sampleBytes));

  for (const [pad, width, height, left, top, graph] of [
    ["iw:ih", 8, 6, 0, 0, false],
    ["12:10:2:2:black", 12, 10, 2, 2, false],
    // Odd requests must align to the high-depth 4:2:0 chroma grid too.
    ...(subsampling === 2 && depth > 8 ? [["13:11:3:3:black", 12, 10, 2, 2, false] as const] : []),
    ...(format === "yuv420p10le" ? [["12:10:2:2:black", 12, 10, 2, 2, true] as const] : [])
  ] as const) {
    it(`preserves ${format} samples and timing through pad=${pad}${graph ? " in a graph" : ""}`, async () => {
      const expectedSamples = samples.flatMap(frame => planes.flatMap((_, plane) => {
        const sub = plane === 0 ? 1 : subsampling;
        const planeWidth = width / sub;
        const inputOffset = plane === 0 ? 0 : plane === 1 ? 48 : 48 + planes[1]!;
        return Array.from({ length: planeWidth * height / sub }, (_, index) => {
          const x = index % planeWidth - left / sub;
          const y = Math.floor(index / planeWidth) - top / sub;
          return x >= 0 && x < 8 / sub && y >= 0 && y < 6 / sub
            ? frame[inputOffset + y * 8 / sub + x]!
            : black[plane]!;
        });
      }));
      const expected = Buffer.alloc(expectedSamples.length * sampleBytes);
      expectedSamples.forEach((value, index) => expected.writeUIntLE(value, index * sampleBytes, sampleBytes));
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const filter = `setsar=3/2,pad=${pad},showinfo`;
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "info", "-f", "rawvideo", "-pixel_format", format, "-video_size", "8x6",
          "-framerate", "2", "-i", "/in",
          ...(graph ? ["-filter_complex", `[0:v]${filter}[out]`, "-map", "[out]"] : ["-vf", filter]),
          "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(volume.readFileSync("/out"), expected);
      const frames = stderr.split("\n").filter(line => line.startsWith("[showinfo] n:"));
      assert.equal(frames.length, 3, stderr);
      frames.forEach((line, frame) => {
        assert.ok(line.includes(` n:${frame} pts:${frame} pts_time:${frame / 2} `), line);
        assert.ok(line.includes(` sar:3/2 s:${width}x${height} `), line);
      });
    });
  }
}
