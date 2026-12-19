import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Four silent PCM16 frames at 8 kHz, with explicit Core Audio mono/stereo tags.
for (const format of ["aiff", "caf"]) for (const channels of [1, 2]) {
  for (const tagged of [true, false]) for (const route of ["file", "stdin"]) {
    test(`bundled ffprobe retains ${format} ${channels}-channel frame layout (tagged=${tagged}, ${route})`, async () => {
      const tag = channels === 1 ? 0x00640001 : 0x00650002;
      const layout = channels === 1 ? "mono" : "stereo";
      let bytes: Buffer;
      if (format === "aiff") {
        const header = Buffer.from("464f524d0000000041494646434f4d4d000000120002000000040010400bfa00000000000000", "hex");
        header.writeUInt16BE(channels, 20);
        const chan = tagged ? Buffer.from("4348414e0000000c000000000000000000000000", "hex") : Buffer.alloc(0);
        if (tagged) chan.writeUInt32BE(tag, 8);
        const data = Buffer.concat([Buffer.from("53534e44000000000000000000000000", "hex"), Buffer.alloc(channels * 8)]);
        data.writeUInt32BE(8 + channels * 8, 4);
        bytes = Buffer.concat([header, chan, data]);
        bytes.writeUInt32BE(bytes.length - 8, 4);
      } else {
        const header = Buffer.from("636166660001000064657363000000000000002040bf4000000000006c70636d0000000000000004000000010000000200000010", "hex");
        header.writeUInt32BE(channels * 2, 36);
        header.writeUInt32BE(channels, 44);
        const chan = tagged ? Buffer.from("6368616e000000000000000c000000000000000000000000", "hex") : Buffer.alloc(0);
        if (tagged) chan.writeUInt32BE(tag, 12);
        const data = Buffer.concat([Buffer.from("64617461000000000000000000000000", "hex"), Buffer.alloc(channels * 8)]);
        data.writeBigUInt64BE(BigInt(4 + channels * 8), 4);
        bytes = Buffer.concat([header, chan, data]);
      }
      const fs = createMemoryFuseFileSystem();
      try {
        const filename = `/input.${format}`;
        if (route === "file") await writeFuseFile(fs, filename, bytes);
        for (const mode of ["full", "selected"]) {
          let stdout = "", stderr = "";
          const result = await createFfprobeCommand().execute({
            command: "ffprobe", args: ["-v", "error", "-count_frames",
              ...(mode === "full" ? ["-show_frames", "-show_streams"] : ["-show_entries",
                "frame=channels,channel_layout:stream=channels,channel_layout,nb_read_frames"]),
              "-of", "json", route === "file" ? filename : "pipe:0"],
            fs, cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: { async *[Symbol.asyncIterator]() {
              if (route === "stdin") for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
            } },
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, "");
          const { frames, streams } = JSON.parse(stdout);
          assert.equal(frames.length, 1);
          assert.equal(streams.length, 1);
          assert.equal(streams[0].nb_read_frames, "1");
          for (const row of [frames[0], streams[0]]) {
            assert.equal(row.channels, channels);
            if (tagged) assert.equal(row.channel_layout, layout);
            else assert.equal(Object.hasOwn(row, "channel_layout"), false);
          }
          if (mode === "selected") assert.deepEqual(frames, [{ channels, ...(tagged ? { channel_layout: layout } : {}) }]);
          else assert.equal(frames[0].nb_samples, 4);
        }
      } finally { await fs.destroy(); }
    });
  }
}
