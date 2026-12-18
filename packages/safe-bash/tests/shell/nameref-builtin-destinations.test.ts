import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21, LC_ALL=C: scalar builtins reject bulk associative namerefs.
for (const command of ["read ref <<< new", "printf -v ref %s new"]) {
  for (const selector of ["@", "*"]) {
    for (const chained of [false, true]) {
      test(`${command} rejects a[${selector}], chained=${chained}`, async context => {
        const { shell, commands } = setup();
        context.after(() => shell.dispose());
        for (const definition of basicCommands()) commands.register(definition);
        const session = shell.createSession();
        const reference = chained ? `declare -n inner='a[${selector}]' ref=inner` : `declare -n ref='a[${selector}]'`;
        const result = await session.exec(`declare -A a=([k]=one [b]=two); ${reference}; ${command}; echo "$? \${#a[@]} \${a[@]+set}"`);
        assert.equal(result.stdout, "1 2 set\n");
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, `shell: line 1: a[${selector}]: bad array subscript\n`);
        const after = await session.exec('args "${#a[@]}" "${a[k]}" "${a[b]}" "${!ref}"');
        assert.equal(after.exitCode, 0, after.stderr);
        assert.equal(after.stderr, "");
        assert.deepEqual(JSON.parse(after.stdout), ["2", "one", "two", `a[${selector}]`]);
      });
    }
  }
  test(`${command} preserves individual associative key destinations`, async context => {
    const { shell, commands } = setup();
    context.after(() => shell.dispose());
    for (const definition of basicCommands()) commands.register(definition);
    const result = await shell.exec(`declare -A a=([k]=one [b]=two); declare -n ref='a[k]'; ${command}; args "$?" "\${#a[@]}" "\${a[k]}" "\${a[b]}"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), ["0", "2", "new", "two"]);
  });
}

for (const command of ["read 'a[@]' <<< new", "printf -v 'a[@]' %s new", "read 'ref[@]' <<< new", "printf -v 'ref[@]' %s new"]) {
  test(`${command} preserves explicit associative key destinations`, async context => {
    const { shell, commands } = setup();
    context.after(() => shell.dispose());
    for (const definition of basicCommands()) commands.register(definition);
    const result = await shell.exec(`declare -A a=([k]=one [b]=two); declare -n ref=a; ${command}; args "$?" "\${#a[@]}" "\${a[k]}" "\${a[b]}"; declare -n key='a["@"]'; args "$key"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, '["0","3","one","two"]["new"]');
  });
}
