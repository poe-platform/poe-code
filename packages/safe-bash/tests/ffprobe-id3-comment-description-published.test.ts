import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import recorded from "./fixtures/ffprobe-id3-comment-description.json" with { type: "json" };

async function probe(bytes: Uint8Array, mode: "auto" | "explicit" | "stdin", selection: string) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.mp3", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: { maxInputBytes: bytes.length, maxOutputBytes: 8192 } }).execute({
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

for (const row of recorded.cases) test(`bundled ffprobe preserves the description for ${row.name}`, async () => {
  const bytes = Buffer.from(row.id3Hex + recorded.audioHex, "hex");
  for (const mode of ["auto", "explicit", "stdin"] as const) {
    for (const selection of ["format_tags", `format_tags=${Object.keys(row.tags)[0]}`]) {
      assert.deepEqual(await probe(bytes, mode, selection), { format: { tags: row.tags } }, `${mode}: ${selection}`);
    }
  }
});

test("bundled ffprobe keeps named comments distinct and defaults an empty description to comment", async () => {
  const tags = { Notes: "Listen", Review: "Approved", comment: "No description" };
  const frames = Buffer.concat(Object.entries(tags).map(([key, value]) => {
    const data = Buffer.from(`\0eng${key === "comment" ? "" : key}\0${value}`);
    const header = Buffer.alloc(10);
    header.write("COMM");
    header[7] = data.length;
    return Buffer.concat([header, data]);
  }));
  const header = Buffer.from([73, 68, 51, 4, 0, 0, 0, 0, 0, frames.length]);
  const bytes = Buffer.concat([header, frames, Buffer.from(recorded.audioHex, "hex")]);
  for (const mode of ["auto", "explicit", "stdin"] as const) {
    assert.deepEqual(await probe(bytes, mode, "format_tags"), { format: { tags } });
    assert.deepEqual(await probe(bytes, mode, "format_tags=Review"), { format: { tags: { Review: "Approved" } } });
  }
});
