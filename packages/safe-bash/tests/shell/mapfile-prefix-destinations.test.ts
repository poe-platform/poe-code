import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 behavior with LC_ALL=C; no native shell runs here.
for (const { name, script, stdout } of [
  {
    name: "existing array",
    script: 'x=(old keep); x=temp mapfile -t x <<< new; status=$?; echo "${x[@]}"; declare -p x; exit "$status"',
    stdout: 'old keep\ndeclare -a x=([0]="old" [1]="keep")\n',
  },
  {
    name: "scalar",
    script: 'x=old; x=temp mapfile -t x <<< new; status=$?; declare -p x; exit "$status"',
    stdout: 'declare -- x="old"\n',
  },
  {
    name: "unset destination",
    script: 'x=temp mapfile -t x <<< new; status=$?; echo "${x-unset}:${x[@]}"; exit "$status"',
    stdout: 'unset:\n',
  },
  {
    name: "sparse array and attributes through readarray",
    script: 'declare -ai x=([0]=7 [4]=9); x=temp readarray -t x <<< 3; status=$?; declare -p x; exit "$status"',
    stdout: 'declare -ai x=([0]="7" [4]="9")\n',
  },
  {
    name: "destination reached through a nameref",
    script: 'x=(old keep); declare -n ref=x; x=temp command mapfile -t ref <<< new; status=$?; declare -p x; exit "$status"',
    stdout: 'declare -a x=([0]="old" [1]="keep")\n',
  },
  {
    name: "default destination with an explicit origin",
    script: 'MAPFILE=old; MAPFILE=temp mapfile -t -O 2 <<< new; status=$?; declare -p MAPFILE; exit "$status"',
    stdout: 'declare -- MAPFILE="old"\n',
  },
  {
    name: "ordinary destination without a prefix",
    script: 'x=(old keep); mapfile -t x <<< new; status=$?; declare -p x; exit "$status"',
    stdout: 'declare -a x=([0]="new")\n',
  },
]) {
  test(`mapfile preserves binding scope: ${name}`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const result = await shell.exec(script);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
