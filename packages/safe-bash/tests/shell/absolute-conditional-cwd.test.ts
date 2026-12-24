import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, renameFusePath, removeFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

for (const count of [10, 100, 500]) test(`literal absolute file tests retain cwd for ${count} independent files`, async t => {
  const { fs, shell } = setup({ cwd: "/work" });
  t.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work");
  await mkdirFusePath(fs, "/data");
  for (let i = 0; i < count; i++) await writeFuseFile(fs, `/data/r${i}`, Uint8Array.of(65));
  const getpath = t.mock.method(fs as typeof fs & Required<Pick<typeof fs, "getpath">>, "getpath");
  const lookup = t.mock.method(fs, "lookup");
  const forget = t.mock.method(fs, "forget");
  const result = await shell.exec(Array.from({ length: count }, (_, i) => `[[ -f /data/r${i} ]]`).join(" && "));
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(getpath.mock.callCount(), 1, "pin cwd once without per-test refreshes");
  const leaves = lookup.mock.calls.filter(call => call.arguments[1][0] === 114);
  assert.deepEqual(leaves.map(call => new TextDecoder().decode(call.arguments[1])), Array.from({ length: count }, (_, i) => `r${i}`));
  assert.equal(forget.mock.calls.reduce((total, call) => total + call.arguments[1], 0), lookup.mock.callCount());
});

test("quoted and compound absolute predicates do not refresh cwd", async t => {
  const { fs, shell } = setup({ cwd: "/work" });
  t.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/file", Uint8Array.of(65));
  const getpath = t.mock.method(fs as typeof fs & Required<Pick<typeof fs, "getpath">>, "getpath");
  const result = await shell.exec(`
    [[ -e /file ]] && [[ -a /file ]] && [[ -r /file ]] && [[ -w /file ]] &&
    [[ /file -ef "/file" ]] && [[ /file -nt /missing ]] && [[ /missing -ot /file ]] &&
    [[ -f '/file' && ( -s "/file" || -d /missing ) && ! -d /file ]]
  `);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(getpath.mock.callCount(), 1);
});

test("absolute file tests refresh metadata between independent tests", async t => {
  const { fs, shell } = setup({ cwd: "/work" });
  t.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/file", Uint8Array.of(65));
  const lookup = fs.lookup;
  let files = 0;
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    if (new TextDecoder().decode(args[1]) === "file" && ++files === 2) await removeFusePath(fs, "/file");
    return lookup(...args);
  });
  const result = await shell.exec("[[ -f /file ]] && [[ ! -f /file ]]");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(files, 3, "second test performs a fresh lookup plus the removal lookup");
});

for (const command of [
  "[[ -f note ]]",
  "[[ -f /file && -f note ]]",
  "[[ /moved/note -ef note ]]",
  "[[ note -ef /moved/note ]]",
  '[[ -f /file && "$(read -r line < note; say "$line")" == original ]]',
  '[[ -f /file$(read -r line < note; [[ "$line" == original ]] || say missing) ]]',
  "[[ -f /file ]] > marker; [[ -f marker ]]",
  "read -r line < note; say \"$line\"",
]) test(`absolute tests retain the initial cwd and refresh after renames: ${command}`, async t => {
  const { fs, shell } = setup({ cwd: "/work" });
  t.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/note", new TextEncoder().encode("original\n"));
  await writeFuseFile(fs, "/file", Uint8Array.of(65));
  const lookup = fs.lookup;
  let moved = false;
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    if (!moved && new TextDecoder().decode(args[1]) === "file") {
      moved = true;
      await renameFusePath(fs, "/work", "/moved");
      await mkdirFusePath(fs, "/work");
    }
    return lookup(...args);
  });
  const result = await shell.exec(`[[ -f /file ]] && [[ -f '/file' ]] && ${command}`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, command.startsWith("read") ? "original\n" : "");
  if (command.includes("> marker")) assert.equal((await readFuseFile(fs, "/moved/marker")).length, 0);
});
