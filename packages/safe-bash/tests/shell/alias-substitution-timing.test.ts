import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { basicCommands } from "../../src/commands/basic.js";
import { streamCommands } from "../../src/commands/streams.js";
import { Shell } from "../../src/shell/shell.js";

// Recorded GNU Bash 5.2.21: substitutions read aliases when invoked, while
// ordinary commands in function bodies retain their definition-time expansion.
for (const [name, body, expected, posixExpected] of [
  ["dollar parentheses", 'batch=$(dataset); echo "$batch"', "today", "yesterday"],
  ["backticks", 'batch=`dataset`; echo "$batch"', "today", "today"],
  ["input process substitution", 'cat <(dataset)', "today", "yesterday"],
  ["output process substitution", ': > >(dataset)', "today", "yesterday"],
  ["ordinary function command", 'dataset', "yesterday", "yesterday"],
] as const) {
  for (const posix of [false, true]) test(`function alias timing: ${name}, posix=${posix}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } });
    for (const command of [...basicCommands(), ...streamCommands()]) shell.register(command);
    context.after(() => shell.dispose());

    const result = await shell.exec(`${posix ? "set -o posix; " : ""}shopt -s expand_aliases; alias dataset='echo yesterday'
f() { ${body}; }
alias dataset='echo today'
f`, { stdin: "" });

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [`${posix ? posixExpected : expected}\n`, "", 0]);
  });
}

for (const [name, setup, update, expected] of [
  ["new alias", "", "alias dataset='echo today'", "today"],
  ["removed alias", "alias dataset='echo yesterday'", "unalias dataset", "function"],
  ["disabled expansion", "alias dataset='echo yesterday'", "shopt -u expand_aliases", "function"],
  ["enabled expansion", "shopt -u expand_aliases; alias dataset='echo today'", "shopt -s expand_aliases", "today"],
] as const) {
  test(`substitution observes ${name}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    context.after(() => shell.dispose());
    const result = await shell.exec(`dataset() { echo function; }
shopt -s expand_aliases
${setup}
f() { echo "$(dataset)"; }
${update}
f`, { stdin: "" });
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [`${expected}\n`, "", 0]);
  });
}

test("repeated and nested substitutions refresh aliases without changing the function", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  shell.register(basicCommands().find(command => command.name === "echo")!);
  context.after(() => shell.dispose());
  const result = await shell.exec(`shopt -s expand_aliases; alias dataset='echo yesterday'
f() { echo "$(echo "$(dataset)")"; dataset; }
f
alias dataset='echo today'
f
alias dataset='echo tomorrow'
f`, { stdin: "" });
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], [
    "yesterday\nyesterday\ntoday\nyesterday\ntomorrow\nyesterday\n", "", 0,
  ]);
});
