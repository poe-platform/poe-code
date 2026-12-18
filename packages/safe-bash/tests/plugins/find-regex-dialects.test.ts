import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

for (const [command, stdout] of [
  ["find . -regextype posix-extended -regex './[[:digit:]]+'", "./123\n"],
  [String.raw`find . -iregex './\(123\|ABC\)' -regextype posix-extended -regex './(123|abc)'`, "./123\n./abc\n"],
] as const) test(`bundled find dialects: ${command}`, async t => {
  const fs = await fixture({ "123": "", "123x": "", abc: "", "(abc)": "" });
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec(command);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, stdout);
});
