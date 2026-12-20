import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// FFprobe reference results for Core Audio labels in AIFF CHAN descriptions.
// Each fixture has 16 silent PCM16 frames at 8 kHz; tag and bitmap are zero.
for (const [labels, layout] of [
  [[3], "mono"],
  [[1, 2], "stereo"],
  [[1, 2, 3], "3.0"],
  [[1, 2, 4], "2.1"],
  [[1, 2, 5, 6], "quad"],
  [[1, 2, 3, 4, 5, 6], "5.1"],
  [[1, 2, 3, 4, 10, 11], "5.1(side)"],
  [[2, 1], "2 channels (FR+FL)"]
] as const) {
  test(`bundled ffprobe preserves AIFF channel descriptions: ${layout}`, async () => {
    const header = Buffer.from("464f524d0000000041494646434f4d4d000000120000000000100010400bfa00000000000000", "hex");
    header.writeUInt16BE(labels.length, 20);
    const chan = Buffer.alloc(20 + labels.length * 20);
    chan.write("CHAN");
    chan.writeUInt32BE(chan.length - 8, 4);
    chan.writeUInt32BE(labels.length, 16);
    labels.forEach((label, index) => chan.writeUInt32BE(label, 20 + index * 20));
    const sound = Buffer.alloc(16 + labels.length * 16 * 2);
    sound.write("SSND");
    sound.writeUInt32BE(sound.length - 8, 4);
    const bytes = Buffer.concat([header, chan, sound]);
    bytes.writeUInt32BE(bytes.length - 8, 4);

    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.aiff", bytes);
      const command = createFfprobeCommand({ limits: { maxInputBytes: bytes.length, maxOutputBytes: 8192 } });
      for (const countFrames of [false, true]) {
        let stdout = "", stderr = "";
        const result = await command.execute({
          command: "ffprobe", args: ["-v", "error", "-f", "aiff", ...(countFrames ? ["-count_frames"] : []),
            "-show_entries", "stream=channels,channel_layout", "-of", "json", "/in.aiff"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.deepEqual(JSON.parse(stdout).streams, [{ channels: labels.length, channel_layout: layout }]);
      }
    } finally {
      await fs.destroy();
    }
  });
}
