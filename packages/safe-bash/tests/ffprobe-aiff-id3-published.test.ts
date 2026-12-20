import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// FFprobe 5.1.4: ID3 text replaces earlier NAME text, while later NAME text
// replaces only the title. Pipes stop scanning metadata at the first SSND.
const comm = Buffer.from("434f4d4d000000120001000000640010400bfa00000000000000", "hex");
const id3 = Buffer.from("494433200000003a494433040000000000305449543200000005000003536f6e6754414c4200000006000003416c62756d5450453100000007000003417274697374", "hex");
const name = Buffer.from("4e414d45000000064e6174697665", "hex");
const sound = Buffer.alloc(216);
sound.write("SSND");
sound.writeUInt32BE(208, 4);
const tags = { title: "Song", album: "Album", artist: "Artist" };
const cases = [
  { order: "ID3 only", chunks: [comm, id3, sound], tags },
  { order: "ID3 before NAME", chunks: [comm, id3, name, sound], tags: { ...tags, title: "Native" } },
  { order: "ID3 after NAME", chunks: [comm, name, id3, sound], tags },
  { order: "ID3 after SSND", chunks: [comm, sound, id3], tags }
].map(test => {
  const bytes = Buffer.concat([Buffer.from("FORM\0\0\0\0AIFF"), ...test.chunks]);
  bytes.writeUInt32BE(bytes.length - 8, 4);
  return { ...test, bytes };
});
const args = ["-v", "error", "-show_entries", "format_tags", "-of", "json"];

for (const { order, bytes, tags } of cases) {
  test(`bundled ffprobe reads ${order} through file and chunked stdin detection`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.aiff", bytes);
      for (const input of ["/in.aiff", "pipe:0"]) {
        for (const format of [[], ["-f", "aiff"]]) {
          let stdout = "", stderr = "";
          const result = await createFfprobeCommand({ limits: {
            maxInputBytes: bytes.length, maxOutputBytes: 8192
          } }).execute({
            command: "ffprobe", args: [...args, ...format, input],
            cwd: "/", env: {}, fs, signal: new AbortController().signal,
            stdin: { async *[Symbol.asyncIterator]() {
              assert.equal(input, "pipe:0", "file input must not consume stdin");
              for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
            } },
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, "");
          assert.deepEqual(JSON.parse(stdout), {
            format: input === "pipe:0" && order === "ID3 after SSND" ? {} : { tags }
          }, `${input} ${format.join(" ")}`);
        }
      }
    } finally { await fs.destroy(); }
  });
}
