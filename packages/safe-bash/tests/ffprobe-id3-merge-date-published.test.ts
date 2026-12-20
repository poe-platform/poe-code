import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import recorded from "./fixtures/ffprobe-id3-merge-date.json" with { type: "json" };

async function probe(id3Hex: string, mode: "auto" | "explicit" | "stdin") {
  const bytes = Buffer.from(id3Hex + recorded.audioHex, "hex");
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.mp3", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", args: ["-v", "error", "-show_entries", "format_tags", "-of", "json",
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
  test(`bundled ffprobe merges ID3 ${entry.name}`, async () => {
    for (const mode of ["auto", "explicit", "stdin"] as const) {
      assert.deepEqual(await probe(entry.id3Hex, mode), { format: { tags: entry.tags } }, mode);
    }
  });
}

// Remove components from the recorded frames without changing the remaining values.
for (const version of [2, 3]) {
  const entry = recorded.cases.find(row => row.name === `v${version}/datetime`)!;
  const header = Buffer.from(entry.id3Hex, "hex").subarray(0, 10);
  const frameSize = version === 2 ? 11 : 15;
  const frames = Buffer.from(entry.id3Hex, "hex").subarray(10);
  const dateKey = version === 2 ? "TDA" : "TDAT", timeKey = version === 2 ? "TIM" : "TIME";
  const cases = [
    { name: "year only", keep: [0], tags: { date: "2024" } },
    { name: "missing day/month", keep: [0, 2], tags: { date: "2024", [timeKey]: "1545" } },
    { name: "missing year", keep: [1, 2], tags: { [dateKey]: "2902", [timeKey]: "1545" } }
  ];
  for (const row of cases) {
    test(`bundled ffprobe preserves ID3v2.${version} ${row.name}`, async () => {
      const body = Buffer.concat(row.keep.map(index => frames.subarray(index * frameSize, (index + 1) * frameSize)));
      const id3 = Buffer.concat([header, body]);
      id3[9] = body.length;
      assert.deepEqual(await probe(id3.toString("hex"), "auto"), { format: { tags: row.tags } });
    });
  }
}
