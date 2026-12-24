import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext, CommandDefinition } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { createSoxiCommand } from "../../src/commands/soxi/index.js";
import reference from "../fixtures/soxi-hcom.json" with { type: "json" };

async function inspect(command: CommandDefinition, args: readonly string[], fs: CommandContext["fs"]) {
  let stdout = "", stderr = "";
  const result = await command.execute({
    command: command.name, args, fs, cwd: "/", env: { LC_ALL: "C" }, stdin: (async function* () {})(),
    signal: AbortSignal.timeout(5000),
    stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } }
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

// SoX 14.4.2: sox -D -t s16 -L -c 1 -r 11025 - FILE.hcom.
// Inspection emits metadata with unknown length and exits 1, even though
// decoding these 64-, 256- and 1024-frame recordings succeeds.
test("bundled SoXi and SoX preserve HCOM reports and inspection status", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const { name, hex, report } of reference.files) {
      const bytes = new Uint8Array(Buffer.from(hex, "hex"));
      await writeFuseFile(fs, `/${name}`, bytes);
      assert.deepEqual(await inspect(createSoxiCommand(), [name], fs),
        { ...reference.result, stdout: report });
      assert.deepEqual(await inspect(createSoxCommand(), ["--i", "-r", name], fs),
        { ...reference.result, stdout: "11025\n" });
      assert.deepEqual(await readFuseFile(fs, `/${name}`), bytes);
    }
    for (const [flag, stdout] of Object.entries(reference.flags)) {
      assert.deepEqual(await inspect(createSoxiCommand(), [flag, reference.files[0]!.name], fs),
        { ...reference.result, stdout }, flag);
    }
  } finally { await fs.destroy(); }
});

test("HCOM inspection preserves input, output and operation limits", async () => {
  const fs = createMemoryFuseFileSystem();
  const { name, hex } = reference.files[0]!;
  const bytes = new Uint8Array(Buffer.from(hex, "hex"));
  try {
    await writeFuseFile(fs, `/${name}`, bytes);
    for (const [limits, message] of [
      [{ maxInputBytes: bytes.length - 1 }, "Media input limit exceeded"],
      [{ maxOutputBytes: 1 }, "Media output limit exceeded"],
      [{ maxOperations: 1 }, "Media operation limit exceeded"]
    ] as const) {
      for (const [command, args] of [
        [createSoxiCommand({ limits }), ["-r", name]],
        [createSoxCommand({ limits }), ["--i", "-r", name]]
      ] as const) {
        const result = await inspect(command, args, fs);
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, "");
        assert.ok(result.stderr.includes(message), result.stderr);
      }
    }
    assert.deepEqual(await readFuseFile(fs, `/${name}`), bytes);
  } finally { await fs.destroy(); }
});

test("HCOM inspection reads a bounded header without decoding declared samples", async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    const bytes = Buffer.alloc(1024 * 1024);
    bytes.set(Buffer.from(reference.files[0]!.hex, "hex"));
    bytes.writeUInt32BE(0xffffffff, 132);
    await writeFuseFile(fs, "/large.hcom", bytes);
    const read = fs.read.bind(fs);
    let readBytes = 0;
    t.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
      const data = await read(...args);
      readBytes += data.byteLength;
      return data;
    });
    assert.deepEqual(await inspect(createSoxiCommand(), ["-s", "large.hcom"], fs),
      { ...reference.result, stdout: "0\n" });
    assert.ok(readBytes > 0 && readBytes <= 65536, `read ${readBytes} bytes`);
  } finally { await fs.destroy(); }
});

test("HCOM inspection status does not prevent reporting the adjacent PCM WAV control", async () => {
  const fs = createMemoryFuseFileSystem();
  const { name, hex } = reference.files[0]!;
  try {
    await writeFuseFile(fs, `/${name}`, Buffer.from(hex, "hex"));
    // Mono unsigned 8-bit PCM, one sample at 8000 Hz.
    await writeFuseFile(fs, "/control.wav", Buffer.from(
      "524946462600000057415645666d74201000000001000100401f0000401f00000100080064617461010000008000", "hex"));
    for (const [command, args] of [
      [createSoxiCommand(), ["-r", name, "control.wav"]],
      [createSoxCommand(), ["--i", "-r", name, "control.wav"]]
    ] as const) {
      assert.deepEqual(await inspect(command, args, fs),
        { ...reference.result, stdout: "11025\n8000\n" });
    }
  } finally { await fs.destroy(); }
});
