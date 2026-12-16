import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { test } from "node:test";
import { executionCommands } from "../../src/commands/execution.js";
import { createStandardCommands } from "../../src/commands/index.js";
import { createEnvCommand } from "../../src/commands/env/index.js";
import { setup } from "./helpers.js";

for (const option of ["-v", "--debug", "-iv"]) {
  test(`env ${option} executes with GNU debug diagnostics`, async () => {
    const { shell, commands } = setup({ env: { KEEP: "parent" } });
    commands.register(createStandardCommands().find(command => command.name === "printf")!);
    for (const command of executionCommands(context => commands.get(context.command)!.execute(context))) commands.register(command);
    const result = await shell.exec(`env -i ${option} printf SYNTHETIC`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "SYNTHETIC");
    assert.equal(result.stderr, "cleaning environ\nexecuting: printf\n   arg[0]= 'printf'\n   arg[1]= 'SYNTHETIC'\n");
    assert.equal((await shell.exec("envget KEEP")).stdout, "parent");
  });
}

test("env debug reports mutations and preserves child status and stderr", async () => {
  const { shell, commands, fs } = setup({ env: { KEEP: "parent" } });
  await mkdirFusePath(fs, "/child");
  for (const command of executionCommands(context => commands.get(context.command)!.execute(context))) commands.register(command);
  const result = await shell.exec("env -v -u KEEP -C /child ADDED=value both");
  assert.equal(result.stdout, "out\n");
  assert.equal(result.stderr, "unset:    KEEP\nsetenv:   ADDED=value\nchdir:    '/child'\nexecuting: both\n   arg[0]= 'both'\nerr\n");
  assert.equal((await shell.exec("env -iv status 7")).exitCode, 7);
});

test("env debug listing needs no command and verbose remains invalid", async () => {
  const { shell, commands } = setup();
  commands.register(createStandardCommands().find(command => command.name === "printf")!);
  for (const command of executionCommands(context => commands.get(context.command)!.execute(context))) commands.register(command);
  const result = await shell.exec("env -iv ADDED=value");
  assert.equal(result.stdout, "ADDED=value\n");
  assert.equal(result.stderr, "cleaning environ\nsetenv:   ADDED=value\n");
  const invalid = await shell.exec("env --verbose printf SYNTHETIC");
  assert.equal(invalid.exitCode, 125);
  assert.equal(invalid.stdout, "");
  assert.equal(invalid.stderr, "env: unrecognized option '--verbose'\n");
  assert.equal((await shell.exec("env -i printf SYNTHETIC")).stderr, "");
});

test("published env adapter traces splits and the changed argv0", async t => {
 const { shell, commands } = setup();
 t.after(() => shell.dispose());
 commands.register(createEnvCommand());
 const result = await shell.exec(`env -v -S '-a label args "two words"'`);
 assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
  exitCode: 0, stdout: '["two words"]',
  stderr: "split -S:  '-a label args \"two words\"'\n into:    '-a'\n     &    'label'\n     &    'args'\n     &    'two words'\nargv0:     'label'\nexecuting: args\n   arg[0]= 'label'\n   arg[1]= 'two words'\n",
 });
});

test("published env adapter handles expanded information and preserves child help", async t => {
 const { shell, commands } = setup();
 t.after(() => shell.dispose());
 commands.register(createEnvCommand());
 for (const script of ["env -v -a label --help", "env -S '--help'"]) {
  const result = await shell.exec(script);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.ok(result.stdout.includes("-a, --argv0=ARG"));
  assert.ok(result.stdout.includes("-v, --debug"));
 }
 const child = await shell.exec("env args --help");
 assert.equal(child.exitCode, 0);
 assert.equal(child.stdout, '["--help"]');
 assert.equal(child.stderr, "");
});
