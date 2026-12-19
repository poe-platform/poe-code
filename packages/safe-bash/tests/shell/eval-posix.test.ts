import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 with LC_ALL=C. Initial syntax errors in POSIX
// special-builtin eval exit the shell even where ordinary failures are tested.
for (const [name, source, stdout, exitCode, syntaxError] of [
  ["OR list", "set -o posix; eval 'if' || echo caught; echo published", "", 2, true],
  ["AND list", "set -o posix; eval 'if' && echo caught; echo published", "", 2, true],
  ["condition", "set -o posix; if eval 'if'; then echo caught; fi; echo published", "", 2, true],
  ["negation", "set -o posix; ! eval 'if'; echo published", "", 2, true],
  ["builtin eval", "set -o posix; builtin eval 'if' || echo caught; echo published", "", 2, true],
  ["uncached parser", "set -o posix; shopt -s expand_aliases; alias unused=echo; eval 'if' || echo caught; echo published", "", 2, true],
  ["ordinary failure", "set -o posix; eval false || echo caught; echo published", "caught\npublished\n", 0, false],
  ["ordinary status 2", "set -o posix; eval '(exit 2)' || echo caught; echo published", "caught\npublished\n", 0, false],
  ["command eval", "set -o posix; command eval 'if' || echo caught; echo published", "caught\npublished\n", 0, true],
  ["default mode", "eval 'if' || echo caught; echo published", "caught\npublished\n", 0, true],
  ["POSIX disabled", "set -o posix; set +o posix; eval 'if' || echo caught; echo published", "caught\npublished\n", 0, true],
  ["syntax after executed input", "set -o posix; eval 'echo before\nif' || echo caught; echo published", "before\ncaught\npublished\n", 0, true],
] as const) {
  test(`POSIX eval error handling: ${name}`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    for (const command of basicCommands()) shell.commands.register(command);

    const result = await shell.exec(source);

    assert.equal(result.stdout, stdout);
    assert.equal(result.exitCode, exitCode);
    if (syntaxError) assert.ok(result.stderr.includes("syntax error"));
    else assert.equal(result.stderr, "");
  });
}
