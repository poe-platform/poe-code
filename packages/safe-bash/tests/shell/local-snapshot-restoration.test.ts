import assert from "node:assert/strict";
import test from "node:test";
import { LocalVariables } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

test("unused local restoration records are not walked for each pipeline stage", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const iterate = LocalVariables.prototype[Symbol.iterator];
  const entries = Map.prototype.entries;
  let visited = 0;
  LocalVariables.prototype[Symbol.iterator] = function* (this: LocalVariables): ReturnType<typeof iterate> {
    for (const entry of iterate.call(this)) {
      if (entry[0].startsWith("probe")) visited++;
      yield entry;
    }
  };
  Map.prototype.entries = function* (): ReturnType<typeof entries> {
    for (const entry of entries.call(this)) {
      if (typeof entry[0] === "string" && entry[0].startsWith("probe") && typeof entry[1] === "object") visited++;
      yield entry;
    }
  };
  const counts: number[] = [];
  try {
    for (const command of [":", ": | :"]) {
      visited = 0;
      const result = await shell.exec(`f() { local probe{1..64}; for i in {1..8}; do ${command}; done; say "$i"; }; f`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "8\n");
      counts.push(visited);
    }
  } finally {
    LocalVariables.prototype[Symbol.iterator] = iterate;
    Map.prototype.entries = entries;
  }
  assert.equal(counts[1], counts[0], `saved local visits without/with pipelines: ${counts}`);
});

for (const typed of [false, true]) {
  test(`pipeline mutations preserve nested locals and outer restoration (typed=${typed})`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`
      ${typed ? "array=(outer);" : ""}
      value=outer
      leaf() { local value=leaf; local probe=new; say "$value:$probe"; }
      mutate() {
        value=child
        probe=child
        leaf
        unset probe
        local probe=again
        ${typed ? "array[0]=child;" : ""}
        say "$value:$probe"
      }
      outer() {
        local value=local probe
        ${typed ? "local -a array=(local);" : ""}
        mutate | pass
        : | { local probe=right; value=right; say "$value:$probe"; }
        say "$value:\${probe-unset}"
        ${typed ? 'say "${array[0]}";' : ""}
      }
      outer
      say "$value:\${probe-unset}"
      ${typed ? 'say "${array[0]}";' : ""}
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `leaf:new\nchild:again\nright:right\nlocal:unset\n${typed ? "local\n" : ""}outer:unset\n${typed ? "outer\n" : ""}`);
  });
}

test("pipeline getopts changes preserve the caller and outer cursor", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    getopts abc option -abc
    outer() {
      local OPTIND=1 option
      getopts xyz option -xyz
      : | { getopts xyz option -xyz; say "$option:$OPTIND"; }
      getopts xyz option -xyz
      say "$option:$OPTIND"
    }
    outer
    getopts abc option -abc
    say "$option:$OPTIND"
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "y:1\ny:1\nb:1\n");
});

test("local snapshots retain insertion order and isolate later edits in either frame", () => {
  const parent = new LocalVariables([["value", { value: "outer", exported: true }]]);
  parent.setUnset("first");
  parent.setUnset("second");
  const child = parent.clone();
  parent.get("first")!.value = "parent";
  parent.setUnset("third");
  parent.delete("second");
  child.get("second")!.value = "child";
  child.delete("value");
  child.set("fourth", { value: "fourth", exported: false });
  assert.deepEqual([...parent.keys()], ["value", "first", "third"]);
  assert.deepEqual([...child.keys()], ["first", "second", "fourth"]);
  assert.equal(parent.size, 3);
  assert.equal(child.size, 3);
  assert.equal(child.get("first")!.value, undefined);
  assert.equal(child.get("second")!.value, "child");
  assert.equal(parent.get("first")!.value, "parent");
  assert.equal(parent.has("second"), false);
  assert.equal(parent.has("fourth"), false);
  const grandchild = child.clone();
  child.clear();
  assert.equal(child.size, 0);
  assert.deepEqual([...grandchild.values()].map(saved => saved.value), [undefined, "child", "fourth"]);
});
