import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("published SoX expands a quoted WAV wildcard and accepts a literal filename", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    for (const [name, sample] of [["b.wav", 0.5], ["a.wav", 0.25]] as const)
      await writeFuseFile(fs, "/" + name, encodeWav({ sampleRate: 8, channels: [Float64Array.of(sample)] }, { bitsPerSample: 16 }));
    const result = await shell.exec("sox '*.wav' joined.wav");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(decodePcm(await readFuseFile(fs, "/joined.wav")).channels, [Float64Array.of(0.25, 0.5)]);
    await writeFuseFile(fs, "/*.wav", await readFuseFile(fs, "/a.wav"));
    const literal = await shell.exec("sox --no-glob '*.wav' literal.wav");
    assert.equal(literal.exitCode, 0, literal.stderr);
    assert.deepEqual(decodePcm(await readFuseFile(fs, "/literal.wav")).channels, [Float64Array.of(0.25)]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
