import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: two 4x4 frames with depth-reduction edge values.
const cases = JSON.parse(readFileSync(new URL("./alphamerge-depth.json", import.meta.url), "utf8")) as
  { format: string; inputHex: string; matteHex: string; grayHex: string; expectedHex: string }[];

async function execute(fixture: typeof cases[number], format = fixture.format, matte = fixture.matteHex,
  options: Parameters<typeof createFfmpegCommand>[0] = {}) {
  const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputHex, "hex"),
    "/matte": Buffer.from(matte, "hex"), "/out": "keep" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg",
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "4x4",
      "-framerate", "10", "-i", "/in", "-f", "rawvideo", "-pixel_format", format, "-video_size", "4x4",
      "-framerate", "10", "-i", "/matte", "-filter_complex", "[0:v][1:v]alphamerge[v]", "-map", "[v]",
      "-pix_fmt", "rgba", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), Buffer.from(fixture.inputHex, "hex"));
  assert.deepEqual(volume.readFileSync("/matte"), Buffer.from(matte, "hex"));
  return { ...result, stderr, output: volume.readFileSync("/out") };
}

for (const fixture of cases) {
  it(`alphamerge negotiates ${fixture.format} identically to the recorded gray8 matte`, async () => {
    const control = await execute(fixture, "gray", fixture.grayHex);
    assert.equal(control.exitCode, 0, control.stderr);
    assert.deepEqual(control.output, Buffer.from(fixture.expectedHex, "hex"));
    const result = await execute(fixture);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.output, control.output);
  });

  it(`independently converts ${fixture.format} to the recorded gray8 plane`, async () => {
    const volume = Volume.fromJSON({ "/matte": Buffer.from(fixture.matteHex, "hex") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", fixture.format, "-video_size", "4x4",
        "-framerate", "10", "-i", "/matte", "-vf", "format=gray", "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/out"), Buffer.from(fixture.grayHex, "hex"));
  });
}

it("limits high-depth alphamerge output without replacing the destination", async () => {
  const fixture = cases[1]!;
  const result = await execute(fixture, fixture.format, fixture.matteHex, { limits: { maxOutputBytes: 127 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /maxOutputBytes/);
  assert.equal(result.output.toString(), "keep");
});

it("accounts for high-depth matte conversion memory before replacing the destination", async () => {
  const fixture = cases[1]!;
  const control = await execute(fixture, "gray", fixture.grayHex, { limits: { maxMemoryBytes: 600 } });
  assert.equal(control.exitCode, 0, control.stderr);
  const result = await execute(fixture, fixture.format, fixture.matteHex, { limits: { maxMemoryBytes: 600 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /maxMemoryBytes/);
  assert.equal(result.output.toString(), "keep");
});
