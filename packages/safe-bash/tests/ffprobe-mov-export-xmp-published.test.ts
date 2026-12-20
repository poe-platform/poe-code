import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 5.1.4 expectations; newer versions also emit stream_groups.
// The AAC fixture has an XMP_ atom directly under moov/udta.
const input = readFileSync(new URL("./fixtures/ffprobe-mov-export-xmp.mp4", import.meta.url));

for (const explicit of [false, true]) for (const enabled of [undefined, "0", "1"]) {
  test(`bundled ffprobe MOV export_xmp=${enabled ?? "default"}, explicit=${explicit}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.mp4", input);
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand({ limits: {
        maxInputBytes: input.length, maxOutputBytes: 8192, timeoutMs: 1000
      } }).execute({
        command: "ffprobe", args: ["-v", "error", ...(explicit ? ["-f", "mov"] : []),
          ...(enabled === undefined ? [] : ["-export_xmp", enabled]),
          "-show_entries", "format_tags=xmp,zzzz:stream=index,codec_name", "-of", "json", "/in.mp4"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(JSON.parse(stdout), {
        programs: [], stream_groups: [], streams: [{ index: 0, codec_name: "aac" }],
        format: { tags: enabled === "1" ? { xmp: '<x:xmpmeta xmlns:x="adobe:ns:meta/">Studio</x:xmpmeta>' } : {} }
      });
    } finally { await fs.destroy(); }
  });
}
