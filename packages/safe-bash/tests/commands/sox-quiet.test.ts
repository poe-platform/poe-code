import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("published SoX copies quietly and still reports missing inputs", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const pcm = { sampleRate: 8, channels: [Float64Array.of(.25, .5, -.25, -.5)] };
    await writeFuseFile(fs, "/in.wav", encodeWav(pcm, { bitsPerSample: 16 }));
    const copied = await shell.exec("sox -q in.wav out.wav");
    assert.equal(copied.exitCode, 0, copied.stderr);
    assert.equal(copied.stdout, "");
    assert.equal(copied.stderr, "");
    const output = await readFuseFile(fs, "/out.wav");
    assert.deepEqual(decodePcm(output), pcm);
    const missing = await shell.exec("sox -q missing.wav out.wav");
    assert.equal(missing.exitCode, 2);
    assert.ok(missing.stderr.includes("No such file or directory"), missing.stderr);
    assert.deepEqual(await readFuseFile(fs, "/out.wav"), output);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
