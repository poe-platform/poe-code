import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "safe-bash-contracts";
import { factorCommands } from "../../src/commands/factor/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled factor exposes help and preserves UTF-8 diagnostic redirection", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(factorCommands());
  context.after(async () => { await shell.dispose(); await fs.destroy(); });
  const help = await shell.exec("factor --help");
  assert.equal(help.exitCode, 0);
  assert.equal(help.stderr, "");
  assert.ok(help.stdout.includes("-h, --exponents"));
  const result = await shell.exec("LC_ALL=C.UTF-8 factor é 12 > /factors 2> /diagnostics");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "", ""]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/factors")), "12: 2 2 3\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/diagnostics")), "factor: ‘é’ is not a valid positive integer\n");
});
