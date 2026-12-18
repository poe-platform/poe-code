import test from "node:test";
import assert from "node:assert/strict";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { encodeWav } from "../../src/audio-ast.js";

test("published SoX reports null-output statistics independently of the audio byte cap", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands({ limits: { maxOutputBytes: 1 } }));
  try {
    await writeFuseFile(fs, "/in.wav", encodeWav({
      sampleRate: 8,
      channels: [new Float64Array([0.25, 0.5, -0.25, -0.5])]
    }));
    const result = await shell.exec("sox in.wav -n stat");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("Samples read:                 4"));
    assert.ok(result.stderr.includes("Maximum amplitude:     0.500000"));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
