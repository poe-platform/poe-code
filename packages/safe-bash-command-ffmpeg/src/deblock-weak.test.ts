import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/deblock-weak.json" with { type: "json" };

async function run(size: string, filter: string) {
  const input = Buffer.from(reference.inputs[size as keyof typeof reference.inputs].map(row => row.repeat(16)).join(""), "hex");
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv444p",
      "-video_size", size, "-framerate", "4", "-i", "/in", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// Recorded FFmpeg 7.0.2 output. Each recorded plane repeats its row 16 times.
for (const { size, filter, rows, changed } of reference.cases) {
  it(`matches ${filter} at ${size}`, async () => {
    const result = await run(size, filter);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.toString("hex"), rows.map(row => row.repeat(16)).join(""));
    const input = Buffer.from(reference.inputs[size as keyof typeof reference.inputs].map(row => row.repeat(16)).join(""), "hex");
    assert.equal(result.output.filter((value, index) => value !== input[index]).length, changed);
  });
}

for (const size of Object.keys(reference.inputs)) {
  for (const filter of ["null", "deblock=filter=weak:planes=0"]) {
    it(`preserves all planes with ${filter} at ${size}`, async () => {
      const result = await run(size, filter);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.output.toString("hex"), reference.inputs[size as keyof typeof reference.inputs].map(row => row.repeat(16)).join(""));
    });
  }
}

for (const option of ["block=3", "block=513", "alpha=-1", "beta=2", "gamma=NaN", "delta=2", "planes=16", "filter=bad", "unknown=1"]) {
  it(`rejects deblock ${option} before replacing output`, async () => {
    const result = await run("32x16", `deblock=filter=weak:${option}`);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("deblock:"), result.stderr);
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("accepts positional options and the numeric weak filter", async () => {
  const result = await run("32x16", "deblock=0:8:0.098:0.05:0.05:0:1");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output.toString("hex"), reference.cases[0]!.rows.map(row => row.repeat(16)).join(""));
});
