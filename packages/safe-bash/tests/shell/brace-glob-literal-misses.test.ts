import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

for (const count of [1, 10, 50]) test(`cached brace listings reject absent literal siblings across ${count} alternatives`, async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  for (let index = 0; index < 100; index++) await mkdirFusePath(fs, `/d${index}`);
  await writeFuseFile(fs, "/d7/note.json", new Uint8Array());
  await writeFuseFile(fs, "/d9/manifest3", new Uint8Array());
  const lookup = context.mock.method(fs, "lookup");
  const opens = context.mock.method(fs, "opendir");
  const closes = context.mock.method(fs, "releasedir");
  const names = Array.from({ length: count }, (_, index) => `manifest${index}`);
  const result = await shell.exec(`shopt -s nullglob; args d[0-9]*/{*.json,${names.join(",")}}`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), ["d7/note.json", ...(count > 3 ? ["d9/manifest3"] : [])]);
  context.diagnostic(`${lookup.mock.callCount()} lookups, ${opens.mock.callCount()} directory opens`);
  assert.equal(opens.mock.callCount(), 101);
  assert.equal(closes.mock.callCount(), opens.mock.callCount());
  assert(lookup.mock.callCount() <= 102, "missing literal alternatives must not add lookups");
});

test("cached literal membership preserves special components, symlinks and trailing slashes", async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, "/d0/dir", { recursive: true });
  await mkdirFusePath(fs, "/elsewhere/target", { recursive: true });
  await writeFuseFile(fs, "/d0/file", new Uint8Array());
  await symlinkFusePath(fs, "dir", "/d0/link");
  await symlinkFusePath(fs, "file", "/d0/filelink");
  await symlinkFusePath(fs, "missing", "/d0/broken");
  await symlinkFusePath(fs, "loop", "/d0/loop");
  await symlinkFusePath(fs, "/elsewhere/target", "/d0/away");
  await writeFuseFile(fs, "/elsewhere/present", new Uint8Array());
  const cases = [
    ["d[0]*/{nomatch*,file,link,filelink,broken,loop,absent}", ["d0/file", "d0/link", "d0/filelink", "d0/broken", "d0/loop"]],
    ["d[0]*/{nomatch*,file,link,filelink,broken,loop,absent}/", ["d0/link/"]],
    ["d[0]*/{nomatch*,.,..}", ["d0/.", "d0/.."]],
    ["d[0]*/{nomatch*,away/../present}", ["d0/away/../present"]],
    ["d[0]*/{file,nomatch*}", ["d0/file"]],
  ] as const;
  for (const [pattern, expected] of cases) {
    const result = await shell.exec(`shopt -s nullglob; args ${pattern}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), expected, pattern);
  }
});

test("literal membership expires before mutating substitutions and later executions", async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, "/d0");
  for (const source of [
    "args d[0]*/{nomatch*,missing} $(>d0/new) d[0]*/new",
    "args d[0]*/{nomatch*,$(>d0/inside; say inside)}",
  ]) {
    const result = await shell.exec(`shopt -s nullglob; ${source}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, source.includes("inside") ? '["d0/inside"]' : '["d0/new"]');
  }
  await writeFuseFile(fs, "/d0/missing", new Uint8Array());
  const result = await shell.exec("shopt -s nullglob; args d[0]*/{nomatch*,missing}");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '["d0/missing"]');
});

for (const option of ["", "nullglob", "failglob"]) test(`cached absent literals preserve ${option || "literal fallback"}`, async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, "/d0");
  await writeFuseFile(fs, "/d0/hit.json", new Uint8Array());
  const result = await shell.exec(`${option ? `shopt -s ${option}; ` : ""}args d[0]*/{*.json,absent}`);
  assert.equal(result.exitCode, option === "failglob" ? 1 : 0);
  if (option === "failglob") {
    assert.equal(result.stdout, "");
    assert(result.stderr.includes("no match: d[0]*/absent"), result.stderr);
  } else {
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), ["d0/hit.json", ...(option ? [] : ["d[0]*/absent"])]);
  }
});

test("literal membership falls back when its index would exceed the directory cache budget", async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, "/d0");
  for (let index = 0; index < 650; index++) await writeFuseFile(fs, `/d0/file${index}`, new Uint8Array());
  const lookup = context.mock.method(fs, "lookup");
  const result = await shell.exec("shopt -s nullglob; args d[0]*/{nomatch*,absent,file1}");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, '["d0/file1"]');
  const decoder = new TextDecoder();
  assert(lookup.mock.calls.some(call => decoder.decode(call.arguments[1]) === "absent"), "uncached membership must fall back to stat");
});
