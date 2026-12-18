import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 behavior with LC_ALL=C.
for (const [declaration, stdout, target, lower, upper] of [
  ["x=old; declare -nu x=target", "0 \nword  word\n", "TARGET", "unset", "word"],
  ["x=old; declare -nl x=TARGET", "0 \nword word \n", "target", "word", "unset"],
  ["declare -u x; declare -n x=target", "0 \nword word \n", "target", "word", "unset"],
  ["declare -l x; declare -n x=TARGET", "0 \nword  word\n", "TARGET", "unset", "word"],
] as const) {
  test(`nameref declaration applies case attributes to its target: ${declaration}`, async context => {
    const { shell, commands } = setup({ env: { LC_ALL: "C" } });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) commands.register(command);

    const result = await shell.exec(`${declaration}; echo "$? $x"; x=word; echo "$x $target $TARGET"; args "\${!x}" "\${target-unset}" "\${TARGET-unset}"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout + JSON.stringify([target, lower, upper]));
  });
}
