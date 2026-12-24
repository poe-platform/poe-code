import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext, CommandDefinition } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { createSoxiCommand } from "../../src/commands/soxi/index.js";
import { encodeWav } from "../../src/audio-ast.js";
import fixture from "../fixtures/soxi-gsrt.json" with { type: "json" };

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

test("bundled SoXi matches recorded GSRT metadata and sox --i uses the same inspector", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [file, hex] of Object.entries(fixture.files))
      await writeFuseFile(fs, `/${file}`, Buffer.from(hex, "hex"));
    for (const { args, stdout } of fixture.reports)
      assert.deepEqual(await inspect(createSoxiCommand(), args, fs),
        { exitCode: 0, stdout, stderr: "" }, args.join(" "));
    for (const file of Object.keys(fixture.files)) {
      const report = fixture.reports.find(({ args }) => args.length === 1 && args[0] === file)!;
      assert.deepEqual(await inspect(createSoxCommand(), ["--i", file], fs),
        { exitCode: 0, stdout: report.stdout, stderr: "" });
    }
    for (const [file, hex] of Object.entries(fixture.files))
      assert.deepEqual(Buffer.from(await readFuseFile(fs, `/${file}`)), Buffer.from(hex, "hex"));
  } finally { await fs.destroy(); }
});

test("GSRT sample counts are mono frames and WAV control counts remain per channel", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const gsrt = Buffer.from(fixture.files["gsrt-1-64.gsrt"], "hex");
    assert.equal(gsrt.length - 512, 64);
    await writeFuseFile(fs, "/ring.gsrt", gsrt);
    await writeFuseFile(fs, "/control.wav", encodeWav({
      sampleRate: 8000, channels: [new Float64Array(64), new Float64Array(64)]
    }));
    for (const [file, channels] of [["ring.gsrt", "1\n"], ["control.wav", "2\n"]]) {
      for (const [flag, stdout] of [["-c", channels], ["-s", "64\n"], ["-r", "8000\n"]])
        assert.deepEqual(await inspect(createSoxiCommand(), [flag!, file!], fs),
          { exitCode: 0, stdout, stderr: "" });
    }
  } finally { await fs.destroy(); }
});

test("GSRT inspection preserves input, output and operation limits through both commands", async () => {
  const fs = createMemoryFuseFileSystem();
  const file = "gsrt-1-64.gsrt";
  const bytes = Buffer.from(fixture.files[file], "hex");
  try {
    await writeFuseFile(fs, `/${file}`, bytes);
    for (const create of [createSoxiCommand, createSoxCommand]) {
      const prefix = create === createSoxCommand ? ["--i"] : [];
      assert.deepEqual(await inspect(create({ limits: { maxInputBytes: bytes.length, maxOutputBytes: 5 } }),
        [...prefix, "-r", file], fs), { exitCode: 0, stdout: "8000\n", stderr: "" });
      for (const [limits, message, stdout] of [
        [{ maxInputBytes: bytes.length - 1 }, "Media input limit exceeded", ""],
        [{ maxOutputBytes: 4 }, "Media output limit exceeded", ""],
        [{ maxOperations: 1 }, "Media operation limit exceeded", ""]
      ] as const) {
        const result = await inspect(create({ limits }), [...prefix, "-r", file], fs);
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, stdout);
        assert.ok(result.stderr.includes(message), result.stderr);
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, `/${file}`)), bytes);
  } finally { await fs.destroy(); }
});
