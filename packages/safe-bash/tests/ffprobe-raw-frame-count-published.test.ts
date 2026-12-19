import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

for (const count of [false, true]) {
  test(`bundled ffprobe keeps raw PCM declared and counted frames separate, count=${count}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.raw", new Uint8Array(8226));
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", "-f", "s16le",
          "-show_streams", "-show_format", "-show_packets", "-show_frames",
          ...(count ? ["-count_packets", "-count_frames"] : []), "-of", "json", "/in.raw"],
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
      assert.equal(Object.hasOwn(stream, "nb_frames"), false);
      assert.equal(stream.nb_read_packets, "2");
      assert.equal(stream.nb_read_frames, "2");
      assert.equal(stream.channel_layout, "mono");
      const frames = probe.packets_and_frames.filter((record: { type: string }) => record.type === "frame");
      assert.deepEqual(frames.map((frame: { channels: number; channel_layout?: string }) =>
        [frame.channels, frame.channel_layout]), [[1, "mono"], [1, "mono"]]);
      assert.deepEqual(probe.packets_and_frames.map((record: {
        type: string; pts: number; size?: string; nb_samples?: number;
      }) => [record.type, record.pts, record.size ?? record.nb_samples]), [
        ["packet", 0, "8192"], ["frame", 0, 4096],
        ["packet", 4096, "34"], ["frame", 4096, 17]
      ]);
    } finally {
      await fs.destroy();
    }
  });
}
