import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("published SoX creates new output and refuses to clobber virtual files", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const samples = Float64Array.of(0.25, 0.5, -0.25, -0.5);
    const input = encodeWav({ sampleRate: 8, channels: [samples] }, { bitsPerSample: 16 });
    await writeFuseFile(fs, "/in.wav", input);
    const created = await shell.exec("sox --no-clobber in.wav out.wav");
    assert.equal(created.exitCode, 0, created.stderr);
    assert.equal(created.stdout, "");
    assert.equal(created.stderr, "");
    assert.deepEqual(decodePcm(await readFuseFile(fs, "/out.wav")), { sampleRate: 8, channels: [samples] });
    const sentinel = encodeWav({ sampleRate: 8, channels: [Float64Array.of(0.125)] }, { bitsPerSample: 16 });
    await writeFuseFile(fs, "/out.wav", sentinel);
    const refused = await shell.exec("sox --no-clobber in.wav out.wav");
    assert.equal(refused.exitCode, 1);
    assert.equal(refused.stdout, "");
    assert.ok(refused.stderr.includes("already exists"), refused.stderr);
    assert.deepEqual(await readFuseFile(fs, "/out.wav"), sentinel);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
