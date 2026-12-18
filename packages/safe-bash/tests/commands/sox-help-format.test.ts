import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("published SoX describes WAV without changing audio and preserves ordinary copy", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const pcm = { sampleRate: 8, channels: [Float64Array.of(.25, .5, -.25, -.5)] };
    const input = encodeWav(pcm, { bitsPerSample: 16 });
    await writeFuseFile(fs, "/in.wav", input);
    const result = await shell.exec("sox --help-format wav");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.includes("Format: wav\n"));
    assert.ok(result.stdout.includes("Reads: yes\nWrites: yes\n"));
    assert.ok(result.stdout.includes("16-, 24-, 32-bit signed integer PCM"));
    const redirect = await shell.exec("sox --help-format=wav > help.txt");
    assert.equal(redirect.exitCode, 0, redirect.stderr);
    assert.equal(redirect.stdout, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/help.txt")), result.stdout);
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    await assert.rejects(readFuseFile(fs, "/out.wav"));
    const copy = await shell.exec("sox in.wav out.wav");
    assert.equal(copy.exitCode, 0, copy.stderr);
    assert.deepEqual(decodePcm(await readFuseFile(fs, "/out.wav")), pcm);
    const help = await shell.exec("sox --help");
    assert.equal(help.exitCode, 0, help.stderr);
    assert.ok(help.stdout.includes("Usage: sox"));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
