import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/portable.js";

test("bundled ffmpeg rejects a WAV stream before replacing the destination", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ffmpegCommands({ limits: { maxStreams: 0 } }));
  try {
    await writeFuseFile(fs, "/in.wav", encodeWav({ sampleRate: 8000,
      channels: [new Float64Array(800).fill(1000 / 32768)] }));
    await writeFuseFile(fs, "/out.wav", Buffer.from("KEEP"));
    const result = await shell.exec("ffmpeg -y -i /in.wav -af volume=0.5 /out.wav");
    assert.equal(result.exitCode, 1, result.stderr);
    assert.match(result.stderr, /maxStreams/);
    assert.equal(Buffer.from(await readFuseFile(fs, "/out.wav")).toString(), "KEEP");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
