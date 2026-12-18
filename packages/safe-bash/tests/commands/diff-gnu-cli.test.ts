import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { diffCommands } from "../../src/commands/diff/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled diff exposes GNU information and palette options", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(diffCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const help = await shell.exec("diff --help");
  assert.equal(help.exitCode, 0, help.stderr);
  assert.equal(help.stderr, "");
  assert.match(help.stdout, /^Usage: diff /u);
  for (const option of ["-v", "--version"]) {
    const version = await shell.exec(`diff ${option}`);
    assert.equal(version.exitCode, 0, version.stderr);
    assert.equal(version.stderr, "");
    assert.match(version.stdout, /^diff \(Safe Bash\) \d+\.\d+\.\d+\n$/u);
  }
  await writeFuseFile(fs, "/left", new TextEncoder().encode("old\n"));
  await writeFuseFile(fs, "/right", new TextEncoder().encode("new\n"));
  const colored = await shell.exec("diff --color=always --pal=de=35:ad=34 /left /right");
  assert.equal(colored.exitCode, 1, colored.stderr);
  assert.equal(colored.stderr, "");
  assert.equal(colored.stdout, "\x1b[36m1c1\x1b[0m\n\x1b[35m< old\x1b[0m\n---\n\x1b[34m> new\x1b[0m\n");
  const warning = await shell.exec("diff --color=always --palette=invalid /left /left");
  assert.equal(warning.exitCode, 0);
  assert.equal(warning.stdout, "");
  assert.equal(warning.stderr, "diff: unparsable value for --palette\n");
});
