import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { allMediaAsts, ffmpegCommands } from "../src/commands/ffmpeg/portable.js";

for (const remaining of [71, 72]) {
  test(`bundled ffmpeg admits final resampling buffers (${remaining} bytes remaining)`, async () => {
    const limits = { maxMemoryBytes: Infinity };
    let decoded = false;
    const asts = allMediaAsts().map(ast => ast.id !== "wav" ? ast : {
      ...ast,
      parse(bytes: Uint8Array, options?: Parameters<typeof ast.parse>[1]) {
        const doc = ast.parse(bytes, options);
        limits.maxMemoryBytes = options!.budget!.getStats().currentMemoryBytes + remaining;
        decoded = true;
        return doc;
      }
    });
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands({ asts, limits }));
    try {
      await writeFuseFile(fs, "/in.wav", encodeWav({ sampleRate: 1000,
        channels: [Float64Array.from([1, 2, 3, 4], sample => sample / 32768)] }));
      const result = await shell.exec("ffmpeg -v error -i /in.wav -filter_size 0 -ar 2000 -f s16le /out.raw");
      assert.equal(decoded, true, result.stderr);
      if (remaining === 71) {
        assert.notEqual(result.exitCode, 0);
        assert.match(result.stderr, /maxMemoryBytes/);
      } else {
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")),
          Buffer.from("01000000020000000300000004000000", "hex"));
      }
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
