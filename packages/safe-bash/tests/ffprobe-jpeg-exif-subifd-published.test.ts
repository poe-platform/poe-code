import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import fixture from "./fixtures/jpeg-exif-subifd.json" with { type: "json" };

// Recorded FFprobe 5.1.4 output: TIFF IFD0 points to the Exif IFD at offset 26.
// Keep the original numeric padding and unreduced rational values.
for (const [sampling, hex] of Object.entries(fixture.images)) {
  test(`bundled ffprobe reads JPEG ${sampling} Exif subdirectories in both byte orders`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const jpeg = Buffer.from(hex, "hex");
    for (const entry of [...fixture.cases, { name: "plain", app1: "", tags: undefined }]) {
      const bytes = Buffer.concat([jpeg.subarray(0, 2), Buffer.from(entry.app1, "hex"), jpeg.subarray(2)]);
      await writeFuseFile(fs, "/in.jpg", bytes);
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand({ limits: {
        maxInputBytes: bytes.length, maxOutputBytes: 8192
      } }).execute({
        command: "ffprobe", args: ["-v", "error", "-show_entries", "frame=width,height:frame_tags", "-of", "json", "/in.jpg"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(part) { stdout += new TextDecoder().decode(part); } },
        stderr: { async write(part) { stderr += new TextDecoder().decode(part); } }
      });
      assert.equal(result.exitCode, 0, `${entry.name}: ${stderr}`);
      assert.equal(stderr, "", entry.name);
      assert.deepEqual(JSON.parse(stdout), { frames: [{ width: 16, height: 8,
        ...(entry.tags ? { tags: entry.tags } : {})
      }] }, entry.name);
    }
  });
}
