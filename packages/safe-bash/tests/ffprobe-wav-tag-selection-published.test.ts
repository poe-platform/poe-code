import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 7.0.2 WAV INFO: case-insensitive selection preserves key spelling.
test("bundled ffprobe selects mixed-case WAV tags across repeated sections", async () => {
  const bytes = Buffer.from("524946462401000057415645666d74201000000001000100401f0000803e0000020010004c49535430000000494e464f494e414d05000000536f6e670000494152540500000042616e6400005874726107000000437573746f6d000064617461c8000000" + "00".repeat(200), "hex");
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.wav", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: {
      maxInputBytes: bytes.length, maxOutputBytes: 8192, memoryBytes: 32 * 1024 * 1024
    } }).execute({
      command: "ffprobe", args: ["-v", "error", "-show_entries", "format_tags=TITLE,xTrA:format_tags=ARTIST", "-of", "json", "-f", "wav", "/in.wav"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { [Symbol.asyncIterator]() { throw new Error("File input must not consume stdin"); } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(JSON.parse(stdout), { format: { tags: { title: "Song", artist: "Band", Xtra: "Custom" } } });
  } finally { await fs.destroy(); }
});
