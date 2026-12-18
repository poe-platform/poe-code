import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run } from "./test-helpers.js";

// jq 1.7.1 defines $ARGS for the invocation, including loaded modules.
const source = 'include "m"; f';
for (const { name, args, named, positional } of [
  { name: "include", args: [source], named: {}, positional: [] },
  { name: "import", args: ['import "m" as m; m::f'], named: {}, positional: [] },
  { name: "comment", args: [source + " # ARGS"], named: {}, positional: [] },
  { name: "file", args: ["-f", "/main.jq"], named: {}, positional: [] },
  { name: "named and positional", args: ["--arg", "x", "first", "--arg", "x", "second", "--args", source, "value"], named: { x: "first" }, positional: ["value"] },
  { name: "JSON arguments", args: ["--argjson", "x", '{"ok":true}', "--jsonargs", source, "[1,null]"], named: { x: { ok: true } }, positional: [[1, null]] },
  { name: "rawfile", args: ["--rawfile", "x", "/value", source], named: { x: "42\n" }, positional: [] },
  { name: "slurpfile", args: ["--slurpfile", "x", "/value", source], named: { x: [42] }, positional: [] },
  { name: "first binding before rawfile", args: ["--arg", "x", "first", "--rawfile", "x", "/missing", source], named: { x: "first" }, positional: [] },
]) {
  test(`loaded modules receive invocation $ARGS through ${name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/m.jq", new TextEncoder().encode("def f: $ARGS;"));
    await writeFuseFile(fs, "/main.jq", new TextEncoder().encode(source));
    await writeFuseFile(fs, "/value", new TextEncoder().encode("42\n"));
    const result = await run(["-nc", "-L", "/", ...args], "", {}, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, JSON.stringify({ positional, named }) + "\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/m.jq")), "def f: $ARGS;");

    // A later invocation must not inherit any of the previous argument bindings.
    const next = await run(["-nc", "-L", "/", source], "", {}, { fs });
    assert.equal(next.exitCode, 0, next.stderr);
    assert.equal(next.stderr, "");
    assert.equal(next.stdout, '{"positional":[],"named":{}}\n');
  });
}

for (const [limit, value] of [["maxInputBytes", 20], ["maxCollectionSize", 5], ["maxValueBytes", 8]] as const) {
  test(`module arguments still enforce ${limit}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/m.jq", new TextEncoder().encode("def f: $ARGS;"));
    const result = await run(["-nc", "-L", "/", "--arg", "x", "0123456789", source], "", { limits: { [limit]: value } }, { fs });
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(`${limit} limit exceeded`), result.stderr);
  });
}
