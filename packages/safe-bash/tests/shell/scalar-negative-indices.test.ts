import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 results (LC_ALL=C); diagnostics use the shell's script name.
for (const [source, stdout, diagnostics, exitCode] of [
  ['x=old; say "${x[-1]:=new}"; say "$x"; declare -p x', 'new\nnew\ndeclare -a x=([0]="new")\n', 1, 0],
  ['x=old; say "${x[-1]=new}"; say "$x"; declare -p x', 'new\nnew\ndeclare -a x=([0]="new")\n', 1, 0],
  ['x=old; say "[${x[-1]}]" "${x[-1]-missing}" "${x[-1]+set}"; declare -p x', '[] missing \ndeclare -- x="old"\n', 3, 0],
  ['x=old; say "[${x[-2]}]"; declare -p x', '[]\ndeclare -- x="old"\n', 1, 0],
  ['x=old; say "${x[-1]@Q}"; declare -p x', '\ndeclare -- x="old"\n', 1, 0],
  ['x=old; i=-1; say "${x[i++]:=new}" "$i"; declare -p x', 'new 1\ndeclare -a x=([0]="new")\n', 1, 0],
  ['x=old; declare -n ref=x; say "${ref[-1]:=new}"; declare -p x', 'new\ndeclare -a x=([0]="new")\n', 1, 0],
  ['x=old; say "${x[0]:=new}"; declare -p x', 'old\ndeclare -- x="old"\n', 0, 0],
  ['x=old; x[-1]=new; say "$x"; declare -p x', 'new\ndeclare -a x=([0]="new")\n', 0, 0],
  ['x=old; declare -a x; say "${x[-1]:=new}"; declare -p x', 'old\ndeclare -a x=([0]="old")\n', 0, 0],
  ['x=([3]=three [8]=eight); say "${x[-1]:=new}" "${x[-6]}"; declare -p x', 'eight three\ndeclare -a x=([3]="three" [8]="eight")\n', 0, 0],
] as const) {
  test(`scalar negative subscript: ${source}`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "shell: line 1: x: bad array subscript\n".repeat(diagnostics));
    assert.equal(result.exitCode, exitCode);
  });
}

test("a scalar fallback cannot assign an index below its converted array", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec('x=old; trap \'say "$x"\' EXIT; say "${x[-2]:=new}"; say after');
  assert.equal(result.stdout, "old\n");
  assert.equal(result.stderr, "shell: line 1: x: bad array subscript\nshell: line 1: x[-2]: bad array subscript\n");
  assert.equal(result.exitCode, 1);
});
