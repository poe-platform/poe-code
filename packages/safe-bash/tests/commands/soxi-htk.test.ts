import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext, CommandDefinition } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { createSoxiCommand } from "../../src/commands/soxi/index.js";
import fixtures from "../fixtures/soxi-htk.json" with { type: "json" };

async function inspect(command: CommandDefinition, args: string[], fs: CommandContext["fs"]) {
  let stdout = "", stderr = "";
  const result = await command.execute({
    command: command.name, args, fs, cwd: "/", env: { LC_ALL: "C" }, stdin: (async function* () {})(),
    signal: AbortSignal.timeout(5000),
    stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } }
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

// Recorded with SoX 14.4.2: sox -D -t s16 -L -c 1 -r 8000 -
// -e signed-integer -b 16 FILE.htk; mono PCM, 32 and 128 frames.
test("bundled SoXi reports HTK waveform metadata and sox --i shares inspection", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const { file, hex, report } of fixtures) {
      const bytes = new Uint8Array(Buffer.from(hex, "hex"));
      await writeFuseFile(fs, `/${file}`, bytes);
      assert.deepEqual(await inspect(createSoxiCommand(), [file], fs),
        { exitCode: 0, stdout: report, stderr: "" });
      assert.deepEqual(await inspect(createSoxCommand(), ["--i", "-r", file], fs),
        { exitCode: 0, stdout: "8000\n", stderr: "" });
      assert.deepEqual(await inspect(createSoxiCommand(), ["-a", file], fs),
        { exitCode: 0, stdout: "", stderr: "" });
      assert.deepEqual(await readFuseFile(fs, `/${file}`), bytes);
    }
  } finally { await fs.destroy(); }
});

test("HTK inspection preserves input, output and operation limits", async () => {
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

test("HTK inspection counts frames from its header without reading the PCM payload", async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    const bytes = new Uint8Array(12 + 1024 * 1024);
    bytes.set(Buffer.from(fixtures[0]!.hex, "hex"));
    new DataView(bytes.buffer).setUint32(0, 524288);
    await writeFuseFile(fs, "/large.htk", bytes);
    const read = fs.read.bind(fs);
    let readBytes = 0;
    t.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
      const data = await read(...args);
      readBytes += data.byteLength;
      return data;
    });
    assert.deepEqual(await inspect(createSoxCommand(), ["--i", "-s", "large.htk"], fs),
      { exitCode: 0, stdout: "524288\n", stderr: "" });
    assert.ok(readBytes > 0 && readBytes <= 65536, `read ${readBytes} bytes`);
  } finally { await fs.destroy(); }
});
