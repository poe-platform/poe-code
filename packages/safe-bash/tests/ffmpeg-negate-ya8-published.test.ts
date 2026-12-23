import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled FFmpeg rejects YA8 luma selections without publishing a frame", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from("113a638cb5de07305982abd4fd264f78a1caf31c456e97c0", "hex"));
  const command = createFfmpegCommand();
  for (const filter of ["format=ya8,negate=y", "format=ya8,negate=y+a",
    "format=ya8,negate=y:negate_alpha=1", "format=gray,negate=y"]) {
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await command.execute({
      command: "ffmpeg",
      args: ["-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "2x2", "-r", "1",
        "-i", "/in", "-vf", filter, "-pix_fmt", "rgba", "-f", "rawvideo", "pipe:1"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
    });
    const errors = Buffer.concat(stderr).toString();
    if (filter === "format=gray,negate=y") {
      assert.equal(result.exitCode, 0, errors);
      // Recorded FFmpeg 7.0.2 grayscale inversion, expanded to RGBA.
      assert.deepEqual(Buffer.concat(stdout), Buffer.from([205, 82, 215, 92, 148, 102, 158, 112]
        .flatMap(value => [value, value, value, 255])));
    } else {
      assert.equal(result.exitCode, 234, errors);
      assert.match(errors, /Requested components not available/);
      assert.equal(Buffer.concat(stdout).length, 0, filter);
    }
  }
});
