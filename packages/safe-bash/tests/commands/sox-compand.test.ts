import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

for (const bounded of [false, true]) {
  test(`published SoX compand preserves exact PCM and bounds its state: limited=${bounded}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(soxCommands({
      limits: bounded ? { maxSamples: 8 } : {}
    }));
    try {
      const input = encodeWav({ sampleRate: 8000, channels: [Float64Array.of(.25, .5, -.25, -.5)] },
        { bitsPerSample: 16 });
      const previous = Uint8Array.of(1, 2, 3);
      await writeFuseFile(fs, "/in.wav", input);
      await writeFuseFile(fs, "/out.wav", previous);
      const result = await shell.exec("sox in.wav -b 32 out.wav trim 0 4s compand 0,0 -60,-60,0,0 -6.020599913279624");
      assert.equal(result.exitCode, bounded ? 1 : 0, result.stderr);
      assert.equal(result.stdout, "");
      const bytes = await readFuseFile(fs, "/out.wav");
      if (bounded) {
        assert.match(result.stderr, /sample limit/);
        assert.deepEqual(bytes, previous);
      } else {
        assert.equal(result.stderr, "");
        assert.deepEqual(decodePcm(bytes), {
          sampleRate: 8000, channels: [Float64Array.of(.125, .25, -.125, -.25)]
        });
      }
      assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
