import assert from "node:assert/strict";
import { test } from "node:test";
import { Runtime } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

for (const length of [32, 256]) {
  test(`DIRSTACK presence does not materialize ${length} saved paths`, async context => {
    const { shell, commands } = setup({ cwd: "/" });
    context.after(() => shell.dispose());
    let measuring = false;
    let materialized = 0;
    commands.register({ name: "measure", execute({ args }) {
      measuring = args[0] === "start";
      return { exitCode: 0 };
    } });
    const entries = Runtime.prototype.presenceArrayEntries;
    context.mock.method(Runtime.prototype, "presenceArrayEntries", function (this: Runtime, ...args: Parameters<typeof entries>) {
      const result = entries.apply(this, args);
      if (measuring && args[1] === "DIRSTACK") materialized += result?.length ?? 0;
      return result;
    });
    const result = await shell.exec(`
      measure start
      for i in {1..8}; do
        [[ -v DIRSTACK ]] || exit 1
        [[ -v DIRSTACK[0] ]] || exit 2
        [[ -v DIRSTACK[1] ]] || exit 3
        [[ -v DIRSTACK[${length}] ]] || exit 4
        [[ ! -v DIRSTACK[${length + 1}] ]] || exit 5
        [[ -v DIRSTACK[-1] ]] || exit 6
        [[ -v DIRSTACK[-${length + 1}] ]] || exit 7
        n=0
        [[ -v DIRSTACK[++n] ]] || exit 8
        [[ $n == 1 ]] || exit 9
        [[ -v DIRSTACK[1] ]] 2>/dev/null || exit 10
        [[ -v DIRSTACK[@] && -v DIRSTACK[*] ]] || exit 11
      done
      measure stop
      say "$i:$n"
    `, { state: { cwd: "/", directoryStack: Array.from({ length }, (_, index) => `/saved-${index}`) } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "8:1\n");
    assert.equal(materialized, 0);
  });
}

test("DIRSTACK presence follows stack changes and detachment", async context => {
  const { shell } = setup({ cwd: "/" });
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    [[ -v DIRSTACK[0] && ! -v DIRSTACK[1] ]] || exit 1
    pushd -n /saved >/dev/null
    [[ -v DIRSTACK[1] && ! -v DIRSTACK[2] ]] || exit 2
    popd -n >/dev/null
    [[ -v DIRSTACK[0] && ! -v DIRSTACK[1] && -v DIRSTACK[-1] ]] || exit 3
    pushd -n /other >/dev/null
    dirs -c
    [[ -v DIRSTACK[0] && ! -v DIRSTACK[1] ]] || exit 4
    unset DIRSTACK
    [[ ! -v DIRSTACK && ! -v DIRSTACK[0] ]] || exit 5
    DIRSTACK=([2]=ordinary)
    [[ ! -v DIRSTACK[0] && -v DIRSTACK[2] && -v DIRSTACK[-1] ]] || exit 6
    pushd -n /saved >/dev/null
    [[ ! -v DIRSTACK[1] && -v DIRSTACK[2] ]] || exit 7
    say "$PWD:\${DIRSTACK[2]}"
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "/:ordinary\n");
});
