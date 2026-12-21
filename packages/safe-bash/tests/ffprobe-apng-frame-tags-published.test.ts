import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import fixtures from "./fixtures/ffprobe-apng-frame-tags.json" with { type: "json" };

// Recorded FFprobe 7.0.2: pre-animation tEXt appears on frame zero only.
// The companion APNG gamma suite covers the same ownership rule for gAMA.
for (const fixture of fixtures) {
  for (const plain of [false, true]) {
    test(`bundled ffprobe retains first-frame APNG text: ${fixture.name}, plain=${plain}`, async t => {
      const source = Buffer.from(fixture.inputHex, "hex");
      // Remove the complete tEXt chunk immediately after IHDR for the control.
      const bytes = plain ? Buffer.concat([source.subarray(0, 33), source.subarray(57)]) : source;
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/clip.png", bytes);
      const command = createFfprobeCommand({ limits: { maxInputBytes: bytes.length, maxOutputBytes: 8192 } });
      let stdout = "", stderr = "";
      const result = await command.execute({
        command: "ffprobe",
        args: ["-v", "error", "-count_packets", "-show_entries",
          "frame=sample_aspect_ratio,color_range,color_space,color_transfer,color_primaries:frame_tags", "-of", "json", "/clip.png"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(JSON.parse(stdout), {
        frames: Array.from({ length: fixture.frames }, (_, index) => ({
          color_range: "pc", color_space: "gbr",
          ...!plain && index === 0 ? { tags: { Title: "Summer" } } : {}
        }))
      });
    });
  }
}
