import test from "node:test";
import assert from "node:assert/strict";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { encodeWav } from "../../src/audio-ast.js";

test("published SoX accepts --info with the same output and errors as --i", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    await writeFuseFile(fs, "/in.wav", encodeWav({
      sampleRate: 8,
      channels: [new Float64Array(4)]
    }));
    const result = await shell.exec("sox --info -r in.wav");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "8\n");
    assert.equal(result.stderr, "");
    for (const args of ["-r in.wav", "in.wav", "missing.wav"]) {
      const alias = await shell.exec(`sox --info ${args}`);
      const original = await shell.exec(`sox --i ${args}`);
      assert.equal(alias.stdout, original.stdout);
      assert.equal(alias.stderr, original.stderr);
      assert.equal(alias.exitCode, original.exitCode);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
