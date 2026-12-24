import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext, CommandDefinition } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { createSoxiCommand } from "../../src/commands/soxi/index.js";
import { encodeWav } from "../../src/audio-ast.js";
import reference from "../fixtures/soxi-txw.json" with { type: "json" };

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

test("bundled SoXi matches recorded TX-16W reports, including unknown sample counts", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [file, hex] of Object.entries(reference.files))
      await writeFuseFile(fs, "/" + file, Buffer.from(hex, "hex"));
    for (const { args, stdout } of reference.reports)
      assert.deepEqual(await inspect(createSoxiCommand(), args, fs),
        { exitCode: 0, stdout, stderr: "" }, args.join(" "));
    // Both entry points share the upstream inspector; exercise the alias per fixture.
    for (const file of Object.keys(reference.files)) {
      const report = reference.reports.find(({ args }) => args.length === 1 && args[0] === file)!;
      assert.deepEqual(await inspect(createSoxCommand(), ["--i", file], fs),
        { exitCode: 0, stdout: report.stdout, stderr: "" });
    }
    for (const [file, hex] of Object.entries(reference.files))
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/" + file)), Buffer.from(hex, "hex"));
  } finally { await fs.destroy(); }
});

test("TX-16W detection preserves adjacent PCM WAV inspection through both commands", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const file = "txw-1-64.txw";
    await writeFuseFile(fs, "/" + file, Buffer.from(reference.files[file], "hex"));
    await writeFuseFile(fs, "/control.wav", encodeWav({ sampleRate: 8000, channels: [new Float64Array(64)] }));
    for (const create of [createSoxiCommand, createSoxCommand]) {
      const prefix = create === createSoxCommand ? ["--i"] : [];
      for (const [name, stdout] of [[file, "50000\n"], ["control.wav", "8000\n"]] as const)
        assert.deepEqual(await inspect(create(), [...prefix, "-r", name], fs),
          { exitCode: 0, stdout, stderr: "" });
    }
  } finally { await fs.destroy(); }
});

test("TX-16W inspection retains input, output and operation limits through both commands", async () => {
  const fs = createMemoryFuseFileSystem();
  const file = "txw-1-64.txw", bytes = Buffer.from(reference.files[file], "hex");
  try {
    await writeFuseFile(fs, "/" + file, bytes);
    for (const create of [createSoxiCommand, createSoxCommand]) {
      const prefix = create === createSoxCommand ? ["--i"] : [];
      assert.deepEqual(await inspect(create({ limits: { maxInputBytes: bytes.length, maxOutputBytes: 6 } }),
        [...prefix, "-r", file], fs), { exitCode: 0, stdout: "50000\n", stderr: "" });
      for (const [limits, message, stdout] of [
        [{ maxInputBytes: bytes.length - 1 }, "Media input limit exceeded", ""],
        [{ maxOutputBytes: 5 }, "Media output limit exceeded", ""],
        [{ maxOperations: 1 }, "Media operation limit exceeded", ""]
      ] as const) {
        const result = await inspect(create({ limits }), [...prefix, "-r", file], fs);
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, stdout);
        assert.ok(result.stderr.includes(message), result.stderr);
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/" + file)), bytes);
  } finally { await fs.destroy(); }
});
