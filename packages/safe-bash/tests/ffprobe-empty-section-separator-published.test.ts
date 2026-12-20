import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 7.0.2 output for a tagged 300-byte PCM WAV.
const bytes = Buffer.concat([
  Buffer.from("524946462401000057415645666d74201000000001000100401f0000803e0000020010004c49535430000000494e464f494e414d05000000536f6e670000494152540500000042616e6400005874726107000000437573746f6d000064617461c8000000", "hex"),
  Buffer.alloc(200)
]);

for (const explicit of [false, true]) {
  test(`bundled ffprobe preserves empty section separators with ${explicit ? "explicit" : "detected"} WAV input`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.wav", bytes);
      for (const [writer, separator] of [["compact", "|"], ["csv", ","], ["compact=p=1:s=~", "~"], ["csv=p=1:s=~", "~"]] as const) {
        for (const [entries, sections] of [
          ["format_tags=absent", ["format"]],
          ["stream_disposition=absent", ["stream"]],
          ["stream=absent", ["stream"]],
          ["format=absent", ["format"]],
          ["frame=absent", ["frame"]],
          ["packet=absent", ["packet"]],
          ["format_tags=absent:stream_disposition=absent", ["stream", "format"]]
        ] as const) {
          let stdout = "", stderr = "";
          const result = await createFfprobeCommand({ limits: {
            maxInputBytes: bytes.length, maxOutputBytes: 8192, memoryBytes: 32 * 1024 * 1024
          } }).execute({
            command: "ffprobe", args: ["-v", "error", "-show_entries", entries, "-of", writer,
              ...(explicit ? ["-f", "wav"] : []), "/in.wav"],
            fs, cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: { async *[Symbol.asyncIterator]() {} },
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
          });
          const route = `${writer}, ${entries}`;
          assert.equal(result.exitCode, 0, `${route}: ${stderr}`);
          assert.equal(stderr, "", route);
          assert.equal(stdout, sections.map(section => section + separator + "\n").join(""), route);
        }
      }
    } finally { await fs.destroy(); }
  });
}

for (const [writer, expected] of [
  ["compact", "format|filename=/in.wav|size=300\n"],
  ["csv", "format,/in.wav,300\n"],
  ["compact=p=1:s=~", "format~filename=/in.wav~size=300\n"],
  ["csv=p=1:s=~", "format~/in.wav~300\n"],
  ["compact=print_section=0", "filename=/in.wav|size=300\n"],
  ["csv=print_section=0", "/in.wav,300\n"],
  ["compact=p=0:s=~", "filename=/in.wav~size=300\n"],
  ["csv=p=0:s=~", "/in.wav~300\n"]] as const) {
  test(`bundled ffprobe emits no duplicate or hidden section separator with ${writer}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.wav", bytes);
      const selections = writer.includes("=0") ? ["format=filename,size", "format_tags=absent"] : ["format=filename,size"];
      for (const explicit of [false, true]) for (const entries of selections) {
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", args: ["-v", "error", "-show_entries", entries, "-of", writer,
            ...(explicit ? ["-f", "wav"] : []), "/in.wav"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        const route = `${entries}, explicit=${explicit}`;
        assert.equal(result.exitCode, 0, `${route}: ${stderr}`);
        assert.equal(stderr, "", route);
        if (entries === "format=filename,size") assert.equal(stdout, expected, route);
        else assert.equal(stdout, "\n", route);
      }
    } finally { await fs.destroy(); }
  });
}
