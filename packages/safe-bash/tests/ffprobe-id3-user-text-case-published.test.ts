import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import recorded from "./fixtures/ffprobe-id3-user-text-case.json" with { type: "json" };

async function probe(bytes: Uint8Array, mode: "auto" | "explicit" | "stdin") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.mp3", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", args: ["-v", "error", "-show_entries", "format_tags", "-of", "json",
        ...(mode === "explicit" ? ["-f", "mp3"] : []), mode === "stdin" ? "pipe:0" : "/in.mp3"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {
        assert.equal(mode, "stdin", "file input must not consume stdin");
        for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
      } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    return JSON.parse(stdout);
  } finally { await fs.destroy(); }
}

// Recorded FFprobe 5.1.4 cases, plus reversed-spelling and distinct-key controls.
for (const row of recorded.cases) test(`bundled ffprobe coalesces user text ${row.name}`, async () => {
  const bytes = Buffer.from(row.id3Hex + recorded.audioHex, "hex");
  for (const mode of ["auto", "explicit", "stdin"] as const) {
    assert.deepEqual(await probe(bytes, mode), { format: { tags: row.tags } }, mode);
  }
});
