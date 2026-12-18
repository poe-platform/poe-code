import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// GNU Bash 5.2.21, Linux, LC_ALL=C: an extra index on an element nameref
// returns 1, leaves the array unchanged, and allows the script to continue.
test("printf -v rejects an extra index on an element nameref", async context => {
  const { shell, commands } = setup({ env: { LC_ALL: "C" } });
  for (const command of basicCommands()) commands.register(command);
  context.after(() => shell.dispose());

  const result = await shell.exec(`a=(one two); declare -n ref='a[0]'; printf -v 'ref[1]' %s changed; echo "$? \${a[@]} $ref"`);
  assert.equal(result.stdout, "1 one two one\n");
  assert.equal(result.stderr, "shell: line 1: printf: `a[0]': not a valid identifier\n");
  assert.equal(result.exitCode, 0);

  const rejected = await shell.exec(`a=(one two); declare -n ref='a[0]'; printf -v 'ref[1]' %s changed; status=$?; echo "\${a[@]} $ref"; exit "$status"`);
  assert.equal(rejected.exitCode, 1);
  assert.equal(rejected.stdout, "one two one\n");
});

test("printf -v still writes directly through element and array namerefs", async context => {
  const { shell, commands } = setup({ env: { LC_ALL: "C" } });
  for (const command of basicCommands()) commands.register(command);
  context.after(() => shell.dispose());

  const result = await shell.exec(`a=(one two); declare -n ref='a[0]'; printf -v ref %s changed; direct=$?; declare -n whole=a; printf -v 'whole[1]' %s tail; echo "$direct $? \${a[@]} $ref"`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "0 0 changed tail changed\n");
  assert.equal(result.stderr, "");
});
