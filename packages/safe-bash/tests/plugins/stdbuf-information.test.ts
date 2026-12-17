import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { stdbufCommands } from "../../src/commands/stdbuf/index.js";

test("published stdbuf explains modes and reports its package version", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(stdbufCommands());
  t.after(() => shell.dispose());
  shell.register({ name: "probe", async execute() { assert.fail("information must not invoke a child"); } });
  const help = await shell.exec("stdbuf --help probe");
  assert.equal(help.exitCode, 0);
  assert.equal(help.stderr, "");
  assert.ok(help.stdout.includes("KiB=K, MiB=M"));
  assert.ok(help.stdout.includes("otherwise the exit status of COMMAND"));
  assert.ok(help.stdout.includes("virtual streams are unchanged"));
  const version = await shell.exec("stdbuf --version probe");
  assert.equal(version.exitCode, 0);
  assert.equal(version.stderr, "");
  assert.match(version.stdout, /^stdbuf \(safe-bash\) \d+\.\d+\.\d+\n$/);
});
