import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

const invalidDate = 'shell: line 1: [[: 08: value too great for base (error token is "08")\n';

// Recorded GNU Bash 5.2 behavior with LC_ALL=C; no host shell is run by these tests.
test("a failed numeric date comparison still selects the string fallback", async t => {
  const { shell, fs } = setup({ env: { LC_ALL: "C" } });
  shell.commands.register(basicCommands().find(command => command.name === "echo")!);
  t.after(() => shell.dispose());
  const result = await shell.exec('day=08; if [[ $day -eq 1 || $day = 08 ]]; then echo selected; else echo skipped; fi');
  assert.equal(result.stdout, "selected\n");
  assert.equal(result.stderr, invalidDate);
  assert.equal(result.exitCode, 0);
  const selection = await shell.exec('day=08; if [[ $day -eq 1 || $day = 08 ]]; then echo selected > /selection; else echo skipped > /selection; fi');
  assert.equal(selection.exitCode, 0);
  assert.equal(selection.stderr, invalidDate);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/selection")), "selected\n");
});

for (const [expression, status, writes, stderr] of [
  ['! $day -eq 1', 0, 0, invalidDate],
  ['$day -eq 1 || ++writes -eq 1', 0, 1, invalidDate],
  ['$day -eq ++writes || $day = 08', 0, 0, invalidDate],
  ['++writes -eq $day || ++writes -eq 2', 0, 2, invalidDate],
  ['$day -eq 1 && ++writes -eq 1', 1, 0, invalidDate],
  ['$day = 08 || $day -eq ++writes', 0, 0, ""],
  ['$day = 01 && $day -eq ++writes', 1, 0, ""],
  ['1/0 -eq 0 || ++writes -eq 1', 0, 1, 'shell: line 1: [[: 1/0: division by 0 (error token is "0")\n'],
] as const) {
  test(`conditional arithmetic failure preserves status and effects: ${expression}`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    const result = await shell.exec(`day=08; writes=0; [[ ${expression} ]]; result=$?; say "$result:$writes"; status "$result"`);
    assert.equal(result.stdout, `${status}:${writes}\n`);
    assert.equal(result.stderr, stderr);
    assert.equal(result.exitCode, status);
  });
}

test("loop fallback retains arithmetic writes once and repeats diagnostics", async t => {
  const { shell } = setup({ env: { LC_ALL: "C" } });
  t.after(() => shell.dispose());
  const result = await shell.exec('day=08; writes=0; for i in 1 2; do if [[ ++writes -eq $day || $day = 08 ]]; then selected=yes; else selected=no; fi; done; say "$selected:$writes"');
  assert.equal(result.stdout, "yes:2\n");
  assert.equal(result.stderr, invalidDate.repeat(2));
  assert.equal(result.exitCode, 0);
});
