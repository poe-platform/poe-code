import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { egrepCommands } from "../../src/commands/egrep/index.js";
import { fixture } from "../commands/helpers.js";

test("published egrep preserves formatted output through shell pipelines and redirection", async t => {
  const fs = await fixture({ input: "a1\r\nother\n" });
  const shell = new Shell({ fs, cwd: "/work" }).use(egrepCommands());
  t.after(() => shell.dispose());
  const colored = await shell.exec("egrep --color=always 'a[0-9]' input | egrep -a a1 > matches");
  assert.deepEqual({ code: colored.exitCode, stdout: colored.stdout, stderr: colored.stderr }, { code: 0, stdout: "", stderr: "" });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/matches")), "\x1b[01;31m\x1b[Ka1\x1b[m\x1b[K\r\n");
  const aligned = await shell.exec("egrep -UnT 'a[0-9]' input");
  assert.deepEqual({ code: aligned.exitCode, stdout: aligned.stdout, stderr: aligned.stderr }, { code: 0, stdout: " 1:\ta1\r\n", stderr: "" });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), "a1\r\nother\n");
});
