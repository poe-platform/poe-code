import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { probeAudio } from "../../src/audio-ast.js";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import reference from "../fixtures/soxi-samplevision.json" with { type: "json" };

// SoX 14.4.2: mono signed 16-bit PCM, 32 frames at 8000 Hz.
test("bundled SoXi and SoX inspect SampleVision files without changing the input", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  const bytes = Uint8Array.from(Buffer.from(reference.hex, "hex"));
  try {
    assert.equal(probeAudio(bytes).streams[0]?.samples, 32);
    assert.equal(probeAudio(bytes).format, "smp");
    await writeFuseFile(fs, "/" + reference.name, bytes);
    const report = await shell.exec("soxi " + reference.name);
    assert.equal(report.exitCode, 0, report.stderr);
    assert.equal(report.stdout, reference.report);
    assert.equal(report.stderr, "");
    const rate = await shell.exec("sox --i -r " + reference.name);
    assert.equal(rate.exitCode, 0, rate.stderr);
    assert.equal(rate.stdout, "8000\n");
    assert.equal(rate.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/" + reference.name), bytes);
  } finally { await shell.dispose(); await fs.destroy(); }
});

test("SampleVision inspection preserves byte and operation limits", async () => {
  for (const [limits, message] of [
    [{ maxInputBytes: 394 }, "Media input limit exceeded"],
    [{ maxOutputBytes: 1 }, "Media output limit exceeded"],
    [{ maxOperations: 1 }, "Media operation limit exceeded"]
  ] as const) {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(soxCommands({ limits }));
    try {
      await writeFuseFile(fs, "/" + reference.name, Uint8Array.from(Buffer.from(reference.hex, "hex")));
      const result = await shell.exec("soxi -r " + reference.name);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(message), result.stderr);
    } finally { await shell.dispose(); await fs.destroy(); }
  }
});
