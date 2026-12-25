import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { applyPatchCommands } from "../../src/commands/apply-patch/index.js";

test("published apply_patch groups independent targets within a linear work budget", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(applyPatchCommands({ limits: { maxWork: 80_000 } }));
  t.after(() => shell.dispose());
  const paths = Array.from({ length: 128 }, (_, index) => `/f${String(index).padStart(4, "0")}`);
  const result = await shell.exec("apply_patch", { stdin:
    `*** Begin Patch\n${paths.map(path => `*** Add File: ${path}\n+new\n`).join("")}*** End Patch\n`,
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "Success. Updated the following files:\n" + paths.map(path => `A ${path}\n`).join(""));
  for (const path of paths) assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), "new\n");
});
