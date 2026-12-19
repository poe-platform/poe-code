import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, renameFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

for (const depth of [1, 32, 64]) test(`same-shell dispatch reuses cwd at depth ${depth}`, async () => {
  const cwd = "/d".repeat(depth);
  const { fs, shell } = setup({ cwd });
  await mkdirFusePath(fs, cwd, { recursive: true });
  await writeFuseFile(fs, "/empty", new Uint8Array());
  await writeFuseFile(fs, "/job", new TextEncoder().encode(":\n"));
  let acquired = 0;
  let forgotten = 0;
  const { lookup, forget } = fs;
  fs.lookup = async (...args) => { const entry = await lookup(...args); acquired++; return entry; };
  fs.forget = async (...args) => { await forget(...args); forgotten += args[1]; };
  const counts = new Map<string, number>();
  try {
    for (const body of [":", "eval :", "f", ". /empty", ". /job"]) {
      acquired = forgotten = 0;
      const result = await shell.exec(`f(){ :; }; for i in {1..50}; do ${body}; done`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      assert.equal(forgotten, acquired, `${body} must release every lookup before execution returns`);
      counts.set(body, acquired);
    }
    assert.equal(counts.get(":"), depth);
    assert.equal(counts.get("eval :"), depth, "eval must not walk cwd for each invocation");
    assert.equal(counts.get("f"), depth, "functions must reuse the caller's cwd");
    assert.equal(counts.get(". /job"), counts.get(". /empty"), "executing a sourced command must not walk cwd again");
  } finally { await shell.dispose(); }
});

test("eval publishes cd and follows renamed directory identity through nested dispatch", async () => {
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
    assert.ok(remaining >= 0, "eval must not release the caller's directory twice");
    references.set(args[0], remaining);
    await forget(...args);
  };
  fs.getpath = async (...args) => {
    assert.ok(args[0] === fs.root || (references.get(args[0]) ?? 0) > 0, "getpath requires a live directory reference");
    return getpath!(...args);
  };
  shell.commands.register({ name: "relocate", async execute() {
    await renameFusePath(fs, "/work", "/moved");
    await renameFusePath(fs, "/replacement", "/work");
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec("eval 'cd child'; pwd -P; eval 'relocate; eval pwd -P'; pwd -P; eval 'cd -P ..'; pwd -P");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "/work/child\n/moved/child\n/moved/child\n/moved\n");
    assert.ok([...references.values()].every(count => count === 0), "execution must retire every directory reference");
  } finally { await shell.dispose(); }
});
