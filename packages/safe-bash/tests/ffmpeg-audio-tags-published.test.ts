import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg behavior: PCM16 uses WAV tag 1 and MOV tag sowt;
// incompatible tags fail before packets are written. Raw PCM ignores tags.
for (const [format, options, status] of [
  ["wav", ["-tag:a:0", "1"], 0],
  ["wav", ["-tag:a:0", "3"], 183],
  ["wav", ["-tag:a", "1"], 0],
  ["wav", ["-tag:a", "3"], 183],
  ["wav", ["-tag:a:1", "3"], 0],
  ["wav", ["-tag:a", "3", "-tag:a:0", "1"], 0],
  ["wav", ["-tag:a:0", "1", "-tag:a", "3"], 183],
  ["mov", ["-tag:a:0", "sowt"], 0],
  ["mov", ["-tag:a:0", "twos"], 183],
  ["mov", ["-tag:a", "sowt"], 0],
  ["s16le", ["-tag:a:0", "zzzz"], 0],
  ["s16le", ["-tag:a", "zzzz"], 0]
] as const) {
  test(`bundled ffmpeg honors ${options.join(" ")} for ${format}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from("524946462c00000057415645666d74201000000001000100401f0000803e000002001000646174610800000000000100ff7f0080", "hex");
    const pcm = input.subarray(44);
    try {
      await writeFuseFile(fs, "/in.wav", input);
      await writeFuseFile(fs, "/out", new TextEncoder().encode("old"));
      const errors: Uint8Array[] = [];
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-v", "error", "-y", "-i", "/in.wav", "-c:a", "copy", "-threads", "1",
          ...options, "-f", format, "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } }
      });
      const stderr = Buffer.concat(errors).toString();
      assert.equal(result.exitCode, status, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.wav")), input);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      if (status !== 0) {
        assert.match(stderr, /Tag .* incompatible with output codec/);
        assert.equal(output.length, 0);
      } else {
        assert.equal(stderr, "");
        if (format === "wav") {
          assert.equal(output.toString("ascii", 0, 4), "RIFF");
          const fmt = output.indexOf("fmt ");
          const data = output.indexOf("data");
          assert.ok(fmt >= 12 && data > fmt);
          assert.equal(output.readUInt16LE(fmt + 8), 1);
          assert.equal(output.readUInt32LE(data + 4), pcm.length);
          assert.deepEqual(output.subarray(data + 8), pcm);
        } else if (format === "mov") {
          assert.ok(output.includes(Buffer.from("sowt")));
          const mdat = output.indexOf("mdat");
          assert.ok(mdat >= 4);
          assert.equal(output.readUInt32BE(mdat - 4), pcm.length + 8);
          assert.deepEqual(output.subarray(mdat + 4, mdat + 4 + pcm.length), pcm);
        } else {
          assert.deepEqual(output, pcm);
        }
      }
    } finally {
      await fs.destroy();
    }
  });
}
