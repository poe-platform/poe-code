import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import recorded from "./fixtures/ffprobe-id3-title-sort.json" with { type: "json" };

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

for (const entry of recorded.cases) {
  test(`bundled ffprobe reports ${entry.name} as title-sort`, async () => {
    const bytes = Buffer.from(entry.id3Hex + recorded.audioHex, "hex");
    for (const mode of ["auto", "explicit", "stdin"] as const) {
      for (const selection of ["format_tags", "format_tags=title-sort"]) {
        assert.deepEqual(await probe(bytes, mode, selection), { format: { tags: entry.tags } }, `${mode}: ${selection}`);
      }
    }
  });
}

test("bundled ffprobe keeps title-sort distinct from encoder, disc and copyright", async () => {
  // ID3v2.4 TSOT=Fields, TSSE=encoder, TPOS=2/3, TCOP=copyright.
  const id3 = "4944330400000000004554534f54000000070000034669656c64735453534500000008000003656e636f64657254504f5300000004000003322f3354434f500000000a000003636f70797269676874";
  const bytes = Buffer.from(id3 + recorded.audioHex, "hex");
  assert.deepEqual(await probe(bytes, "auto", "format_tags"), { format: { tags: {
    "title-sort": "Fields", encoder: "encoder", disc: "2/3", copyright: "copyright"
  } } });
  assert.deepEqual(await probe(bytes, "auto", "format_tags=title-sort"), { format: { tags: { "title-sort": "Fields" } } });
});
