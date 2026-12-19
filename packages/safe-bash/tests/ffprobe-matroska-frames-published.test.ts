import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffprobeCommands } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe projections for the unchanged two-PCM-track Matroska fixture.
const audio = Array.from({ length: 8 }, (_, index) => index * 128)
  .flatMap(pts => [{ stream_index: 0, pts }, { stream_index: 1, pts }]);
const streams = [{ index: 0, nb_read_frames: "8" }, { index: 1, nb_read_frames: "8" }];
const limitedStreams = [{ index: 0, nb_read_frames: "2" }, { index: 1, nb_read_frames: "1" }];
const allFrames = [...audio.slice(0, 2), { media_type: "subtitle", pts: 100000 }, ...audio.slice(2)];

test("bundled ffprobe emits Matroska PCM frames in demux order with selected counts", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = readFileSync(new URL("./fixtures/ffprobe-matroska/attachments.mkv", import.meta.url));
  const shell = new Shell({ fs }).use(ffprobeCommands({ limits: {
    maxInputBytes: bytes.length, maxOutputBytes: 8192, timeoutMs: 10000
  } }));
  try {
    await writeFuseFile(fs, "/tracks.mkv", bytes);
    for (const [options, frames, counts] of [
      ["", allFrames, [...streams, { index: 2, nb_read_frames: "1" }, { index: 3 }]],
      ["-select_streams a", audio, streams],
      ["-select_streams a -read_intervals '%+#3'", audio.slice(0, 3), limitedStreams],
      ["-select_streams a -read_intervals '0.25%+#3'", audio.slice(2, 5), limitedStreams],
      ["-select_streams a:1", audio.filter(frame => frame.stream_index === 1), [streams[1]]],
      ["-select_streams a:1 -read_intervals '%+#3'", audio.filter(frame => frame.stream_index === 1).slice(0, 3),
        [{ index: 1, nb_read_frames: "3" }]]
    ] as const) {
      const result = await shell.exec(`ffprobe -v error ${options} -count_frames -show_entries frame=stream_index,pts:frame_side_data=:subtitle=media_type,pts:stream=index,nb_read_frames -of json /tracks.mkv`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const output = JSON.parse(result.stdout);
      assert.deepEqual(output.frames, frames, options);
      assert.deepEqual(output.streams, counts, options);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("bundled ffprobe retains decoded Matroska B-frame order", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ffprobeCommands());
  try {
    await writeFuseFile(fs, "/delayed.mkv", readFileSync(new URL("./fixtures/ffprobe-matroska/h264-b-frames.mkv", import.meta.url)));
    // Packet PTS are 0, 600, 200, 400, 800; decoded frames remain in presentation order.
    const result = await shell.exec("ffprobe -v error -count_frames -show_entries frame=pts:frame_side_data=:stream=nb_read_frames -of json /delayed.mkv");
    assert.equal(result.exitCode, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.deepEqual(output.frames.map((frame: { pts: number }) => frame.pts), [0, 200, 400, 600, 800]);
    assert.deepEqual(output.streams, [{ nb_read_frames: "5" }]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
