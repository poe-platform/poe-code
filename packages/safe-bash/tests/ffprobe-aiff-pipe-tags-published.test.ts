import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 5.1.4 behavior: after COMM, pipe metadata discovery stops
// at SSND. Seekable files retain NAME and ANNO chunks on either side of SSND.
const comm = Buffer.from("434f4d4d000000120001000000640010400bfa00000000000000", "hex");
const name = Buffer.from("4e414d45000000064e6174697665", "hex");
const annotation = Buffer.from("414e4e4f000000044e6f7465", "hex");
const sound = Buffer.alloc(216);
sound.write("SSND");
sound.writeUInt32BE(208, 4);
const cases = [
  { order: "NAME before SSND", chunks: [name, sound], file: { title: "Native" }, pipe: { title: "Native" } },
  { order: "NAME after SSND", chunks: [sound, name], file: { title: "Native" }, pipe: undefined },
  { order: "ANNO before SSND", chunks: [annotation, sound], file: { comment: "Note" }, pipe: { comment: "Note" } },
  { order: "ANNO after SSND", chunks: [sound, annotation], file: { comment: "Note" }, pipe: undefined },
  { order: "tags around SSND", chunks: [name, sound, annotation], file: { title: "Native", comment: "Note" }, pipe: { title: "Native" } }
];

for (const { order, chunks, file, pipe } of cases) {
  test(`bundled ffprobe respects the AIFF pipe tag boundary: ${order}`, async () => {
    const bytes = Buffer.concat([Buffer.from("FORM\0\0\0\0AIFF"), comm, ...chunks]);
    bytes.writeUInt32BE(bytes.length - 8, 4);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.aiff", bytes);
      for (const input of ["/in.aiff", "pipe:0"]) {
        for (const format of [[], ["-f", "aiff"]]) {
          let stdout = "", stderr = "";
          const result = await createFfprobeCommand({ limits: {
            maxInputBytes: bytes.length, maxOutputBytes: 8192
          } }).execute({
            command: "ffprobe", args: ["-v", "error", "-show_entries", "format_tags", "-of", "json", ...format, input],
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
          const tags = input === "pipe:0" ? pipe : file;
          assert.deepEqual(JSON.parse(stdout), { format: tags ? { tags } : {} }, `${input} ${format.join(" ")}`);
        }
      }
    } finally { await fs.destroy(); }
  });
}
