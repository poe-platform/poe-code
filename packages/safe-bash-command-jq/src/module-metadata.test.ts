import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run } from "./test-helpers.js";

// Recorded jq module lookup behavior: metadata search precedes -L and is relative
// to the importing file (or the invocation directory for inline filters).
for (const directive of ['import "a" as a', 'include "a"']) {
  test(`${directive} searches metadata directories before -L`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, "/work/lib", { recursive: true });
    await mkdirFusePath(fs, "/fallback");
    await writeFuseFile(fs, "/work/lib/a.jq", new TextEncoder().encode("def value: 42;"));
    await writeFuseFile(fs, "/fallback/a.jq", new TextEncoder().encode("def value: 99;"));
    const result = await run(["-nc", "-L", "/fallback", `${directive} {search:["missing","lib"], note:{ok:true}}; ${directive.startsWith("import") ? "a::" : ""}value`], "", {}, { fs, cwd: "/work" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "42\n");
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/lib/a.jq")), "def value: 42;");
  });
}

test("nested module searches are relative to the importing module", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/program/lib/nested", { recursive: true });
  await writeFuseFile(fs, "/program/main.jq", new TextEncoder().encode('import "a" as a {search:"lib"}; a::value'));
  await writeFuseFile(fs, "/program/lib/a.jq", new TextEncoder().encode('include "b" {search:"nested"}; def value: answer;'));
  await writeFuseFile(fs, "/program/lib/nested/b.jq", new TextEncoder().encode('def answer: 42;'));
  const result = await run(["-nc", "-L", "/fallback", "-f", "/program/main.jq"], "", {}, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "42\n");
  assert.equal(result.stderr, "");
});

test("metadata search falls back to -L and metadata-free modules still load", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/lib");
  await writeFuseFile(fs, "/lib/a.jq", new TextEncoder().encode("def value: 42;"));
  for (const metadata of ["", '{search:"missing"}', '{description:"uninterpreted"}']) {
    const result = await run(["-nc", "-L", "/lib", `include "a" ${metadata}; value`], "", {}, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "42\n");
    assert.equal(result.stderr, "");
  }
});

for (const [source, diagnostic] of [
  ['include "a" {search:"missing"}; .', "module not found"],
  ['include "../a" {search:"."}; .', "invalid module path"],
  ['include "a" {search:env}; .', "metadata must be constant"],
] as const) {
  test(`module errors produce no stdout: ${source}`, async () => {
    const result = await run(["-nc", "-L", "/lib", source]);
    assert.equal(result.exitCode, 3);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
  });
}

test("metadata does not enable modules without -L", async () => {
  const result = await run(["-nc", 'include "a" {search:"."}; .']);
  assert.equal(result.exitCode, 3);
  assert.equal(result.stdout, "");
});

test("metadata module cycles remain bounded", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/a.jq", new TextEncoder().encode('include "a" {search:"."}; def value: 42;'));
  const result = await run(["-nc", "-L", "/", 'include "a" {search:"."}; value'], "", {}, { fs });
  assert.equal(result.exitCode, 3);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("module dependency cycle"), result.stderr);
});

test("metadata-loaded module bytes count toward the source budget", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/a.jq", new TextEncoder().encode("def value: 42; #" + "x".repeat(100)));
  const result = await run(["-nc", "-L", "/", 'include "a" {search:"."}; value'], "", { limits: { maxSourceBytes: 80 } }, { fs });
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("maxSourceBytes limit exceeded"), result.stderr);
});
