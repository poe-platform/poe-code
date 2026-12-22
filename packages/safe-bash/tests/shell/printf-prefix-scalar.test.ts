import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.3.20 results with LC_ALL=C.
for (const { name, command, stdout } of [
  { name: "prefix destination", command: "x=9 printf -v x %s 2+3", stdout: "5\n7\n" },
  { name: "destination without prefix", command: "printf -v x %s 2+3", stdout: "5\n7\n" },
  { name: "prefix without write", command: "x=9 true", stdout: "10\n7\n" },
]) {
  test(`printf retains scalar integer conversion: ${name}`, async t => {
    const { shell, commands } = setup({ env: { LC_ALL: "C" } });
    for (const command of basicCommands()) commands.register(command);
    t.after(() => shell.dispose());
    const result = await shell.exec(`declare -i x=10; ${command}; echo "$x"; x=3+4; echo "$x"`);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
