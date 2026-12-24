import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext, CommandDefinition } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { createSoxiCommand } from "../../src/commands/soxi/index.js";
import fixture from "../fixtures/soxi-dat.json" with { type: "json" };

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

test("bundled SoXi inspects DAT text and sox --i preserves unknown sample length", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new TextEncoder().encode(fixture.text);
  try {
    await writeFuseFile(fs, `/${fixture.file}`, bytes);
    assert.deepEqual(await inspect(createSoxiCommand(), [fixture.file], fs),
      { exitCode: 0, stdout: fixture.report, stderr: "" });
    assert.deepEqual(await inspect(createSoxCommand(), ["--i", "-s", fixture.file], fs),
      { exitCode: 0, stdout: "0\n", stderr: "" });
    assert.deepEqual(await inspect(createSoxiCommand(), ["-a", fixture.file], fs),
      { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(await readFuseFile(fs, `/${fixture.file}`), bytes);
  } finally { await fs.destroy(); }
});

test("DAT inspection preserves input, output and operation limits", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new TextEncoder().encode(fixture.text);
  try {
    await writeFuseFile(fs, `/${fixture.file}`, bytes);
    for (const [limits, message] of [
      [{ maxInputBytes: bytes.length - 1 }, "Media input limit exceeded"],
      [{ maxOutputBytes: 1 }, "Media output limit exceeded"],
      [{ maxOperations: 1 }, "Media operation limit exceeded"]
    ] as const) {
      const result = await inspect(createSoxiCommand({ limits }), ["-r", fixture.file], fs);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(message), result.stderr);
    }
    assert.deepEqual(await readFuseFile(fs, `/${fixture.file}`), bytes);
  } finally { await fs.destroy(); }
});

test("DAT inspection reads the header without scanning the PCM rows", async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    const firstRow = fixture.text.indexOf("\n", fixture.text.indexOf("\n") + 1) + 1;
    const text = fixture.text.slice(0, firstRow) + fixture.text.slice(firstRow).repeat(512);
    await writeFuseFile(fs, "/large.dat", new TextEncoder().encode(text));
    const read = fs.read.bind(fs);
    let readBytes = 0;
    t.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
      const bytes = await read(...args);
      readBytes += bytes.byteLength;
      return bytes;
    });
    assert.deepEqual(await inspect(createSoxCommand(), ["--i", "-r", "large.dat"], fs),
      { exitCode: 0, stdout: "8000\n", stderr: "" });
    assert.ok(readBytes > 0 && readBytes <= 65536, `read ${readBytes} bytes`);
  } finally { await fs.destroy(); }
});
