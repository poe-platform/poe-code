import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import fixture from "./fixtures/ffprobe-id3-genre.json" with { type: "json" };

async function probe(bytes: Uint8Array, route: "auto" | "explicit" | "pipe", selection: string) {
  const fs = createMemoryFuseFileSystem();
  try {
    if (route !== "pipe") await writeFuseFile(fs, "/in.mp3", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", args: ["-v", "error", ...(route === "explicit" ? ["-f", "mp3"] : []),
        "-show_entries", selection, "-of", "json", route === "pipe" ? "pipe:0" : "/in.mp3"],
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {
        assert.equal(route, "pipe", "file input must not consume stdin");
        for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
      } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(stderr, "");
    assert.equal(result.exitCode, 0);
    return JSON.parse(stdout);
  } finally { await fs.destroy(); }
}

for (const row of fixture.cases) {
  test(`bundled ffprobe reports ID3v2.${row.version} genre ${row.value}`, async () => {
    const bytes = Buffer.from(row.id3Hex + fixture.audioHex, "hex");
    for (const route of ["auto", "explicit", "pipe"] as const) {
      assert.deepEqual(await probe(bytes, route, "format_tags"), { format: { tags: row.tags } });
    }
  });
}

test("bundled ffprobe selects the converted genre without unrelated tags", async () => {
  const row = fixture.cases.find(row => row.version === 4 && row.value === "(17)(13)")!;
  const bytes = Buffer.from(row.id3Hex + fixture.audioHex, "hex");
  assert.deepEqual(await probe(bytes, "auto", "format_tags=genre"), { format: { tags: { genre: "Rock" } } });
  assert.deepEqual(await probe(bytes, "auto", "format_tags=artist"), { format: { tags: {} } });
});
