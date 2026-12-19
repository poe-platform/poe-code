import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled WAV decode reserves Wasm memory before replacing output and recovers", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands({ limits: { memoryBytes: 256 * 1024 * 1024 } }));
  try {
    await writeFuseFile(fs, "/in.wav", encodeWav({ sampleRate: 8000,
      channels: [new Float64Array(800).fill(1000 / 32768)] }));
    await writeFuseFile(fs, "/out.raw", Buffer.from("KEEP"));
    const script = "ffmpeg -y -v error -i /in.wav -af volume=0.5 -f s16le /out.raw";
    await assert.rejects(shell.exec(script, { limits: { maxMemoryBytes: 256 * 1024 * 1024 } }), { name: "ShellLimitError" });
    assert.equal(Buffer.from(await readFuseFile(fs, "/out.raw")).toString(), "KEEP");
    const result = await shell.exec(script, { limits: { maxMemoryBytes: 258 * 1024 * 1024 } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), Buffer.alloc(1600, Buffer.from([244, 1])));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
