import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm } from "../../src/audio-ast.js";

test("published SoX converts long format options and inspects the resulting audio", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  const raw = Uint8Array.of(0, 0, 0, 32, 0, 192);
  try {
    await writeFuseFile(fs, "/input.raw", raw);
    const result = await shell.exec("sox --type raw --rate 8000 --channels 1 --bits 16 --encoding signed -L input.raw --type=wav --encoding=float --bits=32 out.wav && sox --i -e out.wav");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "Floating Point PCM\n");
    assert.equal(result.stderr, "");
    const output = await readFuseFile(fs, "/out.wav");
    assert.deepEqual(decodePcm(output), { sampleRate: 8000, channels: [Float64Array.of(0, 0.25, -0.5)] });
    assert.deepEqual(await readFuseFile(fs, "/input.raw"), raw);
    const total = await shell.exec("sox --i -TD out.wav out.wav");
    assert.equal(total.exitCode, 0, total.stderr);
    assert.equal(total.stdout, "0.000750\n");
    assert.equal(total.stderr, "");
    const expanded = await shell.exec("sox out.wav --channels=65 many.wav");
    assert.equal(expanded.exitCode, 0, expanded.stderr);
    assert.equal(expanded.stdout, "");
    assert.equal(decodePcm(await readFuseFile(fs, "/many.wav")).channels.length, 65);
    assert.deepEqual(await readFuseFile(fs, "/out.wav"), output);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
