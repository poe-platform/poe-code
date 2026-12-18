import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { fileCommands } from "../../src/commands/file/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled file stops at the first information action", async t => {
  const fs = await fixture({ names: "input\n", input: "hello\n" });
  const shell = new Shell({ fs, cwd: "/work" }).use(fileCommands());
  t.after(() => shell.dispose());
  const help = await shell.exec("file --help");
  const version = await shell.exec("file --version");
  for (const [command, expected] of [
    ["file --help -f missing", help.stdout],
    ["file --version --unknown", version.stdout],
    ["file --help --version", help.stdout],
    ["file --version --help", version.stdout],
    ["file -f names --version -f missing", `input: ASCII text\n${version.stdout}`],
  ] as const) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  }
});
