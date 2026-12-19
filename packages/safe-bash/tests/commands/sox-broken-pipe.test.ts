import test from "node:test";
import assert from "node:assert/strict";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "../shell/helpers.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { encodeWav } from "../../src/audio-ast.js";

test("SoX preserves SIGPIPE and pipeline statuses when downstream closes", async () => {
  const { fs, shell } = setup({ cwd: "/", limits: { pipeHighWaterMark: 1 } });
  shell.use(soxCommands());
  try {
    await writeFuseFile(fs, "/in.wav", encodeWav({
      sampleRate: 8, channels: [Float64Array.from([0.25, 0.5, -0.25, -0.5])]
    }));
    const result = await shell.exec("set -o pipefail; sox in.wav -t wav - | true");
    assert.equal(result.exitCode, 141);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const status = await shell.exec('sox in.wav -t wav - | true; say "${PIPESTATUS[@]}"');
    assert.equal(status.stdout, "141 0\n");
    assert.equal(status.stderr, "");
    const next = await shell.exec("sox --i -r in.wav");
    assert.equal(next.exitCode, 0);
    assert.equal(next.stdout, "8\n");
    assert.equal(next.stderr, "");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
