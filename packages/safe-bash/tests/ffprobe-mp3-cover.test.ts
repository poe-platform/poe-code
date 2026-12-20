import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe projections: one 16x8 JPEG APIC picture, eight MPEG frames.
const bytes = readFileSync(new URL("../../safe-bash-command-ffprobe/src/fixtures/mp3-jpeg-cover.mp3", import.meta.url));
test("bundled FFprobe discovers and enumerates the MP3 front cover", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in.mp3", bytes);
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", args: ["-v", "error", "-select_streams", "v", "-count_packets", "-count_frames",
      "-show_entries", "stream=index,codec_name,width,height,nb_read_packets,nb_read_frames:stream_disposition=attached_pic:stream_tags=title,comment:packet=stream_index,size,flags:frame=stream_index,width,height",
      "-of", "json", "/in.mp3"],
    fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const report = JSON.parse(stdout);
  assert.deepEqual(report.streams, [{ index: 1, codec_name: "mjpeg", width: 16, height: 8,
    nb_read_frames: "1", nb_read_packets: "1", disposition: { attached_pic: 1 },
    tags: { title: "Front", comment: "Cover (front)" } }]);
  assert.deepEqual(report.packets_and_frames, [
    { type: "packet", stream_index: 1, size: "270", flags: "K__" },
    { type: "frame", stream_index: 1, width: 16, height: 8 }
  ]);
});
