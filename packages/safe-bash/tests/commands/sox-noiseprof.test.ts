import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

for (const limited of [false, true]) {
  test(`published SoX noiseprof writes the exact silent profile with combined limits: ${limited}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const profile = "Channel 0: " + Array(1025).fill("0.000000").join(", ") + "\n";
    const shell = new Shell({ fs, cwd: "/" }).use(soxCommands({
      limits: { maxOutputBytes: profile.length + (limited ? 75 : 76) }
    }));
    try {
      const pcm = { sampleRate: 8000, channels: [new Float64Array(8)] };
      const input = encodeWav(pcm, { bitsPerSample: 16 });
      const previous = Uint8Array.of(1, 2, 3);
      await writeFuseFile(fs, "/in.wav", input);
      await writeFuseFile(fs, "/out.wav", previous);
      await writeFuseFile(fs, "/profile.txt", previous);
      const result = await shell.exec("sox in.wav -b 32 out.wav trim 0 8s noiseprof profile.txt");
      assert.equal(result.exitCode, limited ? 1 : 0, result.stderr);
      assert.equal(result.stdout, "");
      const bytes = await readFuseFile(fs, "/out.wav");
      const side = await readFuseFile(fs, "/profile.txt");
      if (limited) {
        assert.ok(result.stderr.includes("Output byte limit"), result.stderr);
        assert.deepEqual(bytes, previous);
        assert.deepEqual(side, previous);
      } else {
        assert.equal(result.stderr, "");
        assert.deepEqual(decodePcm(bytes), pcm);
        assert.equal(new TextDecoder().decode(side), profile);
      }
      assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
