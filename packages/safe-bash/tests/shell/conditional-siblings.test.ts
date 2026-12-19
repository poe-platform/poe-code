import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, renameFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "../../src/contracts/index.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { setup } from "./helpers.js";

for (const depth of [0, 32]) {
  test(`distinct conditional siblings share their parent at depth ${depth}`, async context => {
    const { fs, shell } = setup();
    context.after(() => shell.dispose());
    const parent = "/d".repeat(depth);
    if (parent) await mkdirFusePath(fs, parent, { recursive: true });
    const names = Array.from({ length: 128 }, (_, index) => `${parent}/part${index}`);
    for (const name of names) await writeFuseFile(fs, name, new Uint8Array([1]));
    const lookup = context.mock.method(fs, "lookup");
    const forget = context.mock.method(fs, "forget");
    const result = await shell.exec(`[[ ${names.map(name => `-f ${name}`).join(" && ")} ]]`);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.equal(lookup.mock.callCount(), depth + names.length);
    assert.deepEqual(lookup.mock.calls.slice(depth).map(call => new TextDecoder().decode(call.arguments[1])),
      names.map(name => name.slice(name.lastIndexOf("/") + 1)));
    assert.equal(forget.mock.callCount(), depth + names.length);
  });
}

test("conditional siblings refresh their parent after a substitution replaces it", async context => {
  const { fs, shell, commands } = setup();
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, "/parent");
  await writeFuseFile(fs, "/parent/first", new Uint8Array([1]));
  await writeFuseFile(fs, "/parent/second", new Uint8Array([1]));
  commands.register({ name: "replace-parent", async execute() {
    await renameFusePath(fs, "/parent", "/old");
    await mkdirFusePath(fs, "/parent");
    await writeFuseFile(fs, "/parent/second", new Uint8Array());
    return { exitCode: 0 };
  } });
  const result = await shell.exec('[[ -s /parent/first && ! -s "$(replace-parent; say /parent/second)" ]]');
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("conditional siblings preserve parent and leaf symlink resolution", async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, "/parent");
  await writeFuseFile(fs, "/parent/first", new Uint8Array([1]));
  await writeFuseFile(fs, "/outside", new Uint8Array([1]));
  await symlinkFusePath(fs, "/parent", "/alias");
  await symlinkFusePath(fs, "../outside", "/parent/relative");
  await symlinkFusePath(fs, "/outside", "/parent/absolute");
  await symlinkFusePath(fs, "/missing", "/parent/dangling");
  const result = await shell.exec('[[ -f /parent/first && -f /parent/relative && -f /parent/absolute && -L /parent/dangling && ! -e /parent/dangling && -f /alias/first && -f /alias/relative ]]');
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("sibling reuse preserves full-path symlink follow authorization", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/parent");
  await writeFuseFile(fs, "/parent/first", new Uint8Array([1]));
  await symlinkFusePath(fs, "/parent/first", "/parent/link");
  await symlinkFusePath(fs, "/parent", "/alias");
  const confirmed: string[] = [];
  const shell = new Shell({ fs: new Proxy(fs, { get(target, key) {
    if (key === "confirmFollow") return async (proof: Parameters<NonNullable<typeof fs.confirmFollow>>[0]) => {
      assert.equal(proof.root, fs.root);
      assert.equal(proof.confined, false);
      confirmed.push(new TextDecoder().decode(proof.operand));
      throw new FsError("EACCES");
    };
    return Reflect.get(target, key);
  } }) });
  context.after(() => shell.dispose());
  const result = await shell.exec('[[ -f /parent/first && ! -f /parent/link && ! -f /alias/first ]]');
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.deepEqual(confirmed, ["/parent/link", "/alias/first"]);
});

test("a parent changed during the first lookup is not reused", async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, "/parent");
  await writeFuseFile(fs, "/parent/first", new Uint8Array([1]));
  await writeFuseFile(fs, "/parent/second", new Uint8Array([1]));
  const lookup = fs.lookup.bind(fs);
  let changed = false;
  context.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    if (!changed && new TextDecoder().decode(args[1]) === "first") {
      changed = true;
      await renameFusePath(fs, "/parent", "/old");
      await mkdirFusePath(fs, "/parent");
      await writeFuseFile(fs, "/parent/second", new Uint8Array());
    }
    return entry;
  });
  const result = await shell.exec('[[ -s /parent/first && ! -s /parent/second ]]');
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

for (const tracked of [true, false]) test(`parent reuse stays within one conditional with revisions ${tracked}`, async context => {
  const fs = createMemoryFuseFileSystem();
  const view = new Proxy(fs, { get(target, key) {
    return !tracked && key === "metadataRevision" ? undefined : Reflect.get(target, key);
  } });
  const { shell } = setup({ fs: view });
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, "/parent");
  await writeFuseFile(fs, "/parent/first", new Uint8Array([1]));
  await writeFuseFile(fs, "/parent/second", new Uint8Array([1]));
  const lookup = context.mock.method(fs, "lookup");
  const forget = context.mock.method(fs, "forget");
  const result = await shell.exec('[[ -f /parent/first && -f /parent/second ]]; [[ -f /parent/first && -f /parent/second ]]');
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(lookup.mock.callCount(), tracked ? 6 : 8);
  assert.equal(forget.mock.callCount(), lookup.mock.callCount());
});

for (const pathLimits of [{ maxPathBytes: 15 }, { maxPathComponents: 2 }]) {
  test(`sibling reuse preserves full path limits ${JSON.stringify(pathLimits)}`, async context => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/parent");
    await writeFuseFile(fs, "/parent/first", new Uint8Array([1]));
    await writeFuseFile(fs, "/parent/second-long", new Uint8Array([1]));
    const shell = new Shell({ fs: new Proxy(fs, { get(target, key) {
      return key === "pathLimits" ? pathLimits : Reflect.get(target, key);
    } }) });
    context.after(() => shell.dispose());
    const path = "maxPathBytes" in pathLimits ? "/parent/second-long" : "/parent/./first";
    await assert.rejects(shell.exec(`[[ -f /parent/first && -f ${path} ]]`), { code: "ENAMETOOLONG" });
  });
}

for (const outcome of ["short-circuit", "missing", "different-parent", "cancel", "budget", "error"]) {
  test(`retained conditional parents are released on ${outcome}`, async context => {
    const { fs, shell } = setup(outcome === "budget" ? { limits: { maxFileSystemOperations: 2 } } : {});
    context.after(() => shell.dispose());
    await mkdirFusePath(fs, "/parent");
    await writeFuseFile(fs, "/parent/first", new Uint8Array([1]));
    await writeFuseFile(fs, "/parent/second", new Uint8Array([1]));
    await writeFuseFile(fs, "/other", new Uint8Array([1]));
    const controller = new AbortController();
    const reason = new Error("stop sibling lookup");
    const lookup = fs.lookup.bind(fs), forget = fs.forget.bind(fs);
    let retained = 0;
    const visited: string[] = [];
    context.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
      const name = new TextDecoder().decode(args[1]);
      visited.push(name);
      if (outcome === "error" && name === "second") throw reason;
      const entry = await lookup(...args);
      retained++;
      if (outcome === "cancel" && name === "second") controller.abort(reason);
      return entry;
    });
    context.mock.method(fs, "forget", async (...args: Parameters<typeof forget>) => {
      retained -= args[1];
      return forget(...args);
    });
    const expression = outcome === "short-circuit" ? "-f /parent/first || -f /parent/second"
      : outcome === "missing" ? "-f /parent/first && ! -f /parent/missing && -f /parent/second"
      : outcome === "different-parent" ? "-f /parent/first && -f /other && -f /parent/second"
      : "-f /parent/first && -f /parent/second";
    const run = shell.exec(`[[ ${expression} ]]`, { signal: controller.signal });
    if (["cancel", "budget", "error"].includes(outcome)) {
      await assert.rejects(run, error => outcome === "budget"
        ? error instanceof ShellLimitError && error.limit === "maxFileSystemOperations" : error === reason);
    } else {
      const result = await run;
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
    }
    if (outcome === "short-circuit") assert.deepEqual(visited, ["parent", "first"]);
    assert.equal(retained, 0);
  });
}
