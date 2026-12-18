import assert from "node:assert/strict";
import test from "node:test";
import "../../src/shell/sync-extra-evaluators.js";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { commCommands } from "../../src/commands/comm/index.js";

test("bundled comm validates delimiter bytes before information", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(commCommands());
  t.after(() => shell.dispose());
  for (const source of ["comm --out=: --out='|' --help", "comm --out=$'\\xfe' --out=$'\\xff' --version"]) {
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "comm: multiple output delimiters specified\n");
  }
  for (const source of ["comm --out=: --out=: --version", "comm --version --out=: --out='|'"]) {
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "comm (safe-bash virtual implementation)\n");
    assert.equal(result.stderr, "");
  }
});
