import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { FlacTags } from "./flac-tags.js";
import { createFfprobeCommand } from "./media.js";

// Recorded FFprobe 7.0.2: group original names before DISCNUMBER -> disc conversion.
const cases = [
  ["DISCNUMBER", "01"],
  ["DISCNUMBER-duplicate", "01;02"],
  ["DISCNUMBER-first", "02"],
  ["DISCNUMBER-last", "01"]
] as const;
for (const codec of ["opus", "vorbis"]) for (const [name, disc] of cases) {
  const bytes = readFileSync(new URL(`./fixtures/ogg-discnumber/${codec}-${name}.ogg`, import.meta.url));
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
      expect(JSON.parse(output).streams).toEqual([{ tags: { disc } }]);
      expect(output.split('"disc"')).toHaveLength(2);
    });
  }
}

it("resolves interleaved original groups without changing other names or collecting long values", async () => {
  const title = "x".repeat(40000);
  const comments = ["DISCNUMBER=01", "disc=02", "DISCNUMBER=03", `TITLE=${title}`, "TRACKNUMBER=04"];
  const bytes = new TextEncoder().encode(comments.join(""));
  let readBytes = 0;
  const tags = new FlacTags({ size: bytes.length, async read(offset, length) {
    expect(length).toBeLessThanOrEqual(16384);
    readBytes += length;
    return bytes.subarray(offset, offset + length);
  } }, { fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal: new AbortController().signal }, { raw: true });
  try {
    let offset = 0;
    for (const comment of comments) {
      await tags.add({ offset, length: comment.length, block: 0 });
      offset += comment.length;
    }
    const entries = [];
    for await (const entry of tags.entries()) {
      let key = "", value = "";
      for await (const part of entry.key()) key += part;
      for await (const part of entry.text()) value += part;
      entries.push([key, value]);
    }
    expect(entries).toEqual([["disc", "02"], ["TITLE", title], ["TRACKNUMBER", "04"]]);
    expect(readBytes).toBeLessThanOrEqual(bytes.length * 3);
  } finally { await tags.close(); }
});
