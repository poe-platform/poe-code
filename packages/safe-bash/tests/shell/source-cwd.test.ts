import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, renameFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "../../src/contracts/index.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { setup } from "./helpers.js";

for (const [depth, source] of [[1, ". ./job"], [32, ". ./job"], [64, ". ./job"], [32, "source job"]] as const) {
  test(`relative source resolves cwd once at depth ${depth}: ${source}`, async t => {
    const cwd = "/d".repeat(depth);
    const { fs, shell } = setup({ cwd });
    t.after(() => shell.dispose());
    await mkdirFusePath(fs, cwd, { recursive: true });
    await writeFuseFile(fs, `${cwd}/job`, new Uint8Array());
    const lookup = t.mock.method(fs, "lookup");
    const forget = t.mock.method(fs, "forget");
    const openSnapshot = fs.openSnapshot!;
    let opened = 0;
    fs.openSnapshot = (...args) => { opened++; return openSnapshot(...args); };
    const release = t.mock.method(fs, "release");
    const result = await shell.exec(`shopt -u sourcepath; for i in {1..50}; do ${source}; done`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    t.diagnostic(`lookups=${lookup.mock.callCount()}`);
    assert.equal(lookup.mock.callCount(), depth + 50);
    assert.equal(forget.mock.callCount(), lookup.mock.callCount());
    assert.equal(opened, 50);
    assert.equal(release.mock.callCount(), 50);
  });
}

test("relative source observes replacement, renamed cwd and cd while retaining source names", async t => {
  const { fs, shell } = setup({ cwd: "/work" });
  t.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work/child", { recursive: true });
  await mkdirFusePath(fs, "/replacement");
  await writeFuseFile(fs, "/work/job", new TextEncoder().encode('say "first:$BASH_SOURCE"'));
  await writeFuseFile(fs, "/work/child/job", new TextEncoder().encode('say "child:$BASH_SOURCE"'));
  shell.register({ name: "replace", async execute() {
    await renameFusePath(fs, "/work/job", "/work/old");
    await writeFuseFile(fs, "/work/job", new TextEncoder().encode('say "new:$BASH_SOURCE"'));
    await renameFusePath(fs, "/work", "/moved");
    await renameFusePath(fs, "/replacement", "/work");
    return { exitCode: 0 };
  } });
  const result = await shell.exec(". ./job; replace; . ./job; cd child; shopt -u sourcepath; source job");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "first:./job\nnew:./job\nchild:job\n");
});

test("relative source symlinks retain the full namespace and loop errors", async t => {
  const { fs, shell } = setup({ cwd: "/work" });
  t.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/outside", new TextEncoder().encode('say "$BASH_SOURCE"'));
  for (const [name, target] of [["absolute", "/outside"], ["relative", "../outside"], ["loop", "loop"]]) {
    await symlinkFusePath(fs, target!, `/work/${name}`);
  }
  const result = await shell.exec(". ./absolute; . ./relative; . ./loop");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "./absolute\n./relative\n");
  assert.ok(result.stderr.includes("./loop: Too many levels of symbolic links"), result.stderr);
});

test("relative source symlinks preserve full-path follow authorization", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/outside", new Uint8Array());
  await symlinkFusePath(fs, "/outside", "/work/link");
  const confirmed: string[] = [];
  const shell = new Shell({ cwd: "/work", fs: { ...fs, async confirmFollow(proof) {
    assert.equal(proof.root, fs.root);
    assert.equal(proof.confined, false);
    confirmed.push(new TextDecoder().decode(proof.operand));
    throw new FsError("EACCES");
  } } });
  t.after(() => shell.dispose());
  const result = await shell.exec(". ./link");
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Permission denied"), result.stderr);
  assert.deepEqual(confirmed, ["/work/link"]);
});

test("source falls back for unretained cwd and non-leaf paths", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/job", new TextEncoder().encode('say "$BASH_SOURCE"'));
  const { getpath: ignoredGetpath, ...untracked } = fs;
  const { shell } = setup({ cwd: "/work", fs: untracked });
  t.after(() => shell.dispose());
  const result = await shell.exec("shopt -u sourcepath; . job; . ./job; . /work/job; . ../work/job");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "job\n./job\n/work/job\n../work/job\n");
});

test("relative source opens through its cwd scope without snapshot support", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/job", new TextEncoder().encode("return 7"));
  const { openSnapshot: ignoredSnapshot, ...withoutSnapshots } = fs;
  const shell = new Shell({ cwd: "/work", fs: withoutSnapshots });
  t.after(() => shell.dispose());
  const result = await shell.exec("source ./job");
  assert.equal(result.exitCode, 7);
  assert.equal(result.stderr, "");
});

for (const pathLimits of [{ maxPathBytes: 10 }, { maxPathComponents: 1 }]) {
  test(`relative source preserves full pathname limits ${JSON.stringify(pathLimits)}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/long-file", new Uint8Array());
    const shell = new Shell({ cwd: "/work", fs: { ...fs, pathLimits } });
    t.after(() => shell.dispose());
    const result = await shell.exec(". ./long-file");
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("ENAMETOOLONG"), result.stderr);
  });
}

for (const failure of ["cancel", "budget", "access", "openSnapshot", "read"]) {
  test(`relative source retires lookups and handles after ${failure}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/job", new TextEncoder().encode(":\n"));
    const controller = new AbortController();
    const reason = new Error("cancel source");
    let retained = 0, opened = 0;
    const wrapped = new Proxy(fs, { get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        if (key === failure && (key !== "access" || args[1] === 4)) throw new FsError("EACCES");
        if (key === "openSnapshot" && failure === "budget") {
          await writeFuseFile(fs, "/work/job", new TextEncoder().encode(":\n".repeat(100)));
        }
        const result = await Reflect.apply(value, target, args);
        if (key === "lookup") retained++;
        if (key === "forget") retained -= args[1] as number;
        if (key === "openSnapshot") opened++;
        if (key === "release") opened--;
        if (key === "read" && failure === "cancel") controller.abort(reason);
        return result;
      };
    } });
    const shell = new Shell({ cwd: "/work", fs: wrapped });
    t.after(() => shell.dispose());
    const result = shell.exec(". ./job", { signal: controller.signal, limits: { maxSourceBytes: 64 } });
    if (failure === "cancel" || failure === "budget") {
      await assert.rejects(result, error => failure === "cancel" ? error === reason
        : error instanceof ShellLimitError && error.limit === "maxSourceBytes");
    } else {
      const failed = await result;
      assert.equal(failed.exitCode, 1);
      assert.ok(failed.stderr.includes("Permission denied"), failed.stderr);
    }
    assert.equal(opened, 0);
    assert.equal(retained, 0);
  });
}
