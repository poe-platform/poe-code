import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { createSoxiCommand } from "../../src/commands/soxi/index.js";
import reports from "../fixtures/soxi-sphere/reports.json" with { type: "json" };

// Recorded with SoX 14.4.2: little-endian PCM16 SPHERE, 8000 Hz,
// mono 17 frames and stereo 600 frames, with 1024-byte padded headers.
test("bundled SoXi and sox --i inspect SPHERE without counting header padding as samples", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const { file, report, samples } of reports) {
      const bytes = readFileSync(new URL(`../fixtures/soxi-sphere/${file}`, import.meta.url));
      await writeFuseFile(fs, `/${file}`, bytes);
      for (const [command, args, expected] of [
        [createSoxiCommand(), [file], report],
        [createSoxCommand(), ["--i", "-s", file], samples],
        [createSoxiCommand({ limits: { maxInputBytes: 16 } }), [file], null]
      ] as const) {
        let stdout = "", stderr = "";
        const result = await command.execute({
          command: command.name, args, fs, cwd: "/", env: { LC_ALL: "C" }, stdin: (async function* () {})(),
          signal: AbortSignal.timeout(5000),
          stdout: { async write(data) { stdout += Buffer.from(data).toString(); } },
          stderr: { async write(data) { stderr += Buffer.from(data).toString(); } }
        });
        if (expected === null) {
          assert.notEqual(result.exitCode, 0);
          assert.equal(stdout, "");
          assert.match(stderr, /input limit/i);
        } else {
          assert.deepEqual({ exitCode: result.exitCode, stdout, stderr },
            { exitCode: 0, stdout: expected, stderr: "" }, `${command.name} ${args.join(" ")}`);
        }
      }
      assert.deepEqual(await readFuseFile(fs, `/${file}`), new Uint8Array(bytes));
    }
  } finally { await fs.destroy(); }
});
