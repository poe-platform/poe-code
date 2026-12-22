import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: three stereo PCM16 frames, sample = 1000*c + 17*f - 4000.
// The eight-channel identity map checksums are calculated from the same PCM formula.
const checksums = {
  framecrc: ["0x31c6080a", "0x3fa01680"],
  framehash: ["de2af978d858c804b5d518f593ae43c58b241df63fbff7f864f92a04aae184f4",
    "70f918a7d69fad075eeb61acd1a3091b6ade1ab97454a8beee230dd017500914"],
  framemd5: ["42ee66596727b155cc81c2f08b97a410", "b066936eabc982c681014c40571f08d4"]
};

for (const [channels, layout, name] of [
  [2, "FL@left+FR@right", "2 channels (FL@left+FR@right)"],
  [2, "FR+FL", "2 channels (FR+FL)"],
  [2, "FR+FR", "2 channels (FR+FR)"],
  [2, "stereo", "stereo"],
  [2, "FC+LFE", "2 channels (FC+LFE)"],
  [8, "FR+FL+FC+LFE+BL+BR+SL+SR", "8 channels (FR+FL+FC+LFE+BL+BR+SL+SR)"]
] as const) {
  for (const [format, hashes] of Object.entries(checksums)) {
    test(`bundled channelmap preserves ${layout} in ${format}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.alloc(3 * channels * 2);
      for (let frame = 0; frame < 3; frame++) {
        for (let channel = 0; channel < channels; channel++) {
          input.writeInt16LE(1000 * channel + 17 * frame - 4000, (frame * channels + channel) * 2);
        }
      }
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", String(channels), "-i", "/in",
          "-af", `channelmap=${Array.from({ length: channels }, (_, i) => i).join("|")}:${layout}`,
          "-c:a", "pcm_s16le", "-f", format, "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const lines = Buffer.from(await readFuseFile(fs, "/out")).toString().trim().split("\n");
      assert.equal(lines.find(line => line.startsWith("#channel_layout_name")), `#channel_layout_name 0: ${name}`);
      assert.ok(lines.includes("#tb 0: 1/8000"));
      assert.ok(lines.includes("#sample_rate 0: 8000"));
      assert.deepEqual(lines.filter(line => !line.startsWith("#")), [
        `0,          0,          0,        3,       ${input.length}, ${hashes[channels === 2 ? 0 : 1]}`
      ]);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    });
  }
}
