import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { allMediaAsts, ffmpegCommands } from "../src/commands/ffmpeg/portable.js";

for (const remaining of [3199, 3200]) {
  test(`bundled WAV decoder admits ${remaining} bytes remaining after input reading`, async () => {
    const limits = { maxMemoryBytes: Infinity };
    let read = false;
    const asts = allMediaAsts().map(ast => ast.id !== "wav" ? ast : {
      ...ast,
      parse(bytes: Uint8Array, options?: Parameters<typeof ast.parse>[1]) {
        read = true;
        limits.maxMemoryBytes = options!.budget!.getStats().currentMemoryBytes + remaining;
        return ast.parse(bytes, options);
      }
    });
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands({ asts, limits }));
    try {
      await writeFuseFile(fs, "/in.wav", encodeWav({ sampleRate: 8000,
        channels: [new Float64Array(800).fill(1000 / 32768)] }));
      await writeFuseFile(fs, "/out.wav", Buffer.from("KEEP"));
      const result = await shell.exec("ffmpeg -y -i /in.wav -af volume=0.5 /out.wav");
      assert.ok(read, result.stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out.wav"));
      if (remaining < 3200) {
        assert.notEqual(result.exitCode, 0);
        assert.match(result.stderr, /maxMemoryBytes/);
        assert.equal(output.toString(), "KEEP");
      } else {
        assert.equal(result.exitCode, 0, result.stderr);
        const decoded = allMediaAsts().find(ast => ast.id === "wav")!.parse(output).tracks[0]!.decodedAudio!;
        assert.deepEqual(decoded.channelData[0], new Float32Array(800).fill(500 / 32768));
      }
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
