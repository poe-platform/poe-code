import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext, CommandDefinition } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { createSoxiCommand } from "../../src/commands/soxi/index.js";
import reference from "../fixtures/soxi-cdda/reference.json" with { type: "json" };

async function inspect(command: CommandDefinition, args: string[], fs: CommandContext["fs"], extra: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await command.execute({
    command: command.name, args: [...(command.name === "sox" ? ["--i"] : []), ...args],
    fs, cwd: "/", env: { LC_ALL: "C" }, stdin: (async function* () {})(), signal: AbortSignal.timeout(5000), ...extra,
    stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } }
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

test("bundled CDDA inspection matches recorded reports and preserves cdda/cdr type names", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const { fixture, name, stdout } of reference.cases) {
      const bytes = await readFile(new URL(`../fixtures/soxi-cdda/${fixture}`, import.meta.url));
      await writeFuseFile(fs, `/${name}`, bytes);
      for (const [flag, expected] of Object.entries(stdout)) {
        assert.deepEqual(await inspect(createSoxiCommand(), [...(flag ? [flag] : []), name], fs),
          { exitCode: 0, stdout: expected, stderr: "" }, `${fixture}: soxi ${flag} ${name}`);
      }
      // Both commands share the metadata renderer; verify forwarding separately.
      for (const flag of ["", "-r", "-t"] as const) {
        assert.deepEqual(await inspect(createSoxCommand(), [...(flag ? [flag] : []), name], fs),
          { exitCode: 0, stdout: stdout[flag], stderr: "" }, `${fixture}: sox --i ${flag} ${name}`);
      }
      assert.deepEqual(await readFuseFile(fs, `/${name}`), new Uint8Array(bytes));
    }
  } finally { await fs.destroy(); }
});

test("CDDA filename hints preserve RIFF WAV rate detection", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    // Mono unsigned 8-bit RIFF PCM, one sample at 8000 Hz.
    const wav = Buffer.from("524946462600000057415645666d74201000000001000100401f0000401f00000100080064617461010000008000", "hex");
    for (const name of ["control.wav", "control.cdda", "control.cdr"]) await writeFuseFile(fs, `/${name}`, wav);
    for (const command of [createSoxiCommand(), createSoxCommand()]) {
      assert.deepEqual(await inspect(command, ["-r", "control.wav", "control.cdda", "control.cdr"], fs),
        { exitCode: 0, stdout: "8000\n8000\n8000\n", stderr: "" });
    }
  } finally { await fs.destroy(); }
});

test("CDDA inspection retains byte and work limits and owner cancellation", async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    const bytes = await readFile(new URL("../fixtures/soxi-cdda/256.cdda", import.meta.url));
    await writeFuseFile(fs, "/clip.cdda", bytes);
    for (const [limits, message] of [
      [{ maxInputBytes: bytes.length - 1 }, "Media input limit exceeded"],
      [{ maxOutputBytes: 1 }, "Media output limit exceeded"],
      [{ maxOperations: 1 }, "Media operation limit exceeded"]
    ] as const) {
      const result = await inspect(createSoxiCommand({ limits }), ["-r", "clip.cdda"], fs);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(message), result.stderr);
    }
    const controller = new AbortController();
    const reason = new Error("cancel CDDA inspection");
    const read = fs.read.bind(fs);
    t.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
      const data = await read(...args);
      controller.abort(reason);
      return data;
    });
    await assert.rejects(inspect(createSoxCommand(), ["-r", "clip.cdda"], fs,
      { signal: controller.signal }), error => error === reason);
  } finally { await fs.destroy(); }
});

test("CDDA metadata skips sample payloads while retaining input and work accounting", async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    let readBytes = 0;
    const read = fs.read.bind(fs);
    t.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
      const data = await read(...args);
      readBytes += data.byteLength;
      return data;
    });
    const volumes: number[] = [];
    for (const samples of [32768, 131072]) {
      await writeFuseFile(fs, "/large.cdda", new Uint8Array(samples * 4));
      let inputBytes = 0, checks = 0;
      readBytes = 0;
      assert.deepEqual(await inspect(createSoxiCommand(), ["-s", "large.cdda"], fs, {
        inputBudget: { maxBytes: 1024 * 1024, check(bytes) { inputBytes += bytes; } },
        checkBudget() { checks++; }
      }), { exitCode: 0, stdout: `${samples}\n`, stderr: "" });
      assert.ok(readBytes > 0 && readBytes <= 65536, `read ${readBytes} bytes`);
      assert.ok(inputBytes >= readBytes, `accounted for ${inputBytes} of ${readBytes} bytes`);
      assert.ok(checks > 1);
      volumes.push(readBytes);
    }
    assert.equal(volumes[0], volumes[1], "metadata reads grew with sample payload");
    const reason = new Error("owner stopped metadata inspection");
    await assert.rejects(inspect(createSoxiCommand(), ["-s", "large.cdda"], fs,
      { checkBudget() { throw reason; } }), error => error === reason);
  } finally { await fs.destroy(); }
});
