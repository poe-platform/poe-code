import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const [mode, expected] of [
  ["lines", [1, 2, 11, 12, 3, 4, 13, 14, 51, 54, 101, 104]],
  ["columns", [1, 11, 2, 12, 3, 13, 4, 14, 52, 52, 102, 102]]
] as const) {
  it(`bundled framepack ${mode} retains the final pair and native YUV420 samples`, async () => {
    const fs = createMemoryFuseFileSystem();
    const output: Uint8Array[] = [];
    let diagnostic = "";
    try {
      await writeFuseFile(fs, "/left", new Uint8Array([1, 2, 3, 4, 51, 101]));
      await writeFuseFile(fs, "/right", new Uint8Array([11, 12, 13, 14, 54, 104]));
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error",
          ...["/left", "/right"].flatMap(path => ["-f", "rawvideo", "-pixel_format", "yuv420p",
            "-video_size", "2x2", "-framerate", "4", "-i", path]),
          "-filter_complex", `[0:v][1:v]framepack=format=${mode}[v]`, "-map", "[v]",
          "-fps_mode", "passthrough", "-pix_fmt", "yuv420p", "-f", "rawvideo", "pipe:1"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { output.push(bytes.slice()); } },
        stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(diagnostic, "");
      assert.deepEqual([...Buffer.concat(output)], expected);
    } finally {
      await fs.destroy();
    }
  });
}
