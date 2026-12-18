import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2 behavior; no host shell is invoked by these tests.
for (const [name, source, stdout] of [
  ["inherits integer values and attributes", 'declare -i n=7; f() { local n; declare -p n; n+=2; declare -p n; }; f; declare -p n', 'declare -i n="7"\ndeclare -i n="9"\ndeclare -i n="7"\n'],
  ["does not inherit the nameref attribute", 'target=outer; declare -n ref=target; f() { local ref; declare -p ref; ref=changed; }; f; declare -p ref target', 'declare -- ref="target"\ndeclare -n ref="target"\ndeclare -- target="outer"\n'],
  ["copies indexed arrays", 'a=(one two); f() { local a; declare -p a; a[0]=inner; }; f; declare -p a', 'declare -a a=([0]="one" [1]="two")\ndeclare -a a=([0]="one" [1]="two")\n'],
  ["copies explicitly declared arrays", 'a=(one two); f() { local -a a; declare -p a; a[0]=inner; }; f; declare -p a', 'declare -a a=([0]="one" [1]="two")\ndeclare -a a=([0]="one" [1]="two")\n'],
  ["promotes an inherited scalar to an array", 'declare -i n=7; f() { local -a n; declare -p n; }; f; declare -p n', 'declare -ai n=([0]="7")\ndeclare -i n="7"\n'],
  ["copies associative arrays through declare", 'declare -A a=([key]=outer); f() { declare a; a[key]=inner; declare -p a; }; f; declare -p a', 'declare -A a=([key]="inner" )\ndeclare -A a=([key]="outer" )\n'],
] as const) {
  test(`localvar_inherit ${name}`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(`shopt -s localvar_inherit; ${source}`);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
    assert.equal(result.exitCode, 0);
  });
}

for (const [enabled, stdout] of [[false, 'global\nmissing\nchanged\nchanged\n'], [true, 'missing\nmissing\nchanged\nglobal\n']] as const) {
  test(`localvar_unset ${enabled ? "keeps" : "removes"} the caller's local shadow`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(`${enabled ? "shopt -s localvar_unset;" : ""}
x=global; g() { unset x; say "${'${x-missing}'}"; unset x; say "${'${x-missing}'}"; x=changed; }; f() { local x=local; g; say "$x"; }; f; say "$x"`);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
    assert.equal(result.exitCode, 0);
  });
}

test("localvar_unset still removes function assignment prefixes", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec('shopt -s localvar_unset; x=global; g() { unset x; say "${x-missing}"; }; f() { local x=local; x=temp g; say "$x"; }; f; say "$x"');
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "local\nlocal\nglobal\n");
  assert.equal(result.exitCode, 0);
});

test("local variable options survive snapshots and isolate subshell changes", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec("shopt -s localvar_inherit localvar_unset", { onState() {} });
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(result.state?.options?.localvar_inherit, true);
  assert.equal(result.state?.options?.localvar_unset, true);
  const restored = await shell.exec('(shopt -u localvar_inherit localvar_unset); shopt -p localvar_inherit localvar_unset; x=outer; f() { local x; say "$x"; }; f', { state: result.state });
  assert.equal(restored.stderr, "");
  assert.equal(restored.stdout, "shopt -s localvar_inherit\nshopt -s localvar_unset\nouter\n");
  assert.equal(restored.exitCode, 0);
});

test("extdebug is available through the default trap extension", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec(`shopt -s extdebug; [[ -o functrace && -o errtrace ]]; say "$?"; trap 'trap - DEBUG; false' DEBUG; say skipped; say after; shopt -u extdebug; [[ -o functrace || -o errtrace ]]; say "$?"`);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "0\nafter\n1\n");
  assert.equal(result.exitCode, 0);
});

for (const [name, source, stdout] of [
  ["array shadows survive unset and reassignment", 'shopt -s localvar_unset; a=(global tail); g() { unset a; declare -p a; a=(changed); }; f() { local a=(local keep); g; declare -p a; }; f; declare -p a', 'declare -- a\ndeclare -a a=([0]="changed")\ndeclare -a a=([0]="global" [1]="tail")\n'],
  ["only the nearest local is unset", 'shopt -s localvar_unset; x=global; h(){ unset x; say "${x-missing}"; }; g(){ local x=inner; h; say "${x-missing}"; }; f(){ local x=outer; g; say "$x"; }; f; say "$x"', 'missing\nmissing\nouter\nglobal\n'],
  ["disabling inheritance restores plain locals", 'shopt -s localvar_inherit; x=global; f(){ local x; say "$x"; }; f; shopt -u localvar_inherit; f', 'global\n\n'],
] as const) {
  test(name, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
    assert.equal(result.exitCode, 0);
  });
}
