import assert from "node:assert/strict";
import { test } from "node:test";
import type { ShellSessionState } from "../../src/shell/index.js";
import { setup } from "./helpers.js";

for (const length of [32, 256]) {
  test(`idle pipelines do not copy ${length} saved directory entries`, async context => {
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
      for i in {1..8}; do : | :; done
      measure stop
      say "$i"
    `, { state: { cwd: "/", directoryStack: Array.from({ length }, (_, index) => `/saved-${index}`) } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "8\n");
    assert.equal(traversed, 0);
  });
}

for (const [mutation, expected] of [
  ["pushd -n /child", "/ /child /a /b"],
  ["popd -n", "/ /b"],
  ["dirs -c", "/"],
  ["DIRSTACK[1]=/child", "/ /child /b"],
  ["pushd -n +1", "/ /b /"],
] as const) {
  test(`pipeline stack mutation stays isolated: ${mutation}`, async context => {
    const { shell } = setup({ cwd: "/" });
    context.after(() => shell.dispose());
    const state = { cwd: "/", directoryStack: Object.freeze(["/a", "/b"]) };
    let snapshot: ShellSessionState | undefined;
    const result = await shell.exec(`
      { ${mutation} >/dev/null; dirs -l; } | { read item; say "$item"; dirs -l; }
      dirs -l
    `, { state, onState(value) { snapshot = value; } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${expected}\n/ /a /b\n/ /a /b\n`);
    assert.deepEqual(state.directoryStack, ["/a", "/b"]);
    assert.deepEqual(snapshot?.directoryStack, ["/a", "/b"]);
  });
}

for (const [mutation, expected] of [
  ["DIRSTACK[1]=/parent", "/ /parent /b"],
  ["pushd -n +1", "/ /b /"],
] as const) {
  test(`parent stack mutation preserves a live child: ${mutation}`, async context => {
    const { shell, commands } = setup({ cwd: "/", backgroundJobs: true });
    let release!: () => void;
    const released = new Promise<void>(resolve => { release = resolve; });
    context.after(async () => { release(); await shell.dispose(); });
    commands.register({ name: "hold", async execute() { await released; return { exitCode: 0 }; } });
    commands.register({ name: "release", execute() { release(); return { exitCode: 0 }; } });
    const result = await shell.exec(`
      { hold; dirs -l; } &
      ${mutation}
      release
      wait
      dirs -l
    `, { state: { cwd: "/", directoryStack: ["/a", "/b"] } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `/ /a /b\n${expected}\n`);
  });
}

test("shared stack mutations retain independent byte limits", async context => {
  const { shell } = setup({ cwd: "/" });
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    { DIRSTACK[1]=/é; dirs -l; } | { read item; say "$item"; pushd -n x; dirs -l; }
    pushd -n x
    dirs -l
  `, { state: { cwd: "/", directoryStack: ["/a"] }, limits: { maxDirectoryStackBytes: 3 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "/ /é\n/ x /a\n/ x /a\n/ x /a\n/ x /a\n");
});
