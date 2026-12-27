import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { createTreeCommand } from "./index.js";

test("tree resolves each current directory once while comparing every ancestor", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/a/b/c/d/e", { recursive: true });
  const lookup = fs.lookup.bind(fs);
  let leafLookups = 0, comparisons = 0;
  fs.lookup = (parent, name, options) => {
    if (new TextDecoder().decode(name) === "e") leafLookups++;
    return lookup(parent, name, options);
  };
  fs.sameInode = async (left, right) => { comparisons++; return left === right; };
  let stdout = "", stderr = "";
  const result = await createTreeCommand().execute({
    command: "tree", args: ["--noreport", "-i", "/a"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ exitCode: result.exitCode, stdout, stderr },
    { exitCode: 0, stdout: "/a\nb\nc\nd\ne\n", stderr: "" });
  assert.equal(comparisons, 10);
  // Inspection, identity comparison, listing and the empty metadata batch.
  assert.ok(leafLookups <= 4, `${leafLookups} leaf lookups`);
});

test("tree releases identity observations on provider failure and cancellation", async t => {
  for (const cancel of [false, true]) await t.test(cancel ? "cancel" : "failure", async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, "/a/b/c", { recursive: true });
    const retained = new Map<unknown, number>();
    const lookup = fs.lookup.bind(fs), forget = fs.forget.bind(fs);
    fs.lookup = async (...args) => {
      const entry = await lookup(...args);
      retained.set(entry.ino, (retained.get(entry.ino) ?? 0) + 1);
      return entry;
    };
    fs.forget = async (ino, count) => {
      if (ino !== fs.root) retained.set(ino, (retained.get(ino) ?? 0) - count);
      await forget(ino, count);
    };
    const controller = new AbortController();
    const failure = new Error("identity failure");
    let comparisons = 0;
    fs.sameInode = async () => {
      if (++comparisons === 3) {
        if (cancel) controller.abort(failure);
        throw failure;
      }
      return false;
    };
    const execution = createTreeCommand().execute({
      command: "tree", args: ["--noreport", "-i", "/a"], cwd: "/", env: {}, fs,
      signal: controller.signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write() {} },
    });
    if (cancel) await assert.rejects(async () => execution, error => error === failure);
    else assert.equal((await execution).exitCode, 1);
    // Abort may win the budget race before its provider callback unwinds.
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(comparisons, 3);
    assert.ok([...retained.values()].every(count => count === 0), JSON.stringify([...retained.values()]));
  });
});

test("tree retains the current inode until a cancelled identity provider settles", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/a/b/c", { recursive: true });
  const retained = new Map<unknown, number>();
  const lookup = fs.lookup.bind(fs), forget = fs.forget.bind(fs);
  fs.lookup = async (...args) => {
    const entry = await lookup(...args);
    retained.set(entry.ino, (retained.get(entry.ino) ?? 0) + 1);
    return entry;
  };
  fs.forget = async (ino, count) => {
    if (ino !== fs.root) retained.set(ino, (retained.get(ino) ?? 0) - count);
    await forget(ino, count);
  };
  let enter!: (value: unknown) => void, settle!: (value: boolean) => void;
  const entered = new Promise<unknown>(resolve => { enter = resolve; });
  const provider = new Promise<boolean>(resolve => { settle = resolve; });
  let comparisons = 0;
  fs.sameInode = async left => {
    if (++comparisons !== 3) return false;
    enter(left);
    return provider;
  };
  const controller = new AbortController();
  const failure = new Error("cancel identity");
  const execution = createTreeCommand().execute({
    command: "tree", args: ["--noreport", "-i", "/a"], cwd: "/", env: {}, fs,
    signal: controller.signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write() {} },
  });
  const current = await entered;
  const cancelled = assert.rejects(async () => execution, error => error === failure);
  controller.abort(failure);
  await cancelled;
  await new Promise<void>(resolve => setImmediate(resolve));
  try { assert.ok((retained.get(current) ?? 0) > 0, "provider still owns an identity observation"); }
  finally {
    settle(false);
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  assert.ok([...retained.values()].every(count => count === 0));
});
