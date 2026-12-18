import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21, LC_ALL=C: invalid indexed assignments stop the script.
for (const limits of [undefined, { maxExpansionBytes: 1024 * 1024 }]) {
  test(`direct assignment through an all-elements nameref is fatal, bounded=${!!limits}`, async context => {
    const { shell, commands } = setup(limits === undefined ? {} : { limits });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) commands.register(command);
    const session = shell.createSession();
    const result = await session.exec('a=(one two); declare -n ref=\'a[@]\'; ref=new; echo "$? ${a[@]}"');
    assert.equal(result.stdout, "");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, 'shell: line 1: @: arithmetic syntax error in expression (error token is "@")\n');
    const after = await session.exec('args "${a[@]}" "${!ref}"');
    assert.equal(after.exitCode, 0, after.stderr);
    assert.equal(after.stderr, "");
    assert.deepEqual(JSON.parse(after.stdout), ["one", "two", "a[@]"]);
  });
}
