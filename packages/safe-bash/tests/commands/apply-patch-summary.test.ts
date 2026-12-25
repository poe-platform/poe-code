import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { applyPatchCommands } from "../../src/commands/apply-patch/index.js";

test("published apply_patch groups summaries, names move destinations and reports syntax failure", async t => {
  const fs = createMemoryFuseFileSystem();
  for (const name of ["deleted", "source"]) await writeFuseFile(fs, `/${name}`, new TextEncoder().encode("old\n"));
  const shell = new Shell({ fs }).use(applyPatchCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("apply_patch", {
    stdin: "*** Begin Patch\n*** Delete File: /deleted\n*** Update File: /source\n*** Move to: /destination\n@@\n-old\n+new\n*** Add File: /added\n+created\n*** End Patch\n",
  });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0,
    "Success. Updated the following files:\nA /added\nM /destination\nD /deleted\n", ""]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/destination")), "new\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/added")), "created\n");
  for (const name of ["deleted", "source"]) await assert.rejects(readFuseFile(fs, `/${name}`), { code: "ENOENT" });
  const invalid = await shell.exec("apply_patch", { stdin: "*** Begin Patch\n*** Add File: /added\ninvalid\n*** End Patch\n" });
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.ok(invalid.stderr.includes("invalid Add body"), invalid.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/added")), "created\n");
});
