import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 5.1.4 results: absent tags omit the section, while a
// NUL-only NAME chunk retains an empty title. 100 mono PCM16 samples at 8 kHz.
for (const title of [undefined, "", "Title"]) {
  test(`bundled ffprobe preserves ${title === undefined ? "absent AIFF tags" : `AIFF title ${JSON.stringify(title)}`}`, async () => {
    const comm = Buffer.from("434f4d4d000000120001000000640010400bfa00000000000000", "hex");
    const sound = Buffer.alloc(216);
    sound.write("SSND");
    sound.writeUInt32BE(208, 4);
    const name = title === undefined ? Buffer.alloc(0) : Buffer.alloc(8 + (title.length || 1) + (title.length || 1) % 2);
    if (title !== undefined) {
      name.write("NAME");
      name.writeUInt32BE(title.length || 1, 4);
      name.write(title, 8);
    }
    const bytes = Buffer.concat([Buffer.from("FORM\0\0\0\0AIFF"), comm, name, sound]);
    bytes.writeUInt32BE(bytes.length - 8, 4);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.aiff", bytes);
      for (const mode of ["auto", "explicit", "stdin", "explicit stdin"]) {
        const stdin = mode.endsWith("stdin");
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand({ limits: { maxInputBytes: bytes.length, maxOutputBytes: 8192 } }).execute({
          command: "ffprobe", args: ["-v", "error", "-show_entries", "format_tags", "-of", "json",
            ...(mode.startsWith("explicit") ? ["-f", "aiff"] : []), stdin ? "pipe:0" : "/in.aiff"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {
            assert.ok(stdin, "file input must not consume stdin");
            for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
          } },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.deepEqual(JSON.parse(stdout), { format: title === undefined ? {} : { tags: { title } } }, mode);
      }
    } finally { await fs.destroy(); }
  });
}
