import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/vaguedenoiser.json" with { type: "json" };

async function run(input: Buffer, width: number, height: number, filter: string) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", `${width}x${height}`,
      "-framerate", "4", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", "gray",
      "-bitexact", "-f", "rawvideo", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// Recorded FFmpeg 7.0.2 outputs: four grayscale frames for each setting and size.
for (const { width, height, input, variants } of cases) {
  for (const { filter, output, changes } of variants) {
    it(`matches ${filter} at ${width}x${height}`, async () => {
      const source = Buffer.from(input, "base64");
      const expected = Buffer.from(output, "base64");
      const result = await run(source, width, height, filter);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.output.length, width * height * 4);
      for (let frame = 0; frame < 4; frame++) {
        const start = frame * width * height, end = start + width * height;
        assert.deepEqual(result.output.subarray(start, end), expected.subarray(start, end));
      }
      assert.deepEqual([result.output.reduce((count, value, i) => count + Number(value !== source[i]), 0)], changes);
    });
  }
  it(`preserves the ${width}x${height} null control`, async () => {
    const source = Buffer.from(input, "base64");
    const result = await run(source, width, height, "null");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, source);
  });
}

it("accepts named, numeric and positional method/type options", async () => {
  const { width, height, input, variants } = cases[0]!;
  for (const [i, filter] of ["8:0:2:100:1:0", "8:1:2:50:1:0", "8:2:3:75:1:1"].entries()) {
    const result = await run(Buffer.from(input, "base64"), width, height, `vaguedenoiser=${filter}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, Buffer.from(variants[i]!.output, "base64"));
  }
});

for (const argument of ["threshold=-1", "threshold=", "method=3", "method=nope", "nsteps=0", "nsteps=33", "percent=101", "planes=16", "type=2", "unknown=1"]) {
  it(`rejects ${argument} before replacing output`, async () => {
    const result = await run(Buffer.alloc(48 * 48), 48, 48, `vaguedenoiser=${argument}`);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("vaguedenoiser"), result.stderr);
    assert.equal(result.output.toString(), "KEEP");
  });
}
