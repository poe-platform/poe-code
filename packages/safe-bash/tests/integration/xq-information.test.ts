import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { xqCommands } from "../../src/commands/xq/index.js";

test("published xq identifies its XML frontend through the shell", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(xqCommands());
  try {
    const help = await shell.exec("xq --help");
    assert.equal(help.exitCode, 0, help.stderr);
    assert.equal(help.stderr, "");
    assert.ok(help.stdout.startsWith("usage: xq [options] <jq filter> [input file...]\n"), help.stdout);
    const version = await shell.exec("xq --version");
    assert.equal(version.exitCode, 0, version.stderr);
    assert.equal(version.stdout, "xq 3.4.3\n");
    assert.equal(version.stderr, "");
    const invalid = await shell.exec("xq .", { stdin: Buffer.from("<a></b>") });
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.equal(invalid.stderr, "xq: Invalid XML: mismatched closing tag\n");
    const valid = await shell.exec("xq -r .a", { stdin: Buffer.from("<a>ok</a>") });
    assert.equal(valid.exitCode, 0, valid.stderr);
    assert.equal(valid.stdout, "ok\n");
    assert.equal(valid.stderr, "");
  } finally { await shell.dispose(); }
});
