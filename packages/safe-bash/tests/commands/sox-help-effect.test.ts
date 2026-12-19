import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { encodeWav } from "../../src/audio-ast.js";

test("published SoX prints trim effect help without creating output", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const input = encodeWav({ sampleRate: 8, channels: [Float64Array.of(.25, .5, -.25, -.5)] }, { bitsPerSample: 16 });
    await writeFuseFile(fs, "/in.wav", input);
    const result = await shell.exec("sox --help-effect trim");
    assert.equal(result.exitCode, 1, result.stderr);
    assert.ok(result.stdout.includes("Effect usage:\n\ntrim {position}\n"));
    assert.equal(result.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    await assert.rejects(readFuseFile(fs, "/out.wav"));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
