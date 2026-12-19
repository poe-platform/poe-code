import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// FFmpeg n7.0.2 pcmdec.c leaves codec_tag zero. The input crosses the
// default 4,096-sample boundary, preserving both packet and frame reporting.
for (const [format, width] of [["s16le", 2], ["mulaw", 1], ["alaw", 1], ["vidc", 1]] as const) {
  test(`bundled ffprobe reports no codec tag for headerless ${format}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.raw", new Uint8Array(4113 * width));
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", "-f", format,
          "-show_streams", "-show_format", "-show_packets", "-show_frames",
          "-count_packets", "-count_frames", "-of", "json", "/in.raw"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const probe = JSON.parse(stdout);
      assert.equal(probe.streams.length, 1);
      const stream = probe.streams[0];
      assert.equal(stream.codec_name, `pcm_${format}`);
      assert.equal(stream.codec_tag_string, "[0][0][0][0]");
      assert.equal(stream.codec_tag, "0x0000");
      assert.equal(stream.nb_read_packets, "2");
      assert.equal(stream.nb_read_frames, "2");
      assert.equal(probe.format.format_name, format);
      assert.deepEqual(probe.packets_and_frames.map((record: {
        type: string; pts: number; size?: string; nb_samples?: number;
      }) => [record.type, record.pts, record.size ?? record.nb_samples]), [
        ["packet", 0, String(4096 * width)], ["frame", 0, 4096],
        ["packet", 4096, String(17 * width)], ["frame", 4096, 17]
      ]);
    } finally {
      await fs.destroy();
    }
  });
}
