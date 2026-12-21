import assert from "node:assert/strict";
import { it } from "node:test";
import { inflateSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import recordings from "./fixtures/bm3d-planes.json" with { type: "json" };

async function run(input: Uint8Array, width: number, height: number, filter: string) {
  const volume = Volume.fromJSON({ "/in": Buffer.from(input), "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", `${width}x${height}`,
      "-framerate", "4", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", "yuv444p",
      "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  } as never, volume);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// FFmpeg 7.0.2 recordings: four frames per input, compressed once per pattern/size; outputs are XOR deltas.
for (const { width, height, pattern, input, cases } of recordings) {
  for (const { filter, delta, changes } of cases) {
    it(`matches ${filter} on four ${width}x${height} ${pattern} frames`, async () => {
      const source = inflateSync(Buffer.from(input, "base64"));
      const expected = inflateSync(Buffer.from(delta, "base64")).map((value, i) => value ^ source[i]!);
      const result = await run(source, width, height, filter);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.output.length, width * height * 3 * 4);
      const changed = [0, 0, 0];
      const size = width * height;
      for (let frame = 0; frame < 4; frame++) for (let plane = 0; plane < 3; plane++) {
        const offset = (frame * 3 + plane) * size;
        const actualPlane = result.output.subarray(offset, offset + size);
        const expectedPlane = expected.subarray(offset, offset + size);
        assert.ok(actualPlane.equals(expectedPlane), `frame ${frame}, plane ${plane}: ${actualPlane.filter((v, i) => v !== expectedPlane[i]).length} differences`);
        for (let i = 0; i < size; i++) if (actualPlane[i] !== source[offset + i]) changed[plane]!++;
      }
      assert.deepEqual(changed, changes);
    });
  }
}

it("preserves the YUV444P null control", async () => {
  const { width, height, input } = recordings[0]!;
  const source = inflateSync(Buffer.from(input, "base64"));
  const result = await run(source, width, height, "null");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, source);
});

it("accepts positional options and selects all three planes", async () => {
  const { width, height, input, cases } = recordings[0]!;
  const source = inflateSync(Buffer.from(input, "base64"));
  const expected = inflateSync(Buffer.from(cases[2]!.delta, "base64")).map((value, i) => value ^ source[i]!);
  const luma = inflateSync(Buffer.from(cases[0]!.delta, "base64")).map((value, i) => value ^ source[i]!);
  const size = width * height;
  for (let frame = 0; frame < 4; frame++) {
    const offset = frame * size * 3;
    expected.set(luma.subarray(offset, offset + size), offset);
  }
  const result = await run(source, width, height, "bm3d=12:8:4:1:4:2:1000:2.7:basic:0:7");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, expected);
});

for (const argument of ["sigma=-1", "block=7", "block=9", "bstep=0", "group=3", "group=257", "range=0", "mstep=65",
  "thmse=-1", "hdthr=-1", "estim=final", "ref=1", "planes=16", "planes=1.5", "planes=", "unknown=1"]) {
  it(`rejects ${argument} without replacing output`, async () => {
    const result = await run(new Uint8Array(48 * 48 * 3), 48, 48, `bm3d=${argument}`);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("bm3d"), result.stderr);
    assert.equal(result.output.toString(), "KEEP");
  });
}
