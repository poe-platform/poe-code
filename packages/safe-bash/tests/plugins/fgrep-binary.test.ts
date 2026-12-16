import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { fgrepCommands } from "../../src/commands/fgrep/index.js";
import { fixture } from "../commands/helpers.js";

test("published fgrep reports binary matches through shell redirection", async t => {
  const input = "a1\n".repeat(129) + "\0b\n";
  const fs = await fixture({ input });
  const shell = new Shell({ fs, cwd: "/work" }).use(fgrepCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("fgrep a1 input > matches");
  assert.deepEqual({ code: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
    code: 0, stdout: "", stderr: "fgrep: input: binary file matches\n",
  });
  assert.equal((await readFuseFile(fs, "/work/matches")).length, 0);
  const ignored = await shell.exec("fgrep -I a1 input");
  assert.deepEqual({ code: ignored.exitCode, stdout: ignored.stdout, stderr: ignored.stderr }, {
    code: 1, stdout: "", stderr: "",
  });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), input);
});
