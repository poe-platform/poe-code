import { mkdirFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { basicCommands } from "../../src/commands/basic.js";
import { trapExtension } from "../../src/shell/extensions/trap/index.js";

for (const extensions of [undefined, [trapExtension()]]) {
  for (const [source, stdout, status] of [
    [":; (exit 7)", "7:( exit 7 )\n", 7],
    ["(exit 7)", "7:( exit 7 )\n", 7],
    [":; false", "1:false\n", 1],
    ["set -e; :; (exit 7); printf unreachable", "7:( exit 7 )\n", 7],
    ["set -E; :; (false)", "1:false\n1:( false )\n", 1],
    [":; (exit 7) 2>/dev/null", "7:( exit 7 ) 2> /dev/null\n", 7],
    [":; ( (exit 7) )", "7:( ( exit 7 ) )\n", 7],
    [":; (exit 7) || :", "", 0],
  ] as const) test(`ERR command spelling ${extensions ? "configured" : "default"}: ${source}`, async context => {
    const shell = new Shell({ fs: (createMemoryFuseFileSystem()), ...(extensions ? { extensions } : {}) });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const result = await shell.exec(`trap 'printf "%s:%s\\n" "$?" "$BASH_COMMAND"' ERR; ${source}`);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, status);
    assert.equal(result.stdout, stdout);
  });
  test(`automatic command spelling preserves expansion budgets ${extensions ? "configured" : "default"}`, async context => {
    const shell = new Shell({ fs: (createMemoryFuseFileSystem()), ...(extensions ? { extensions } : {}) });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const empty = await shell.exec("scalar=", { limits: { maxExpansionBytes: 0, maxExpansionFields: 1 } });
    assert.equal(empty.exitCode, 0);
    assert.equal(empty.stderr, "");
    const result = await shell.exec('BASH_COMMAND=stale; printf "%s" "$BASH_COMMAND"');
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, 'printf "%s" "$BASH_COMMAND"');
  });
  for (const [source, stdout] of [
    ['BASH_COMMAND=stale; saved=$BASH_COMMAND; printf "%s" "$saved"', "saved=$BASH_COMMAND"],
    [`BASH_COMMAND=stale; trap 'printf "[%s]" "$BASH_COMMAND"' DEBUG; true; trap - DEBUG`, "[true][trap - DEBUG]"],
  ] as const) test(`automatic command spelling after assignment ${extensions ? "configured" : "default"}: ${source}`, async context => {
    const shell = new Shell({ fs: (createMemoryFuseFileSystem()), ...(extensions ? { extensions } : {}) });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
  });
  for (const [source, status] of [
    ["trap 'true; exit' EXIT; exit 7", 7],
    ["trap 'false; exit' EXIT; exit 0", 0],
    ["trap 'exit 9' EXIT; exit 7", 9],
    ["trap 'true; eval exit' EXIT; exit 7", 7],
  ] as const) test(`EXIT status ${extensions ? "configured" : "default"}: ${source}`, async context => {
    const shell = new Shell({ fs: (createMemoryFuseFileSystem()), ...(extensions ? { extensions } : {}) });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const result = await shell.exec(source);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, status);
  });
  test(`inherited trap inspection ${extensions ? "configured" : "default"}`, async context => {
    const shell = new Shell({ fs: (createMemoryFuseFileSystem()), ...(extensions ? { extensions } : {}) });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const result = await shell.exec("trap 'printf bad' EXIT; saved=$(trap -p EXIT); printf '%s\\n' \"$saved\"; (trap -p EXIT); trap - EXIT");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "trap -- 'printf bad' EXIT\ntrap -- 'printf bad' EXIT\n");
  });
}

test("pwd uses the last logical/physical flag and rejects invalid options", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/target");
  await symlinkFusePath(fs, "/target", "/link");
  const shell = new Shell({ fs: fs, cwd: "/link" });
  context.after(() => shell.dispose());
  for (const [args, path] of [
    ["", "/link"], ["-L", "/link"], ["-P", "/target"],
    ["-LP", "/target"], ["-PL", "/link"],
    ["-LL", "/link"], ["-PP", "/target"],
    ["-L -P", "/target"], ["-P -L --", "/link"],
    ["--", "/link"], ["-P --", "/target"],
    ["-- -P", "/link"], ["-P -- -L", "/target"],
    ["-P extra", "/target"], ["extra -P", "/link"],
    ["-P extra -L", "/target"], ["- -P", "/link"],
    ["-P - -L", "/target"], ["-- -Q", "/link"],
    ["extra -Q", "/link"],
  ]) {
    const result = await shell.exec(`pwd ${args}`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, `${path}\n`);
    assert.equal(result.stderr, "");
  }
  for (const args of ["--logical", "--physical", "-Q", "-LPQ", "-Q --", "-P -Q extra"]) {
    const result = await shell.exec(`pwd ${args}`);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    const flag = args.startsWith("--") ? "-" : "Q";
    assert.equal(result.stderr, `shell: line 1: pwd: -${flag}: invalid option\npwd: usage: pwd [-LP]\n`);
  }
});

for (const args of ["--", "-P --", "-LP", "-PL", "/extra", "-- -Q", "/extra -Q"]) {
  test(`pwd accepts ${args}`, async context => {
    const shell = new Shell({ fs: (createMemoryFuseFileSystem()) });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const result = await shell.exec(`pwd ${args}`);
    assert.equal(result.stdout, "/\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
