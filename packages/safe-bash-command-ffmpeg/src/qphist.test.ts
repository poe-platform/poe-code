import assert from "node:assert/strict";
import { it } from "node:test";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 rawvideo input and output: two identical 8x8 YUV420P frames.
const input = Buffer.from(Array.from({ length: 192 }, (_, index) => index % 96));

for (const position of ["before input", "after input", "after output"]) {
  it(`accepts qphist ${position}, warns, and preserves recorded rawvideo bytes`, async () => {
    const files = new Map([["/in", input]]);
    let stderr = "";
    let stdout = "";
    const result = await executeWithFiles(createFfmpegCommand({ limits: {
      maxOutputBytes: 131072, maxMemoryBytes: 8388608, maxCpuMs: 2000
    } }), {
      args: ["-y", ...(position === "before input" ? ["-qphist"] : []),
        "-f", "rawvideo", "-video_size", "8x8", "-pixel_format", "yuv420p", "-framerate", "2", "-i", "/in",
        ...(position === "after input" ? ["-qphist"] : []), "-f", "rawvideo", "/out",
        ...(position === "after output" ? ["-qphist"] : [])],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, files);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, "");
    assert.ok(stderr.includes("Option -qphist is deprecated and has no effect\n"), stderr);
    assert.deepEqual(Buffer.from(files.get("/out")!), input);
  });
}

it("suppresses the qphist warning at error log level without consuming its following option", async () => {
  const files = new Map([["/in", input]]);
  let stderr = "";
  const result = await executeWithFiles(createFfmpegCommand(), {
    args: ["-v", "error", "-qphist", "-f", "rawvideo", "-video_size", "8x8",
      "-pixel_format", "yuv420p", "-framerate", "2", "-i", "/in", "-f", "rawvideo", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, files);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.deepEqual(Buffer.from(files.get("/out")!), input);
});
