import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Budget } from "safe-bash-query-engine/limits";
import { run } from "./test-helpers.js";

for (const diamond of [false, true]) {
  test(`${diamond ? "shared" : "chain"} modules load and compile in proportion to unique files`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, "/lib");
    for (let level = 0; level <= 11; level++) {
      const imports = level ? `include "a${level - 1}"; ${diamond ? `include "b${level - 1}";` : ""}` : "";
      for (const name of ["a", "b"]) {
        await writeFuseFile(fs, `/lib/${name}${level}.jq`, new TextEncoder().encode(`${imports} def value: ${level};`));
      }
    }
    let steps = 0, reads = 0;
    const step = Budget.prototype.step;
    t.mock.method(Budget.prototype, "step", function (this: Budget, count = 1) { steps += count; step.call(this, count); });
    const counted = {
      ...fs,
      async open(...args: Parameters<typeof fs.open>) { reads++; return fs.open(...args); },
      async openSnapshot(...args: Parameters<NonNullable<typeof fs.openSnapshot>>) { reads++; return fs.openSnapshot!(...args); },
    };
    let previousSteps = 0;
    for (const depth of [4, 8, 11]) {
      reads = steps = 0;
      const result = await run(["-nc", "-L", "/lib", `import "a${depth}" as top; top::value`], "", {}, { fs: counted });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, `${depth}\n`);
      assert.equal(result.stderr, "");
      assert.equal(reads, diamond ? 2 * depth + 1 : depth + 1);
      // Parsing and dependency traversal must also stay linear if reads are cached.
      if (previousSteps) assert.ok(steps < previousSteps * 2, `${previousSteps} -> ${steps} steps`);
      previousSteps = steps;
    }
  });
}

test("shared modules preserve aliases, ordered shadowing and lexical data/search paths", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const files = {
    "/left/lib/value.jq": 'import "data" as $d {search:"data"}; def value: $d[0]; def captured: value;',
    "/left/lib/data/data.json": "1",
    "/right/lib/value.jq": 'import "data" as $d {search:"data"}; def value: $d[0];',
    "/right/lib/data/data.json": "2",
    "/left/main.jq": 'include "value" {search:"lib"}; def left: captured;',
    "/right/main.jq": 'include "value" {search:"lib"}; def right: value;',
  };
  for (const [path, contents] of Object.entries(files)) {
    await mkdirFusePath(fs, path.slice(0, path.lastIndexOf("/")), { recursive: true });
    await writeFuseFile(fs, path, new TextEncoder().encode(contents));
  }
  const source = 'import "left/main" as a; import "left/main" as b; include "left/main"; include "right/main"; include "left/main"; [a::left,b::left,left,right,value,captured]';
  const result = await run(["-nc", source], "", {}, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "[1,1,1,2,1,1]\n");
  assert.equal(result.stderr, "");
});

test("module and data edits and repaired errors are visible on subsequent invocations", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const args = ["-nc", 'import "m" as a; import "m" as b; [a::value,b::value]'];
  for (const [module, data, expected] of [
    [undefined, "1", "module not found"],
    ["def value: ;", "1", "compile"],
    ['import "data" as $d; def value: $d[0];', "1", "[1,1]\n"],
    ['import "data" as $d; def value: $d[0];', "2", "[2,2]\n"],
    ['import "data" as $d; def value: $d[0] + 1;', "2", "[3,3]\n"],
    ['import "data" as $d; def value: $d[0];', "{bad", "error loading data file"],
    ['import "data" as $d; def value: $d[0];', "4", "[4,4]\n"],
  ] as const) {
    if (module !== undefined) await writeFuseFile(fs, "/m.jq", new TextEncoder().encode(module));
    await writeFuseFile(fs, "/data.json", new TextEncoder().encode(data));
    const result = await run(args, "", {}, { fs });
    if (expected.endsWith("\n")) {
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected);
      assert.equal(result.stderr, "");
    } else {
      assert.equal(result.exitCode, 3, result.stderr);
      assert.equal(result.stdout, "");
      if (expected !== "compile") assert.ok(result.stderr.includes(expected), result.stderr);
    }
  }
});

test("cached dependency subtrees still count toward the longest module depth", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  for (const [path, contents] of Object.entries({
    "/leaf.jq": "def value: 1;",
    "/shared.jq": 'include "leaf";',
    "/parent.jq": 'include "shared";',
  })) await writeFuseFile(fs, path, new TextEncoder().encode(contents));
  for (const maxAstDepth of [3, 4]) {
    const result = await run(["-nc", 'include "shared"; include "parent"; value'], "", { limits: { maxAstDepth } }, { fs });
    assert.equal(result.exitCode, maxAstDepth === 3 ? 5 : 0, result.stderr);
    assert.equal(result.stdout, maxAstDepth === 3 ? "" : "1\n");
    assert.equal(result.stderr.includes("maxAstDepth"), maxAstDepth === 3);
  }
});

test("shared source bytes are charged once while distinct files remain bounded", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const module = "def value: 1; #" + "x".repeat(100);
  for (const name of ["a", "b"]) await writeFuseFile(fs, `/${name}.jq`, new TextEncoder().encode(module));
  for (const name of ["a", "b"]) {
    const source = `include "a"; include "${name}"; value`;
    const result = await run(["-nc", source], "", { limits: { maxSourceBytes: Buffer.byteLength(source + module) } }, { fs });
    assert.equal(result.exitCode, name === "a" ? 0 : 5, result.stderr);
    assert.equal(result.stdout, name === "a" ? "1\n" : "");
    assert.equal(result.stderr.includes("maxSourceBytes"), name === "b");
  }
});
