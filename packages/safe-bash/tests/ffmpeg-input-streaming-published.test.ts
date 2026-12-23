import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const mode of ["pipe", "file", "input failure"]) {
  test(`bundled FFmpeg converts PCM incrementally: ${mode}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    // Mono PCM16 at 8 kHz: volume=0.5 maps each sample from 2000 to 1000.
    const chunk = Buffer.alloc(8192);
    for (let i = 0; i < chunk.length; i += 2) chunk.writeInt16LE(2000, i);
    if (mode === "file") await writeFuseFile(fs, "/input.pcm", Buffer.concat(Array(20).fill(chunk)));
    let eof = false, closed = false, reserved = 0;
    let outputBytes = 0, earlyOutputBytes = 0, stderr = "";
    const execution = Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-nostats", "-xerror", "-f", "s16le", "-ar", "8000", "-ac", "1",
        "-i", mode === "file" ? "/input.pcm" : "pipe:0", "-af", "volume=0.5", "-f", "s16le", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(5000),
      stdin: (async function* () {
        try {
          assert.notEqual(mode, "file", "file conversion must not consume stdin");
          for (let i = 0; i < 20; i++) yield chunk;
          if (mode === "input failure") throw new Error("PCM input failed");
          eof = true;
        } finally { closed = true; }
      })(),
      stdout: { async write(bytes) {
        assert.ok(reserved > 0, "runtime memory remains admitted during output");
        for (const byte of bytes) {
          assert.equal(byte, outputBytes % 2 === 0 ? 0xe8 : 0x03);
          outputBytes++;
        }
        if (!eof) earlyOutputBytes += bytes.length;
      } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    }));
    if (mode === "input failure") {
      assert.notEqual((await execution).exitCode, 0, stderr);
      assert.equal(eof, false);
    } else {
      assert.equal((await execution).exitCode, 0, stderr);
      assert.equal(outputBytes, 20 * chunk.length);
      assert.equal(eof, mode === "pipe");
    }
    if (mode !== "file") assert.ok(earlyOutputBytes > 0, "converted bytes must arrive before EOF");
    assert.equal(closed, mode !== "file");
    assert.equal(reserved, 0);
    if (mode === "input failure") assert.ok(stderr.includes("Error during demuxing: I/O error"), stderr);
    else assert.equal(stderr, "");
  });
}
