import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 (e3a61e91030696348b56361bdf80ea358aef4a19)
// PCM16 results for 257 frames at 8000 Hz. Interleaved hashes retain speaker order:
// 3.0 = FL FR FC; 5.0(side) = FL FR FC SL SR; 7.1 = FL FR FC LFE BL BR SL SR.
for (const [inputLayout, inputChannels, outputLayout, outputChannels, hash] of [
  ["3.0", 3, "7.1", 8, "49f335d6bded9f4dc30f518b17fa379369139ff34502078a30c928fa2c8a6918"],
  ["5.0(side)", 5, "7.1", 8, "5fde6b3ad465f1dbfacb70b96780a473d5580925fdff0e02fe75f28d2e19ed5d"],
  ["stereo", 2, "stereo", 2, "2e742b444e83876cba35f861c74d272cd78e19f99f7dcfb5d1fd11790abf269d"],
  ["stereo", 2, "quad", 4, "b8894b8c1da4a3ed960d6dbce45ed6a2d3f1eecf06d9b8fae186a91829346bbd"],
  ["stereo", 2, "5.1", 6, "1a5ec6b29608afde12a08c7b3a16b6bf5d977b4c454ab0f9ff59b22e79af7684"],
  ["stereo", 2, "5.1(side)", 6, "34e0497e15bc8641a4ea402f81ddf2b4ecb2d28d42d8869641c1814e32b417ac"],
  ["stereo", 2, "7.1", 8, "bfcc043ba260183cead42ea11c3f9387f4c36f0ea91ed5fe283f5d4dc1126ae7"]
] as const) {
  test(`bundled surround ${inputLayout} to ${outputLayout} matches native PCM and frame count`, async () => {
    const input = Buffer.alloc(257 * inputChannels * 2);
    for (let i = 0; i < 257; i++) {
      for (let c = 0; c < inputChannels; c++) {
        input.writeInt16LE(Math.round(4500 * Math.sin(i * (0.17 + c * 0.013) + c * 0.3)),
          (i * inputChannels + c) * 2);
      }
    }
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", String(inputChannels),
          "-channel_layout", inputLayout, "-i", "/in", "-af",
          `surround=chl_in=${inputLayout}:chl_out=${outputLayout}`, "-f", "s16le", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, 257 * outputChannels * 2);
      assert.ok(output.some(byte => byte !== 0));
      assert.equal(createHash("sha256").update(output).digest("hex"), hash);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await fs.destroy();
    }
  });
}
