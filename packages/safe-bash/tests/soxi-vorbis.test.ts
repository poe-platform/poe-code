import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { createSoxiCommand } from "../src/commands/soxi/index.js";

// Recorded SoX 14.4.2: Ogg Vorbis is reported as vorbis for both suffixes.
test("bundled soxi and sox --i report Vorbis", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = readFileSync(new URL("./fixtures/soxi-vorbis/mono.ogg", import.meta.url));
  try {
    for (const command of [createSoxiCommand(), createSoxCommand()]) {
      const file = command.name === "soxi" ? "clip.ogg" : "clip.vorbis";
      await writeFuseFile(fs, "/" + file, input);
      let stdout = "", stderr = "";
      const result = await command.execute({
        command: command.name, args: [...(command.name === "sox" ? ["--i"] : []), "-t", file],
        cwd: "/", env: {}, fs, signal: AbortSignal.timeout(5000),
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
        exitCode: 0, stdout: "vorbis\n", stderr: ""
      });
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/" + file)), input);
    }
  } finally { await fs.destroy(); }
});
