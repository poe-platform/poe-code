import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 result with LC_ALL=C.
test("regex captures update the global array hidden by a function local", async t => {
  const { shell } = setup({ env: { LC_ALL: "C" } });
  t.after(() => shell.dispose());
  const result = await shell.exec('[[ old =~ (old) ]]; f(){ local BASH_REMATCH; [[ new =~ (new) ]]; }; f; say "${BASH_REMATCH[1]}"');
  assert.equal(result.stdout, "new\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

for (const declaration of ["local BASH_REMATCH=local", "local -r BASH_REMATCH=local", "local -x BASH_REMATCH=local"]) {
  test(`regex publication preserves ${declaration}`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    const result = await shell.exec(`[[ old =~ (old) ]]; f(){ ${declaration}; [[ new =~ (new) ]]; say "$?:$BASH_REMATCH"; }; f; say "\${BASH_REMATCH[@]}"`);
    assert.equal(result.stdout, "0:local\nnew new\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}

for (const [label, source, stdout] of [
  ["nested arrays and repeated matches", '[[ old =~ (old) ]]; f(){ local -a BASH_REMATCH=(outer kept); g(){ local -a BASH_REMATCH=(inner held); for subject in new newest; do [[ $subject =~ (.*) ]]; done; say "${BASH_REMATCH[@]}"; }; g; say "${BASH_REMATCH[@]}"; }; f; say "${BASH_REMATCH[@]}"', "inner held\nouter kept\nnewest newest\n"],
  ["unset global", 'unset BASH_REMATCH; f(){ local BASH_REMATCH=local; [[ new =~ (new) ]]; }; f; say "${BASH_REMATCH[@]}"', "new new\n"],
  ["scalar global", 'BASH_REMATCH=old; f(){ local BASH_REMATCH=local; [[ new =~ (new) ]]; }; f; say "${BASH_REMATCH[@]}"', "new new\n"],
  ["non-match clears global captures", '[[ old =~ (old) ]]; f(){ local BASH_REMATCH=local; [[ no =~ (new) ]]; say "$?:$BASH_REMATCH"; }; f; say "${#BASH_REMATCH[@]}"', "1:local\n0\n"],
  ["invalid pattern preserves global captures", '[[ old =~ (old) ]]; f(){ local BASH_REMATCH=local; pat="("; [[ new =~ $pat ]] 2>/dev/null; say "$?:$BASH_REMATCH"; }; f; say "${BASH_REMATCH[@]}"', "2:local\nold old\n"],
  ["subshell captures stay isolated", '[[ old =~ (old) ]]; f(){ local BASH_REMATCH=local; ([[ new =~ (new) ]]); say "$BASH_REMATCH"; }; f; say "${BASH_REMATCH[@]}"', "local\nold old\n"],
] as const) {
  test(`global regex captures: ${label}`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
