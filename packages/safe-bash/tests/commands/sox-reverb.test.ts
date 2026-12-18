import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("published SoX renders the exact predelayed wet-only reverb fixture", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const pcm = { sampleRate: 8000, channels: [Float64Array.of(.25)] };
    const input = encodeWav(pcm, { bitsPerSample: 16 });
    await writeFuseFile(fs, "/in.wav", input);
    const result = await shell.exec("sox in.wav -b 32 out.wav trim 0 1s reverb -w 50 50 100 0 1");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(decodePcm(await readFuseFile(fs, "/out.wav")), {
      sampleRate: 8000, channels: [Float64Array.of(0)]
    });
    const control = await shell.exec("sox in.wav -b 32 control.wav trim 0 1s");
    assert.equal(control.exitCode, 0, control.stderr);
    assert.deepEqual(decodePcm(await readFuseFile(fs, "/control.wav")), pcm);
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

for (const [limits, error] of [
  [{ maxSamples: 2292 }, "sample limit"],
  [{ maxWorkSamples: 2290 }, "work limit"],
  [{ maxOutputBytes: 47 }, "Output byte limit"]
] as const) {
  test(`published SoX rejects reverb ${error} without mutating files`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(soxCommands({ limits }));
    try {
      const input = encodeWav({ sampleRate: 8000, channels: [Float64Array.of(.25)] }, { bitsPerSample: 16 });
      const previous = Uint8Array.of(1, 2, 3);
      await writeFuseFile(fs, "/in.wav", input);
      await writeFuseFile(fs, "/out.wav", previous);
      const result = await shell.exec("sox in.wav -b 32 out.wav trim 0 1s reverb -w 50 50 100 0 1");
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes(error), result.stderr);
      assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
      assert.deepEqual(await readFuseFile(fs, "/out.wav"), previous);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
