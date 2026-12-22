import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings for three PCM16 frames: 1000 * channel + 17 * frame - 4000.
// Mapping channels 0 and 1 retains these bytes even with an eight-channel input.
const pcm = Buffer.from("60f048f471f059f482f06af4", "hex");
for (const channels of [2, 8]) {
  for (const [layout, name] of [
    ["downmix", "downmix"], ["DL+DR", "downmix"],
    ["stereo", "stereo"], ["FC+LFE", "2 channels (FC+LFE)"]
  ] as const) {
    test(`bundled ffmpeg reports ${layout} after mapping ${channels} input channels`, async () => {
      const input = Buffer.alloc(3 * channels * 2);
      for (let frame = 0; frame < 3; frame++) {
        for (let channel = 0; channel < channels; channel++) {
          input.writeInt16LE(1000 * channel + 17 * frame - 4000, (frame * channels + channel) * 2);
        }
      }
      const fs = createMemoryFuseFileSystem();
      let reserved = 0;
      try {
        await writeFuseFile(fs, "/in", input);
        for (const [format, algorithm, hash] of [
          ["framecrc", "", "0x31c6080a"],
          ["framehash", "SHA256", "de2af978d858c804b5d518f593ae43c58b241df63fbff7f864f92a04aae184f4"],
          ["framemd5", "MD5", "42ee66596727b155cc81c2f08b97a410"],
          ["s16le", "", ""]
        ] as const) {
          let stderr = "";
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg", args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000",
              "-ac", String(channels), "-i", "/in", "-af", `channelmap=0|1:${layout}`,
              "-c:a", "pcm_s16le", "-bitexact", "-f", format, "/out"],
            fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
            memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, "");
          const expected = format === "s16le" ? pcm : Buffer.from([
            ...(format === "framecrc" ? [] : ["#format: frame checksums", "#version: 2", `#hash: ${algorithm}`]),
            "#tb 0: 1/8000", "#media_type 0: audio", "#codec_id 0: pcm_s16le", "#sample_rate 0: 8000",
            `#channel_layout_name 0: ${name}`,
            ...(format === "framecrc" ? [] : ["#stream#, dts,        pts, duration,     size, hash"]),
            `0,          0,          0,        3,       12, ${hash}`, ""
          ].join("\n"));
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected, format);
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
          assert.equal(reserved, 0);
        }
      } finally { await fs.destroy(); }
    });
  }
}
