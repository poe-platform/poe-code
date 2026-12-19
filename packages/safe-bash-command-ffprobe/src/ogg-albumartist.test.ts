import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";
import { FlacTags } from "./flac-tags.js";

// Recorded FFprobe 7.0.2 (@ffmpeg/core 0.12.10): convert after grouping original names.
const cases = [
  ["ALBUMARTIST", "01"],
  ["ALBUMARTIST-duplicate", "01;02"],
  ["ALBUMARTIST-first", "02"],
  ["ALBUMARTIST-last", "01"]
] as const;
for (const codec of ["opus", "vorbis"]) for (const [name, album_artist] of cases) {
  const bytes = readFileSync(new URL(`./fixtures/ogg-albumartist/${codec}-${name}.ogg`, import.meta.url));
  for (const input of ["/in.ogg", "-"]) {
    it(`converts ${codec} ${name} via ${input}`, async () => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/in.ogg", bytes);
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe",
        ...createCommandArguments(["-v", "error", "-show_entries", "stream_tags", "-of", "json", input]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          if (input === "-") for (let at = 0; at < bytes.length; at += 13) yield bytes.subarray(at, at + 13);
        } },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(diagnostic).toBe("");
      expect(JSON.parse(output).streams).toEqual([{ tags: { album_artist } }]);
      expect(output.split('"album_artist"')).toHaveLength(2);
    });
  }
}

it("converts grouped album artist names with bounded reads and unchanged TITLE spelling", async () => {
  const value = "artist".repeat(6000), encoder = new TextEncoder();
  const comments = ["ALBUMARTIST=01", `album_artist=${value}`, "ALBUMARTIST=03", "TITLE=Song"].map(text => encoder.encode(text));
  const bytes = new Uint8Array(comments.reduce((length, comment) => length + comment.length, 0));
  let offset = 0, readBytes = 0;
  for (const comment of comments) { bytes.set(comment, offset); offset += comment.length; }
  const fs = createMemoryFuseFileSystem();
  const tags = new FlacTags({ size: bytes.length, async read(at, length) {
    expect(length).toBeLessThanOrEqual(16384);
    readBytes += length;
    return bytes.subarray(at, at + length);
  } }, { fs, cwd: "/", env: {}, signal: new AbortController().signal }, { raw: true });
  try {
    offset = 0;
    for (const comment of comments) {
      await tags.add({ offset, length: comment.length, block: 0 }); offset += comment.length;
    }
    const entries = [];
    for await (const entry of tags.entries()) {
      let key = "", text = "";
      for await (const chunk of entry.key()) key += chunk;
      for await (const chunk of entry.text()) text += chunk;
      entries.push([key, text]);
    }
    expect(entries).toEqual([["album_artist", value], ["TITLE", "Song"]]);
    expect(readBytes).toBeLessThan(bytes.length * 3);
  } finally {
    await tags.close();
    await fs.destroy();
  }
});
