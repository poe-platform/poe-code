import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg n7.0.2 output for independently encoded H.264 inputs.
// Global encoder versions and global tag order are intentionally unspecified.
for (const [format, denominator, streamTags] of [
  ["mp4", 1000, ["language=fra", "handler_name=VideoHandler", "vendor_id=[0][0][0][0]", "encoder=Lavc59.37.100 libx264"]],
  ["mkv", 1000000000, ["language=fra", "ENCODER=Lavc59.37.100 libx264", "HANDLER_NAME=VideoHandler", "VENDOR_ID=[0][0][0][0]", "DURATION=00:00:00.500000000"]]
] as const) {
  test(`bundled ffmpeg exports the mapped ${format} video tags before existing chapters`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", readFileSync(new URL(`./fixtures/ffmetadata-streams/input.${format}`, import.meta.url)));
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "info", "-y", "-i", "/in", "-map", "0:v:0", "-c:v", "copy", "-f", "ffmetadata", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const lines = new TextDecoder().decode(await readFuseFile(fs, "/out")).trimEnd().split("\n");
      assert.equal(lines[0], ";FFMETADATA1");
      const stream = lines.indexOf("[STREAM]");
      assert.ok(stream > 0, "mapped output stream is missing");
      assert.ok(lines.slice(1, stream).includes("title=Chapter fixture"));
      assert.deepEqual(lines.slice(stream), [
        "[STREAM]", ...streamTags,
        "[CHAPTER]", `TIMEBASE=1/${denominator}`, "START=0", `END=${denominator / 5}`, "title=Opening",
        "[CHAPTER]", `TIMEBASE=1/${denominator}`, `START=${denominator / 5}`, `END=${denominator / 2}`, "title=Closing"
      ]);
    } finally {
      await fs.destroy();
    }
  });
}
