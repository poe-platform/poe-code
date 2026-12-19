import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("published SoX renders the exact echos fixture and neighboring trim identity", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    const input = encodeWav({ sampleRate: 1000, channels: [Float64Array.of(.25)] }, { bitsPerSample: 16 });
    await writeFuseFile(fs, "/in.wav", input);
    for (const [effects, expected] of [
      ["trim 0 1s echos 1 1 1 .5", [.25, .125]],
      ["trim 0 1s", [.25]]
    ] as const) {
      const result = await shell.exec(`sox in.wav -b 32 out.wav ${effects}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, effects.includes("echos") ? "sox WARN echos: echos: warning >>> gain-out can cause saturation of output <<<\n" : "");
      assert.deepEqual(decodePcm(await readFuseFile(fs, "/out.wav")), {
        sampleRate: 1000, channels: [Float64Array.from(expected)]
      });
      assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
