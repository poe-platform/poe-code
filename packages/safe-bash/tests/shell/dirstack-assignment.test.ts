import assert from "node:assert/strict";
import { test } from "node:test";
import type { ShellSessionState } from "../../src/shell/index.js";
import { setup } from "./helpers.js";

for (const length of [32, 256]) {
  test(`DIRSTACK slot writes do not traverse ${length} saved paths`, async context => {
    const { shell, commands } = setup({ cwd: "/" });
    context.after(() => shell.dispose());
    let measuring = false;
    let traversed = 0;
    commands.register({ name: "measure", execute({ args }) {
      measuring = args[0] === "start";
      return { exitCode: 0 };
    } });
    const iterate = Array.prototype[Symbol.iterator];
    context.after(() => { Array.prototype[Symbol.iterator] = iterate; });
    Array.prototype[Symbol.iterator] = function* (this: unknown[]) {
      const stack = (this.length === length || this.length === length + 1) && this[1] === "/saved-1";
      for (const entry of iterate.call(this)) {
        if (measuring && stack) traversed++;
        yield entry;
      }
      return undefined;
    };
    const result = await shell.exec(`
      measure start
      for i in {1..8}; do DIRSTACK[1]=/p$i; done
      measure stop
      dirs +1
    `, { state: { cwd: "/", directoryStack: Array.from({ length }, (_, index) => `/saved-${index}`) } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "/p8\n");
    assert.equal(traversed, 0);
  });
}

test("DIRSTACK slot work depends only on the replaced paths", async context => {
  const { shell } = setup({ cwd: "/" });
  context.after(() => shell.dispose());
  const result = await shell.exec('for i in {1..8}; do DIRSTACK[1]=/p$i; done; dirs +1', {
    state: { cwd: "/", directoryStack: Array<string>(256).fill("/saved") },
    limits: { maxCdWork: 32 },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "/p8\n");
});

test("DIRSTACK slot writes preserve caller state, subshells, snapshots and cwd", async context => {
  const { shell } = setup({ cwd: "/" });
  context.after(() => shell.dispose());
  const state = { cwd: "/", directoryStack: Object.freeze(["/saved", "/other"]) };
  let snapshot: ShellSessionState | undefined;
  const result = await shell.exec(`
    : "\${DIRSTACK[1]}"
    DIRSTACK[1]=/parent
    (DIRSTACK[1]=/child; dirs +1)
    child=$(DIRSTACK[1]=/substitution; dirs +1)
    say "$child"
    DIRSTACK[1]=/pipeline | pass
    DIRSTACK[0]=/ignored
    say "$PWD:\${DIRSTACK[0]}:\${DIRSTACK[1]}:\${DIRSTACK[2]}"
  `, { state, onState(value) { snapshot = value; } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "/child\n/substitution\n/:/:/parent:/other\n");
  assert.deepEqual(state.directoryStack, ["/saved", "/other"]);
  assert.deepEqual(snapshot?.directoryStack, ["/parent", "/other"]);
  const restored = await shell.exec('DIRSTACK[1]+=/next; dirs +1', { state: snapshot });
  assert.equal(restored.exitCode, 0, restored.stderr);
  assert.equal(restored.stdout, "/parent/next\n");
  assert.deepEqual(snapshot?.directoryStack, ["/parent", "/other"]);
});

for (const [source, limits, diagnostic] of [
  ["DIRSTACK[1]=/é; DIRSTACK[1]=/😀", { maxDirectoryStackBytes: 3 }, "directory stack byte limit exceeded"],
  ["DIRSTACK[1]=/é; DIRSTACK[1]=/😀", { maxCdPathBytes: 3 }, "path byte limit exceeded"],
  ["DIRSTACK[1]=/é; DIRSTACK[1]=/😀", { maxCdWork: 6 }, "helper work limit exceeded"],
  ["DIRSTACK[1]=/é; readonly DIRSTACK; DIRSTACK[1]=/bad", {}, "readonly"],
] as const) {
  test(`rejected DIRSTACK slot write preserves its previous value: ${diagnostic}`, async context => {
    const { shell } = setup({ cwd: "/" });
    context.after(() => shell.dispose());
    let snapshot: ShellSessionState | undefined;
    const result = await shell.exec(source, {
      state: { cwd: "/", directoryStack: ["/a"] }, limits,
      onState(value) { snapshot = value; },
    });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
    assert.deepEqual(snapshot?.directoryStack, ["/é"]);
    assert.equal(snapshot?.cwd, "/");
  });
}
