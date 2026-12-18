import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 behavior: an invalid whole-array default assignment
// exits its execution environment with status 1 before running later commands.
for (const expansion of ['${a[@]:=new}', '${a[*]:=new}', '${a[@]=new}', '${a[*]=new}']) {
  test(`whole-array default assignment is fatal: ${expansion}`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(`a=(); say "${expansion}"; say published; : >published`);
    assert.equal(result.stdout, "");
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /a\[[@*]\]: bad array subscript\n$/u);
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
    const state = await shell.exec('args "${#a[@]}" "${a[@]}"');
    assert.equal(state.stdout, '["0"]');
    assert.equal(state.exitCode, 0, state.stderr);
  });
}

for (const source of [
  'a=(); { : "${a[@]:=new}"; : >inside; }; : >after',
  'a=(); f() { : "${a[@]:=new}"; : >inside; }; f; : >after',
  'a=(); : "${a[@]:=new}" || : >recovered; : >after',
  'a=(); value="${a[@]:=new}"; : >after',
  'a=(); : >"${a[@]:=new}"; : >after',
]) {
  test(`whole-array assignment stops the current execution boundary: ${source}`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.stdout, "");
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /a\[@\]: bad array subscript\n$/u);
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  });
}

for (const source of [
  'a=(); (: "${a[@]:=new}"; : >inside); status=$?; : >after; exit "$status"',
  'a=(); value=$(: "${a[@]:=new}"; : >inside); status=$?; : >after; exit "$status"',
]) {
  test(`whole-array assignment failure stays inside its child environment: ${source}`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.stdout, "");
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /a\[@\]: bad array subscript\n$/u);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["after"]);
  });
}

for (const [source, expected] of [
  ['a=(); args "${a[@]:-new}" "${a[*]-new}" "${#a[@]}"', '["new","new","0"]'],
  ['a=(kept); args "${a[@]:=new}" "${a[*]=new}" "${a[@]}"', '["kept","kept","kept"]'],
  ['a=(""); args "${a[@]=new}" "${a[*]=new}" "${#a[@]}" "${a[0]}"', '["","","1",""]'],
] as const) {
  test(`whole-array defaults preserve valid reads: ${source}`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
