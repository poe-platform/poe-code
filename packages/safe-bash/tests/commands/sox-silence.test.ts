import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

for (const bounded of [false, true]) {
  test(`published SoX removes eight silent frames with bounded work: limited=${bounded}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(soxCommands({
      limits: bounded ? { maxWorkSamples: 64 } : {}
    }));
    try {
      const pcm = { sampleRate: 8000, channels: [new Float64Array(8)] };
      const input = encodeWav(pcm, { bitsPerSample: 16 });
      const previous = Uint8Array.of(1, 2, 3);
      await writeFuseFile(fs, "/in.wav", input);
      await writeFuseFile(fs, "/out.wav", previous);
      const result = await shell.exec("sox in.wav -b 32 out.wav trim 0 8s silence 1 .001 1%");
      assert.equal(result.exitCode, bounded ? 1 : 0, result.stderr);
      assert.equal(result.stdout, "");
      const bytes = await readFuseFile(fs, "/out.wav");
      if (bounded) {
        assert.ok(result.stderr.includes("work limit"));
        assert.deepEqual(bytes, previous);
      } else {
        assert.equal(result.stderr, "");
        assert.deepEqual(decodePcm(bytes), { sampleRate: 8000, channels: [new Float64Array(0)] });
        const control = await shell.exec("sox in.wav -b 32 control.wav trim 0 8s");
        assert.equal(control.exitCode, 0, control.stderr);
        assert.deepEqual(decodePcm(await readFuseFile(fs, "/control.wav")), pcm);
      }
      assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
