import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("published SoX renders the bounded riaa impulse", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const input = encodeWav({ sampleRate: 44100, channels: [Float64Array.of(0.25, 0, 0, 0)] });
    await writeFuseFile(fs, "/in.wav", input);
    const result = await shell.exec("sox in.wav -b 32 out.wav trim 0 4s riaa");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const pcm = decodePcm(await readFuseFile(fs, "/out.wav"));
    assert.equal(pcm.sampleRate, 44100);
    assert.equal(pcm.channels.length, 1);
    assert.equal(pcm.channels[0]!.length, 4);
    [0.05951530581580184, 0.05825547391923179, 0.04616795859316787, 0.03756896000494491].forEach((sample, index) => {
      assert.ok(Math.abs(pcm.channels[0]![index]! - sample) <= 2 ** -24);
    });
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    const help = await shell.exec("sox --help");
    assert.equal(help.exitCode, 0, help.stderr);
    assert.ok(help.stdout.includes(" riaa "));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
