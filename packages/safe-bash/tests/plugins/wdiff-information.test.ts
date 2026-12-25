import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { createCommandArguments } from "safe-bash-contracts";
import { createWdiffCommand, wdiffCommands } from "../../src/commands/wdiff/index.js";

test("published wdiff exposes informational options, abbreviations and literal option-like filenames", async () => {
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

    const statistics = await shell.exec("wdiff --stat -- -v -C");
    assert.equal(statistics.exitCode, 1);
    assert.equal(statistics.stderr, "");
    assert.equal(statistics.stdout, "[-old-]{+new+}-v: 1 word  0 0% common  0 0% deleted  1 100% changed\n" +
      "-C: 1 word  0 0% common  0 0% inserted  1 100% changed\n");
  } finally { await shell.dispose(); }
});

test("published wdiff preserves execution-budget denial without output", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode("a ".repeat(182));
  await writeFuseFile(fs, "/old", input);
  await writeFuseFile(fs, "/new", input);
  const reason = new Error("owning execution budget exhausted");
  const output: Uint8Array[] = [];
  const sink = { async write(bytes: Uint8Array) { output.push(bytes); } };
  await assert.rejects(async () => createWdiffCommand({ limits: { maxMatrixCells: 33489 } }).execute({
    command: "wdiff", args: createCommandArguments(["old", "new"]).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: sink, stderr: sink,
    checkBudget() { throw reason; },
  }), error => error === reason);
  assert.deepEqual(output, []);
});
