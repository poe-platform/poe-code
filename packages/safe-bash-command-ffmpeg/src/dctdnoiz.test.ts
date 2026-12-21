import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/dctdnoiz-rgb.json" with { type: "json" };

async function run(fixture: typeof cases[number], filter: string, maxMemoryBytes?: number) {
  const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.input, "base64"), "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxMemoryBytes } }), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgb24",
      "-video_size", `${fixture.width}x${fixture.height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-bitexact", "-f", "rawvideo", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// FFmpeg 7.0.2 recordings. Both sigma spellings produced the same reference bytes.
for (const fixture of cases) {
  for (const profile of fixture.profiles) {
    for (const filter of [profile.filter, profile.filter.replace("sigma=", "s=")]) {
      it(`matches every RGB byte at ${fixture.width}x${fixture.height} with ${filter}`, async () => {
        const result = await run(fixture, filter);
        assert.equal(result.exitCode, 0, result.stderr);
        const input = Buffer.from(fixture.input, "base64");
        const expected = Buffer.from(profile.output, "base64");
        assert.equal(result.output.length, fixture.width * fixture.height * 3);
        assert.deepEqual(result.output, expected);
        assert.equal(result.output.reduce((count, value, index) => count + Number(value !== input[index]), 0), profile.changed);
      });
    }
  }
  it(`preserves the ${fixture.width}x${fixture.height} null control`, async () => {
    const result = await run(fixture, "null");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, Buffer.from(fixture.input, "base64"));
  });
}

for (const option of ["sigma=-1", "sigma=1000", "sigma=", "overlap=-2", "overlap=8:n=3", "n=2", "n=5", "unknown=1"]) {
  it(`rejects ${option} without replacing output`, async () => {
    const result = await run(cases[0]!, `dctdnoiz=${option}`);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /dctdnoiz/);
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("preserves the destination when DCT scratch exceeds the memory budget", async () => {
  const result = await run(cases[0]!, "dctdnoiz=n=4:sigma=20", 30000);
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /maxMemoryBytes/);
  assert.equal(result.output.toString(), "KEEP");
});
