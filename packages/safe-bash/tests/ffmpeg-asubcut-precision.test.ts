import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4 (@ffmpeg/core 0.12.10): sixteen independent stereo frames.
const input = Buffer.from("a4703d0ad763c0bf1f85eb51b88ed0bf48e17a14ae87b3bf3e0ad7a3707dcabf2085eb51b81e99bf3e0ad7a370ddc3bfe07a14ae47e19b3f7b14ae47e17ababfb81e85eb5138b43ff6285c8fc275aabf5c8fc2f528bcc03f0014ae47e17a143f5c8fc2f5285cc73f0ad7a3703d8aaa3f5c8fc2f528fccd3f85eb51b81e85ba3fae47e17a144ed23fc2f5285c8fe2c33fae47e17a149ed53f1f85eb51b88ed2bf48e17a14ae87bbbf3e0ad7a3707dcebf90c2f5285c8facbf3e0ad7a370ddc7bf8014ae47e17a70bf3e0ad7a3703dc1bf703d0ad7a370a83f7b14ae47e13ab5bfb81e85eb5178b93fec51b81e85eb9fbf5c8fc2f5285cc33f14ae47e17a14953f", "hex");
const expected = Buffer.from("000000a0a6d9b6bf000000e06e15c7bf000000406ed8aabf000000a0bd45c2bf000000c0144b90bf000000204d00bbbf0000002012cb943f000000e03c89b1bf000000e0f6c8ac3f000000806a4ca0bf000000c07482b73f00000040fc8d723f000000c06246c03f000000c02ec8a43f00000060c1c1c43f000000e0868bb33f000000006133c93f000000c0439fbc3f000000e04b9bcd3f000000c04d8ac9bf00000080e4c0b4bf000000c000b5c4bf000000c03bb3a6bf00000040a7d3bfbf000000606d3280bf000000e07651b6bf0000002086e49c3f00000080b4c6a9bf000000c0c464b03f00000080e6498cbf00000060b27cb93f00000080dcf3963f", "hex");

for (const graph of [false, true]) test(`bundled asubcut preserves negotiated float arithmetic in float64 output (graph=${graph})`, async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/in", input);
    const filter = "aformat=sample_fmts=fltp,asetnsamples=n=127:p=0,asubcut=cutoff=20:order=10:level=0.7";
    const args = graph ? `-filter_complex '[0:a]${filter}[out]' -map '[out]'` : `-af '${filter}'`;
    const result = await shell.exec(`ffmpeg -v error -f f64le -ar 96000 -ac 2 -i /in ${args} -f f64le /out`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  } finally {
    await fs.destroy();
  }
});

test("bundled asubcut retains double precision through PCM16 encoding and partial frames", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  const samples = Buffer.alloc(1031 * 2 * 8);
  for (let offset = 0; offset < samples.length; offset += 8) {
    samples.writeDoubleLE(input.readDoubleLE(offset % input.length), offset);
  }
  try {
    await writeFuseFile(fs, "/in", samples);
    for (const [precision, frameSize, format, output] of [
      ["dblp", 127, "s16le", "/double16"],
      ["dblp", 1024, "s16le", "/different-frames"],
      ["dblp", 127, "f64le", "/double64"],
      ["fltp", 127, "s16le", "/float16"]
    ] as const) {
      const result = await shell.exec(`ffmpeg -v error -f f64le -ar 96000 -ac 2 -i /in -filter_complex '[0:a]aformat=sample_fmts=${precision},asetnsamples=n=${frameSize}:p=0,asubcut=cutoff=20:order=10:level=0.7[out]' -map '[out]' -f ${format} ${output}`);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    // Encoding the already-filtered double samples must produce the same PCM16.
    const encoded = await shell.exec("ffmpeg -v error -f f64le -ar 96000 -ac 2 -i /double64 -af anull -f s16le /encoded");
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    const pcm16 = Buffer.from(await readFuseFile(fs, "/double16"));
    assert.equal(pcm16.length, 1031 * 2 * 2);
    assert.deepEqual(pcm16, Buffer.from(await readFuseFile(fs, "/encoded")));
    assert.deepEqual(pcm16, Buffer.from(await readFuseFile(fs, "/different-frames")));
    assert.notDeepEqual(pcm16, Buffer.from(await readFuseFile(fs, "/float16")));
    const pcm64 = Buffer.from(await readFuseFile(fs, "/double64"));
    assert.equal(pcm64.length, samples.length);
    assert.ok(Array.from({ length: pcm64.length / 8 }, (_, i) => pcm64.readDoubleLE(i * 8))
      .some(sample => sample !== Math.fround(sample)));
  } finally {
    await fs.destroy();
  }
});
