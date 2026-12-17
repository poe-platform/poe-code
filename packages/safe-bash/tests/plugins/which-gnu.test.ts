import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { whichCommands } from "../../src/commands/which/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

test("which GNU definitions pass through pipelines and command substitutions without execution", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/bin");
  await writeFuseFile(fs, "/bin/demo", new Uint8Array(), { mode: 0o755 });
  const shell = new Shell({ fs, cwd: "/", env: { PATH: "/bin" } }).use(whichCommands()).use(printfCommands());
  const result = await shell.exec(`
    value=$(printf '%s\\n' "alias short='demo'" | which --read-alias short)
    printf '%s\\n' "$value"
    printf '%s\\n' 'helper ()' '{' '    echo unsafe > /owned;' '}' | which --read-functions helper
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "alias short='demo'\n\t/bin/demo\nhelper ()\n{\n    echo unsafe > /owned;\n}\n");
  assert.equal(result.stderr, "");
  await assert.rejects(statFusePath(fs, "/owned"), { code: "ENOENT" });
  const missing = await shell.exec("value=$(which --all missing)");
  assert.equal(missing.exitCode, 1);
  assert.equal(missing.stdout, "");
  assert.equal(missing.stderr, "");
});
