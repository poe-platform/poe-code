import assert from "node:assert/strict";
import test from "node:test";
import { gzipCommands } from "../src/commands/gzip/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";

test("bundled gzip aliases print license information through the shell", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), cwd: "/" }).use(gzipCommands());
  t.after(() => shell.dispose());
  for (const command of ["gzip -cLQ", "gunzip --license --bad", "zcat -L"]) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.stdout.includes("MIT License"));
    assert.ok(result.stdout.includes("Poe Platform"));
    assert.equal(result.stderr, "");
  }
  const failure = await shell.exec("gzip --bad --license");
  assert.notEqual(failure.exitCode, 0);
  assert.equal(failure.stdout, "");
  assert.ok(failure.stderr.includes("--bad"));
});
