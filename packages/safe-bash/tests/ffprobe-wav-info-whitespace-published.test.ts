import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import recorded from "./fixtures/ffprobe-wav-info-whitespace.json" with { type: "json" };

// Recorded libav.js 6.0.7.0.2 FFprobe outputs for a mono 8 kHz PCM WAV with INAM="  abc  ".
test("bundled ffprobe preserves WAV INFO whitespace in every recorded writer", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.wav", Buffer.from(recorded.inputHex, "hex"));
    for (const { writer, outputHex } of recorded.writers) {
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", "-show_entries", "format_tags=title", "-of", writer, "/in.wav"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, `${writer}: ${stderr}`);
      assert.equal(stderr, "", writer);
      assert.equal(stdout, Buffer.from(outputHex, "hex").toString(), writer);
    }
  } finally { await fs.destroy(); }
});

// Recorded title values, plus NUL termination and nonzero alignment padding.
for (const title of ["   ", "song\t", "song\n", "song\u00a0", "a  ", "🎼 "]) {
  test(`bundled ffprobe preserves WAV INFO ${JSON.stringify(title)} from files and stdin`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const suffix of ["\0", "\0ignored"]) {
        const value = Buffer.from(title + suffix);
        const info = Buffer.alloc(20 + value.length + value.length % 2);
        info.write("LIST");
        info.writeUInt32LE(info.length - 8, 4);
        info.write("INFOINAM", 8);
        info.writeUInt32LE(value.length, 16);
        value.copy(info, 20);
        if (value.length % 2) info[info.length - 1] = 88;
        const original = Buffer.from(recorded.inputHex, "hex");
        const bytes = Buffer.concat([original.subarray(0, 36), info, original.subarray(64)]);
        bytes.writeUInt32LE(bytes.length - 8, 4);
        await writeFuseFile(fs, "/in.wav", bytes);
        for (const input of ["/in.wav", "pipe:0"]) for (const explicit of [false, true]) {
          let stdout = "", stderr = "";
          const result = await createFfprobeCommand().execute({
            command: "ffprobe", args: ["-v", "error", ...(explicit ? ["-f", "wav"] : []),
              "-show_entries", "format_tags=title", "-of", "json", input],
            fs, cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: { async *[Symbol.asyncIterator]() {
              assert.equal(input, "pipe:0", "file input must not consume stdin");
              for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
            } },
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
          });
          const label = `${input}, explicit=${explicit}, suffix=${JSON.stringify(suffix)}`;
          assert.equal(result.exitCode, 0, `${label}: ${stderr}`);
          assert.equal(stderr, "", label);
          assert.deepEqual(JSON.parse(stdout), { format: { tags: { title } } }, label);
        }
      }
    } finally { await fs.destroy(); }
  });
}
