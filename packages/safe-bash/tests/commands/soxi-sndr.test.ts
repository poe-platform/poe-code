import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext, CommandDefinition } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { createSoxiCommand } from "../../src/commands/soxi/index.js";
import fixtures from "../fixtures/soxi-sndr.json" with { type: "json" };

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

// SoX 14.4.2: sox -D -t s16 -L -c 1 -r 8000 - FILE.sndr.
// Sounder stores mono unsigned 8-bit PCM after its eight-byte header.
test("bundled SoXi reports Sounder metadata and SoX shares inspection", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const { file, hex, report, flags } of fixtures) {
      const bytes = new Uint8Array(Buffer.from(hex, "hex"));
      await writeFuseFile(fs, `/${file}`, bytes);
      assert.deepEqual(await inspect(createSoxiCommand(), [file], fs),
        { exitCode: 0, stdout: report, stderr: "" });
      for (const [flag, stdout] of Object.entries(flags)) {
        assert.deepEqual(await inspect(createSoxiCommand(), [flag, file], fs),
          { exitCode: 0, stdout, stderr: "" }, `${file} ${flag}`);
      }
      assert.deepEqual(await inspect(createSoxCommand(), ["--i", "-r", file], fs),
        { exitCode: 0, stdout: "8000\n", stderr: "" });
      assert.deepEqual(await readFuseFile(fs, `/${file}`), bytes);
    }
  } finally { await fs.destroy(); }
});

test("Sounder inspection rejects truncated and invalid headers", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const bytes = new Uint8Array(Buffer.from(fixtures[0]!.hex, "hex"));
    const invalid = bytes.slice();
    invalid[0] = 1;
    for (const data of [bytes.subarray(0, 7), invalid]) {
      await writeFuseFile(fs, "/invalid.sndr", data);
      for (const [command, args] of [
        [createSoxiCommand(), ["-r", "invalid.sndr"]],
        [createSoxCommand(), ["--i", "-r", "invalid.sndr"]]
      ] as const) {
        const result = await inspect(command, args, fs);
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, "");
        assert.notEqual(result.stderr, "");
      }
    }
  } finally { await fs.destroy(); }
});

test("Sounder inspection preserves input, output and operation limits", async () => {
  const fs = createMemoryFuseFileSystem();
  const { file, hex } = fixtures[0]!;
  const bytes = new Uint8Array(Buffer.from(hex, "hex"));
  try {
    await writeFuseFile(fs, `/${file}`, bytes);
    for (const [limits, message] of [
      [{ maxInputBytes: bytes.length - 1 }, "Media input limit exceeded"],
      [{ maxOutputBytes: 1 }, "Media output limit exceeded"],
      [{ maxOperations: 1 }, "Media operation limit exceeded"]
    ] as const) {
      const result = await inspect(createSoxiCommand({ limits }), ["-r", file], fs);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(message), result.stderr);
    }
    assert.deepEqual(await readFuseFile(fs, `/${file}`), bytes);
  } finally { await fs.destroy(); }
});

test("Sounder inspection derives mono frame counts without reading the full PCM payload", async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    const bytes = new Uint8Array(8 + 1024 * 1024);
    bytes.set(Buffer.from(fixtures[0]!.hex, "hex"));
    await writeFuseFile(fs, "/large.sndr", bytes);
    const read = fs.read.bind(fs);
    let readBytes = 0;
    t.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
      const data = await read(...args);
      readBytes += data.byteLength;
      return data;
    });
    assert.deepEqual(await inspect(createSoxCommand(), ["--i", "-s", "large.sndr"], fs),
      { exitCode: 0, stdout: "1048576\n", stderr: "" });
    assert.ok(readBytes > 0 && readBytes <= 65536, `read ${readBytes} bytes`);
  } finally { await fs.destroy(); }
});


test("Sounder frame counts remain distinct from interleaved stereo WAV samples", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    // The control has 64 stereo frames (128 unsigned 8-bit samples) at 8000 Hz.
    const wav = Buffer.alloc(44 + 128, 128);
    wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4);
    wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22);
    wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
    wav.writeUInt16LE(2, 32); wav.writeUInt16LE(8, 34);
    wav.write("data", 36); wav.writeUInt32LE(128, 40);
    await writeFuseFile(fs, "/stereo.wav", wav);
    const { file, hex } = fixtures[0]!;
    await writeFuseFile(fs, `/${file}`, Buffer.from(hex, "hex"));
    for (const [flag, stdout] of [
      ["-s", "64\n64\n"], ["-D", "0.008000\n0.008000\n"],
      ["-c", "1\n2\n"], ["-r", "8000\n8000\n"]
    ]) {
      assert.deepEqual(await inspect(createSoxiCommand(), [flag!, file, "stereo.wav"], fs),
        { exitCode: 0, stdout, stderr: "" });
    }
  } finally { await fs.destroy(); }
});
