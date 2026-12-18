import assert from "node:assert/strict";
import test from "node:test";
import { symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find formats link text and target types", async t => {
  const fs = await fixture({ target: "contents" });
  await symlinkFusePath(fs, "target", "/work/link");
  await symlinkFusePath(fs, "absent", "/work/missing");
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  for (const [command, expected] of [
    ["find -P link missing target -printf '[%8.3l] %y %Y\\n'", "[     tar] l f\n[     abs] l N\n[        ] f f\n"],
    ["find -L link -printf '%l:%y:%Y'", ":f:f"],
  ] as const) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  }
});
