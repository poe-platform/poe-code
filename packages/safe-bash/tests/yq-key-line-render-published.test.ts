import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { yqCommands } from "../src/commands/yq/index.js";

test("bundled yq places mapping key line comments on native output lines", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(yqCommands());
  try {
    for (const [input, expected] of [
      ["a: 8080\nb: end\n", "a: 8080 # note\nb: end\n"],
      ["a: [one, two]\nb: end\n", "a: [one, two]\nb: end # note\n"],
      ["a:\n  port: 8080\nb: end\n", "a: # note\n  port: 8080\nb: end\n"],
    ]) {
      await writeFuseFile(fs, "/input.yaml", new TextEncoder().encode(input));
      const expression = '(.a | key) line_comment = "note"';
      const result = await shell.exec(`yq '${expression}' input.yaml`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.yaml")), input);
      const inplace = await shell.exec(`yq -i '${expression}' input.yaml`);
      assert.deepEqual([inplace.exitCode, inplace.stdout, inplace.stderr], [0, "", ""]);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.yaml")), expected);
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});
