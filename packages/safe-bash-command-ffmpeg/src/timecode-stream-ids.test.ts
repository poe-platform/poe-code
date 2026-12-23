import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseMp4, parseMp4Boxes } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

// Native FFmpeg 7.0.2: four 8x6 H.264 frames at 25 fps. Generated tmcd IDs
// follow the explicit video ID; 01:02:03:04 is the packet 00016b97.
const input = readFileSync(new URL("./fixtures/timecode-stream-ids.mp4", import.meta.url));

for (const [videoId, options, expectedIds] of [
  [1, ["-use_stream_ids_as_track_ids", "1"], [1, 2]],
  [41, ["-use_stream_ids_as_track_ids", "1"], [41, 42]],
  [100, ["-use_stream_ids_as_track_ids", "1"], [100, 101]],
  [41, ["-use_stream_ids_as_track_ids", "0"], [1, 2]],
  [41, [], [1, 2]],
  [41, ["-use_stream_ids_as_track_ids", "1", "-write_tmcd", "0"], [41]]
] as const) {
  it(`links generated timecode after video ID ${videoId}: ${options.join(" ")}`, async () => {
    const files = new Map<string, Uint8Array>([["/in.mp4", new Uint8Array(input)]]);
    let stderr = "";
    const result = await executeWithFiles(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-i", "/in.mp4", "-map", "0:v", "-c:v", "copy",
        "-timecode", "01:02:03:04", "-streamid", `0:${videoId}`, ...options, "/out.mp4"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, files);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(files.get("/in.mp4"), new Uint8Array(input));
    const bytes = files.get("/out.mp4")!;
    const tracks = parseMp4Boxes(bytes).find(box => box.type === "moov")!.children!
      .filter(box => box.type === "trak");
    // Read the physical IDs and the video's tref/tmcd, independently of probe
    // tag resolution, which previously accepted an invalid reference to ID 0.
    assert.deepEqual(tracks.map(track => {
      const header = Buffer.from(track.children!.find(box => box.type === "tkhd")!.payload);
      return header.readUInt32BE(header[0] === 1 ? 20 : 12);
    }), expectedIds);
    const reference = tracks[0]!.children!.find(box => box.type === "tref")?.children!
      .find(box => box.type === "tmcd");
    const output = parseMp4(bytes);
    assert.deepEqual(output.tracks[0]!.samples.map(sample => sample.data),
      parseMp4(new Uint8Array(input)).tracks[0]!.samples.map(sample => sample.data));
    if (expectedIds.length === 1) {
      assert.equal(reference, undefined);
    } else {
      assert.equal(Buffer.from(reference!.payload).readUInt32BE(), expectedIds[1]);
      const handler = tracks[1]!.children!.find(box => box.type === "mdia")!.children!
        .find(box => box.type === "hdlr")!;
      assert.equal(Buffer.from(handler.payload).toString("ascii", 8, 12), "tmcd");
      assert.deepEqual(output.tracks[1]!.samples.map(sample => Buffer.from(sample.data).toString("hex")), ["00016b97"]);
    }
  });
}
