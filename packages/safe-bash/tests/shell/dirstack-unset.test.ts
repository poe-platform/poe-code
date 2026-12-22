import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";
import { arraysExtension } from "../../src/shell/extensions/arrays/index.js";
import type { ShellSessionState } from "../../src/shell/index.js";

for (const middleware of [false, true]) {
  for (const [label, before, local, stdout] of [
    ["special outer binding", "", "local DIRSTACK; unset DIRSTACK", "0:<>:<>:0:\n/\n/two\n/one\n0:</>:</ /two /one>:3:0 1 2\n/\n/two\n/one\n"],
    ["ordinary outer binding", "unset DIRSTACK; DIRSTACK=(a b c);", "local DIRSTACK; unset DIRSTACK", "0:<>:<>:0:\n/\n/two\n/one\n0:<a>:<a b c>:3:0 1 2\n/\n/two\n/one\n"],
    ["stack mutation survives local detachment", "", "local -a DIRSTACK; unset DIRSTACK; pushd -n /added >/dev/null", "0:<>:<>:0:\n/\n/added\n/two\n/one\n0:</>:</ /added /two /one>:4:0 1 2 3\n/\n/added\n/two\n/one\n"],
    ["ordinary binding stays detached after stack mutation", "unset DIRSTACK; DIRSTACK=(a b c);", "local -a DIRSTACK; unset DIRSTACK; pushd -n /added >/dev/null", "0:<>:<>:0:\n/\n/added\n/two\n/one\n0:<a>:<a b c>:3:0 1 2\n/\n/added\n/two\n/one\n"],
  ] as const) {
    test(`DIRSTACK local restoration: ${label} (middleware: ${middleware})`, async context => {
      const { shell } = setup({ cwd: "/", env: { LC_ALL: "C", HOME: "/home/test" }, extensions: [arraysExtension()] });
      context.after(() => shell.dispose());
      if (middleware) shell.use((context, next) => next(context));
      const inspect = 'say "$?:<$DIRSTACK>:<${DIRSTACK[*]}>:${#DIRSTACK[@]}:${!DIRSTACK[@]}"; dirs -l -p';
      const result = await shell.exec(`pushd -n /one >/dev/null; pushd -n /two >/dev/null; ${before} f() { ${local}; ${inspect}; }; f; ${inspect}`);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, stdout);
    });
  }
}

for (const indexed of [false, true]) {
  test(`DIRSTACK detachment follows nested local bindings (arrays: ${indexed})`, async context => {
    const { shell } = setup({ cwd: "/", ...(indexed ? { extensions: [arraysExtension()] } : {}) });
    context.after(() => shell.dispose());
    const result = await shell.exec(`
      inner() { local DIRSTACK; unset DIRSTACK; return 0; }
      outer() {
        local DIRSTACK
        unset DIRSTACK
        inner
        say "<\${DIRSTACK-unset}>"
      }
      outer
      say "<$DIRSTACK>"
      unset DIRSTACK
      inner
      say "<\${DIRSTACK-unset}>"
    `);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "<unset>\n</>\n<unset>\n");
  });
}

for (const [label, source, stdout] of [
  ["reused directory list", 'say first >dA/marker; say second >dB/marker; pushd dA >/dev/null; unset DIRSTACK; DIRSTACK=(../dB); cd "${DIRSTACK[0]}"; say "$(<marker)"', "second\n"],
  ["unset before expansion", 'pushd dA >/dev/null; unset DIRSTACK; say "<${DIRSTACK-unset}>:${#DIRSTACK[@]}:<${!DIRSTACK*}>"; [[ -v DIRSTACK ]]; say "$?"; dirs -l -p', "<unset>:0:<>\n1\n/work/dA\n/work\n"],
  ["unset after expansion", 'pushd dA >/dev/null; : "${DIRSTACK[@]}"; unset DIRSTACK; DIRSTACK[0]=ordinary; DIRSTACK[1]=saved; say "$DIRSTACK:${DIRSTACK[*]}"; popd >/dev/null; say "$PWD:${DIRSTACK[*]}"', "ordinary:ordinary saved\n/work:ordinary saved\n"],
  ["scalar reassignment", 'unset DIRSTACK; DIRSTACK=ordinary; say "$DIRSTACK:${DIRSTACK[0]}:${!DIRSTACK*}"; pushd dA >/dev/null; say "$DIRSTACK"', "ordinary:ordinary:DIRSTACK\nordinary\n"],
  ["subshell isolation", '(unset DIRSTACK; DIRSTACK=(child); say "${DIRSTACK[*]}"); say "${DIRSTACK[*]}"; unset DIRSTACK; (DIRSTACK=(nested); say "${DIRSTACK[*]}"); say "${DIRSTACK-unset}"', "child\n/work\nnested\nunset\n"],
  ["nameref unset", 'declare -n ref=DIRSTACK; unset ref; DIRSTACK=(ordinary); say "${DIRSTACK[*]}"', "ordinary\n"],
  ["readonly rejection keeps special behavior", 'readonly DIRSTACK; unset DIRSTACK 2>/dev/null; say "$?"; [[ -v DIRSTACK ]]; say "$?"; pushd dA >/dev/null; dirs -l -p', "1\n0\n/work/dA\n/work\n"],
  ["element unset keeps special behavior", 'pushd dA >/dev/null; unset "DIRSTACK[0]"; say "${DIRSTACK[*]}"; unset "DIRSTACK[@]"; say "${DIRSTACK[*]}"', "/work/dA /work\n/work/dA /work\n"],
] as const) {
  test(`DIRSTACK detachment: ${label}`, async context => {
    const { shell, fs } = setup({ cwd: "/work", extensions: [arraysExtension()] });
    context.after(() => shell.dispose());
    await mkdirFusePath(fs, "/work/dA", { recursive: true });
    await mkdirFusePath(fs, "/work/dB");
    const result = await shell.exec(source);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, stdout);
  });
}

test("DIRSTACK detachment survives session restoration", async context => {
  const { shell } = setup({ cwd: "/", extensions: [arraysExtension()] });
  context.after(() => shell.dispose());
  let state: ShellSessionState | undefined;
  await shell.exec('pushd -n /saved >/dev/null; : "${DIRSTACK[@]}"; unset DIRSTACK; DIRSTACK=(ordinary)', {
    onState(snapshot) { state = JSON.parse(JSON.stringify(snapshot)); },
  });
  const restored = setup({ extensions: [arraysExtension()] }).shell;
  context.after(() => restored.dispose());
  const result = await restored.exec('say "${DIRSTACK[*]}"; dirs -l -p', { state });
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "ordinary\n/\n/saved\n");
});

test("DIRSTACK detachment does not leak into a fresh execution", async context => {
  const { shell } = setup({ cwd: "/", extensions: [arraysExtension()] });
  context.after(() => shell.dispose());
  assert.equal((await shell.exec("unset DIRSTACK")).exitCode, 0);
  const result = await shell.exec('say "${DIRSTACK[*]}"');
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "/\n");
});

test("DIRSTACK name expansion respects detachment with bounded expansion", async context => {
  const { shell } = setup({ cwd: "/", extensions: [arraysExtension()] });
  context.after(() => shell.dispose());
  const result = await shell.exec('unset DIRSTACK; say "<${!DIRSTACK*}>"; DIRSTACK=(ordinary); say "${!DIRSTACK*}"', {
    limits: { maxExpansionFields: 20, maxExpansionBytes: 1024 },
  });
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "<>\nDIRSTACK\n");
});
