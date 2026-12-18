import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

for (const subscript of ["10/n", "1+"]) {
  for (const command of [
    `read key 'row[${subscript}]' <<<"id payload"`,
    `row[${subscript}]=payload`,
    `echo "\${row[${subscript}]}"`,
    `printf -v 'row[${subscript}]' %s payload`,
  ]) {
    test(`invalid indexed arithmetic stops execution: ${command}`, async t => {
      const { shell } = setup();
      for (const command of basicCommands()) shell.register(command);
      t.after(() => shell.dispose());
      const result = await shell.exec(`n=0; ${command}; echo "published $key"`);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(subscript === "10/n" ? "division by 0" : "arithmetic syntax error"), result.stderr);
      assert.equal(result.stderr.trimEnd().split("\n").length, 1);
    });
  }
}

test("indexed arithmetic accepts a valid zero for read, assignment and expansion", async t => {
  const { shell } = setup();
  for (const command of basicCommands()) shell.register(command);
  t.after(() => shell.dispose());
  const result = await shell.exec('n=10; read key \'row[n-10]\' <<<"id payload"; echo "$key ${row[n-10]}"; row[n-10]=updated; echo "${row[n-10]}"');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "id payload\nupdated\n");
  assert.equal(result.stderr, "");
});

test("indexed arithmetic failure stops only its subshell", async t => {
  const { shell } = setup();
  for (const command of basicCommands()) shell.register(command);
  t.after(() => shell.dispose());
  const result = await shell.exec('n=0; (row[10/n]=payload; echo published); echo "subshell:$?"');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "subshell:1\n");
  assert.ok(result.stderr.includes("division by 0"), result.stderr);
});
