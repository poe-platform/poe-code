import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext, CommandDefinition } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { createSoxiCommand } from "../../src/commands/soxi/index.js";
import reference from "../fixtures/soxi-alaw.json" with { type: "json" };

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

test("bundled audio inspection matches recorded A-law and reversed-bit A-law metadata", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const { name, hex, outputs, stderr } of reference.files) {
      const bytes = new Uint8Array(Buffer.from(hex, "hex"));
      await writeFuseFile(fs, `/${name}`, bytes);
      // Exercise the shared metadata renderer once, plus both public entry points.
      for (const [flag, stdout] of Object.entries(outputs)) {
        assert.deepEqual(await inspect(createSoxiCommand(), [...(flag ? [flag] : []), name], fs),
          { exitCode: 0, stdout, stderr }, `${flag} ${name}: ${bytes.length} bytes`);
      }
      for (const flag of ["", "-r"] as const) {
        assert.deepEqual(await inspect(createSoxCommand(), [...(flag ? [flag] : []), name], fs),
          { exitCode: 0, stdout: outputs[flag], stderr: stderr.replaceAll("soxi WARN", "sox WARN") });
      }
      assert.deepEqual(await readFuseFile(fs, `/${name}`), bytes);
    }
  } finally { await fs.destroy(); }
});

test("A-law inspection retains container detection, warning verbosity and quotas", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const { hex } = reference.files[0]!;
    await writeFuseFile(fs, "/clip.al", Buffer.from(hex, "hex"));
    // Mono unsigned 8-bit RIFF PCM, one sample at 16000 Hz.
    const wav = Buffer.from("524946462600000057415645666d74201000000001000100803e0000803e00000100080064617461010000008000", "hex");
    for (const name of ["control.wav", "control.al", "control.la"]) await writeFuseFile(fs, `/${name}`, wav);
    for (const create of [createSoxiCommand, createSoxCommand]) {
      assert.deepEqual(await inspect(create(), ["-r", "control.wav", "control.al", "control.la"], fs),
        { exitCode: 0, stdout: "16000\n16000\n16000\n", stderr: "" });
      assert.deepEqual(await inspect(create(), ["-V0", "-r", "clip.al"], fs),
        { exitCode: 0, stdout: "8000\n", stderr: "" });
      for (const [limits, message] of [
        [{ maxInputBytes: hex.length / 2 - 1 }, "Media input limit exceeded"],
        [{ maxOutputBytes: 1 }, "Media output limit exceeded"],
        [{ maxOperations: 1 }, "Media operation limit exceeded"]
      ] as const) {
        const result = await inspect(create({ limits }), ["-r", "clip.al"], fs);
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, "");
        assert.ok(result.stderr.includes(message), result.stderr);
      }
    }
  } finally { await fs.destroy(); }
});

test("A-law metadata reads stay bounded and propagate owner cancellation", async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    const read = fs.read.bind(fs);
    let readBytes = 0;
    t.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
      const bytes = await read(...args);
      readBytes += bytes.byteLength;
      return bytes;
    });
    const volumes: number[] = [];
    for (const samples of [131072, 524288]) {
      await writeFuseFile(fs, "/large.al", new Uint8Array(samples));
      let inputBytes = 0, checks = 0, held = 0, peak = 0;
      readBytes = 0;
      assert.deepEqual(await inspect(createSoxiCommand(), ["-V0", "-s", "large.al"], fs, {
        inputBudget: { maxBytes: 1024 * 1024, check(bytes) { inputBytes += bytes; } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          held += bytes;
          peak = Math.max(peak, held);
          return () => { held -= bytes; };
        } }
      }), { exitCode: 0, stdout: `${samples}\n`, stderr: "" });
      assert.ok(readBytes > 0 && readBytes <= 65536, `read ${readBytes} bytes`);
      assert.ok(inputBytes >= readBytes);
      assert.ok(checks > 1);
      assert.equal(held, 0);
      assert.ok(peak > 0);
      volumes.push(readBytes, peak);
    }
    assert.deepEqual(volumes.slice(0, 2), volumes.slice(2), "metadata costs grew with sample count");
    const reason = new Error("owner stopped A-law inspection");
    await assert.rejects(inspect(createSoxiCommand(), ["-r", "large.al"], fs, {
      checkBudget() { throw reason; }
    }), error => error === reason);
    const controller = new AbortController();
    t.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
      const bytes = await read(...args);
      controller.abort(reason);
      return bytes;
    });
    await assert.rejects(inspect(createSoxCommand(), ["-r", "large.al"], fs,
      { signal: controller.signal }), error => error === reason);
  } finally { await fs.destroy(); }
});
