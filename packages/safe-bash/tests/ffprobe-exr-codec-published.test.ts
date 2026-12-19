import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded uncompressed grayscale EXR inputs with half and float samples.
for (const [sampleType, inputHex] of [
  [
    "1",
    "762f3101020000006368616e6e656c730063686c697374001300000059000100000000000000010000000100000000636f6d7072657373696f6e00636f6d7072657373696f6e0001000000006461746157696e646f7700626f783269001000000000000000000000000300000001000000646973706c617957696e646f7700626f7832690010000000000000000000000003000000010000006c696e654f72646572006c696e654f72646572000100000000706978656c417370656374526174696f00666c6f617400040000000000803f73637265656e57696e646f7743656e746572007632660008000000000000000000000073637265656e57696e646f77576964746800666c6f617400040000000000803f002501000000000000350100000000000000000000080000000000002c0030003201000000080000000000002c00300032"
  ],
  [
    "2",
    "762f3101020000006368616e6e656c730063686c697374001300000059000200000000000000010000000100000000636f6d7072657373696f6e00636f6d7072657373696f6e0001000000006461746157696e646f7700626f783269001000000000000000000000000300000001000000646973706c617957696e646f7700626f7832690010000000000000000000000003000000010000006c696e654f72646572006c696e654f72646572000100000000706978656c417370656374526174696f00666c6f617400040000000000803f73637265656e57696e646f7743656e746572007632660008000000000000000000000073637265656e57696e646f77576964746800666c6f617400040000000000803f0025010000000000003d010000000000000000000010000000000000000000803d0000003e0000403e0100000010000000000000000000803d0000003e0000403e"
  ]
] as const) {
  test(`bundled ffprobe reports OpenEXR codec and transfer metadata for sample type ${sampleType}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in.exr", Buffer.from(inputHex, "hex"));
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", args: ["-v", "error", "-show_entries",
        "stream=codec_name,codec_long_name,color_transfer:frame=color_transfer", "-of", "json", "/in.exr"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(JSON.parse(stdout), {
      programs: [], stream_groups: [],
      frames: [{ color_transfer: "linear" }],
      streams: [{ codec_name: "exr", codec_long_name: "OpenEXR image", color_transfer: "linear" }]
    });
  });
}
