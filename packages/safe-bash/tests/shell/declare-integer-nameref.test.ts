import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 behavior with LC_ALL=C.
test("failed integer nameref declaration preserves the value and later integer writes", async context => {
  const { shell, commands } = setup({ env: { LC_ALL: "C" } });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) commands.register(command);

  const result = await shell.exec('x=old; declare -in x=target; echo "$? $x"; x=3+4; echo "$x $target"; declare -p x; args "${target-unset}"');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, '1 old\n7 \ndeclare -i x="7"\n["unset"]');
});

for (const [source, stdout] of [
  ['declare -in x=target; say "$? ${x-unset}"; x=3+4; declare -p x', '1 unset\ndeclare -- x="3+4"\n'],
  ['x=old; a=(5); i=0; declare -in x="a[i++]"; say "$? $x $i"; declare -p x', '1 old 1\ndeclare -i x="old"\n'],
  ['declare -n x=target; declare -in x=other; say "$? $x"; declare -p x; x=3+4; say "$target ${other-unset}"', '1 \ndeclare -in x="target"\n3+4 unset\n'],
  ['x=old; declare -in x; say "$? $x"; declare -p x', '0 \ndeclare -in x="old"\n'],
] as const) {
  test(`integer nameref declaration state: ${source}`, async context => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    context.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
  });
}
