import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { pathchkCommands } from "../../src/commands/pathchk/index.js";

for (const script of ["pathchk output", "result=$(pathchk output)"]) {
  test(`pathchk plugin preserves lookup failures in ${script}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let code: "EACCES" | "ENOENT" = "EACCES";
    fs.lookup = fs.statChild = async () => { throw new FsError(code); };
    const shell = new Shell({ fs }).use(pathchkCommands());
    try {
      const failed = await shell.exec(script);
      assert.equal(failed.exitCode, 1);
      assert.equal(failed.stdout, "");
      assert.equal(failed.stderr, "pathchk: 'output': Permission denied\n");
      code = "ENOENT";
      const missing = await shell.exec(script);
      assert.equal(missing.exitCode, 0);
      assert.equal(missing.stdout, "");
      assert.equal(missing.stderr, "");
    } finally { await shell.dispose(); }
  });
}

for (const script of ["pathchk -p ''", "result=$(pathchk -p '')"]) {
  test(`pathchk plugin preserves portability diagnostics in ${script}`, async () => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(pathchkCommands());
    try {
      const failed = await shell.exec(script);
      assert.equal(failed.exitCode, 1);
      assert.equal(failed.stdout, "");
      assert.equal(failed.stderr, "pathchk: empty file name\n");
      const valid = await shell.exec("pathchk -p valid_name");
      assert.equal(valid.exitCode, 0);
      assert.equal(valid.stdout, "");
      assert.equal(valid.stderr, "");
    } finally { await shell.dispose(); }
  });
}
