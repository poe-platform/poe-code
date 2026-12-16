import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { fgrepCommands } from "../../src/commands/fgrep/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled fgrep preserves locale matching through shell redirection", async t => {
  const input = "éÉ é É éa aé\n";
  const fs = await fixture({ input });
  const shell = new Shell({ fs, cwd: "/work", env: { LC_ALL: "C.UTF-8" } }).use(fgrepCommands());
  t.after(() => shell.dispose());
  const matched = await shell.exec("fgrep -iwob é input > matches");
  assert.deepEqual({ code: matched.exitCode, stdout: matched.stdout, stderr: matched.stderr }, {
    code: 0, stdout: "", stderr: "",
  });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/matches")), "5:é\n8:É\n");
  const missing = await shell.exec("fgrep -i ç input");
  assert.deepEqual({ code: missing.exitCode, stdout: missing.stdout, stderr: missing.stderr }, {
    code: 1, stdout: "", stderr: "",
  });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), input);
});
