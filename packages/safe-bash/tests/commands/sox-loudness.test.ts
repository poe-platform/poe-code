import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("published SoX preserves the zero-gain loudness fixture", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const pcm = { sampleRate: 8000, channels: [Float64Array.of(.25, .5, -.25, -.5)] };
    const input = encodeWav(pcm, { bitsPerSample: 16 });
    await writeFuseFile(fs, "/in.wav", input);
    const result = await shell.exec("sox in.wav -b 32 out.wav trim 0 4s loudness 0");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const output = await readFuseFile(fs, "/out.wav");
    assert.deepEqual(decodePcm(output), pcm);
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);

    const boosted = await shell.exec("sox in.wav -b 32 out.wav loudness 1");
    assert.equal(boosted.exitCode, 0, boosted.stderr);
    const transformed = decodePcm(await readFuseFile(fs, "/out.wav"));
    assert.equal(transformed.channels[0]!.length, 4);
    assert.ok(transformed.channels[0]!.every(Number.isFinite));
    assert.notDeepEqual(transformed, pcm);
    const help = await shell.exec("sox --help");
    assert.equal(help.exitCode, 0, help.stderr);
    assert.ok(help.stdout.includes(" loudness "));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
