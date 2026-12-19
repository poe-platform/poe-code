import assert from "node:assert/strict";
import test from "node:test";
import { symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

for (const count of [8, 512]) test(`overlapping brace globs look up sizes once for ${count} unique files`, async context => {
  const { fs, shell } = setup({ env: { LC_ALL: "C" } });
  context.after(() => shell.dispose());
  const names = Array.from({ length: count }, (_, index) => `report-2026-eu-${String(index).padStart(3, "0")}.csv`);
  for (const [index, name] of names.entries()) await writeFuseFile(fs, `/${name}`, new Uint8Array(count - index));
  const lookup = context.mock.method(fs, "lookup");
  const forget = context.mock.method(fs, "forget");
  for (const sort of ["name", "size", "-size"]) {
    lookup.mock.resetCalls();
    forget.mock.resetCalls();
    const result = await shell.exec(`GLOBSORT=${sort}; args {report*,*2026*,*eu*,*.csv}`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    const ordered = sort === "size" ? [...names].reverse() : names;
    assert.deepEqual(JSON.parse(result.stdout), Array.from({ length: 4 }, () => ordered).flat());
    assert.equal(lookup.mock.callCount(), sort === "name" ? 0 : count);
    assert.equal(forget.mock.calls.reduce((total, call) => total + call.arguments[1], 0), lookup.mock.callCount());
  }
});

test("brace size sorting retains independent groups, ties and followed symlink sizes", async context => {
  const { fs, shell } = setup({ env: { LC_ALL: "C" } });
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/a.log", new Uint8Array(4));
  await writeFuseFile(fs, "/b.log", new Uint8Array(2));
  await writeFuseFile(fs, "/c.log", new Uint8Array(2));
  await symlinkFusePath(fs, "/a.log", "/absolute.log");
  await symlinkFusePath(fs, "b.log", "/relative.log");
  await symlinkFusePath(fs, "missing", "/missing.log");
  for (const sort of ["size", "-size"]) {
    const result = await shell.exec(`GLOBSORT=${sort}; args {a*,*.log,*ive.log}`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    const groups = [["a.log", "absolute.log"], ["missing.log", "b.log", "c.log", "relative.log", "a.log", "absolute.log"], ["relative.log"]];
    assert.deepEqual(JSON.parse(result.stdout), groups.flatMap(group => sort === "size" ? group : group.reverse()));
  }
});

test("brace size metadata expires before substitutions, later commands and executions", async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/a.log", new Uint8Array(4));
  await writeFuseFile(fs, "/b.log", new Uint8Array(2));
  const result = await shell.exec('GLOBSORT=size; args {*.log,*.log} $(: >a.log) {*.log,*.log}; : >b.log; args {*.log,*.log}');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, '["b.log","a.log","b.log","a.log","a.log","b.log","a.log","b.log"]["a.log","b.log","a.log","b.log"]');
  await writeFuseFile(fs, "/a.log", new Uint8Array(3));
  const later = await shell.exec("GLOBSORT=size; args {*.log,*.log}");
  assert.equal(later.exitCode, 0);
  assert.equal(later.stderr, "");
  assert.equal(later.stdout, '["b.log","a.log","b.log","a.log"]');
});

test("substitutions inside brace alternatives refresh size metadata", async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/a.log", new Uint8Array(4));
  await writeFuseFile(fs, "/b.log", new Uint8Array(2));
  const result = await shell.exec('GLOBSORT=size; args {*.log,$(: >a.log)*.log}');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, '["b.log","a.log","a.log","b.log"]');
});

test("brace size retention stays bounded and preserves output when full", async context => {
  const { fs, shell } = setup({ env: { LC_ALL: "C" } });
  context.after(() => shell.dispose());
  const names = Array.from({ length: 512 }, (_, index) => `f${String(index).padStart(3, "0")}-${"x".repeat(180)}`);
  for (const name of names) await writeFuseFile(fs, `/${name}`, new Uint8Array());
  const lookup = context.mock.method(fs, "lookup");
  const result = await shell.exec("GLOBSORT=size; args {f*,f*}");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), [...names, ...names]);
  assert(lookup.mock.callCount() > names.length, "oversized metadata must not all stay cached");
  assert(lookup.mock.callCount() < names.length * 2, "retained metadata should still be reused");
});
