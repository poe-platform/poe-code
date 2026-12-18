import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash behavior: invalid option names stop direct POSIX set calls,
// but prefixes and conditional execution permit recovery.
for (const [name, source, stdout, exitCode] of [
  ["enable option", "set -o posix; set -o invalid; echo published", "", 2],
  ["disable option", "set -o posix; set +o invalid; echo published", "", 2],
  ["shopt POSIX mode", "shopt -so posix; set -o invalid; echo published", "", 2],
  ["command prefix", "set -o posix; command set -o invalid; echo $?; echo published", "2\npublished\n", 0],
  ["builtin prefix", "set -o posix; builtin set -o invalid; echo $?; echo published", "2\npublished\n", 0],
  ["OR list", "set -o posix; set -o invalid || echo recovered; echo published", "recovered\npublished\n", 0],
  ["condition", "set -o posix; if set -o invalid; then echo wrong; fi; echo published", "published\n", 0],
  ["negation", "set -o posix; ! set -o invalid; echo published", "published\n", 0],
  ["default mode", "set -o invalid; echo $?; echo published", "2\npublished\n", 0],
  ["POSIX disabled", "set -o posix; set +o posix; set -o invalid; echo published", "published\n", 0],
  ["disable POSIX within set", "set -o posix; set +o posix -o invalid; echo published", "published\n", 0],
  ["enable POSIX within set", "set -o posix -o invalid; echo published", "published\n", 0],
] as const) {
  test(`POSIX set invalid option: ${name}`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    for (const command of basicCommands()) shell.commands.register(command);

    const result = await shell.exec(source);

    assert.equal(result.stdout, stdout);
    assert.equal(result.exitCode, exitCode);
    assert.ok(result.stderr.includes("set: invalid: invalid option name"));
  });
}
