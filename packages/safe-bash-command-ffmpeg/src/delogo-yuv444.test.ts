import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Two-frame FFmpeg 7.0.2 recordings, independently repeated for each case.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("fixtures/delogo-yuv444.json.gz", import.meta.url))).toString()) as
  { size: string; inputHex: string; cases: { filter: string; expectedHex: string }[] }[];

async function run(fixture: typeof fixtures[number], filter: string, options?: FfmpegCommandsOptions) {
  const input = Buffer.from(fixture.inputHex, "hex");
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
      "-video_size", fixture.size, "-framerate", "4", "-i", "/in", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

for (const fixture of fixtures) {
  it(`preserves the ${fixture.size} YUV444P null control`, async () => {
    const result = await run(fixture, "null");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, Buffer.from(fixture.inputHex, "hex"));
  });
  for (const { filter, expectedHex } of fixture.cases) {
    it(`matches all planes and exterior samples for ${fixture.size} ${filter}`, async () => {
      const result = await run(fixture, filter);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(result.output, Buffer.from(expectedHex, "hex"));
    });
  }
}

it("preserves existing output when delogo exceeds the output limit", async () => {
  const result = await run(fixtures[0]!, fixtures[0]!.cases[0]!.filter, { limits: { maxOutputBytes: 100 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /maxOutputBytes/);
  assert.equal(result.output.toString(), "KEEP");
});
