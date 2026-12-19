import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

for (const maxFileBytes of [1, 512]) {
  test(`published SoX enforces the virtual file-write budget ${maxFileBytes}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(soxCommands({ limits: { maxFileBytes } }));
    const pcm = { sampleRate: 8, channels: [new Float64Array([0.25, 0.5, -0.25, -0.5])] };
    const previous = Uint8Array.of(1, 2, 3);
    try {
      await writeFuseFile(fs, "/in.wav", encodeWav(pcm));
      await writeFuseFile(fs, "/out.wav", previous);
      const result = await shell.exec("sox in.wav out.wav");
      assert.equal(result.stdout, "");
      if (maxFileBytes === 1) {
        assert.equal(result.exitCode, 1);
        assert.ok(result.stderr.includes("file write limit exceeded"), result.stderr);
        assert.ok((await readFuseFile(fs, "/out.wav")).length <= maxFileBytes);
      } else {
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        const bytes = await readFuseFile(fs, "/out.wav");
        assert.equal(bytes.length, 52);
        assert.deepEqual(decodePcm(bytes), pcm);
      }
      assert.deepEqual(decodePcm(await readFuseFile(fs, "/in.wav")), pcm);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}

test("SoX rejects retired custom DSP sample limits", () => {
  for (const name of ["maxSamples", "maxWorkSamples"]) {
    assert.throws(() => Reflect.apply(soxCommands, undefined, [{ limits: { [name]: 1 } }]),
      error => error instanceof Error && error.message.includes(name));
  }
});
