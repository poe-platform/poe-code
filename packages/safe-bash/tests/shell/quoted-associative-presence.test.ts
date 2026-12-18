import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 behavior: quoted -v operands expand their
// associative subscript once, preserving existing (including empty) values.
for (const value of ["original", ""]) {
  test(`quoted associative presence preserves ${JSON.stringify(value)}`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    const session = shell.createSession();
    t.after(() => session.dispose());
    const result = await session.exec(`declare -A x=([a]='${value}'); k=a; [[ -v 'x[$k]' ]] || x[$k]=replacement; say "\${x[a]}"`);
    assert.equal(result.stdout, `${value}\n`);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    const state = await session.exec('args "${x[a]}" "${#x[@]}" "${!x[@]}"');
    assert.equal(state.stdout, JSON.stringify([value, "1", "a"]));
    assert.equal(state.stderr, "");
    assert.equal(state.exitCode, 0);
  });
}

test("quoted associative presence distinguishes missing keys", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec("declare -A x=([a]=original); k=missing; [[ -v 'x[$k]' ]]");
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 1);
});

test("quoted associative presence evaluates arithmetic once per loop iteration", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec(`declare -A x=([0]=zero [1]=one); i=0; for n in 1 2; do [[ -v 'x[$((i++))]' ]] || exit 9; done; args "$i" "\${x[0]}" "\${x[1]}"`);
  assert.equal(result.stdout, '["2","zero","one"]');
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("quoted associative presence does not expand syntax produced by the key", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec(`declare -A x; k='$(err unexpected)'; x["$k"]=original; [[ -v 'x[$k]' ]] || exit 9; args "\${x[$k]}" "\${#x[@]}"`);
  assert.equal(result.stdout, '["original","1"]');
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});
