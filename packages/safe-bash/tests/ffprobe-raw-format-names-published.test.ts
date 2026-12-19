import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

const bytes = new Uint8Array(8226);
const mov = readFileSync(new URL("./fixtures/media/h264-preroll.mp4", import.meta.url));
for (const [format, longName, input] of [
  ["s16le", "PCM signed 16-bit little-endian", bytes],
  ["alaw", "PCM A-law", bytes],
  ["vidc", "PCM Archimedes VIDC", bytes],
  ["mov", "QuickTime / MOV", mov]
] as const) for (const target of ["/in.raw", "pipe:0"]) {
  test(`bundled ffprobe reports the ${format} demuxer name from ${target}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.raw", input);
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", "-f", format,
          "-show_streams", "-show_format", "-show_packets", "-show_frames",
          "-count_packets", "-count_frames", "-of", "json", target],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          assert.equal(target, "pipe:0", "file input must not consume stdin");
          for (let offset = 0; offset < input.length; offset += 71) yield input.subarray(offset, offset + 71);
        } },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const probe = JSON.parse(stdout);
      assert.equal(probe.format.format_long_name, longName);
      if (format === "s16le") {
        assert.equal(probe.format.format_name, "s16le");
        assert.equal(probe.streams[0].nb_read_packets, "2");
        assert.equal(probe.streams[0].nb_read_frames, "2");
        assert.deepEqual(probe.packets_and_frames.map((record: {
          type: string; pts: number; size?: string; nb_samples?: number;
        }) => [record.type, record.pts, record.size ?? record.nb_samples]), [
          ["packet", 0, "8192"], ["frame", 0, 4096],
          ["packet", 4096, "34"], ["frame", 4096, 17]
        ]);
      }
    } finally {
      await fs.destroy();
    }
  });
}
