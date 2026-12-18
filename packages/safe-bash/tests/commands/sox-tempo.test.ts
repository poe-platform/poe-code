import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("published SoX halves silent audio duration through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const input = encodeWav({
      sampleRate: 8000, channels: [new Float64Array(8)]
    }, { bitsPerSample: 16 });
    await writeFuseFile(fs, "/in.wav", input);
    const result = await shell.exec("sox in.wav -b 32 out.wav trim 0 8s tempo 2");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(decodePcm(await readFuseFile(fs, "/out.wav")), {
      sampleRate: 8000, channels: [new Float64Array(4)]
    });
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
