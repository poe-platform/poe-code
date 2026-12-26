import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 7.0.2 stream fields for 100 mono PCM16 samples at 8 kHz.
const bytes = Buffer.concat([
  Buffer.from("524946462401000057415645666d74201000000001000100401f0000803e0000020010004c49535430000000494e464f494e414d05000000536f6e670000494152540500000042616e6400005874726107000000437573746f6d000064617461c8000000", "hex"),
  Buffer.alloc(200)
]);
const fields = { index: 0, codec_name: "pcm_s16le", sample_rate: "8000", channels: 1, duration_ts: 100, time_base: "1/8000" };

for (const route of ["auto", "explicit", "pipe"]) {
  test(`bundled ffprobe matches stream field names without case sensitivity: ${route}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.wav", bytes);
      const selections = Object.entries(fields).filter(([key]) => route !== "pipe" || key !== "duration_ts")
        .map(([key, value]) => ({ entries: `stream=${key.toUpperCase()}`, expected: { [key]: value } }));
      selections.push({ entries: "stream=InDeX,CoDeC_NaMe,SaMpLe_RaTe,ChAnNeLs,TiMe_BaSe,index,UNKNOWN",
        expected: { index: 0, codec_name: "pcm_s16le", sample_rate: "8000", channels: 1, time_base: "1/8000" } });
      for (const { entries, expected } of selections) {
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand({ limits: {
          maxInputBytes: bytes.length, maxOutputBytes: 8192, memoryBytes: 40 * 1024 * 1024
        } }).execute({
          command: "ffprobe", args: ["-v", "error", "-show_entries", entries, "-of", "json",
            ...(route === "explicit" ? ["-f", "wav"] : []), route === "pipe" ? "pipe:0" : "/in.wav"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {
            assert.equal(route, "pipe", "file input must not consume stdin");
            for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
          } },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, `${entries}: ${stderr}`);
        assert.equal(stderr, "", entries);
        assert.deepEqual(JSON.parse(stdout).streams, [expected], entries);
      }
    } finally { await fs.destroy(); }
  });
}

test("bundled ffprobe keeps section names case sensitive", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", args: ["-v", "error", "-show_entries", "STREAM=INDEX", "-of", "json", "/in.wav"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield assert.fail("invalid sections must not read stdin"); } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.notEqual(result.exitCode, 0);
    assert.equal(stdout, "");
    assert.ok(stderr.includes("No match for section 'STREAM'"), stderr);
  } finally { await fs.destroy(); }
});
