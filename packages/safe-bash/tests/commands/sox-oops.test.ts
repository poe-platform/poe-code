import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("published SoX oops sends the channel difference to both channels", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const input = encodeWav({
      sampleRate: 8000,
      channels: [Float64Array.of(0.25, 0.5), Float64Array.of(0.5, 0.75)]
    }, { bitsPerSample: 16 });
    await writeFuseFile(fs, "/in.wav", input);
    const result = await shell.exec("sox in.wav -b 32 out.wav trim 0 2s oops");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(decodePcm(await readFuseFile(fs, "/out.wav")), {
      sampleRate: 8000,
      channels: [Float64Array.of(-0.25, -0.25), Float64Array.of(-0.25, -0.25)]
    });
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    const help = await shell.exec("sox --help");
    assert.equal(help.exitCode, 0, help.stderr);
    assert.ok(help.stdout.includes("oops"));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
