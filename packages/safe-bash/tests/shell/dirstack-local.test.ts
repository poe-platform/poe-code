import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

const inspect = 'say "$?:<$DIRSTACK>:<${DIRSTACK[*]}>:${#DIRSTACK[@]}:${!DIRSTACK[@]}"; dirs -l -p';
const directories = "/\n/two\n/one\n";
const global = "0:</>:</ /two /one>:3:0 1 2\n" + directories;

// Recorded Bash expectations; directory stack pushes need no host directories.
for (const middleware of [false, true]) {
  for (const [label, declaration, expected] of [
    ["compound", "local DIRSTACK=(local1 local2)", "0:<local1>:<local1 local2>:2:0 1\n"],
    ["empty", "local DIRSTACK", "0:<>:<>:0:\n"],
    ["empty indexed", "local -a DIRSTACK", "0:<>:<>:0:\n"],
    ["scalar", "local DIRSTACK=scalar", "0:<scalar>:<scalar>:1:0\n"],
    ["cached scalar", ': "${DIRSTACK[*]}"; local DIRSTACK=scalar', "0:<scalar>:<scalar>:1:0\n"],
    ["sparse", "local DIRSTACK; DIRSTACK[1]=first", "0:<>:<first>:1:1\n"],
    ["indexed write", "local -a DIRSTACK; DIRSTACK[1]=first", "0:<>:<first>:1:1\n"],
    ["declare", "declare -a DIRSTACK=(local1 local2)", "0:<local1>:<local1 local2>:2:0 1\n"],
    ["caller initializer", 'local DIRSTACK=("${DIRSTACK[@]}"); DIRSTACK[1]=local', "0:</>:</ local /one>:3:0 1 2\n"],
    ["unset local", "local DIRSTACK=(local1 local2); unset DIRSTACK", "0:<>:<>:0:\n"],
  ] as const) {
    test(`local DIRSTACK ${label} (middleware=${middleware})`, async context => {
      const { shell } = setup({ cwd: "/" });
      context.after(() => shell.dispose());
      if (middleware) shell.use((_invocation, next) => next());
      const result = await shell.exec(`
        pushd -n /one >/dev/null; pushd -n /two >/dev/null
        f() { ${declaration}; ${inspect}; }
        f
        ${inspect}
      `);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected + directories + global);
    });
  }

  test(`local DIRSTACK presence and nested return (middleware=${middleware})`, async context => {
    const { shell } = setup({ cwd: "/" });
    context.after(() => shell.dispose());
    if (middleware) shell.use((_invocation, next) => next());
    const result = await shell.exec(`
      pushd -n /one >/dev/null; pushd -n /two >/dev/null
      inner() { local DIRSTACK; [[ ! -v DIRSTACK && ! -v DIRSTACK[1] ]] || return 10; DIRSTACK[4]=inner; [[ -v DIRSTACK[4] && ! -v DIRSTACK[0] ]] || return 11; ${inspect}; }
      f() {
        local DIRSTACK=(outer)
        inner || return
        [[ -v DIRSTACK && -v DIRSTACK[0] && ! -v DIRSTACK[1] ]] || return 12
        ${inspect}
        pushd -n /three >/dev/null
        return 7
      }
      f; say "$?"
      say "\${DIRSTACK[*]}"
      dirs -l -p
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "0:<>:<inner>:1:4\n" + directories + "0:<outer>:<outer>:1:0\n" + directories + "7\n/ /three /two /one\n/\n/three\n/two\n/one\n");
  });

  test(`local DIRSTACK preserves global detachment (middleware=${middleware})`, async context => {
    const { shell } = setup({ cwd: "/" });
    context.after(() => shell.dispose());
    if (middleware) shell.use((_invocation, next) => next());
    const result = await shell.exec(`
      pushd -n /one >/dev/null; pushd -n /two >/dev/null
      unset DIRSTACK; DIRSTACK=(a b c)
      f() { local DIRSTACK=(local1 local2); ${inspect}; }
      f
      ${inspect}
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "0:<local1>:<local1 local2>:2:0 1\n" + directories + "0:<a>:<a b c>:3:0 1 2\n" + directories);
  });
}
