import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import reference from "../fixtures/sox-pad-stop.json" with { type: "json" };

// Recorded SoX 14.4.2 output. The trailing pad starts in drain: stopping at
// frame 10 warns, but consuming frame 11 reaches it. A zero-length trailing
// pad still counts as an unapplied position when a downstream effect stops.
for (const { name, channels, effects, exitCode, stderr, hex } of reference.cases) {
  test(`bundled SoX forwards trailing-pad diagnostics and PCM: ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
    const input = Buffer.from(reference.inputs[channels as keyof typeof reference.inputs], "hex");
    try {
      await writeFuseFile(fs, "/input.wav", input);
      const result = await shell.exec(
        `sox -D input.wav -t raw -L -e signed-integer -b 16 clip.raw ${effects.join(" ")}`
      );
      assert.equal(result.exitCode, exitCode, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, stderr);
      assert.equal(Buffer.from(await readFuseFile(fs, "/clip.raw")).toString("hex"), hex);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.wav")), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
