import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import fixture from "./fixtures/ffprobe-webp-icc.json" with { type: "json" };

// Original VP8X chunks and expectations recorded with FFprobe 5.1.4.
// Store the shared 2576-byte profile once for lossy/lossless and EXIF combinations.
for (const [codec, image] of Object.entries(fixture.images)) {
  test(`bundled ffprobe reports ${codec} WebP ICC frame side data`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let plainStreams: unknown;
    for (const [metadata, exif] of [
      ["plain", undefined], ["icc", undefined], ...Object.entries(fixture.exif)
    ] as const) {
      const tagged = metadata !== "plain";
      const extended = Buffer.from(fixture.vp8x, "base64");
      extended[8] = (tagged ? 0x20 : 0) | (exif ? 0x08 : 0);
      const payload = Buffer.concat([
        Buffer.from("WEBP"), extended,
        ...(tagged ? [Buffer.from(fixture.icc, "base64")] : []),
        Buffer.from(image, "base64"),
        ...(exif ? [Buffer.from(exif, "base64")] : [])
      ]);
      const header = Buffer.alloc(8);
      header.write("RIFF");
      header.writeUInt32LE(payload.length, 4);
      const bytes = Buffer.concat([header, payload]);
      await writeFuseFile(fs, "/in.webp", bytes);
      const command = createFfprobeCommand({ limits: { maxInputBytes: bytes.length, maxOutputBytes: 8192 } });
      for (const [entries, frame] of [
        ["frame=width,height:frame_side_data:stream", {
          width: 16, height: 8,
          ...(tagged ? { side_data_list: [{ side_data_type: "ICC profile", size: 2576 }] } : {})
        }],
        ["frame=width:frame_tags", {
          width: 16, ...(exif ? { tags: { Make: "Studio" } } : {}),
          ...(tagged ? { side_data_list: [{}] } : {})
        }]
      ] as const) {
        let stdout = "", stderr = "";
        const result = await command.execute({
          command: "ffprobe", args: ["-v", "error", "-show_entries", entries, "-of", "json", "/in.webp"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const report = JSON.parse(stdout);
        assert.deepEqual(report.frames, [frame], `${metadata}: ${entries}`);
        if (report.streams) {
          if (!tagged) plainStreams = report.streams;
          assert.deepEqual(report.streams, plainStreams, "ICC and EXIF must not change stream fields");
          assert.equal(report.streams[0].side_data_list, undefined);
        }
      }
    }
  });
}
