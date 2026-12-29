import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { sedCommands } from "../src/commands/sed/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";

test("bundled sed converts high bytes in C while preserving UTF-8 and plain replacements", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(sedCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  // Recorded GNU sed 4.9 output; exercise stdin and a virtual file operand.
  const input = Buffer.from("c3a9615a0a", "hex");
  await writeFuseFile(fs, "/input", input);
  for (const operand of ["", " /input"]) {
    for (const [locale, replacement, expected] of [
      ["C", "\\U&", "ffff415a0a"],
      ["C", "\\u&", "ffa9615a0a"],
      ["C", "&", "c3a9615a0a"],
      ["C.UTF-8", "\\U&", "c389415a0a"],
    ] as const) {
      const result = await shell.exec(`LC_ALL=${locale} sed 's/.*/${replacement}/'${operand}`, { stdin: input });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), expected);
    }
  }
});
