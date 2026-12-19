import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { executeWithVolume } from "./test-filesystem.test.js";
import { createFfmpegCommand } from "./index.js";

async function run(input: Buffer, format: string, size: string, filter: string) {
  const volume = Volume.fromJSON({ "/in": input });
  const output: Uint8Array[] = [];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format, "-video_size", size,
      "-framerate", "4", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough",
      "-pix_fmt", format, "-f", "rawvideo", "pipe:1"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(data: Uint8Array) { output.push(data); } },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  } as never, volume);
  return { ...result, stderr, output: Buffer.concat(output) };
}

it("matches recorded FFmpeg 5.1.4 hue brightness bytes over three frames", async () => {
  const result = await run(Buffer.from("003c86de44b83aca47838eca1d59a3fb61d557e764a0abe73a76c0187ef2740481bdc804", "hex"),
    "yuv420p", "4x2", "hue=s=0:b='n/10'");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output.toString("hex"), "003c86de44b83aca808080801f5ba5fd63d759e9808080803f7bc51d83f7790980808080");
});

for (const [format, chromaSize] of [["yuv420p", 12], ["yuv422p", 18], ["yuv444p", 30]] as const) {
  // 5x3 includes odd-size chroma planes. Values exercise both clipping boundaries.
  const luma = Buffer.from([0, 1, 5, 16, 32, 64, 100, 128, 180, 200, 220, 235, 250, 254, 255]);
  const chroma = Buffer.from(Array.from({ length: chromaSize }, (_, i) => i * 7));
  for (const [brightness, expected] of [
    ["0.2", [5, 6, 10, 21, 37, 69, 105, 133, 185, 205, 225, 240, 255, 255, 255]],
    ["-0.2", [0, 0, 0, 10, 26, 58, 94, 122, 174, 194, 214, 229, 244, 248, 249]],
    ["20", Array<number>(15).fill(255)],
    ["-20", Array<number>(15).fill(0)]
  ] as const) {
    it(`applies hue b=${brightness} without changing ${format} chroma`, async () => {
      const result = await run(Buffer.concat([luma, chroma]), format, "5x3", `hue=b=${brightness}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(result.output, Buffer.concat([Buffer.from(expected), chroma]));
    });
  }
  for (const expression of ["n/10", "t*0.4"]) {
    it(`evaluates ${expression} per incoming ${format} frame with desaturation`, async () => {
      const input = Buffer.concat(Array.from({ length: 3 }, () => Buffer.concat([luma, chroma])));
      const result = await run(input, format, "5x3", `hue=s=0:b='${expression}'`);
      assert.equal(result.exitCode, 0, result.stderr);
      const neutral = Buffer.alloc(chromaSize, 128);
      assert.deepEqual(result.output, Buffer.concat([
        luma, neutral,
        Buffer.from([2, 3, 7, 18, 34, 66, 102, 130, 182, 202, 222, 237, 252, 255, 255]), neutral,
        Buffer.from([5, 6, 10, 21, 37, 69, 105, 133, 185, 205, 225, 240, 255, 255, 255]), neutral
      ]));
    });
  }
}

it("uses timestamps changed by an upstream filter", async () => {
  const result = await run(Buffer.from("101a242e3842", "hex"), "yuv420p", "2x2", "setpts=PTS+2/TB,hue=b=t");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output.toString("hex"), "434d57613842");
});

it("keeps adjusted luma available to downstream planar filters", async () => {
  const result = await run(Buffer.from("101a242e3842", "hex"), "yuv420p", "2x2", "hue=s=0:b=2,negate=components=y");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output.toString("hex"), "bcb2a89e8080");
});

for (const filter of ["hue=b=unknown", "hue=b=1:unknown=0", "hue=b=1:2", "hue=bb"]) {
  it(`rejects invalid brightness options: ${filter}`, async () => {
    const result = await run(Buffer.from("101a242e3842", "hex"), "yuv420p", "2x2", filter);
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.output.length, 0);
  });
}
