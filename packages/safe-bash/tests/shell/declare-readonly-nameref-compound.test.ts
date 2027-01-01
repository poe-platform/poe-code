import assert from "node:assert/strict";
import { test } from "node:test";
import { createPrintfCommand } from "../../src/commands/printf/index.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 / 5.3.15 behavior; tests use only the in-memory shell.
test("quoted compound declaration through a readonly nameref continues the exact script", async context => {
  const { shell, commands } = setup();
  context.after(() => shell.dispose());
  commands.register(createPrintfCommand());
  const result = await shell.exec('readonly record=seed;declare -n ref=\'record\';declare -n link=ref;declare -a left=before \'ref=(new tail)\' right=after;printf "rc=%s;" "$?";printf "left=%s;right=%s;v=%s,%s,%s;attrs=%s\\n" "${left[0]-M}" "${right[0]-M}" "${record[0]-M}" "${record[1]-M}" "${record[2]-M}" "${record@a}";');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "rc=1;left=before;right=after;v=seed,M,M;attrs=r\n");
  assert.equal(result.stderr, "shell: line 1: declare: ref: readonly variable\n");
});

for (const [kind, initialize, expected] of [
  ["a", "readonly record=seed", "seed,M,M;r;1"],
  ["a", "readonly -a record=(seed keep)", "seed,keep,M;ar;2"],
  ["A", "readonly -A record=([0]=seed [1]=keep)", "seed,keep,M;Ar;2"],
] as const) {
  for (const [reference, operand] of [["record", "ref"], ["record[1]", "ref"], ["record", "link"]]) {
    for (const command of ["declare", "typeset"]) {
      for (const operator of ["=", "+="]) {
        test(`${command} quoted ${operand}${operator} through ${reference} preserves ${initialize}`, async context => {
          const { shell } = setup();
          context.after(() => shell.dispose());
          const result = await shell.exec(`${initialize}; declare -n ref='${reference}' link=ref; ${command} -${kind} left=before '${operand}${operator}([0]=new [1]=tail)' right=after; say "rc=$?;\${left[0]};\${right[0]};\${record[0]-M},\${record[1]-M},\${record[2]-M};\${record@a};\${#record[@]}"; declare -p ref link`);
          assert.equal(result.exitCode, 0);
          assert.equal(result.stdout, `rc=1;before;after;${expected}\ndeclare -n ref="${reference}"\ndeclare -n link="ref"\n`);
          assert.equal(result.stderr, `shell: line 1: ${command}: ${operand}: readonly variable\n`);
        });
      }
    }
  }
}

for (const operand of ["record=(new tail)", "record+=(new tail)", "ref=new", "ref+=new"]) {
  test(`readonly declaration control remains recoverable: ${operand}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`readonly record=seed; declare -n ref=record; declare -a left=before '${operand}' right=after; say "$?;\${left[0]};\${right[0]};\${record[0]};\${record@a}"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "1;before;after;seed;r\n");
    assert.match(result.stderr, /readonly (?:variable|binding)/u);
  });
}

for (const assignment of ["ref=new", "ref+=new", "ref=(new tail)", "ref+=(new tail)"]) {
  test(`ordinary readonly nameref assignment stays fatal: ${assignment}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const session = shell.createSession();
    const result = await session.exec(`readonly record=seed; declare -n ref=record; ${assignment}; say unexpected`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /record: readonly variable/u);
    const after = await session.exec('say "${record[0]};${record@a}"');
    assert.equal(after.exitCode, 0);
    assert.equal(after.stdout, "seed;r\n");
    assert.equal(after.stderr, "");
  });
}

for (const [kind, requested] of [["a", "A"], ["A", "a"]]) {
  test(`readonly nameref retains the distinct ${kind} to ${requested} type conflict`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`readonly -${kind} record=([0]=seed); declare -n ref=record; declare -${requested} left=before 'ref=([0]=new)' right=after; say "$?;\${left[0]};\${right[0]};\${record[0]};\${record@a}"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, `1;before;after;seed;${kind}r\n`);
    assert.equal(result.stderr, "shell: line 1: declare: record: indexed array: cannot convert array kind\n");
  });
}
