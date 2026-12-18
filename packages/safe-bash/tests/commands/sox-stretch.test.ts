import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

for (const bounded of [false, true]) {
  test(`published SoX stretch identity preserves PCM and byte limits: limited=${bounded}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(soxCommands({
      limits: { maxOutputBytes: bounded ? 59 : 60 }
    }));
    try {
      const pcm = { sampleRate: 8000, channels: [Float64Array.of(.25, .5, -.25, -.5)] };
      const input = encodeWav(pcm, { bitsPerSample: 16 });
      const previous = Uint8Array.of(1, 2, 3);
      await writeFuseFile(fs, "/in.wav", input);
      await writeFuseFile(fs, "/out.wav", previous);
      const result = await shell.exec("sox in.wav -b 32 out.wav trim 0 4s stretch 1");
      assert.equal(result.exitCode, bounded ? 1 : 0, result.stderr);
      assert.equal(result.stdout, "");
      const bytes = await readFuseFile(fs, "/out.wav");
      if (bounded) {
        assert.ok(result.stderr.includes("Output byte limit"), result.stderr);
        assert.deepEqual(bytes, previous);
      } else {
        assert.equal(result.stderr, "");
        assert.deepEqual(decodePcm(bytes), pcm);
      }
      assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
