import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("published SoX renders the bounded bass impulse", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const input = encodeWav({ sampleRate: 8000, channels: [Float64Array.of(0.25, 0, 0, 0)] });
    await writeFuseFile(fs, "/in.wav", input);
    const result = await shell.exec("sox in.wav -b 32 out.wav trim 0 4s bass 6 2000 1q");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const pcm = decodePcm(await readFuseFile(fs, "/out.wav"));
    assert.equal(pcm.sampleRate, 8000);
    assert.equal(pcm.channels.length, 1);
    assert.equal(pcm.channels[0]!.length, 4);
    [0.35313438615568854, 0.16182125364664063, 0.03707670388154381, -0.046509862532000124].forEach((sample, index) => {
      assert.ok(Math.abs(pcm.channels[0]![index]! - sample) <= 2 ** -24);
    });
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    const help = await shell.exec("sox --help");
    assert.equal(help.exitCode, 0, help.stderr);
    assert.ok(help.stdout.includes(" bass "));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
