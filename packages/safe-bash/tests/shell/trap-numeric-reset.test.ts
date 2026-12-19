import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { trapExtension } from "../../src/shell/extensions/trap/index.js";

for (const [source, stdout] of [
  ["trap ':' USR1 USR2; trap 10 12; trap -p USR1 USR2", ""],
  ["trap ':' USR1; trap 0010; trap -p USR1", ""],
  ["trap '' USR1; trap -p USR1", "trap -- '' SIGUSR1\n"],
  ["trap '12x' USR1; trap -p USR1", "trap -- '12x' SIGUSR1\n"],
  ["trap '１２' USR1; trap -p USR1", "trap -- '１２' SIGUSR1\n"],
] as const) {
  test(`trap distinguishes numeric resets from actions: ${source}`, async t => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
  });
}

for (const prefix of [": #", "12x #"]) {
  test(`trap installs and removes a large Unicode action beginning ${prefix} without enumerating it`, async t => {
    const dispositions: (readonly [number, "ignore" | "trap"])[][] = [];
    const shell = new Shell({
      fs: createMemoryFuseFileSystem(),
      extensions: [trapExtension({ signalHost: {
        subscribe: () => () => {},
        dispositions: (_scope, actions) => { dispositions.push([...actions]); },
      } })],
    });
    t.after(() => shell.dispose());
    const action = prefix + "行".repeat(2_000_000);
    const iterate = String.prototype[Symbol.iterator];
    let visited = 0;
    t.mock.method(String.prototype, Symbol.iterator, function* (this: string) {
      const iterator = iterate.call(this);
      if (String(this) !== action) { yield* iterator; return; }
      // Allow a lazy scan of the prefix, but reject materializing the whole action.
      for (const character of iterator) {
        assert.ok(++visited <= prefix.length, "trap enumerated the Unicode action after its non-digit prefix");
        yield character;
      }
    });
    const result = await shell.exec('trap "$action" USR1 && trap - USR1', {
      state: { cwd: "/", variables: { action } },
    });
    assert.ok(visited <= prefix.length, "trap enumerated the Unicode action after its non-digit prefix");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.deepEqual(dispositions, [[], [[10, "trap"]], []]);
  });
}
