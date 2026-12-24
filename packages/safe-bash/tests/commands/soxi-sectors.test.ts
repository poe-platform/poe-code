import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { createSoxiCommand } from "../../src/commands/soxi/index.js";
import reports from "../fixtures/soxi-sectors/reports.json" with { type: "json" };

// Recorded with SoX 14.4.2, LC_ALL=C: 48000 Hz mono PCM, without dithering.
// CDDA sectors use frames / rate * 44100 / 588 and six significant digits.
test("bundled soxi and sox --i preserve CDDA sector rounding and sample counts", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const { file, report, samples } of reports) {
      const bytes = readFileSync(new URL(`../fixtures/soxi-sectors/${file}`, import.meta.url));
      await writeFuseFile(fs, `/${file}`, bytes);
      for (const command of [createSoxiCommand(), createSoxCommand()]) {
        for (const [flags, expected] of [[[], report], [["-s"], samples]] as const) {
          const args = [...(command.name === "sox" ? ["--i"] : []), ...flags, file];
          let stdout = "", stderr = "";
          const result = await command.execute({
            command: command.name, args, fs, cwd: "/", env: { LC_ALL: "C" }, stdin: (async function* () {})(),
            signal: AbortSignal.timeout(5000),
            stdout: { async write(data) { stdout += Buffer.from(data).toString(); } },
            stderr: { async write(data) { stderr += Buffer.from(data).toString(); } }
          });
          assert.deepEqual({ exitCode: result.exitCode, stdout, stderr },
            { exitCode: 0, stdout: expected, stderr: "" }, `${command.name} ${args.join(" ")}`);
        }
      }
      assert.deepEqual(await readFuseFile(fs, `/${file}`), new Uint8Array(bytes));
    }
  } finally { await fs.destroy(); }
});
