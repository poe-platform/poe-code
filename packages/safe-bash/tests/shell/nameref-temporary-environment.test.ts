import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21, LC_ALL=C: a command prefix shadows the nameref.
for (const limits of [undefined, { maxExpansionBytes: 1024 * 1024 }]) {
  test(`temporary element nameref assignment preserves the parent array, bounded=${!!limits}`, async context => {
    const { shell, commands } = setup(limits === undefined ? {} : { limits });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) commands.register(command);
    const session = shell.createSession();
    const result = await session.exec('a=(one two); declare -n ref=\'a[0]\'; ref=temp bash -c \'echo "$ref"\'; echo "${a[@]}"');
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "temp\none two\n");

    const after = await session.exec('ref=changed; args "${a[@]}" "$ref" "${!ref}"');
    assert.equal(after.stderr, "");
    assert.equal(after.exitCode, 0);
    assert.deepEqual(JSON.parse(after.stdout), ["changed", "two", "changed", "a[0]"]);
  });
}
