import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("caller builtin displays help with and without an active function", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  try {
    for (const source of ["caller --help", "f() { caller --help; }; f"]) {
      const result = await shell.exec(source);
      assert.equal(result.exitCode, 2);
      assert.equal(result.stderr, "");
      assert.ok(result.stdout.startsWith("caller: caller [expr]\n    Return the context of the current subroutine call.\n"));
    }
    const absent = await shell.exec("caller");
    assert.equal(absent.exitCode, 1);
    assert.equal(absent.stdout, "");
    assert.equal(absent.stderr, "");
  } finally { await shell.dispose(); }
});
