import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 packets, including an unmatched final field at fractional rates.
for (const [rate, count, clock] of [["4", 6, "1/2"], ["7/3", 7, "6/7"], ["30000/1001", 9, "1001/15000"]] as const) {
  for (const [prefix, timestamps] of [
    ["", [0, 1, 2, 3]],
    ["setpts=2*PTS+3,", [2, 4, 6, 8]],
    ["setpts=PTS+floor(N/3),", [0, 2, 3, 4]]
  ] as const) {
    it(`uses the reduced weave encoder clock after ${prefix || "unmodified timing"} at ${rate} fps`, async t => {
      const input = Buffer.from(Array.from({ length: count * 256 }, (_, i) =>
        (41 * Math.floor(i / 256) + 17 * (i % 256)) % 256));
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs,
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "16x16",
          "-framerate", rate, "-i", "/in", "-vf", prefix + "weave", "-fps_mode", "passthrough",
          "-pix_fmt", "gray", "-bitexact", "-f", "framecrc", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const lines = new TextDecoder().decode(await readFuseFile(fs, "/out")).trimEnd().split("\n");
      assert.deepEqual(lines.filter(line => line.startsWith("#")), [
        `#tb 0: ${clock}`, "#media_type 0: video", "#codec_id 0: rawvideo",
        "#dimensions 0: 16x32", "#sar 0: 0/1"
      ]);
      const checksums = ["0x5353ff00", "0x7d8fff00", "0x9f8fff00", "0xb935ff00"];
      assert.deepEqual(lines.filter(line => !line.startsWith("#"))
        .map(line => line.split(",").map(value => value.trim())),
      timestamps.slice(0, Math.floor(count / 2)).map((pts, index) =>
        ["0", String(pts), String(pts), "1", "512", checksums[index]]));
    });
  }
}
