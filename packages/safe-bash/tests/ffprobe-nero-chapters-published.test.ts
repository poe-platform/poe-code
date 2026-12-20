import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import fixtures from "./fixtures/nero-chapters/expected.json" with { type: "json" };

// Recorded FFprobe 5.1.4 chapters from AAC files with moov/udta/chpl and no chapter track.
// The v1 precision fixture adds four reserved bytes to the v0 full-box header.
// The rounding fixture retains recorded ties and adds one-tick controls around 25, 75, 95 and 125.
for (const fixture of fixtures) for (const explicit of [false, true]) {
  test(`bundled ffprobe Nero chapters: ${fixture.file}, explicit=${explicit}`, async () => {
    const input = readFileSync(new URL(`./fixtures/nero-chapters/${fixture.file}`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.m4a", input);
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand({ limits: {
        maxInputBytes: input.length, maxOutputBytes: 8192, timeoutMs: 1000
      } }).execute({
        command: "ffprobe", args: ["-v", "error", ...(explicit ? ["-f", "mov"] : []),
          "-show_entries", "chapter=id,start,end,time_base,start_time,end_time:chapter_tags=title",
          "-of", "json", "/in.m4a"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(JSON.parse(stdout), { chapters: fixture.chapters });
    } finally { await fs.destroy(); }
  });
}
