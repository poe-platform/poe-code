import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

test("bundled ffprobe preserves WAV and AIFF integer PCM precision from files and chunked stdin", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createFfprobeCommand();
  try {
    for (const format of ["wav", "aiff"]) for (const bits of [8, 16, 24, 32]) {
      const size = 4113 * bits / 8;
      const bytes = Buffer.alloc((format === "wav" ? 44 : 54) + size + size % 2);
      if (format === "wav") {
        Buffer.from("524946460000000057415645666d74201000000001000100401f000000000000000000006461746100000000", "hex").copy(bytes);
        bytes.writeUInt32LE(bytes.length - 8, 4);
        bytes.writeUInt32LE(8000 * bits / 8, 28);
        bytes.writeUInt16LE(bits / 8, 32);
        bytes.writeUInt16LE(bits, 34);
        bytes.writeUInt32LE(size, 40);
      } else {
        Buffer.from("464f524d0000000041494646434f4d4d000000120001000010110000400bfa0000000000000053534e44000000000000000000000000", "hex").copy(bytes);
        bytes.writeUInt32BE(bytes.length - 8, 4);
        bytes.writeUInt16BE(bits, 26);
        bytes.writeUInt32BE(size + 8, 42);
      }
      await writeFuseFile(fs, `/in.${format}`, bytes);
      for (const input of [`/in.${format}`, "pipe:0"]) {
        let stdout = "", stderr = "";
        const result = await command.execute({
          command: "ffprobe", args: ["-v", "error", "-show_entries",
            "stream=sample_fmt,bits_per_sample,bits_per_raw_sample", "-of", "json", input],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: { async *[Symbol.asyncIterator]() {
            if (input === "pipe:0") for (let offset = 0; offset < bytes.length; offset += 509) yield bytes.subarray(offset, offset + 509);
          } },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, `${format} PCM${bits} ${input}: ${stderr}`);
        assert.equal(stderr, "");
        assert.deepEqual(JSON.parse(stdout).streams, [{
          sample_fmt: bits > 16 ? "s32" : bits === 16 ? "s16" : "u8", bits_per_sample: bits,
          ...(bits > 16 ? { bits_per_raw_sample: String(bits) } : {})
        }]);
      }
    }
  } finally {
    await fs.destroy();
  }
});
