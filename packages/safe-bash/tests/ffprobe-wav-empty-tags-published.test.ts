import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 7.0.2 output for 100 silent mono PCM16 samples at 8 kHz.
// Absent metadata omits tags entirely; INFO values retain their dictionary.
for (const title of [undefined, "", "Example"]) {
  test(`bundled ffprobe preserves WAV metadata presence: ${JSON.stringify(title)}`, async () => {
    const header = Buffer.from("52494646ec00000057415645666d74201000000001000100401f0000803e000002001000", "hex");
    const info = title === undefined ? Buffer.alloc(0) : Buffer.alloc(20 + title.length + 1 + (title.length + 1) % 2);
    if (title !== undefined) {
      info.write("LIST");
      info.writeUInt32LE(info.length - 8, 4);
      info.write("INFOINAM", 8);
      info.writeUInt32LE(title.length + 1, 16);
      info.write(title, 20);
    }
    const bytes = Buffer.concat([header, info, Buffer.from("64617461c8000000", "hex"), Buffer.alloc(200)]);
    bytes.writeUInt32LE(bytes.length - 8, 4);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.wav", bytes);
      for (const input of ["/in.wav", "pipe:0"]) for (const explicit of [false, true]) {
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand({ limits: {
          maxInputBytes: bytes.length, maxOutputBytes: 8192, memoryBytes: 40 * 1024 * 1024
        } }).execute({
          command: "ffprobe", args: ["-v", "error", "-show_entries", "format_tags", "-of", "json",
            ...(explicit ? ["-f", "wav"] : []), input],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {
            assert.equal(input, "pipe:0", "file input must not consume stdin");
            for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
          } },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        const route = `${input}, explicit=${explicit}`;
        assert.equal(result.exitCode, 0, `${route}: ${stderr}`);
        assert.equal(stderr, "", route);
        assert.deepEqual(JSON.parse(stdout), { format: title === undefined ? {} : { tags: { title } } }, route);
      }
    } finally { await fs.destroy(); }
  });
}
