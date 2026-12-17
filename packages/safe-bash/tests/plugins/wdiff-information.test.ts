import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { wdiffCommands } from "../../src/commands/wdiff/index.js";

test("published wdiff exposes informational options and literal option-like filenames", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(wdiffCommands());
  try {
    const version = await shell.exec("wdiff -v missing -");
    assert.equal(version.exitCode, 0);
    assert.equal(version.stderr, "");
    assert.ok(version.stdout.startsWith("wdiff (Safe Bash) "));
    const info = await shell.exec("wdiff -h && wdiff --copyright");
    assert.equal(info.exitCode, 0);
    assert.equal(info.stderr, "");
    assert.ok(info.stdout.includes("-v, --version"));
    assert.ok(info.stdout.includes("Copyright (c) 2026 Poe Platform\nMIT License."));

    await writeFuseFile(fs, "/-v", new TextEncoder().encode("old"));
    await writeFuseFile(fs, "/-C", new TextEncoder().encode("new"));
    const comparison = await shell.exec("wdiff -- -v -C");
    assert.equal(comparison.exitCode, 1);
    assert.equal(comparison.stdout, "[-old-]{+new+}");
    assert.equal(comparison.stderr, "");
  } finally { await shell.dispose(); }
});
