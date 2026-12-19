import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { allMediaAsts, ffmpegCommands } from "../src/commands/ffmpeg/portable.js";

for (const remaining of [0, 224]) {
  test(`bundled aeval honors ${remaining} memory bytes remaining after decode`, async () => {
    const limits = { maxMemoryBytes: Infinity };
    let decoded = false;
    const asts = allMediaAsts().map(ast => ast.id !== "s16le" ? ast : {
      ...ast,
      parse(bytes: Uint8Array, options?: Parameters<typeof ast.parse>[1]) {
        const doc = ast.parse(bytes, options);
        decoded = true;
        limits.maxMemoryBytes = options!.budget!.getStats().currentMemoryBytes + remaining;
        return doc;
      }
    });
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(ffmpegCommands({ asts, limits }));
    try {
      await writeFuseFile(fs, "/in.raw", new Uint8Array(8));
      await writeFuseFile(fs, "/out.raw", Buffer.from("KEEP"));
      const result = await shell.exec("ffmpeg -y -v error -f s16le -ar 8000 -ac 1 -i /in.raw -af 'aeval=val(0)|val(0)' -f s16le /out.raw");
      assert.equal(decoded, true);
      const output = Buffer.from(await readFuseFile(fs, "/out.raw"));
      if (remaining === 0) {
        assert.notEqual(result.exitCode, 0);
        assert.ok(result.stderr.includes("maxMemoryBytes"), result.stderr);
        assert.equal(output.toString(), "KEEP");
      } else {
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(output, Buffer.alloc(16));
      }
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
