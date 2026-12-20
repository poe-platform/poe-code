import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import neroFixtures from "./fixtures/nero-chapters/expected.json" with { type: "json" };

// Recorded FFprobe fields: Nero v0/v1 headers and a referenced QuickTime text track.
const fixtures = [
  ...neroFixtures.filter(({ file }) => file === "v0-plain.m4a" || file === "v1-precision.m4a")
    .map(({ file, chapters }) => ({ file: `nero-chapters/${file}`, streams: 1,
      chapters: chapters.map(({ id, time_base, start, end }) => ({ id, time_base, start, end })) })),
  { file: "quicktime-chapters.mp4", streams: 2, chapters: [
    { id: 0, time_base: "1/48000", start: 0, end: 48000 },
    { id: 1, time_base: "1/48000", start: 48000, end: 144000 }
  ] }
];

for (const fixture of fixtures) for (const explicit of [false, true]) {
  for (const ignore of ["0", "1"]) for (const selection of ["chapter=id,start,end,time_base", "format=nb_streams"]) {
    test(`bundled ffprobe ignore_chapters=${ignore}: ${fixture.file}, mov=${explicit}, ${selection}`, async () => {
      const input = readFileSync(new URL(`./fixtures/${fixture.file}`, import.meta.url));
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in.m4a", input);
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand({ limits: {
          maxInputBytes: input.length, maxOutputBytes: 8192, timeoutMs: 1000
        } }).execute({
          command: "ffprobe", args: ["-v", "error", ...(explicit ? ["-f", "mov"] : []),
            "-ignore_chapters", ignore, "-show_entries", selection, "-of", "json", "/in.m4a"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.deepEqual(JSON.parse(stdout), selection === "format=nb_streams"
          ? { format: { nb_streams: fixture.streams } }
          : { chapters: ignore === "1" ? [] : fixture.chapters });
      } finally { await fs.destroy(); }
    });
  }
}
