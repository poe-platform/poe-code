import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import recorded from "./fixtures/ffprobe-id3-first-value.json" with { type: "json" };

// Recorded FFprobe 5.1.4 outputs for both frame orders, four tag types and ID3v2.2/3/4.
for (const row of recorded.cases) test(`bundled ffprobe keeps the first ID3 value: ${row.name}`, async () => {
  const bytes = Buffer.from(row.id3Hex + recorded.audioHex, "hex");
  for (const route of ["auto", "mp3", "stdin"] as const) {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.mp3", bytes);
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", "-show_entries", "format_tags", "-of", "json",
          ...(route === "mp3" ? ["-f", "mp3"] : []), route === "stdin" ? "pipe:0" : "/in.mp3"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          assert.equal(route, "stdin", "file input must not consume stdin");
          for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
        } },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, `${route}: ${stderr}`);
      assert.equal(stderr, "", route);
      assert.deepEqual(JSON.parse(stdout), { format: { tags: row.tags } }, route);
    } finally { await fs.destroy(); }
  }
});
