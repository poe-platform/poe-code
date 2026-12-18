import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run } from "./test-helpers.js";

// jq 1.7.1 documented module contract and compact recorded output.
for (const { name, files, args, output, env = {} } of [
  { name: "metadata without -L", files: { "/lib/a.jq": "def value: 42;" }, args: ['include "a" {search:"/lib"}; value'], output: "42" },
  { name: "default home directory", files: { "/home/user/.jq/a.jq": "def value: 42;" }, args: ['include "a"; value'], env: { HOME: "/home/user" }, output: "42" },
  { name: "home startup file", files: { "/home/user/.jq": "def value: 42;" }, args: ["value"], env: { HOME: "/home/user" }, output: "42" },
  { name: "default system directory", files: { "/usr/lib/jq/a.jq": "def value: 42;" }, args: ['include "a"; value'], output: "42" },
  { name: "home search substitution", files: { "/home/user/lib/a.jq": "def value: 42;" }, args: ['include "a" {search:"~/lib"}; value'], env: { HOME: "/home/user" }, output: "42" },
  { name: "origin search substitution", files: { "/usr/share/jq/a.jq": "def value: 42;" }, args: ['include "a" {search:"$ORIGIN/../share/jq"}; value'], output: "42" },
  { name: "directory fallback", files: { "/lib/foo/bar/bar.jq": "def value: 42;" }, args: ["-L", "/lib", 'import "foo/bar" as a; a::value'], output: "42" },
  { name: "nested relative imports", files: { "/lib/a.jq": 'include "b"; def value: answer;', "/lib/b.jq": "def answer: 42;" }, args: ['include "a" {search:"/lib"}; value'], output: "42" },
  { name: "JSON namespace and shorthand", files: { "/lib/data.json": '{"a":1}\n2\n' }, args: ["-L", "/lib", 'import "data" as $d; [$d,$d::d]'], output: '[[{"a":1},2],[{"a":1},2]]' },
  { name: "module JSON scope", files: { "/lib/a.jq": 'module {description:"demo"}; import "data" as $d; def value: $d;', "/lib/data.json": "42" }, args: ["-L", "/lib", 'import "a" as a; a::value'], output: "[42]" },
  { name: "modulemeta", files: { "/lib/a.jq": 'module {description:"demo"}; import "missing" as m; def value: m::f;' }, args: ["-L", "/lib", '"a" | modulemeta'], output: '{"description":"demo","deps":[{"as":"m","is_data":false,"relpath":"missing"}],"defs":["value/0"]}' },
  { name: "neighboring include", files: { "/lib/a.jq": "def value: 42;" }, args: ["-L", "/lib", 'include "a"; value'], output: "42" },
]) {
  test(`virtual modules: ${name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const [path, contents] of Object.entries(files)) {
      await mkdirFusePath(fs, path.slice(0, path.lastIndexOf("/")), { recursive: true });
      await writeFuseFile(fs, path, new TextEncoder().encode(contents));
    }
    const result = await run(["-nc", ...args], "", {}, { fs, env });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, output + "\n");
    for (const [path, contents] of Object.entries(files)) {
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), contents);
    }
  });
}

test("-L replaces the default home module search", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/home/user/.jq", { recursive: true });
  await writeFuseFile(fs, "/home/user/.jq/a.jq", new TextEncoder().encode("def value: 42;"));
  const result = await run(["-nc", "-L", "/missing", 'include "a"; value'], "", {}, { fs, env: { HOME: "/home/user" } });
  assert.equal(result.exitCode, 3);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("module not found"), result.stderr);
});

for (const source of ['include "a" {search:"/"}; value', '"a" | modulemeta', 'import "data" as $d {search:"/"}; $d']) {
  test(`loaded module bytes are bounded: ${source}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/a.jq", new TextEncoder().encode("def value: 42; #" + "x".repeat(100)));
    await writeFuseFile(fs, "/data.json", new TextEncoder().encode(JSON.stringify("x".repeat(100))));
    const result = await run(["-nc", "-L", "/", source], "", { limits: { maxSourceBytes: 80 } }, { fs });
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("maxSourceBytes"), result.stderr);
  });
}


test("invalid JSON imports fail compilation without output", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/data.json", new TextEncoder().encode("{bad"));
  const result = await run(["-nc", 'import "data" as $d; $d'], "", {}, { fs });
  assert.equal(result.exitCode, 3);
  assert.equal(result.stdout, "");
  assert.notEqual(result.stderr, "");
});

for (const limit of ["maxValueBytes", "maxCollectionSize"] as const) {
  test(`JSON imports retain ${limit}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/data.json", new TextEncoder().encode(JSON.stringify(Array(40).fill("xxxxxxxx"))));
    const result = await run(["-nc", 'import "data" as $d; $d'], "", { limits: { [limit]: 32 } }, { fs });
    assert.equal(result.exitCode, 5);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(limit), result.stderr);
  });
}
