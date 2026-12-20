import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import recorded from "./fixtures/ffprobe-id3-album-artist.json" with { type: "json" };

for (const entry of recorded.cases) {
  test(`bundled ffprobe reports ${entry.name} as album_artist`, async () => {
    const fs = createMemoryFuseFileSystem();
    const bytes = Buffer.from(entry.id3Hex + recorded.audioHex, "hex");
    try {
      await writeFuseFile(fs, "/in.mp3", bytes);
      for (const mode of ["auto", "explicit", "stdin"]) {
        for (const selection of ["format_tags", "format_tags=album_artist"]) {
          let stdout = "", stderr = "";
          const result = await createFfprobeCommand().execute({
            command: "ffprobe", args: ["-v", "error", "-show_entries", selection, "-of", "json",
              ...(mode === "explicit" ? ["-f", "mp3"] : []), mode === "stdin" ? "pipe:0" : "/in.mp3"],
            fs, cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: { async *[Symbol.asyncIterator]() {
              assert.equal(mode, "stdin", "file input must not consume stdin");
              for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
            } },
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
          });
          const label = `${mode}: ${selection}`;
          assert.equal(result.exitCode, 0, `${label}: ${stderr}`);
          assert.equal(stderr, "", label);
          assert.deepEqual(JSON.parse(stdout), { format: { tags: entry.tags } }, label);
        }
      }
    } finally { await fs.destroy(); }
  });
}

test("bundled ffprobe preserves neighboring ID3 tag names", async () => {
  // ID3v2.4 TPE2=Fields, TSSE=encoder, TPOS=2/3, TCOP=copyright.
  const id3 = "4944330400000000004554504532000000070000034669656c64735453534500000008000003656e636f64657254504f5300000004000003322f3354434f500000000a000003636f70797269676874";
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.mp3", Buffer.from(id3 + recorded.audioHex, "hex"));
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", args: ["-v", "error", "-show_entries", "format_tags", "-of", "json", "/in.mp3"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(JSON.parse(stdout), { format: { tags: {
      album_artist: "Fields", encoder: "encoder", disc: "2/3", copyright: "copyright"
    } } });
  } finally { await fs.destroy(); }
});
