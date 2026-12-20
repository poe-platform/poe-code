import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import recorded from "./fixtures/ffprobe-id3-creation-time.json" with { type: "json" };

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

for (const row of recorded.cases) test(`bundled ffprobe exposes ID3v2.${row.version} TDEN as creation_time`, async () => {
  const bytes = Buffer.from(row.id3Hex + recorded.audioHex, "hex");
  for (const mode of ["auto", "explicit", "stdin"] as const) {
    for (const selection of ["format_tags", "format_tags=creation_time"]) {
      assert.deepEqual(await probe(bytes, mode, selection), { format: { tags: row.tags } }, `${mode}: ${selection}`);
    }
  }
});

test("bundled ffprobe keeps encoder, disc and copyright alongside creation_time", async () => {
  const frames = Buffer.concat(Object.entries({ TDEN: "2023-03-04", TSSE: "Software", TPOS: "2/3", TCOP: "Owner" }).map(([id, value]) => {
    const text = Buffer.from("\0" + value);
    const header = Buffer.alloc(10);
    header.write(id);
    header.writeUInt32BE(text.length, 4);
    return Buffer.concat([header, text]);
  }));
  const header = Buffer.from([73, 68, 51, 3, 0, 0, 0, 0, 0, frames.length]);
  const bytes = Buffer.concat([header, frames, Buffer.from(recorded.audioHex, "hex")]);
  assert.deepEqual(await probe(bytes, "auto", "format_tags"), {
    format: { tags: { creation_time: "2023-03-04", encoder: "Software", disc: "2/3", copyright: "Owner" } }
  });
  assert.deepEqual(await probe(bytes, "auto", "format_tags=creation_time"), {
    format: { tags: { creation_time: "2023-03-04" } }
  });
});
