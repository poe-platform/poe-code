import assert from "node:assert/strict";
import test from "node:test";
import { createPrintfCommand } from "../../src/commands/printf/index.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2/5.3 results; no native shell is needed at test time.
for (const [source, stdout, rejected] of [
  ["declare record; if unset 'record[2]'; then printf 'removed\\n'; else printf 'rejected\\n'; fi", "rejected\n", true],
  ["declare -i record; unset 'record[0]'; record=2+3; printf '%s\\n' \"$record\"", "2+3\n", false],
  ["declare record; i=1; unset 'record[i++]'; printf 'status=%s;i=%s\\n' \"$?\" \"$i\"", "status=1;i=2\n", true],
] as const) {
  test(`declared scalar unset: ${source}`, async t => {
    const { shell, commands } = setup();
    t.after(() => shell.dispose());
    commands.register(createPrintfCommand());
    const result = await shell.exec(source);
    assert.equal(result.stdout, stdout);
    assert.equal(result.exitCode, 0);
    if (rejected) assert.match(result.stderr, /unset: record: not an array variable/);
    else assert.equal(result.stderr, "");
  });
}

for (const integer of [false, true]) {
  for (const local of [false, true]) {
    for (const target of ["record", "ref"]) {
      for (const selector of ["0", "2", "@", "*"]) {
        test(`unset declared ${integer ? "integer" : "plain"} ${local ? "local" : "global"} ${target}[${selector}]`, async t => {
          const { shell } = setup();
          t.after(() => shell.dispose());
          const removed = selector === "0";
          const flags = integer && !removed ? "-i" : "--";
          const value = integer && !removed ? "5" : "2+3";
          const body = `
            ${local ? "local" : "declare"} ${integer ? "-i" : "--"} record
            ${local ? "local" : "declare"} -n ref=record
            unset '${target}[${selector}]'
            say "$? \${record-missing}"
            record=2+3
            say "$record"
            declare -p record ref
          `;
          const result = await shell.exec(local
            ? `declare -i record=40; run() { ${body} }; run; declare -p record`
            : body);
          assert.equal(result.stdout,
            `${removed ? 0 : 1} missing\n${value}\ndeclare ${flags} record="${value}"\ndeclare -n ref="record"\n`
            + (local ? 'declare -i record="40"\n' : ""));
          assert.equal(result.exitCode, 0);
          if (removed) assert.equal(result.stderr, "");
          else assert.match(result.stderr, /unset: record: not an array variable/);
        });
      }
    }
  }
}

test("a rejected local nameref unset evaluates its subscript and restores the caller", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec(`
    declare -i record=40
    run() {
      local -i record
      local -n ref=record
      i=1
      unset 'ref[i++]'
      say "$? $i"
      record=2+3
      declare -p record
    }
    run
    declare -p record
  `);
  assert.equal(result.stdout, '1 2\ndeclare -i record="5"\ndeclare -i record="40"\n');
  assert.match(result.stderr, /unset: record: not an array variable/);
  assert.equal(result.exitCode, 0);
});

for (const selector of ["2", "@", "*"]) {
  test(`an initialized empty scalar still rejects [${selector}]`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(`record=''; unset 'record[${selector}]'; say "$? \${record-missing}"`);
    assert.equal(result.stdout, "1 \n");
    assert.match(result.stderr, /unset: record: not an array variable/);
    assert.equal(result.exitCode, 0);
  });
}

for (const [source, stdout] of [
  ["declare -i record; i=0; declare -n ref=record; unset 'ref[i++]'; say \"$? $i\"; record=2+3; say \"$record\"", "0 1\n2+3\n"],
  ["declare -i record=40; run() { local -i record; unset 'record[0]'; say \"${record-missing}\"; }; run; declare -p record", 'missing\ndeclare -i record="40"\n'],
  ["declare -i record=40; drop() { unset 'ref[0]'; }; run() { local -i record; local -n ref=record; drop; declare -p record; }; run; declare -p record", 'declare -i record="40"\ndeclare -i record="40"\n'],
  ["declare -i record; unset record; record=2+3; say \"$record\"", "2+3\n"],
  ["declare -ai record; unset 'record[0]'; record=2+3; say \"$record\"", "5\n"],
  ["unset record; i=1; unset 'record[i++]'; say \"$? $i\"", "0 1\n"],
  ["declare -Ai record=([key]=7 [other]=9); unset 'record[key]'; record[key]=2+3; say \"${record[key]} ${record[other]}\"", "5 9\n"],
] as const) {
  test(`declared scalar unset lifecycle: ${source}`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
