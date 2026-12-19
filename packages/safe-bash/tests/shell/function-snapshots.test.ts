import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

test("unchanged function definitions are not traversed for each background job", async context => {
  const { shell } = setup({ backgroundJobs: true });
  context.after(() => shell.dispose());
  const iterate = Map.prototype[Symbol.iterator];
  let entries = 0;
  Map.prototype[Symbol.iterator] = function (this: Map<string, unknown>) {
    if (this.has("snapshot_function_0")) entries += this.size;
    return iterate.call(this);
  };
  try {
    const definitions = Array.from({ length: 128 }, (_, i) => `snapshot_function_${i}() { :; }`).join("\n");
    for (const jobs of [1, 12]) {
      entries = 0;
      const result = await shell.exec(`${definitions}\nfor i in {1..${jobs}}; do : & done; wait`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      assert.equal(entries, 0, "unchanged function tables must not be copied at launch");
    }
  } finally {
    Map.prototype[Symbol.iterator] = iterate;
  }
});

for (const [mutation, parent] of [
  ["f() { say parent; }", "parent\n"],
  ["unset -f f", ""],
  ["unset f", ""],
] as const) {
  test(`pending background jobs retain launch-time functions after ${mutation}`, async context => {
    const { shell, commands } = setup({ backgroundJobs: true });
    let release!: () => void;
    const changed = new Promise<void>(resolve => { release = resolve; });
    commands.register({ name: "hold", async execute() { await changed; return { exitCode: 0 }; } });
    commands.register({ name: "changed", execute() { release(); return { exitCode: 0 }; } });
    context.after(async () => { release(); await shell.dispose(); });
    const result = await shell.exec(`
      f() { say original; }
      { hold; f; } &
      ${mutation}
      changed
      wait
      if declare -F f >/dev/null; then f; fi
    `);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, `original\n${parent}`);
    assert.equal(result.stderr, "");
  });
}

for (const [mutation, child] of [
  ["f() { say child; }; f", "child\n"],
  ["unset -f f; declare -F f || say absent", "absent\n"],
  ["g() { say added; }; g", "added\n"],
] as const) {
  test(`background function changes preserve parent and sibling definitions: ${mutation}`, async context => {
    const { shell, commands } = setup({ backgroundJobs: true });
    let release!: () => void;
    const changed = new Promise<void>(resolve => { release = resolve; });
    commands.register({ name: "hold", async execute() { await changed; return { exitCode: 0 }; } });
    commands.register({ name: "changed", execute() { release(); return { exitCode: 0 }; } });
    context.after(async () => { release(); await shell.dispose(); });
    const result = await shell.exec(`
      f() { say original; }
      { hold; f; declare -F g && say leaked; :; } &
      { ${mutation}; changed; } &
      wait
      f
      declare -F g && say leaked
      :
    `);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, `${child}original\noriginal\n`);
    assert.equal(result.stderr, "");
  });
}

test("nested function snapshots preserve definitions in every scope", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    f() { say parent; }
    (f() { say child; }; (unset -f f; f() { say grandchild; }; f); f)
    f
  `);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "grandchild\nchild\nparent\n");
  assert.equal(result.stderr, "");
});

test("tracked function maps detach without retaining stale mutation proxies", async context => {
  const { shell } = setup({ limits: { maxExpansionBytes: 100000, maxExpansionFields: 10000 } });
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    values=(tracked)
    f() { say original; }
    (f() { say child; }; unset -f f; f() { say replaced; }; f)
    f
    f() { say parent; }
    (f)
    unset -f f
    f() { say restored; }
    f
  `);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "replaced\noriginal\nparent\nrestored\n");
  assert.equal(result.stderr, "");
});
