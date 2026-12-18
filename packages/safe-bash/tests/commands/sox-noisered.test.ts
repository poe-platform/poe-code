import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

for (const limited of [false, true]) {
  test(`published SoX noisered preserves silent drainage and output limits: ${limited}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(soxCommands({
      limits: { maxOutputBytes: limited ? 1067 : 1068 }
    }));
    try {
      const input = encodeWav({ sampleRate: 8000, channels: [new Float64Array(1280)] }, { bitsPerSample: 16 });
      const profile = new TextEncoder().encode("Channel 0: " + Array(1025).fill("0.000000").join(", ") + "\n");
      const previous = Uint8Array.of(1, 2, 3);
      await writeFuseFile(fs, "/in.wav", input);
      await writeFuseFile(fs, "/profile.txt", profile);
      await writeFuseFile(fs, "/out.wav", previous);
      const result = await shell.exec("sox in.wav -b 32 out.wav trim 0 1280s noisered profile.txt .5");
      assert.equal(result.exitCode, limited ? 1 : 0, result.stderr);
      assert.equal(result.stdout, "");
      const bytes = await readFuseFile(fs, "/out.wav");
      if (limited) {
        assert.ok(result.stderr.includes("Output byte limit"), result.stderr);
        assert.deepEqual(bytes, previous);
      } else {
        assert.equal(result.stderr, "");
        assert.deepEqual(decodePcm(bytes), { sampleRate: 8000, channels: [new Float64Array(256)] });
      }
      assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
      assert.deepEqual(await readFuseFile(fs, "/profile.txt"), profile);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
