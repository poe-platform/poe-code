import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const [graph, map, exitCode] of [
  ["[0:v]nullsink", "0:v", 218],
  ["[0:v]nullsink;[0:v]null[out]", "[out]", 0]
] as const) {
  test(`bundled FFmpeg validates complex graph outputs: ${graph}`, async (context) => {
    const fs = createMemoryFuseFileSystem();
    const input = Uint8Array.from({ length: 512 }, (_, i) => i % 256);
    const original = new TextEncoder().encode("keep");
    let stderr = "", stdoutBytes = 0, reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      await writeFuseFile(fs, "/out", original);
      const read = context.mock.method(fs, "read");
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray",
          "-video_size", "16x16", "-i", "/in", "-filter_complex", graph, "-map", map,
          "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdoutBytes += bytes.length; } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      // Recorded FFmpeg 7.0.2: mapping the input cannot give a sink-only graph an output.
      assert.equal(result.exitCode, exitCode, stderr);
      if (exitCode) {
        assert.ok(stderr.includes("A filtergraph has zero outputs, this is not supported"), stderr);
        assert.equal(read.mock.callCount(), 0, "reject the graph before reading input frames");
      } else assert.equal(stderr, "");
      assert.deepEqual(await readFuseFile(fs, "/out"), exitCode ? original : input);
      assert.deepEqual(await readFuseFile(fs, "/in"), input);
      assert.equal(stdoutBytes, 0);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
