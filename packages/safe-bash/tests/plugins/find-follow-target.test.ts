import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "safe-bash-contracts";
import { symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find selects link metadata when target access is denied", async t => {
  const fs = await fixture({ target: "contents" });
  await symlinkFusePath(fs, "target", "/work/link");
  const lookup = fs.lookup.bind(fs);
  let attempts = 0;
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    if (new TextDecoder().decode(args[1]) === "target") {
      attempts++;
      throw new FsError("EACCES");
    }
    return lookup(...args);
  });
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("find -L link -type l -size 6c -printf '%p %y %s\\n'");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "link l 6\n");
  assert.equal(result.stderr, "");
  assert.equal(attempts, 1);
});
