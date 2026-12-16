import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { ghCommands } from "../../src/commands/gh/index.js";

test("bundled gh rejects host operations and preserves ordinary aliases", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(ghCommands());
  t.after(() => shell.dispose());
  assert.equal((await shell.exec("gh alias set host '!gh version'")).exitCode, 0);
  for (const [source, diagnostic] of [
    ["gh host", "shell aliases are not supported in this sandbox"],
    ["gh extension exec demo", "extension exec is not supported in this sandbox"],
    ["gh codespace ssh -c demo", "codespace ssh is not supported in this sandbox"],
  ] as const) {
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 1, source);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, `gh: ${diagnostic}\n`);
  }
  assert.equal((await shell.exec("gh alias set plain version")).exitCode, 0);
  const neighbor = await shell.exec("gh plain");
  assert.equal(neighbor.exitCode, 0, neighbor.stderr);
  assert.ok(neighbor.stdout.startsWith("gh version 2.67.0"));
});
