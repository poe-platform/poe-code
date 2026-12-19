import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

const input = readFileSync(new URL("./fixtures/ffprobe-matroska/attachments.mkv", import.meta.url));
const subtitle = { media_type: "subtitle", pts: 100000 };
// Recorded @ffmpeg/core 0.12.10 projections, including empty audio frame objects.
for (const selected of [false, true]) {
  for (const [interval, frames] of [
    ["", [{}, {}, subtitle, ...Array.from({ length: 14 }, () => ({}))]],
    ["%+#3", [{}, {}, subtitle]],
    ["0.25%+#3", [subtitle, {}, {}]],
    ["0%+#1,0%+#1", [{}, {}]]
  ] as const) test(`bundled subtitle-only frames: selection=${selected}, interval=${interval}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/tracks.mkv", input);
    let output = "", diagnostic = "", reserved = 0;
    const result = await createFfprobeCommand({ limits: {
      maxInputBytes: 33089, maxOutputBytes: 8192
    } }).execute({
      command: "ffprobe", args: ["-v", "error", "-count_frames", "-show_entries", "subtitle=pts,media_type",
        "-of", "json", ...(selected ? ["-select_streams", "s"] : []),
        ...(interval ? ["-read_intervals", interval] : []), "/tracks.mkv"],
      cwd: "/", env: {}, fs, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(JSON.parse(output).frames, selected
      ? interval === "0%+#1,0%+#1" ? [subtitle, subtitle] : [subtitle]
      : frames);
    assert.equal(reserved, 0);
  });
}
