import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2, LC_ALL=C: element targets are invalid array names.
for (const limits of [undefined, { maxExpansionBytes: 1024 * 1024 }]) {
  for (const assignment of ["ref[1]=new", "ref[1]+=new", "ref=(new tail)", "ref+=(new tail)"]) {
    test(`reject array assignment through an element nameref: ${assignment}, bounded=${!!limits}`, async context => {
      const { shell, commands } = setup(limits === undefined ? {} : { limits });
      context.after(() => shell.dispose());
      for (const command of basicCommands()) commands.register(command);
      const session = shell.createSession();
      const result = await session.exec(`a=(one two); declare -n ref='a[0]'; ${assignment}; echo "$? \${a[@]} $ref"`);
      assert.equal(result.stdout, "");
      assert.equal(result.exitCode, 1);
      assert.equal(result.stderr, "shell: line 1: `a[0]': not a valid identifier\n");
      assert.equal(session.state!.arrays!["a[0]"], undefined);
      const after = await session.exec('args "${a[@]}" "$ref" "${!ref}"');
      assert.equal(after.exitCode, 0, after.stderr);
      assert.equal(after.stderr, "");
      assert.deepEqual(JSON.parse(after.stdout), ["one", "two", "one", "a[0]"]);
    });
  }
}

for (const [assignment, values] of [
  ["ref[1]=new", ["one", "new"]],
  ["ref[1]+=new", ["one", "twonew"]],
  ["ref=(new tail)", ["new", "tail"]],
  ["ref+=(new tail)", ["one", "two", "new", "tail"]],
] as const) {
  test(`preserve array assignment through chained whole-array namerefs: ${assignment}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`a=(one two); declare -n inner=a ref=inner; ${assignment}; args "\${a[@]}"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), values);
  });
}
