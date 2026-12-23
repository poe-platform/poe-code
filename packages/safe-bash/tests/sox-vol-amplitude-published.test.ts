import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts";
import { createSoxCommand } from "../src/commands/sox/index.js";
import reference from "./fixtures/sox-vol-amplitude.json" with { type: "json" };

// Recorded SoX 14.4.2 raw signed PCM32LE, 32 stereo frames at 8 and 44.1 kHz.
for (const fixture of [
  ...reference,
  { ...reference[1]!, name: "bare amplitude gain", args: reference[1]!.args.slice(0, -1) }
]) {
  test(`bundled SoX vol: ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(fixture.input, "hex");
    try {
      await writeFuseFile(fs, "/in.raw", input);
      const stderr: Uint8Array[] = [];
      let reserved = 0, peakMemory = 0, budgetChecks = 0;
      const result = await createSoxCommand({ limits: { maxOutputBytes: 512 } }).execute({
        command: "sox", ...createCommandArguments(fixture.args), cwd: "/", env: {}, fs,
        signal: AbortSignal.timeout(5000), stdin: (async function* () {})(),
        stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        checkBudget() { budgetChecks++; },
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          peakMemory = Math.max(peakMemory, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, fixture.exitCode, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), fixture.stderr);
      assert.ok(budgetChecks > 0, "execution checks the shared work budget");
      assert.ok(peakMemory > 0, "audio processing reserves shared memory");
      assert.equal(reserved, 0, "audio processing releases its reservations");
      const output = await readFuseFile(fs, "/output.wav");
      assert.equal(output.byteLength, 32 * 2 * 4);
      assert.equal(Buffer.from(output).toString("hex"), fixture.output);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), input);
    } finally {
      await fs.destroy();
    }
  });
}
