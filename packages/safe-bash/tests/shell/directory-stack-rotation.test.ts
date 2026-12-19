import assert from "node:assert/strict";
import { test } from "node:test";
import type { ShellSessionState } from "../../src/shell/index.js";
import { setup } from "./helpers.js";

for (const length of [32, 256]) {
  test(`silent rotations have bounded work with ${length} saved paths`, async context => {
    const { shell } = setup({ cwd: "/" });
    context.after(() => shell.dispose());
    const result = await shell.exec("for i in {1..8}; do pushd -n +1 || exit 1; done; dirs +1", {
      state: { cwd: "/", directoryStack: Array.from({ length }, (_, index) => `/dir${index}`) },
      limits: { maxCdWork: 32 },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "/dir8\n");
  });
}

test("rotations preserve logical order, caller state and isolated shell state", async context => {
  const { shell } = setup({ cwd: "/" });
  context.after(() => shell.dispose());
  const state = { cwd: "/", directoryStack: Object.freeze(["/a", "/b", "/c"]) };
  let snapshot: ShellSessionState | undefined;
  const result = await shell.exec(`
    pushd -n +2
    dirs -l
    (pushd -n -0; dirs -l)
    child=$(pushd -n +1; dirs -l)
    say "$child"
    pushd -n +1 | pass
    say ~1 ~-0 "\${DIRSTACK[1]}"
    DIRSTACK[2]=/é
    pushd -n -1
    dirs -v
  `, { state, onState(value) { snapshot = value; } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "/ /c / /a\n/ / /c /\n/ / /a /\n/c /a /c\n 0  /\n 1  /a\n 2  /\n 3  /c\n");
  assert.deepEqual(state.directoryStack, ["/a", "/b", "/c"]);
  assert.deepEqual(snapshot?.directoryStack, ["/a", "/", "/c"]);
  assert.equal(snapshot?.cwd, "/");
  const restored = await shell.exec("pushd -n -0; dirs -l", { state: snapshot });
  assert.equal(restored.exitCode, 0, restored.stderr);
  assert.equal(restored.stdout, "/ / /a /\n");
  assert.deepEqual(snapshot?.directoryStack, ["/a", "/", "/c"]);
});

test("rotation byte accounting rejects growth before changing the stack", async context => {
  const { shell } = setup({ cwd: "/" });
  context.after(() => shell.dispose());
  let snapshot: ShellSessionState | undefined;
  const result = await shell.exec("pushd -n +1; pushd -n +1", {
    state: { cwd: "/é", directoryStack: ["/😀", "/a"] },
    limits: { maxDirectoryStackBytes: 5 },
    onState(value) { snapshot = value; },
  });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /directory stack byte limit exceeded/);
  assert.equal(snapshot?.cwd, "/é");
  assert.deepEqual(snapshot?.directoryStack, ["/a", "/é"]);
});

for (const [directoryStack, source, expected] of [
  [[], "pushd -n +0; pushd -n -0", "/\n"],
  [["/a"], "pushd -n +1; pushd -n -0; pushd -n +1", "/ /\n"],
  [["/a", "/b", "/c"], "pushd -n +1; pushd -n +1; pushd -n +1; pushd -n +1", "/ / / /\n"],
  [["/a", "/b", "/c"], "pushd -n +2; pushd -n /new >/dev/null; popd -n +2 >/dev/null", "/ /new / /a\n"],
  [["/a", "/b", "/c"], "pushd -n -0; dirs -c; pushd -n /new >/dev/null", "/ /new\n"],
] as const) {
  test(`rotation boundaries and subsequent insertions/removals: ${source}`, async context => {
    const { shell } = setup({ cwd: "/" });
    context.after(() => shell.dispose());
    const result = await shell.exec(`${source}; dirs -l`, { state: { cwd: "/", directoryStack } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  });
}
