import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext, CommandDefinition } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { createSoxiCommand } from "../../src/commands/soxi/index.js";
import reference from "../fixtures/soxi-raw.json" with { type: "json" };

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

test("bundled soxi and sox --i explain the missing raw sample rate exactly", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const { hex, results } of reference.cases) {
      const bytes = Buffer.from(hex, "hex");
      await writeFuseFile(fs, "/clip.raw", bytes);
      assert.deepEqual(await inspect(createSoxiCommand(), ["-r", "clip.raw"], fs), results.soxi);
      assert.deepEqual(await inspect(createSoxCommand(), ["-r", "clip.raw"], fs), results.sox);
      assert.deepEqual(await readFuseFile(fs, "/clip.raw"), new Uint8Array(bytes));
    }
  } finally { await fs.destroy(); }
});

test("raw filename hints preserve recognized WAV metadata and quiet failures", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    // Mono unsigned 8-bit RIFF PCM, one sample at 16000 Hz.
    const wav = Buffer.from("524946462600000057415645666d74201000000001000100803e0000803e00000100080064617461010000008000", "hex");
    for (const name of ["control.wav", "control.raw"]) await writeFuseFile(fs, `/${name}`, wav);
    await writeFuseFile(fs, "/clip.raw", Buffer.from(reference.cases[0]!.hex, "hex"));
    for (const create of [createSoxiCommand, createSoxCommand]) {
      assert.deepEqual(await inspect(create(), ["-r", "control.wav", "control.raw"], fs),
        { exitCode: 0, stdout: "16000\n16000\n", stderr: "" });
      assert.deepEqual(await inspect(create(), ["-V0", "-r", "clip.raw"], fs),
        { exitCode: 1, stdout: "", stderr: "" });
    }
  } finally { await fs.destroy(); }
});

test("raw metadata failures retain input limits, work accounting and cancellation", async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    const bytes = Buffer.from(reference.cases[0]!.hex, "hex");
    await writeFuseFile(fs, "/clip.raw", bytes);
    for (const [limits, message] of [
      [{ maxInputBytes: bytes.length - 1 }, "Media input limit exceeded"],
      [{ maxOperations: 1 }, "Media operation limit exceeded"]
    ] as const) {
      const result = await inspect(createSoxiCommand({ limits }), ["-r", "clip.raw"], fs);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(message), result.stderr);
    }
    const reason = new Error("owner stopped raw metadata inspection");
    await assert.rejects(inspect(createSoxiCommand(), ["-r", "clip.raw"], fs, {
      checkBudget() { throw reason; }
    }), error => error === reason);
    const read = fs.read.bind(fs), controller = new AbortController();
    t.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
      const data = await read(...args);
      controller.abort(reason);
      return data;
    });
    await assert.rejects(inspect(createSoxCommand(), ["-r", "clip.raw"], fs,
      { signal: controller.signal }), error => error === reason);
  } finally { await fs.destroy(); }
});
