import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegLimits } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/noise-gaussian.json" with { type: "json" };

async function run(filter: string, limits?: Partial<FfmpegLimits>) {
  const input = Buffer.from(reference.inputHex, "hex");
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva444p",
      "-video_size", "16x16", "-framerate", "4", "-i", "/in", "-vf", filter,
      "-pix_fmt", "yuva444p", "-f", "rawvideo", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, volume };
}

for (const { filter, sha256 } of reference.cases) {
  it(`matches recorded Gaussian ${filter} including unchanged planes`, async () => {
    const result = await run(filter);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = result.volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, 3072);
    assert.equal(createHash("sha256").update(output).digest("hex"), sha256);
  });
}

it("uses the static Gaussian first frame and refreshes temporal row offsets", async () => {
  const fixed = await run("noise=alls=24");
  const temporal = await run("noise=alls=24:allf=t");
  assert.equal(fixed.exitCode, 0, fixed.stderr);
  assert.equal(temporal.exitCode, 0, temporal.stderr);
  const a = fixed.volume.readFileSync("/out") as Buffer;
  const b = temporal.volume.readFileSync("/out") as Buffer;
  assert.deepEqual(a.subarray(0, 1024), a.subarray(1024, 2048));
  assert.deepEqual(a.subarray(0, 1024), a.subarray(2048));
  assert.deepEqual(b.subarray(0, 1024), a.subarray(0, 1024));
  assert.equal(b.subarray(0, 1024).filter((value, i) => value !== b[i + 1024]).length, 1001);
});

for (const limit of ["maxInputBytes", "maxOutputBytes"] as const) {
  it(`accounts for Gaussian command ${limit}`, async () => {
    const result = await run("noise=alls=24:allf=t", { [limit]: 3071 });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(limit === "maxInputBytes" ? "EFBIG" : limit), result.stderr);
    assert.equal(result.volume.existsSync("/out"), false);
  });
}
