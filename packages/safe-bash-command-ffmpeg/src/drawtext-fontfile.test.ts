import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function render(filter: string) {
  const volume = Volume.fromJSON({
    "/in": Buffer.alloc(64 * 48 * 3),
    "/DejaVuSans.ttf": readFileSync(new URL("../../safe-bash-command-imagemagick/src/fixtures/DejaVuSans.ttf", import.meta.url))
  });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "64x48",
      "-framerate", "1", "-i", "/in", "-vf", filter, "-frames:v", "1",
      "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, volume };
}

for (const fontfile of ["/DejaVuSans.ttf", "/missing.ttf", ""]) {
  it(`rejects unsupported drawtext fontfile=${fontfile}`, async () => {
    const { result, stderr, volume } = await render(
      `drawtext=fontfile=${fontfile}:text=Hello:fontsize=12:fontcolor=white:x=8:y=8`);
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes("drawtext: fontfile is not supported"), stderr);
    assert.ok(!volume.existsSync("/out"));
  });
}

it("preserves a black frame through the null filter", async () => {
  const { result, stderr, volume } = await render("null");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(volume.readFileSync("/out"), volume.readFileSync("/in"));
});

it("renders drawtext with the built-in font when fontfile is omitted", async () => {
  const { result, stderr, volume } = await render("drawtext=text=Hello:fontsize=12:fontcolor=white:x=8:y=8");
  assert.equal(result.exitCode, 0, stderr);
  const output = volume.readFileSync("/out") as Buffer;
  assert.equal(output.length, 64 * 48 * 3);
  assert.ok(output.some(value => value > 0));
});
