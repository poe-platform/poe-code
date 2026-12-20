import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe chapter fields: Nero chpl ticks and a QuickTime text track.
const fixtures = [
  {
    file: "nero-chapters.m4a",
    chapters: [
      { id: 0, time_base: "1/10000000", start: 125, end: 1234567 },
      { id: 1, time_base: "1/10000000", start: 1234567, end: 5012345 },
      { id: 2, time_base: "1/10000000", start: 5012345, end: 7200000 }
    ]
  },
  {
    file: "quicktime-chapters.mp4",
    chapters: [
      { id: 0, time_base: "1/48000", start: 0, end: 48000 },
      { id: 1, time_base: "1/48000", start: 48000, end: 144000 }
    ]
  }
];

for (const { file, chapters } of fixtures) {
  for (const format of [[], ["-f", "mov"]]) {
    test(`bundled FFprobe preserves chapter ticks: ${file}, ${format.length ? "mov" : "auto"}`, async () => {
      const bytes = readFileSync(new URL(`./fixtures/${file}`, import.meta.url));
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in.mp4", bytes);
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand({ limits: {
          maxInputBytes: bytes.length, maxOutputBytes: 8192, timeoutMs: 5000
        } }).execute({
          command: "ffprobe", args: ["-v", "error", ...format, "-show_entries",
            "chapter=id,start,end,time_base", "-of", "json", "/in.mp4"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.deepEqual(JSON.parse(stdout), { chapters });
      } finally { await fs.destroy(); }
    });
  }
}
