import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 5.1.4 result: an unknown ilst key is omitted by default.
// The same input contains zzzz=Studio, available only with export_all enabled.
const bytes = readFileSync(new URL("./fixtures/ffprobe-m4a-unknown-ilst.m4a", import.meta.url));

for (const explicit of [false, true]) {
  for (const exportAll of [undefined, "0", "1"]) {
    test(`bundled FFprobe unknown M4A ilst: explicit=${explicit}, export_all=${exportAll ?? "default"}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/in.mp4", bytes);
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand({ limits: {
        maxInputBytes: bytes.length, maxOutputBytes: 8192
      } }).execute({
        command: "ffprobe", args: ["-v", "error", ...(explicit ? ["-f", "mov"] : []),
          ...(exportAll === undefined ? [] : ["-export_all", exportAll]),
          "-show_entries", "format_tags=xmp,zzzz", "-of", "json", "/in.mp4"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(JSON.parse(stdout), {
        format: { tags: exportAll === "1" ? { zzzz: "Studio" } : {} }
      });
    });
  }
}
