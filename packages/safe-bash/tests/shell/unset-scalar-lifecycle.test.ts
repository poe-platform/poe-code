import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2 results for plain and index-zero scalar removal.
for (const target of ["amount", "amount[0]"]) {
  for (const [description, source, stdout] of [
    ["clears integer and export attributes",
      `declare -ix amount=42; unset '${target}'; amount=2+3; say "$amount"; bash -c 'say "\${amount-missing}"'`,
      "2+3\nmissing\n"],
    ["restores an enclosing binding",
      `drop(){ unset '${target}'; }; process(){ local amount=batch; drop; say "\${amount-missing}"; }; amount=global; process; say "$amount"`,
      "global\nglobal\n"],
    ["keeps a current-frame local hidden until return",
      `process(){ local amount=batch; unset '${target}'; say "\${amount-missing}"; }; amount=global; process; say "$amount"`,
      "missing\nglobal\n"],
  ] as const) {
    test(`unset ${target} ${description}`, async t => {
      const { shell } = setup();
      t.after(() => shell.dispose());
      const result = await shell.exec(source);
      assert.equal(result.stdout, stdout);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
    });
  }
}

test("unsetting array element zero preserves siblings and declaration attributes", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec(`
    declare -aix amount=(42 7)
    unset 'amount[0]'
    say "\${amount[0]-missing} \${amount[1]}"
    amount[0]=2+3
    declare -p amount
  `);
  assert.equal(result.stdout, 'missing 7\ndeclare -aix amount=([0]="5" [1]="7")\n');
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});
