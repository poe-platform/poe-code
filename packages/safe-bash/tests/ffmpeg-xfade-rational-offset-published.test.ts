import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg n7.0.2 vf_xfade.c rescales offset microseconds into the input time base
// with nearest rounding. One B frame ends the output at the transition's first
// frame, whose wipeleft pixels still come entirely from A.
for (const [rate, timeBase, offset, duration, count] of [
  ["30000/1001", "1001/30000", "0.05", "0.1", 2],
  ["7/3", "3/7", "0.7", "1", 3],
  ["30", "1/30", "0.05", "0.1", 3],
  ["2", "1/2", "0.7", "1", 2]
] as const) {
  for (const format of ["rawvideo", "framehash"]) {
    test(`bundled ffmpeg xfade starts at the rational offset for ${rate} fps (${format})`, async () => {
      const fs = createMemoryFuseFileSystem();
      const frames = [20, 30, 40, 50].map(value => Buffer.alloc(8, value));
      const input = Buffer.concat(frames);
      const second = Buffer.alloc(8, 130);
      try {
        await writeFuseFile(fs, "/a", input);
        await writeFuseFile(fs, "/b", second);
        const options = ["-f", "rawvideo", "-pixel_format", "gray", "-video_size", "4x2", "-framerate", rate];
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-y", ...options, "-i", "/a", ...options, "-i", "/b",
            "-filter_complex", `[0:v][1:v]xfade=transition=wipeleft:duration=${duration}:offset=${offset}[out]`,
            "-map", "[out]", "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", format, "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(),
          stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const output = Buffer.from(await readFuseFile(fs, "/out"));
        const expected = frames.slice(0, count);
        if (format === "rawvideo") {
          assert.deepEqual(output, Buffer.concat(expected));
        } else {
          const lines = output.toString().trimEnd().split("\n");
          assert.ok(lines.includes(`#tb 0: ${timeBase}`), output.toString());
          assert.ok(lines.includes("#hash: SHA256"), output.toString());
          assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(field => field.trim())),
            expected.map((frame, index) => ["0", String(index), String(index), "1", "8", createHash("sha256").update(frame).digest("hex")]));
        }
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/a")), input);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/b")), second);
      } finally {
        await fs.destroy();
      }
    });
  }
}
