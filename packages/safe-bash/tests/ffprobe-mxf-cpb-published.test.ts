import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import fixture from "./fixtures/ffmpeg-matroska-copy.json" with { type: "json" };

// MPEG-2 sequence header: VBV base 3, extension 0 => 3 * 16384 bits.
// The unspecified bitrate sentinel leaves the CPB rates at zero.
const cpb = {
  side_data_type: "CPB properties", max_bitrate: 0, min_bitrate: 0,
  avg_bitrate: 0, buffer_size: 49152, vbv_delay: -1
};

for (const lowDelay of [false, true]) {
  test(`bundled FFprobe exposes MXF CPB stream metadata with low_delay=${Number(lowDelay)}`, async t => {
    const bytes = Buffer.from(fixture.mpeg2MxfHex, "hex");
    // low_delay is bit 7 of the final sequence-extension byte in each packet.
    for (const offset of [6185, 7209]) {
      assert.equal(bytes[offset], 0);
      if (lowDelay) bytes[offset] = 0x80;
    }
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", bytes);
    for (const [entries, expected] of [
      ["stream=codec_name:stream_side_data", { codec_name: "mpeg2video", side_data_list: [cpb] }],
      ["stream=:stream_side_data=buffer_size,vbv_delay", { side_data_list: [{ buffer_size: 49152, vbv_delay: -1 }] }],
      ["stream=codec_name:stream_side_data=", { codec_name: "mpeg2video", side_data_list: [{}] }]
    ] as const) {
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({ command: "ffprobe", fs,
        args: ["-v", "error", "-show_streams", "-show_packets", "-show_entries",
          `${entries}:stream_disposition=:stream_tags=:packet=stream_index:packet_side_data`, "-of", "json", "/in"],
        cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(),
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const report = JSON.parse(stdout);
      assert.deepEqual(report.streams, [expected]);
      // Global CPB belongs to the stream, never the copied packets.
      assert.deepEqual(report.packets, [{ stream_index: 0 }, { stream_index: 0 }]);
    }
  });
}
