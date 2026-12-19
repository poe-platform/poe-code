import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, renameFusePath } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

for (const [name, source, maximum] of [
  ["commands", "for i in {1..32}; do say hi; done", 1],
  ["functions", "f(){ say hi; }; for i in {1..32}; do f; done", 2],
  ["pipelines", "for i in {1..32}; do say hi | read x; done", 3],
  ["cancelled pipeline stages", "enable | read x", 3],
  ["lastpipe", "shopt -s lastpipe; for i in {1..32}; do say hi | read x; done", 3],
  ["nested functions", "g(){ say hi; return 7; }; f(){ g; }; for i in {1..32}; do f; done; :", 3],
  ["interpreter launches", "for i in {1..32}; do bash -c :; done", 1],
  ["interpreter directory changes", "for i in {1..32}; do bash -c 'cd child; exit 7'; done; :", 3],
  ["subshell directory changes", "for i in {1..32}; do ( cd child; : ); done", 4],
] as const) test(`completed ${name} retire their cwd lookups`, async () => {
  const { fs, shell } = setup({ cwd: "/work" });
  await mkdirFusePath(fs, "/work/child", { recursive: true });
  let live = 0;
  let peak = 0;
  let acquired = 0;
  let forgotten = 0;
  const { lookup, forget } = fs;
  fs.lookup = async (...args) => {
    const entry = await lookup(...args);
    acquired++;
    peak = Math.max(peak, ++live);
    return entry;
  };
  fs.forget = async (...args) => {
    await forget(...args);
    const count = args[1];
    forgotten += count;
    live -= count;
    assert.ok(live >= 0, "lookups must not be forgotten twice");
  };
  try {
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(live, 0, "execution must retire every lookup");
    assert.equal(forgotten, acquired);
    assert.ok(peak <= maximum, `${peak} live lookups exceed ${maximum} active-frame references`);
  } finally { await shell.dispose(); }
  assert.equal(live, 0);
});

for (const [source, output] of [
  ["bash -c 'cd child; relocate; pwd -P; exit 7'; sh -c 'pwd -P'; pwd -P", "/moved/child\n/moved\n/moved\n"],
  ["f(){ relocate; pwd -P; return 7; }; f; pwd -P", "/moved\n/moved\n"],
  [":; relocate | pass; pwd -P", "/moved\n"],
  ["( cd child; relocate; pwd -P ); pwd -P", "/moved/child\n/moved\n"],
] as const) test(`retiring child cwd references preserves the renamed parent: ${source}`, async () => {
  const { fs, shell } = setup({ cwd: "/work" });
  await mkdirFusePath(fs, "/work/child", { recursive: true });
  await mkdirFusePath(fs, "/replacement");
  const references = new Map<Parameters<typeof fs.forget>[0], number>();
  const { lookup, forget, getpath } = fs;
  fs.lookup = async (...args) => {
    const entry = await lookup(...args);
    references.set(entry.ino, (references.get(entry.ino) ?? 0) + 1);
    return entry;
  };
  fs.forget = async (...args) => {
    const remaining = (references.get(args[0]) ?? 0) - args[1];
    assert.ok(remaining >= 0, "a frame cannot release another frame's lookup");
    references.set(args[0], remaining);
    await forget(...args);
  };
  fs.getpath = async (...args) => {
    assert.ok((references.get(args[0]) ?? 0) > 0, "getpath requires a live cwd reference");
    return getpath!(...args);
  };
  shell.commands.register({ name: "relocate", async execute() {
    await renameFusePath(fs, "/work", "/moved");
    await renameFusePath(fs, "/replacement", "/work");
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, output);
    assert.ok([...references.values()].every(count => count === 0));
  } finally { await shell.dispose(); }
});
