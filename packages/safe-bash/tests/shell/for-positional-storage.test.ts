import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

for (const list of ["", ' in "$@"', ' in "${@}"']) {
  for (const count of [100, 8000]) {
    test(`early-exit for${list} does not copy ${count} arguments${count === 100 ? " after shift with limits" : ""}`, async context => {
      const { shell } = setup();
      context.after(() => shell.dispose());
      const slice = Array.prototype.slice;
      let copied = 0;
      context.after(() => { Array.prototype.slice = slice; });
      Array.prototype.slice = function (this: unknown[], start?: number, end?: number) {
        const result = slice.call(this, start, end);
        if (this.length === count && this[0] === "1") copied += result.length;
        return result;
      };
      const result = await shell.exec(`set -- {1..${count}}; ${count === 100 ? "shift;" : ""} for i in {1..4}; do for x${list}; do break; done; done; say "$x $#"`, {
        limits: count === 100 ? { maxExpansionBytes: 65536, maxExpansionFields: 1024 } : undefined,
      });
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, count === 100 ? `2 ${count - 1}\n` : `1 ${count}\n`);
      assert.equal(copied, 0);
    });
  }

  test(`for${list} retains entry arguments across shift and replacement`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`
      set -- drop '' 'two words' '*' tail; shift; IFS=:
      for x${list}; do args "$x"; shift; done
      args "$#"
      set -- drop first second third; shift
      for x${list}; do args "$x"; set -- replacement; done
      args "$@"
      set --; for x${list}; do args unexpected; done
    `);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, '[""]["two words"]["*"]["tail"]["0"]["first"]["second"]["third"]["replacement"]');
  });

  test(`for${list} retains byte arguments after set --`, async context => {
    const { shell, commands } = setup();
    for (const command of basicCommands()) commands.register(command);
    context.after(() => shell.dispose());
    const result = await shell.exec(`set -- drop $'\\377' '' $'\\376'; shift; for x${list}; do set -- replacement; printf '<%s>' "$x"; done`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdoutBytes, Uint8Array.of(60, 255, 62, 60, 62, 60, 254, 62));
  });
}

for (const [limits, source, limit] of [
  [{ maxExpansionBytes: 10 }, `set -- '' 漢漢 漢漢; for x in "$@"; do effect; break; done`, "maxExpansionBytes"],
  [{ maxExpansionFields: 127 }, `for x in "$@"; do effect; break; done`, "maxExpansionFields"],
] as const) {
  test(`quoted positional for enforces ${limit} before its first iteration`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    let effects = 0;
    shell.register({ name: "effect", execute() { effects++; return { exitCode: 0 }; } });
    const initial = await shell.exec("set -- {1..128}", { onState() {} });
    await assert.rejects(shell.exec(source, { ...(limit === "maxExpansionFields" ? { state: initial.state } : {}), limits }), error => error instanceof ShellLimitError && error.limit === limit);
    assert.equal(effects, 0);
  });
}

test("quoted positional for accepts the exact byte limit", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  let effects = 0;
  shell.register({ name: "effect", execute() { effects++; return { exitCode: 0 }; } });
  const result = await shell.exec('set -- "" 漢漢 漢漢; for x in "$@"; do effect; break; done', {
    limits: { maxExpansionBytes: 12 },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(effects, 1);
});
