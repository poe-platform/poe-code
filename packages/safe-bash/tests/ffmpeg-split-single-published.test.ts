import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const frames = Array.from({ length: 4 }, (_, t) => Buffer.concat([
  Buffer.from(Array.from({ length: 32 * 32 }, (_, i) => 20 + ((i % 32) * 3 + Math.floor(i / 32) * 5 + t * 19) % 200)),
  Buffer.alloc(16 * 16, 90 + t * 7),
  Buffer.alloc(16 * 16, 150 - t * 5)
]));
const input = Buffer.concat(frames);

test("bundled ffmpeg single-output split preserves frame bytes and timestamps", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    for (const format of ["rawvideo", "framemd5"]) {
      let control: Uint8Array | undefined;
      for (const filters of [
        [],
        ["-vf", "split=outputs=1"],
        ["-filter_complex", "[0:v]split=outputs=1[v]", "-map", "[v]"]
      ]) {
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg",
          args: ["-y", "-v", "info", "-f", "rawvideo", "-pix_fmt", "yuv420p",
            "-s", "32x32", "-r", "4", "-i", "/in", ...filters,
            "-pix_fmt", "yuv420p", "-f", format, "/out"],
          fs, cwd: "/", env: {}, stdin: toByteSource(""),
          stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          signal: new AbortController().signal
        });
        assert.equal(result.exitCode, 0, stderr);
        const output = await readFuseFile(fs, "/out");
        if (format === "rawvideo") {
          assert.deepEqual(Buffer.from(output), input);
        } else {
          const text = new TextDecoder().decode(output);
          assert.ok(text.includes("#tb 0: 1/4\n"), text);
          assert.deepEqual(text.split("\n").filter(line => line && !line.startsWith("#"))
            .map(line => line.split(",").map(field => field.trim())),
          frames.map((frame, index) => ["0", String(index), String(index), "1", String(frame.length),
            createHash("md5").update(frame).digest("hex")]));
        }
        control ??= output;
        assert.deepEqual(output, control, filters.join(" "));
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  } finally { await fs.destroy(); }
});
