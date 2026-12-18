import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 behavior with LC_ALL=C.
for (const declaration of ["x=old", "declare -n x=old"]) {
  test(`nameref append preserves the target name: ${declaration}`, async context => {
    const { shell, commands } = setup({ env: { LC_ALL: "C" } });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) commands.register(command);
    const session = shell.createSession();
    const result = await session.exec(`${declaration}; declare -n x+=more; status=$?; x=success; echo "$oldmore $x"; exit "$status"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "success success\n");

    const state = await session.exec('args "${!x}" "$oldmore" "${old-unset}" "${more-unset}"');
    assert.equal(state.exitCode, 0);
    assert.equal(state.stderr, "");
    assert.deepEqual(JSON.parse(state.stdout), ["oldmore", "success", "unset", "unset"]);
  });
}

for (const [source, expected] of [
  ['x=old; declare -n x+=; status=$?; x=success; args "${!x}" "$old"', ["old", "success"]],
  ['x=old; declare -n x+="[1]"; status=$?; x=success; args "${!x}" "${old[1]}"', ["old[1]", "success"]],
  ['f(){ local x=old; local -n x+=more; status=$?; x=success; args "${!x}" "$oldmore"; }; f', ["oldmore", "success"]],
  ['x=outer; f(){ local -n x+=more; status=$?; x=success; args "${!x}" "$more"; }; f', ["more", "success"]],
] as const) {
  test(`nameref append validates the complete target in its scope: ${source}`, async context => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    context.after(() => shell.dispose());
    const result = await shell.exec(`${source}; exit "$status"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), expected);
  });
}
