import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded with FFprobe WASM (@ffmpeg/core 0.12.10): group original names,
// then convert ALBUMARTIST to album_artist, keeping the later original-name group.
const cases = [
  ["ALBUMARTIST", { album_artist: "01" }],
  ["ALBUMARTIST-duplicate", { album_artist: "01;02" }],
  ["ALBUMARTIST-first", { album_artist: "02" }],
  ["ALBUMARTIST-last", { album_artist: "01" }],
  ["TITLE", { TITLE: "01" }]
] as const;
for (const codec of ["opus", "vorbis"]) for (const [name, tags] of cases) for (const input of ["/in.ogg", "-"]) {
  test(`bundled ffprobe converts ${codec} ${name} via ${input}`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/ogg-albumartist/${codec}-${name}.ogg`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.ogg", bytes);
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", "-show_entries", "stream_tags", "-of", "json", input],
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          for (let at = 0; at < bytes.length; at += 13) yield bytes.subarray(at, at + 13);
        } },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(diagnostic, "");
      assert.deepEqual(JSON.parse(output), { streams: [{ tags }] });
    } finally {
      await fs.destroy();
    }
  });
}
