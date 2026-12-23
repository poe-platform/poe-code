import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts";
import { createSoxCommand } from "../src/commands/sox/index.js";
import reference from "./fixtures/sox-fade-origin.json" with { type: "json" };

// Recorded twice with SoX 14.4.2: 16 stereo PCM32 frames at 8000 Hz.
// When fade-out starts at zero, frames 0..7 use fade-in alone, then 8..11
// use fade-out. The quiet case preserves signed truncation; stop is exclusive.
// The final case keeps the ordinary separated fade-in and fade-out phases.
for (const fixture of reference) {
  test(`bundled SoX fade phase precedence: ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(fixture.input, "hex");
    const expected = Buffer.from(fixture.output, "hex");
    try {
      await writeFuseFile(fs, "/in.wav", input);
      const stderr: Uint8Array[] = [];
      let budgetChecks = 0;
      const result = await createSoxCommand({ limits: {
        maxInputBytes: input.length, maxOutputBytes: expected.length, maxOperations: 1000
      } }).execute({
        command: "sox", ...createCommandArguments(fixture.args), cwd: "/", env: {}, fs,
        signal: AbortSignal.timeout(5000), stdin: (async function* () {})(),
        stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        checkBudget() { budgetChecks++; }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      assert.ok(budgetChecks > 0);
      // Full WAV equality covers sample rate, channel count, stop and exact PCM.
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.wav")), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.wav")), input);
    } finally {
      await fs.destroy();
    }
  });
}
