import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { rgrepCommands } from "../../src/commands/rgrep/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled rgrep applies the shell locale to recursive searches", async t => {
  const input = "É\né\nASCII\n";
  const fs = await fixture({ "nested/input": input });
  const shell = new Shell({ fs, cwd: "/work", env: { LC_CTYPE: "C.UTF-8" } }).use(rgrepCommands());
  t.after(() => shell.dispose());
  const matched = await shell.exec("rgrep -i é nested > matches");
  assert.deepEqual({ exitCode: matched.exitCode, stdout: matched.stdout, stderr: matched.stderr }, {
    exitCode: 0, stdout: "", stderr: "",
  });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/matches")), "nested/input:É\nnested/input:é\n");
  const missing = await shell.exec("LC_ALL=C rgrep ÉÉ nested");
  assert.deepEqual({ exitCode: missing.exitCode, stdout: missing.stdout, stderr: missing.stderr }, {
    exitCode: 1, stdout: "", stderr: "",
  });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/nested/input")), input);
});
