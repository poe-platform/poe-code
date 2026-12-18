import assert from "node:assert/strict";
import test from "node:test";
import { symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find matches link target globs and follows -L", async t => {
  const fs = await fixture({ target: "contents" });
  await symlinkFusePath(fs, "target", "/work/link");
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  for (const [command, stdout] of [
    ["find link -lname 't*'", "link\n"],
    ["find link -ilname TARGET", "link\n"],
    ["find -L link -lname '*'", ""],
  ] as const) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
  }
});
