import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Independent HEVC SEI payloads: type 137 (24 bytes), type 144 (4 bytes).
// FFprobe uses RGB order; the mastering payload stores G, B, R coordinates.
const hdr10 = [{
  side_data_type: "Mastering display metadata",
  red_x: "34000/50000", red_y: "16000/50000",
  green_x: "13250/50000", green_y: "34500/50000",
  blue_x: "7500/50000", blue_y: "3000/50000",
  white_point_x: "15635/50000", white_point_y: "16450/50000",
  min_luminance: "1/10000", max_luminance: "10000000/10000"
}, { side_data_type: "Content light level metadata", max_content: 1000, max_average: 400 }];

test("bundled ffprobe reports HEVC HDR10 per frame and keeps SDR free of HDR metadata", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createFfprobeCommand();
  try {
    for (const [file, interval, expectedFrames] of [
      ["hdr10-all-keyframes.mp4", false, 20],
      ["hdr10-all-keyframes.mp4", true, 1],
      ["hevc-main8.mp4", false, undefined]
    ] as const) {
      await writeFuseFile(fs, "/input.mp4", readFileSync(new URL(`./fixtures/hevc-profile/${file}`, import.meta.url)));
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await command.execute({
        command: "ffprobe", args: ["-v", "error", "-select_streams", "v:0",
          ...(interval ? ["-read_intervals", "%+#1"] : []), "-show_frames", "-show_streams", "-of", "json", "/input.mp4"],
        fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      const report = JSON.parse(Buffer.concat(stdout).toString());
      assert.equal(report.streams.length, 1);
      assert.equal(report.streams[0].codec_name, "hevc");
      assert.ok(report.frames.length > 0);
      if (expectedFrames !== undefined) assert.equal(report.frames.length, expectedFrames);
      for (const [index, frame] of report.frames.entries()) {
        const sideData = (frame.side_data_list ?? []).filter((row: { side_data_type: string }) =>
          hdr10.some(expected => expected.side_data_type === row.side_data_type));
        assert.deepEqual(sideData, expectedFrames === undefined ? [] : hdr10, `${file}, frame ${index}`);
        assert.equal(frame.stream_index, 0);
        if (expectedFrames !== undefined) assert.equal(frame.pts_time, (index / 10).toFixed(6));
      }
    }
  } finally {
    await fs.destroy();
  }
});
