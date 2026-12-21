import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/fftdnoiz.json" with { type: "json" };

async function run(fixture: typeof cases[number], filter: string, maxMemoryBytes?: number) {
  const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.input, "base64"), "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxMemoryBytes } }), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", fixture.format,
      "-video_size", `${fixture.width}x${fixture.height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", fixture.format, "-bitexact", "-f", "rawvideo", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// FFmpeg 7.0.2 recordings, four frames each. Include unchanged chroma and count
// modified samples separately per plane, not just the beginning of the output.
for (const fixture of cases) {
  for (const profile of fixture.profiles) {
    it(`matches ${fixture.format} ${fixture.width}x${fixture.height} ${profile.filter}`, async () => {
      const result = await run(fixture, profile.filter);
      assert.equal(result.exitCode, 0, result.stderr);
      const source = Buffer.from(fixture.input, "base64"), expected = Buffer.from(profile.output, "base64");
      assert.equal(result.output.length, source.length);
      const size = fixture.width * fixture.height, gray = fixture.format === "gray";
      const frameSize = gray ? size : size * 1.5;
      const changes = gray ? [0] : [0, 0, 0];
      for (let frame = 0; frame < 4; frame++) {
        const start = frame * frameSize;
        const actual = result.output.subarray(start, start + frameSize);
        assert.deepEqual(actual, expected.subarray(start, start + frameSize));
        for (let i = 0; i < frameSize; i++) {
          const plane = i < size ? 0 : i < size * 1.25 ? 1 : 2;
          changes[plane]! += Number(actual[i] !== source[start + i]);
        }
      }
      assert.deepEqual(changes, profile.changes);
    });
  }
  it(`preserves ${fixture.format} ${fixture.width}x${fixture.height} null control`, async () => {
    const result = await run(fixture, "null");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, Buffer.from(fixture.input, "base64"));
  });
}

it("accepts named and numeric windows, methods and positional options", async () => {
  for (const [fixture, profile, filter] of [
    [cases[0]!, cases[0]!.profiles[0]!, "fftdnoiz=12:1:16:0.5:0:0:0:1:1"],
    [cases[0]!, cases[0]!.profiles[1]!, "fftdnoiz=12:0.5:16:0.5:1:0:0:1:2"],
    [cases[3]!, cases[3]!.profiles[0]!, "fftdnoiz=block=16:overlap=0.5:sigma=3:planes=1:window=8"],
    [cases[3]!, cases[3]!.profiles[1]!, "fftdnoiz=block=16:overlap=0.5:sigma=3:planes=1:window=14"]
  ] as const) {
    const result = await run(fixture, filter);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, Buffer.from(profile.output, "base64"));
  }
});

for (const option of ["sigma=-1", "sigma=101", "amount=0", "block=7", "block=257", "overlap=0.1",
  "overlap=0.9", "method=2", "window=22", "prev=2", "next=2", "planes=16", "sigma=", "unknown=1"]) {
  it(`rejects ${option} without replacing the destination`, async () => {
    const result = await run(cases[0]!, `fftdnoiz=${option}`);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("fftdnoiz"), result.stderr);
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("preserves the destination when FFT scratch exceeds the memory budget", async () => {
  const result = await run(cases[0]!, "fftdnoiz=block=256", 200000);
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /maxMemoryBytes/);
  assert.equal(result.output.toString(), "KEEP");
});
