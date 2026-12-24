import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext, CommandDefinition } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { createSoxiCommand } from "../../src/commands/soxi/index.js";
import reference from "../fixtures/soxi-float.json" with { type: "json" };

async function inspect(command: CommandDefinition, args: readonly string[], fs: CommandContext["fs"], signal = AbortSignal.timeout(5000)) {
  let stdout = "", stderr = "";
  const result = await command.execute({
    command: command.name, args: [...(command.name === "sox" ? ["--i"] : []), ...args],
    fs, cwd: "/", env: { LC_ALL: "C" }, stdin: (async function* () {})(), signal,
    stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } }
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

test("bundled SoXi and SoX match recorded headerless float metadata and diagnostics", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const file of reference.files) {
      const bytes = new Uint8Array(Buffer.from(file.hex, "hex"));
      await writeFuseFile(fs, `/${file.name}`, bytes);
      for (const command of [createSoxiCommand(), createSoxCommand()]) {
        for (const [flag, stdout] of Object.entries(file.stdout)) {
          assert.deepEqual(await inspect(command, [...(flag ? [flag] : []), file.name], fs),
            { exitCode: 0, stdout, stderr: file.stderr[command.name as "sox" | "soxi"] },
            `${command.name} ${flag} ${file.name} (${file.samples} samples)`);
        }
      }
      assert.deepEqual(await readFuseFile(fs, `/${file.name}`), bytes);
    }
  } finally { await fs.destroy(); }
});

test("float inspection preserves input, output and operation limits and cancellation", async () => {
  const fs = createMemoryFuseFileSystem();
  const file = reference.files[0]!;
  const bytes = Buffer.from(file.hex, "hex");
  try {
    await writeFuseFile(fs, `/${file.name}`, bytes);
    for (const [limits, message] of [
      [{ maxInputBytes: bytes.length - 1 }, "Media input limit exceeded"],
      [{ maxOutputBytes: 1 }, "Media output limit exceeded"],
      [{ maxOperations: 1 }, "Media operation limit exceeded"]
    ] as const) {
      for (const command of [createSoxiCommand({ limits }), createSoxCommand({ limits })]) {
        const result = await inspect(command, ["-r", file.name], fs);
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, "");
        assert.ok(result.stderr.includes(message), result.stderr);
      }
    }
    const reason = new Error("cancel float inspection");
    for (const command of [createSoxiCommand(), createSoxCommand()])
      await assert.rejects(inspect(command, ["-r", file.name], fs, AbortSignal.abort(reason)), reason);
  } finally { await fs.destroy(); }
});

test("float metadata inspection reads a bounded prefix without decoding samples", async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    const bytes = Buffer.alloc(1024 * 1024);
    bytes.set(Buffer.from(reference.files[0]!.hex, "hex"));
    await writeFuseFile(fs, "/large.f32", bytes);
    const read = fs.read.bind(fs);
    let readBytes = 0;
    t.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
      const data = await read(...args);
      readBytes += data.byteLength;
      return data;
    });
    const result = await inspect(createSoxiCommand(), ["-s", "large.f32"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "262144\n");
    assert.ok(readBytes > 0 && readBytes <= 65536, `read ${readBytes} bytes`);
  } finally { await fs.destroy(); }
});

test("float filename hints preserve RIFF WAV detection", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    // Mono unsigned 8-bit PCM, one sample at 8000 Hz.
    const bytes = Buffer.from("524946462600000057415645666d74201000000001000100401f0000401f00000100080064617461010000008000", "hex");
    for (const name of ["control.wav", "control.f32", "control.f64"]) {
      await writeFuseFile(fs, `/${name}`, bytes);
      for (const command of [createSoxiCommand(), createSoxCommand()])
        assert.deepEqual(await inspect(command, ["-r", name], fs), { exitCode: 0, stdout: "8000\n", stderr: "" });
    }
  } finally { await fs.destroy(); }
});
