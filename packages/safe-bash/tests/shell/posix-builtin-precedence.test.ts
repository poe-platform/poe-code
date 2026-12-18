import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { basicCommands } from "../../src/commands/basic.js";
import { Shell } from "../../src/shell/shell.js";

// Recorded GNU Bash 5.2.21, LC_ALL=C. POSIX execution prioritizes special
// builtins, while type still reports the retained function first.
for (const [name, source, stdout] of [
  ["eval survives mode switches", "function eval { echo called; }; set -o posix; eval 'echo real'; set +o posix; eval 'echo again'", "real\ncalled\n"],
  ["shopt enables the same precedence", "eval() { echo called; }; shopt -so posix; eval 'echo real'; shopt -uo posix; eval 'echo again'", "real\ncalled\n"],
  ["export executes its builtin", "export() { echo called; }; set -o posix; export value=real; echo \"$value\"; set +o posix; export value=again", "real\ncalled\n"],
  ["ordinary builtins remain shadowed", "true() { echo called; }; set -o posix; true; command true; builtin true", "called\n"],
  ["discovery retains the function", "eval() { echo called; }; set -o posix; type -at eval; eval 'echo real'; set +o posix; type -t eval; eval :", "function\nbuiltin\nreal\nfunction\ncalled\n"],
] as const) {
  test(`POSIX builtin precedence: ${name}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    context.after(() => shell.dispose());

    const result = await shell.exec(source);

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [stdout, "", 0]);
  });
}

for (const special of [false, true]) {
  test(`POSIX extension builtin precedence with middleware: special=${special}`, async context => {
    const shell = new Shell({
      fs: createMemoryFuseFileSystem(),
      extensions: [{ name: "precedence", create: () => ({
        builtins: [{ name: "sample", special, execute: () => 7 }],
      }) }],
    });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    shell.use(async (_context, next) => next());
    context.after(() => shell.dispose());

    const result = await shell.exec("sample() { return 3; }; set -o posix; sample; echo $?; set +o posix; sample; echo $?");

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [special ? "7\n3\n" : "3\n3\n", "", 0]);
  });
}
