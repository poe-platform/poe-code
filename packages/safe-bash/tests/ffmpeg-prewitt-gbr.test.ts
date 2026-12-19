import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// Three 4x4 GBRAP frames and byte-exact FFmpeg 5.1.4 (@ffmpeg/core 0.12.10)
// output for prewitt=planes=15:scale=0.5:delta=3, recorded independently.
const source = Buffer.from(
  "003c86de44b83aca6814ce966c5042424783cd258bff8111af5b15ddb39789898eca146cd246c858f6a25c24faded0d0d5115bb3198d0f9f3de9a36b412517171d59a3fb61d557e78531ebb3896d5f5f64a0ea42a81c9e2ecc7832fad0b4a6a6abe73189ef63e57513bf794117fbededf22e78d036aa2cbc5a06c0885e4234343a76c0187ef27404a24e08d0a68a7c7c81bd075fc539bb4be9954f17edd1c3c3c8044ea60c80029230dc965e34180a0a0f4b95ed53c749d97723dda57b5f5151", "hex");
const filtered = Buffer.from(
  "033c66bf0f869f625728888e412a639f033cffc70f406967576d41864198476a034a20470fa16938af929b984198c1ea034a66bf8f4872625728868ec5a9e29f033c66bf0f869f625728888e412a639f033c20c70f402467af929e864198476a034a2047774069382f9e9b9841ffc1ea034a66bf77409f625728888e412a639f033cffc70f406967576d41864198476a034a20470fa16938af929b984198c1ea034a66bf8f4872625728868ec5a9e29f033c66bf0f869f625728888e412a639f", "hex");

for (const [format, planes] of [
  ["gbrp", 2], ["gbrap", 1], ["gbrap", 8], ["gbrp", 0], ["gbrap", 0]
] as const) {
  test(`bundled ffmpeg prewitt selects native ${format} planes=${planes}`, async () => {
    const channels = format === "gbrp" ? 3 : 4;
    const input: Uint8Array[] = [];
    const expected: Uint8Array[] = [];
    for (let frame = 0; frame < 3; frame++) {
      for (let plane = 0; plane < channels; plane++) {
        const offset = (frame * 4 + plane) * 16;
        input.push(source.subarray(offset, offset + 16));
        expected.push((planes & (1 << plane) ? filtered : source).subarray(offset, offset + 16));
      }
    }
    const bytes = Buffer.concat(input);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", bytes);
      const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
      const result = await shell.exec(`ffmpeg -v error -y -f rawvideo -pixel_format ${format} -video_size 4x4 -framerate 4 -i /in -vf prewitt=planes=${planes}:scale=0.5:delta=3 -fps_mode passthrough -pix_fmt ${format} -f rawvideo /out`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.concat(expected));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), bytes);
    } finally {
      await fs.destroy();
    }
  });
}
