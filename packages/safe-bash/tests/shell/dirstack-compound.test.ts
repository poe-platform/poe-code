import assert from "node:assert/strict";
import { test } from "node:test";
import cases from "./dirstack-compound.json" with { type: "json" };
import type { ShellSessionState } from "../../src/shell/index.js";
import { setup } from "./helpers.js";

// Recorded Bash outputs; native Bash is not invoked by the tests.
for (const middleware of [false, true]) {
  for (const { source, stdout } of cases) {
    test(`compound DIRSTACK assignment (middleware: ${middleware}): ${source}`, async context => {
      const { shell } = setup({ cwd: "/", env: { LC_ALL: "C", HOME: "/home/test" } });
      context.after(() => shell.dispose());
      if (middleware) shell.use((_context, next) => next());
      const result = await shell.exec(source);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, stdout);
    });
  }
}

for (const [limits, diagnostic] of [
  [{ maxDirectoryStackBytes: 3 }, "directory stack byte limit exceeded"],
  [{ maxCdPathBytes: 3 }, "path byte limit exceeded"],
  [{ maxCdWork: 6 }, "helper work limit exceeded"],
] as const) {
  test(`compound DIRSTACK rejection preserves saved paths: ${diagnostic}`, async context => {
    const { shell } = setup({ cwd: "/" });
    context.after(() => shell.dispose());
    let snapshot: ShellSessionState | undefined;
    const result = await shell.exec('DIRSTACK=([1]=/é); DIRSTACK=([1]=/😀)', {
      state: { cwd: "/", directoryStack: ["/a"] }, limits,
      onState(value) { snapshot = value; },
    });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
    assert.deepEqual(snapshot?.directoryStack, ["/é"]);
    assert.equal(snapshot?.cwd, "/");
  });
}

test("sparse compound DIRSTACK work only scans replaced paths", async context => {
  const { shell } = setup({ cwd: "/" });
  context.after(() => shell.dispose());
  const result = await shell.exec('for i in {1..8}; do DIRSTACK=([1]=/p$i); done; dirs +1', {
    state: { cwd: "/", directoryStack: Array<string>(256).fill("/saved") },
    limits: { maxCdWork: 32 },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "/p8\n");
});

test("compound DIRSTACK writes preserve caller state, subshells and snapshots", async context => {
  const { shell } = setup({ cwd: "/" });
  context.after(() => shell.dispose());
  const state = { cwd: "/", directoryStack: Object.freeze(["/saved", "/other"]) };
  let snapshot: ShellSessionState | undefined;
  const result = await shell.exec(`
    : "\${DIRSTACK[*]}"
    DIRSTACK=([1]=/parent)
    (DIRSTACK=([1]=/child); dirs +1)
    DIRSTACK=([1]=/pipeline) | pass
    say "$PWD:\${DIRSTACK[*]}"
  `, { state, onState(value) { snapshot = value; } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "/child\n/:/ /parent /other\n");
  assert.deepEqual(state.directoryStack, ["/saved", "/other"]);
  assert.deepEqual(snapshot?.directoryStack, ["/parent", "/other"]);
  const restored = await shell.exec('DIRSTACK=([2]=/restored); dirs -l -p', { state: snapshot });
  assert.equal(restored.exitCode, 0, restored.stderr);
  assert.equal(restored.stdout, "/\n/parent\n/restored\n");
  assert.deepEqual(snapshot?.directoryStack, ["/parent", "/other"]);
});
