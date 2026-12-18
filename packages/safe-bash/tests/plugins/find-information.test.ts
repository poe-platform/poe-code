import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find handles information primaries and preserves literal operands", async t => {
  const shell = new Shell({ fs: await fixture({ "--help": "" }), cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const help = await shell.exec("find /missing -newer /reference --help -bad");
  assert.equal(help.exitCode, 0, help.stderr);
  assert.equal(help.stderr, "");
  assert.ok(help.stdout.startsWith("Usage: find "));
  const version = await shell.exec("find -version");
  assert.equal(version.exitCode, 0, version.stderr);
  assert.equal(version.stdout, "find (safe-bash virtual implementation)\n");
  const literal = await shell.exec("find ./--help -name --help -printf --version");
  assert.equal(literal.exitCode, 0, literal.stderr);
  assert.equal(literal.stdout, "--version");
});
