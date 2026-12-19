import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled FFmpeg keeps explicit G.726 audio in Matroska", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    const input = Buffer.alloc(2050);
    for (let i = 0; i < 1025; i++) input.writeInt16LE((733 * i) % 16384 - 8192, i * 2);
    await writeFuseFile(fs, "/in", input);
    const result = await shell.exec("ffmpeg -v error -y -f s16le -ar 8000 -ac 1 -i /in -c:a g726 -b:a 32000 -f matroska /out.mkv");
    assert.equal(result.exitCode, 0, result.stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out.mkv"));
    assert.ok(output.includes(Buffer.from("A_MS/ACM")));
    assert.ok(output.includes(Buffer.from("45000100401f0000a00f0000010004000000", "hex")));
    const probe = await shell.exec("ffprobe -v error -show_entries stream=codec_name,sample_rate,channels:format=duration -of json /out.mkv");
    assert.equal(probe.exitCode, 0, probe.stderr);
    const metadata = JSON.parse(probe.stdout);
    assert.deepEqual(metadata.streams, [{ codec_name: "adpcm_g726", sample_rate: "8000", channels: 1 }]);
    assert.equal(metadata.format.duration, "0.128000");
    const extracted = await shell.exec("ffmpeg -v error -i /out.mkv -c:a copy -f g726 /out.g726");
    assert.equal(extracted.exitCode, 0, extracted.stderr);
    const payload = await readFuseFile(fs, "/out.g726");
    assert.equal(payload.length, 513);
    assert.equal(payload.at(-1), 0x20);
    // Recorded FFmpeg 5.1.4 payload for the same PCM samples.
    assert.equal(createHash("sha256").update(payload).digest("hex"),
      "ae30f5f72707cae442c46b58e3b68455577f84d786e5329730e1d61a2e2ad37a");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
