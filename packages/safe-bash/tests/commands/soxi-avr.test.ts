import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext, CommandDefinition } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { createSoxiCommand } from "../../src/commands/soxi/index.js";
import reports from "../fixtures/soxi-avr/reports.json" with { type: "json" };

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

// SoX 14.4.2 recordings: sox -D -t s16 -L -c CHANNELS -r 8000 -
// -e signed-integer -b 16 FILE.avr. Mono/stereo, 32/128 frames.
// Native reports unknown length despite the AVR header's sample count.
test("bundled SoXi inspects AVR recordings with native unknown-length reports", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const { args } of reports.filter(report => report.args.length === 1)) {
      const file = args[0]!;
      await writeFuseFile(fs, `/${file}`,
        readFileSync(new URL(`../fixtures/soxi-avr/${file}`, import.meta.url)));
    }
    for (const { args, stdout } of reports) {
      assert.deepEqual(await inspect(createSoxiCommand(), args, fs),
        { exitCode: 0, stdout, stderr: "" }, `soxi ${args.join(" ")}`);
    }
    for (const { args, stdout } of reports.filter(report => report.args.length === 1)) {
      assert.deepEqual(await inspect(createSoxCommand(), ["--i", ...args], fs),
        { exitCode: 0, stdout, stderr: "" }, `sox --i ${args.join(" ")}`);
      const file = args[0]!;
      assert.deepEqual(await readFuseFile(fs, `/${file}`),
        new Uint8Array(readFileSync(new URL(`../fixtures/soxi-avr/${file}`, import.meta.url))));
    }
    await writeFuseFile(fs, "/recording.bin", await readFuseFile(fs, "/avr-2-32.avr"));
    assert.deepEqual(await inspect(createSoxCommand(), ["--i", "-r", "recording.bin"], fs),
      { exitCode: 0, stdout: "8000\n", stderr: "" });
  } finally { await fs.destroy(); }
});

test("AVR inspection retains input, output and work limits", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = readFileSync(new URL("../fixtures/soxi-avr/avr-1-32.avr", import.meta.url));
  try {
    await writeFuseFile(fs, "/recording.avr", bytes);
    for (const create of [createSoxiCommand, createSoxCommand]) {
      const args = [...(create === createSoxCommand ? ["--i"] : []), "recording.avr"];
      for (const [limits, message] of [
        [{ maxInputBytes: bytes.length - 1 }, "Media input limit exceeded"],
        [{ maxOutputBytes: 1 }, "Media output limit exceeded"],
        [{ maxOperations: 1 }, "Media operation limit exceeded"]
      ] as const) {
        const result = await inspect(create({ limits }), args, fs);
        assert.equal(result.exitCode, 1);
        assert.ok(Buffer.byteLength(result.stdout) <= ("maxOutputBytes" in limits ? limits.maxOutputBytes : 0));
        assert.ok(result.stderr.includes(message), result.stderr);
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/recording.avr"), new Uint8Array(bytes));
  } finally { await fs.destroy(); }
});

test("AVR inspection reads a bounded prefix without scanning PCM samples", async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    const bytes = new Uint8Array(128 + 1024 * 1024);
    bytes.set(readFileSync(new URL("../fixtures/soxi-avr/avr-1-32.avr", import.meta.url)));
    new DataView(bytes.buffer).setUint32(26, 524288);
    await writeFuseFile(fs, "/large.avr", bytes);
    const read = fs.read.bind(fs);
    let readBytes = 0;
    t.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
      const data = await read(...args);
      readBytes += data.byteLength;
      return data;
    });
    for (const create of [createSoxiCommand, createSoxCommand]) {
      readBytes = 0;
      const args = [...(create === createSoxCommand ? ["--i"] : []), "-s", "large.avr"];
      assert.deepEqual(await inspect(create(), args, fs),
        { exitCode: 0, stdout: "0\n", stderr: "" });
      assert.ok(readBytes > 0 && readBytes <= 65536, `read ${readBytes} bytes`);
    }
  } finally { await fs.destroy(); }
});
