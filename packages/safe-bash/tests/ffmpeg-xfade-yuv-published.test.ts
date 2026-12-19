import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const duration of ["0.25", "0.5"]) {
  for (const format of ["rawvideo", "framehash"]) {
    test(`bundled ffmpeg fade preserves native YUV samples for ${duration}s (${format})`, async () => {
      const frames = [20, 160].map(base => Array.from({ length: 4 }, (_, frame) =>
        Buffer.concat([0, 1, 2].map(plane => Buffer.alloc(48, base + 15 * frame + 7 * plane)))));
      const first = Buffer.concat(frames[0]!);
      const second = Buffer.concat(frames[1]!);
      // FFmpeg's plane-wise fade is A at progress 1 and B at progress 0.
      // The longer fade has one half blend: truncate (50+175)/2 in Y,
      // (57+182)/2 in U, and (64+189)/2 in V, without an RGB round trip.
      const expected = [frames[0]![0]!, frames[0]![1]!, duration === "0.25" ? frames[1]![1]!
        : Buffer.concat([112, 119, 126].map(value => Buffer.alloc(48, value))),
      frames[1]![2]!, frames[1]![3]!];
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/left", first);
        await writeFuseFile(fs, "/right", second);
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", fs,
          args: ["-v", "error", "-y", ...["/left", "/right"].flatMap(path => [
            "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", "8x6", "-framerate", "4", "-i", path
          ]), "-filter_complex", `[0:v][1:v]xfade=transition=fade:duration=${duration}:offset=0.25[v]`,
          "-map", "[v]", "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", format, "/out"],
          cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const output = Buffer.from(await readFuseFile(fs, "/out"));
        if (format === "rawvideo") {
          assert.deepEqual(output, Buffer.concat(expected));
        } else {
          const lines = output.toString().trimEnd().split("\n");
          assert.ok(lines.includes("#tb 0: 1/4"));
          assert.ok(lines.includes("#dimensions 0: 8x6"));
          assert.ok(lines.includes("#hash: SHA256"));
          assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(value => value.trim())),
            expected.map((frame, index) => ["0", String(index), String(index), "1", "144",
              createHash("sha256").update(frame).digest("hex")]));
        }
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/left")), first);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/right")), second);
      } finally { await fs.destroy(); }
    });
  }
}
