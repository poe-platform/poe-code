import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/noise-uniform.json" with { type: "json" };

async function run(size: string, filter: string) {
  const input = Buffer.from(reference.inputs[size as keyof typeof reference.inputs], "hex");
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuva444p",
      "-video_size", size, "-framerate", "4", "-i", "/in", "-vf", filter,
      "-pix_fmt", "yuva444p", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// FFmpeg 7.0.2, single thread: three frames per case, including alpha and aliases.
for (const { size, filters, hex } of reference.cases) {
  for (const filter of filters) {
    it(`matches native static uniform ${filter} at ${size}`, async () => {
      const result = await run(size, filter);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.output.toString("hex"), hex);
    });
  }
}

for (const size of Object.keys(reference.inputs)) {
  for (const filter of ["null", "noise", "noise=alls=0:allf=u"]) {
    it(`preserves every plane with ${filter} at ${size}`, async () => {
      const result = await run(size, filter);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.output.toString("hex"), reference.inputs[size as keyof typeof reference.inputs]);
    });
  }
}

for (const option of ["c0s=-1", "c3s=101", "all_seed=-2", "c0_seed=2147483648", "c0s=NaN", "c4s=12", "alls=12:allf=u+p", "alls=12:allf=4"]) {
  it(`rejects unsupported noise ${option} before replacing output`, async () => {
    const result = await run("8x8", `noise=${option}`);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("noise:"), result.stderr);
    assert.equal(result.output.toString(), "KEEP");
  });
}
