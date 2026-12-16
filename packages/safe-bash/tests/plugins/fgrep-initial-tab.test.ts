import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { fgrepCommands } from "../../src/commands/fgrep/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled fgrep aligns line and byte fields with initial-tab", async t => {
  const input = "a1 b a2\nnone\na3\n";
  const fs = await fixture({ input });
  const shell = new Shell({ fs, cwd: "/work", env: { LC_ALL: "C" } }).use(fgrepCommands());
  t.after(() => shell.dispose());
  // GNU grep 3.11 -F, LC_ALL=C; the shared renderer owns the full output matrix.
  for (const [command, stdout, code] of [
    ["fgrep -nbT a input", " 1: 0:\ta1 b a2\n 3:13:\ta3\n", 0],
    ["fgrep -nb a input", "1:0:a1 b a2\n3:13:a3\n", 0],
    ["fgrep -nbT missing input", "", 1],
  ] as const) {
    const result = await shell.exec(command);
    assert.deepEqual({ code: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
      code, stdout, stderr: "",
    }, command);
  }
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), input);
});
