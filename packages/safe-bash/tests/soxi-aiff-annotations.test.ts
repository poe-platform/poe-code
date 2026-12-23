import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext, CommandDefinition } from "safe-bash-contracts";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { createSoxiCommand } from "../src/commands/soxi/index.js";
import reference from "./fixtures/soxi-aiff-annotations.json" with { type: "json" };

// Recorded SoX 14.4.2 output for authored 32-frame mono PCM16 inputs at 8000 Hz.
// AIFF annotations are ordered ANNO/COMT records, separate from general tags.
async function run(command: CommandDefinition, fixture: typeof reference[number], flags: string[], context: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.from(fixture.hex, "hex");
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  let reserved = 0, peak = 0;
  try {
    await writeFuseFile(fs, "/" + fixture.file, input);
    const result = await command.execute({
      command: command.name, args: [...(command.name === "sox" ? ["--i"] : []), ...flags, fixture.file],
      fs, cwd: "/", env: { LC_ALL: "C" }, signal: AbortSignal.timeout(5000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } },
      ...context
    });
    assert.ok(peak > 0, "inspection reserves shared memory");
    return { exitCode: result.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
  } finally {
    assert.equal(reserved, 0, "inspection releases shared memory");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/" + fixture.file)), input);
    await fs.destroy();
  }
}

for (const fixture of reference) {
  test(`bundled soxi retains ${fixture.file} annotations and default report`, async () => {
    assert.deepEqual(await run(createSoxiCommand(), fixture, ["-a"]), {
      exitCode: 0, stdout: fixture.annotations, stderr: ""
    });
    assert.deepEqual(await run(createSoxiCommand(), fixture, []), {
      exitCode: 0, stdout: fixture.report, stderr: ""
    });
  });
}

const repeated = reference.find(fixture => fixture.file === "annotation-repeat.aiff")!;
for (const flags of [["-a"], []]) {
  test(`bundled sox --i retains repeated AIFF records with ${JSON.stringify(flags)}`, async () => {
    const stdout = flags.length ? repeated.annotations : repeated.report;
    assert.deepEqual(await run(createSoxCommand(), repeated, flags), { exitCode: 0, stdout, stderr: "" });
    const maxOutputBytes = Buffer.byteLength(stdout);
    assert.deepEqual(await run(createSoxiCommand({ limits: { maxOutputBytes } }), repeated, flags), {
      exitCode: 0, stdout, stderr: ""
    });
    assert.deepEqual(await run(createSoxiCommand({ limits: { maxOutputBytes: maxOutputBytes - 1 } }), repeated, flags), {
      exitCode: 1, stdout: "", stderr: "soxi: Media output limit exceeded\n"
    });
  });
}

test("bundled AIFF inspection preserves shared input and memory admission failures", async () => {
  const reason = new Error("AIFF inspection refused");
  const maxBytes = Buffer.from(repeated.hex, "hex").length - 1;
  for (const context of [
    { memoryBudget: { reserve() { throw reason; } } },
    { inputBudget: { maxBytes, check(bytes: number) { if (bytes > maxBytes) throw reason; } } }
  ]) {
    await assert.rejects(run(createSoxiCommand(), repeated, ["-a"], context), error => error === reason);
  }
});
