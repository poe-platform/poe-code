import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2 behavior with LC_ALL=C; no native shell runs here.
for (const { name, script, stdout, stdin = "", exitCode = 0 } of [
  {
    name: "indexed array",
    script: 'x=(old keep); x=temp read \'x[1]\' <<< new; status=$?; echo "${x[@]}"; declare -p x; exit "$status"',
    stdout: 'old keep\ndeclare -a x=([0]="old" [1]="keep")\n',
  },
  {
    name: "scalar promoted to array",
    script: 'x=old; x=temp read \'x[1]\' <<< new; status=$?; declare -p x; exit "$status"',
    stdout: 'declare -- x="old"\n',
  },
  {
    name: "unset destination",
    script: 'x=temp read \'x[1]\' <<< new; status=$?; echo "${x-unset}:${x[@]}"; exit "$status"',
    stdout: 'unset:\n',
  },
  {
    name: "sparse integer array",
    script: 'declare -ai x=([0]=7 [4]=9); x=temp read \'x[1]\' <<< 3; status=$?; declare -p x; exit "$status"',
    stdout: 'declare -ai x=([0]="7" [4]="9")\n',
  },
  {
    name: "nameref through command",
    script: 'x=(old keep); declare -n ref="x[1]"; x=temp command read ref <<< new; status=$?; declare -p x; exit "$status"',
    stdout: 'declare -a x=([0]="old" [1]="keep")\n',
  },
  {
    name: "array option",
    script: 'x=(old keep); x=temp read -a x <<< new; status=$?; declare -p x; exit "$status"',
    stdout: 'declare -a x=([0]="old" [1]="keep")\n',
  },
  {
    name: "descriptor option",
    script: 'x=(old keep); x=temp read -u0 \'x[1]\' <<< new; status=$?; declare -p x; exit "$status"',
    stdout: 'declare -a x=([0]="old" [1]="keep")\n',
  },
  {
    name: "partial record at EOF",
    script: 'x=(old keep); x=temp read \'x[1]\'; status=$?; declare -p x; exit "$status"',
    stdin: "new",
    stdout: 'declare -a x=([0]="old" [1]="keep")\n',
    exitCode: 1,
  },
  {
    name: "ordinary destination without a prefix",
    script: 'x=(old keep); read \'x[1]\' <<< new; status=$?; declare -p x; exit "$status"',
    stdout: 'declare -a x=([0]="old" [1]="new")\n',
  },
  {
    name: "temporary scalar",
    script: 'x=old; x=temp read x <<< new; status=$?; declare -p x; exit "$status"',
    stdout: 'declare -- x="old"\n',
  },
]) {
  test(`read preserves binding scope: ${name}`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const result = await shell.exec(script, { stdin });
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, exitCode);
  });
}
