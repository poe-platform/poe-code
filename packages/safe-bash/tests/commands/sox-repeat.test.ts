import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "../shell/helpers.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

test("published SoX repeats audio through a shell pipeline", async () => {
  const { fs, shell } = setup({ cwd: "/" });
  shell.use(soxCommands());
  try {
    await writeFuseFile(fs, "/in.wav", encodeWav({
      sampleRate: 8,
      channels: [Float64Array.of(0.25, 0.5, -0.25, -0.5)]
    }));
    const result = await shell.exec("sox in.wav -t wav - repeat | sox -t wav - out.wav reverse");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "sox WARN wav: Length in output .wav header will be wrong since can't seek to fix it\n");
    assert.deepEqual(Array.from(decodePcm(await readFuseFile(fs, "/out.wav")).channels[0]!), [
      -0.5, -0.25, 0.5, 0.25, -0.5, -0.25, 0.5, 0.25
    ]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
