import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { csvgrepCommands } from "../../src/commands/csvgrep/index.js";

test("published csvgrep resolves unique long option prefixes through the shell", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  const matched = await shell.exec("csvgrep --col x --mat=a", { stdin: "x\na\nb\n" });
  assert.equal(matched.exitCode, 0, matched.stderr);
  assert.equal(matched.stdout, "x\na\n");
  assert.equal(matched.stderr, "");
  const ambiguous = await shell.exec("csvgrep --no", { stdin: "x\na\n" });
  assert.equal(ambiguous.exitCode, 2);
  assert.equal(ambiguous.stdout, "");
  assert.equal(ambiguous.stderr, "error: ambiguous option: --no could match --no-doublequote, --no-header-row\n");
});

test("published csvgrep accepts verbose filtering and grouped name listing", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  for (const [command, output] of [
    ["csvgrep --verbose -c city -m York", "name,city\nAda,York\n"],
    ["csvgrep -vn", "  1: name\n  2: city\n"]
  ]) {
    const result = await shell.exec(command!, { stdin: "name,city\nAda,York\nJoe,Paris\n" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, output);
    assert.equal(result.stderr, "");
  }
  const ambiguous = await shell.exec("csvgrep --ver");
  assert.equal(ambiguous.exitCode, 2);
  assert.equal(ambiguous.stdout, "");
  assert.equal(ambiguous.stderr, "error: ambiguous option: --ver could match --verbose, --version\n");
});
