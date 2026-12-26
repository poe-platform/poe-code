import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 7.0.2 rows for a 300-byte mono PCM WAV with INFO tags.
const bytes = Buffer.concat([
  Buffer.from("524946462401000057415645666d74201000000001000100401f0000803e0000020010004c49535430000000494e464f494e414d05000000536f6e670000494152540500000042616e6400005874726107000000437573746f6d000064617461c8000000", "hex"),
  Buffer.alloc(200)
]);
const cases = [
  { entries: "format= format_name", expected: { format: { format_name: "wav" } } },
  { entries: "format=format_name ", expected: { format: { format_name: "wav" } } },
  { entries: "stream= codec_name", expected: { programs: [], stream_groups: [], streams: [{ codec_name: "pcm_s16le" }] } },
  { entries: "stream=index, codec_name", expected: { programs: [], stream_groups: [], streams: [{ index: 0, codec_name: "pcm_s16le" }] } },
  { entries: "format=\\ format_name", expected: { format: {} } },
  { entries: "format=format_name\\ ", expected: { format: {} } },
  { entries: "format=' format_name'", expected: { format: {} } },
  { entries: "format='format_name '", expected: { format: {} } }
];

for (const input of ["/in.wav", "pipe:0"]) for (const explicit of [false, true]) {
  test(`bundled ffprobe trims only unquoted field whitespace (${input}, explicit=${explicit})`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      if (input === "/in.wav") await writeFuseFile(fs, input, bytes);
      for (const { entries, expected } of cases) {
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand({ limits: {
          maxInputBytes: bytes.length, maxOutputBytes: 8192, memoryBytes: 40 * 1024 * 1024
        } }).execute({
          command: "ffprobe", args: ["-v", "error", ...(explicit ? ["-f", "wav"] : []),
            "-show_entries", entries, "-of", "json", input],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {
            assert.equal(input, "pipe:0", "file input must not consume stdin");
            for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
          } },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, `${entries}: ${stderr}`);
        assert.equal(stderr, "", entries);
        assert.deepEqual(JSON.parse(stdout), expected, entries);
      }
    } finally { await fs.destroy(); }
  });
}

// Automatic format probing needs growth beyond the runtime's 32 MiB initial heap.
// Keep that original refusal boundary independently of the field-selection matrix.
test("bundled ffprobe preserves the memory ceiling during automatic WAV detection", async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = "", reserved = 0;
  try {
    const result = await createFfprobeCommand({ limits: {
      maxInputBytes: bytes.length, maxOutputBytes: 8192, memoryBytes: 32 * 1024 * 1024
    } }).execute({
      command: "ffprobe", args: ["-v", "error", "-show_entries", "format=format_name", "-of", "json", "pipe:0"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
      stdout: { async write() {} },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
      memoryBudget: { reserve(count) { reserved += count; return () => { reserved -= count; }; } }
    });
    assert.equal(result.exitCode, 1);
    assert.equal(stderr, "pipe:0: Out of memory\n");
    assert.equal(reserved, 0);
  } finally { await fs.destroy(); }
});
