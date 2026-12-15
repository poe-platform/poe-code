import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";

import { base32Commands } from "../../src/commands/base32/index.js";

test("base32 honors POSIX option ordering through shell invocation and substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/encoded", new TextEncoder().encode("MY======"));
  const shell = new Shell({ fs }).use(base32Commands());
  t.after(() => shell.dispose());
  for (const source of ["POSIXLY_CORRECT= base32 /encoded -d", "export POSIXLY_CORRECT=; value=$(base32 /encoded -d)"]) {
    const result = await shell.exec(source);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr],
      [1, "", "base32: extra operand '-d'\nTry 'base32 --help' for more information.\n"]);
  }
  const result = await shell.exec("POSIXLY_CORRECT= base32 -d /encoded");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "f", ""]);
});
