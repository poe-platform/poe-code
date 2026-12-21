import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/pixelize-planes.json" with { type: "json" };

async function run(size: string, filter: string) {
  const input = Buffer.from(reference.inputs[size as keyof typeof reference.inputs], "hex");
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv444p",
      "-video_size", size, "-framerate", "4", "-i", "/in", "-vf", filter,
      "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// Recorded FFmpeg 7.0.2 bytes: three frames, clipped edge blocks, and both option spellings.
for (const { size, filters, hex } of reference.cases) {
  for (const filter of filters) {
    it(`matches native masked YUV444P ${filter} at ${size}`, async () => {
      const result = await run(size, filter);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.output.toString("hex"), hex);
    });
  }
}

for (const size of Object.keys(reference.inputs)) {
  for (const filter of ["null", "pixelize=w=3:h=4:p=0"]) {
    it(`preserves every plane with ${filter} at ${size}`, async () => {
      const result = await run(size, filter);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.output.toString("hex"), reference.inputs[size as keyof typeof reference.inputs]);
    });
  }
}

for (const option of ["w=0", "h=-1", "w=NaN", "m=bad", "p=16", "unknown=1"]) {
  it(`rejects pixelize ${option} before replacing output`, async () => {
    const result = await run("8x6", `pixelize=${option}`);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("pixelize:"), result.stderr);
    assert.equal(result.output.toString(), "KEEP");
  });
}
