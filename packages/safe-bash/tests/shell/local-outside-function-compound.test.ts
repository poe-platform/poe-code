import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

// Recorded GNU Bash behavior; maintained tests execute only the in-memory shell.
for (const readonly of [false, true]) {
  for (const indexed of [false, true]) {
    for (const operand of ["record", "ref"]) {
      for (const conditional of [false, true]) {
        test(`local outside a function: ${readonly ? "readonly" : "mutable"} ${indexed ? "array" : "scalar"}, ${operand}, conditional=${conditional}`, async t => {
          const { shell } = setup();
          t.after(() => shell.dispose());
          const session = shell.createSession();
          const initialize = `${readonly ? "readonly " : ""}record=${indexed ? "(old keep)" : "old"}; i=0; declare -n ref=record`;
          const command = `local -a left="$((++i))" ${operand}=(new next) right="$((++i))"`;
          const invocation = conditional ? `if ${command}; then say unexpected; else say "rc=$?"; fi` : `${command}; say "rc=$?"`;
          const result = await session.exec(`${initialize}; ${invocation}; say continued`);
          assert.equal(result.exitCode, readonly ? 1 : 0);
          assert.equal(result.stdout, readonly ? "" : "rc=1\ncontinued\n");
          assert.match(result.stderr, readonly ? /readonly variable/u : /local:.*function/u);
          if (readonly) assert.doesNotMatch(result.stderr, /local:.*function/u);
          const after = await session.exec('args "$i" "${left-M}" "${right-M}" "${record[0]-M}" "${record[1]-M}" "$ref"');
          assert.deepEqual([after.exitCode, after.stdout, after.stderr], [0, JSON.stringify([
            readonly ? "1" : "2", "M", "M", readonly ? "old" : "new", readonly ? indexed ? "keep" : "M" : "next", readonly ? "old" : "new",
          ]), ""]);
        });
      }
    }
  }
}

for (const readonly of [false, true]) {
  for (const operand of ["record", "ref"]) {
    for (const value of ["(new next)", "new"]) {
      test(`local outside a function leaves ${readonly ? "readonly" : "mutable"} ${operand}=${value} unchanged`, async t => {
        const { shell } = setup();
        t.after(() => shell.dispose());
        const assignment = value === "new" ? `${operand}=new` : `'${operand}=${value}'`;
        const result = await shell.exec(`${readonly ? "readonly " : ""}record=(old keep); i=0; declare -n ref=record; local -a left="$((++i))" ${assignment} right="$((++i))"; args "$?" "$i" "\${left-M}" "\${right-M}" "\${record[@]}"`);
        assert.deepEqual([result.exitCode, result.stdout], [0, '["1","2","M","M","old","keep"]']);
        assert.match(result.stderr, /local:.*function/u);
        assert.doesNotMatch(result.stderr, /readonly/u);
      });
    }
  }
}

test("local outside a function publishes compound values in expansion order exactly once", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec('record=old; i=0; local -a left="$((++i))" record=("$((++i))" "${record[0]}") right="${seen:=${record[0]}}:$((++i))"; args "$?" "$i" "$seen" "${left-M}" "${right-M}" "${record[@]}"');
  assert.deepEqual([result.exitCode, result.stdout], [0, '["1","3","2","M","M","2","old"]']);
  assert.match(result.stderr, /local:.*function/u);
});

test("local outside a function rejects a compound initializer through an element nameref", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec('record=(old keep); declare -n ref="record[1]"; local -a ref=(new next); say unexpected');
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /record\[1\].*not a valid identifier/u);
});

test("builtin local still rejects syntactic compound operands during parsing", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec("builtin local -a record=(new next); say unexpected");
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /prefixes are unsupported/u);
});
