import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import recorded from "./fixtures/ffprobe-id3-artist-sort.json" with { type: "json" };

async function probe(bytes: Uint8Array, mode: "auto" | "explicit" | "stdin", selection: string) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.mp3", bytes);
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
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    return JSON.parse(stdout);
  } finally { await fs.destroy(); }
}

// Compact ID3v2.3/2.4 inputs and expected tags recorded with FFprobe 5.1.4.
for (const row of recorded.cases) test(`bundled ffprobe exposes ID3v2.${row.version} artist-sort`, async () => {
  const bytes = Buffer.from(row.id3Hex + recorded.audioHex, "hex");
  for (const selection of ["format_tags", "format_tags=artist-sort"]) {
    for (const mode of ["auto", "explicit", "stdin"] as const) {
      assert.deepEqual(await probe(bytes, mode, selection), { format: { tags: row.tags } }, `${mode}: ${selection}`);
    }
  }
});

test("bundled ffprobe preserves encoder, disc, copyright and unknown text frames", async () => {
  // ID3v2.4 TSOP=Fields, TSSE=Software, TPOS=2/3, TCOP=Owner, TZZZ=kept.
  const id3 = "4944330400000000005154534f50000000070000034669656c64735453534500000009000003536f66747761726554504f5300000004000003322f3354434f50000000060000034f776e6572545a5a5a000000050000036b657074";
  const bytes = Buffer.from(id3 + recorded.audioHex, "hex");
  assert.deepEqual(await probe(bytes, "auto", "format_tags"), { format: { tags: {
    "artist-sort": "Fields", encoder: "Software", disc: "2/3", copyright: "Owner", TZZZ: "kept"
  } } });
  assert.deepEqual(await probe(bytes, "auto", "format_tags=artist-sort"), { format: { tags: { "artist-sort": "Fields" } } });
});
