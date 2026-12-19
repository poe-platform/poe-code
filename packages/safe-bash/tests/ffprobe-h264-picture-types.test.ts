import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Independently encoded H264 B pictures. FFmpeg 7.0.2 showinfo and the
// length-prefixed slice headers agree on these types in presentation order.
const pictureTypes = ["I", "B", "B", "P", "B", "P"];

for (const [fixture, start] of [
  ["ffmpeg-edit-h264", 0], ["ffmpeg-noedit-h264", 200], ["ffprobe-signed-h264", 0]
] as const) {
  test(`bundled FFprobe reports decoded H264 picture types: ${fixture}`, async () => {
    const input = readFileSync(new URL(`./fixtures/${fixture}.mp4`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.mp4", input);
      for (const mixed of [false, true]) {
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          args: ["-v", "error", "-show_frames", ...(mixed ? ["-show_packets"] : []),
            "-show_entries", "frame=pts,pict_type,key_frame", "-of", "json", "/in.mp4"],
          stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const report = JSON.parse(stdout);
        const frames = mixed
          ? report.packets_and_frames.filter((row: { type: string }) => row.type === "frame")
          : report.frames;
        assert.deepEqual(frames.map((frame: { pts: number; pict_type: string; key_frame: number }) =>
          [frame.pts, frame.pict_type, frame.key_frame]),
        pictureTypes.map((type, index) => [start + index * 100, type, index === 0 ? 1 : 0]));
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mp4")), input);
    } finally { await fs.destroy(); }
  });
}
