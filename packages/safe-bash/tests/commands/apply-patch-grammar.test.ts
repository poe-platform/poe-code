import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { applyPatchCommands } from "../../src/commands/apply-patch/index.js";

test("published apply_patch accepts padded directives, literal wrappers and environment metadata", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(applyPatchCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("apply_patch", {
    stdin: "<<'EOF'\n*** Begin Patch \t\n  *** Environment ID: remote \t\n  *** Add File: /added \t\n+  literal $(value)  \n  *** End Patch\nEOF\n",
  });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0,
    "Success. Updated the following files:\nA /added\n", ""]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/added")), "  literal $(value)  \n");
  const invalid = await shell.exec("apply_patch", {
    stdin: "*** Begin Patch\n*** Environment ID: \t\n*** Delete File: /added\n*** End Patch",
  });
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.ok(invalid.stderr.includes("environment_id cannot be empty"), invalid.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/added")), "  literal $(value)  \n");
});
