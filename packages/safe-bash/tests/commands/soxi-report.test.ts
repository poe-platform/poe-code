import test from "node:test";
import assert from "node:assert/strict";
import { encodeWav } from "@poe-code/audio-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxiCommands } from "../../src/commands/soxi/index.js";

test("bundled soxi redirects the detected-format report without changing the input", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxiCommands());
  const bytes = encodeWav({ sampleRate: 44100, channels: [new Float64Array(588)] });
  try {
    await writeFuseFile(fs, "/recording", bytes);
    const result = await shell.exec("soxi recording > report.txt");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const report = new TextDecoder().decode(await readFuseFile(fs, "/report.txt"));
    assert.ok(report.includes("Input File     : 'recording' (wav)\n"));
    assert.ok(report.includes("588 samples = 1 CDDA sectors\n"));
    assert.deepEqual(await readFuseFile(fs, "/recording"), bytes);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
