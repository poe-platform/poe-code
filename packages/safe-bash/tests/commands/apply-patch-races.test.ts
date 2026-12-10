import { linkFusePath, mkdirFusePath, readFuseFile, removeFusePath, renameFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createApplyPatchCommand } from "../../src/commands/apply-patch/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import type { FuseFileSystem } from "../../src/contracts/index.js";

for (const [name, patch, method] of [
  ["update", "*** Update File: sub/target\n@@\n-old\n+new\n", "publish"],
  ["add", "*** Add File: sub/new\n+new\n", "publish"],
  ["delete", "*** Delete File: sub/target\n", "unlink"],
  ["move destination", "*** Update File: target\n*** Move to: sub/new\n@@\n-old\n+new\n", "publish"],
  ["move source", "*** Update File: sub/target\n*** Move to: new\n@@\n-old\n+new\n", "unlink"],
  ["parent creation", "*** Add File: sub/nested/new\n+new\n", "mkdir"],
] as const) {
  test(`apply_patch refuses ${name} ancestor swap at mutation`, async () => {
    const backing = createMemoryFuseFileSystem();
    await mkdirFusePath(backing, "/work/sub", { recursive: true });
    await mkdirFusePath(backing, "/private");
    for (const path of ["/work/sub/target", "/work/target", "/private/target"]) await writeFuseFile(backing, path, Buffer.from("old\n"));
    let swapped = false;
    const core = backing;
    const sub = await core.lookup((await core.lookup(core.root, Buffer.from("work"))).ino, Buffer.from("sub"));
    const view = new Proxy(core, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") return value;
        return async (...args: unknown[]) => {
          if (property === method && args[0] === sub.ino && !swapped) {
            swapped = true;
            await renameFusePath(backing, "/work/sub", "/work/retired");
            await symlinkFusePath(backing, "/private", "/work/sub");
          }
          return Reflect.apply(value, target, args);
        };
      },
    });
    const shell = new Shell({ fs: view, cwd: "/work" }).register(createApplyPatchCommand());
    try {
      const result = await shell.exec("apply_patch", { stdin: `*** Begin Patch\n${patch}*** End Patch\n` });
      assert.equal(swapped, true);
      assert.notEqual(result.exitCode, 0, result.stderr);
      assert.equal(Buffer.from(await readFuseFile(backing, "/private/target")).toString(), "old\n");
      assert.equal(Buffer.from(await readFuseFile(backing, "/work/retired/target")).toString(), "old\n");
      await assert.rejects(statFusePath(backing, "/private/new", {followFinal:false}));
      await assert.rejects(statFusePath(backing, "/private/nested", {followFinal:false}));
    } finally { await shell.dispose(); }
  });
}

test("apply_patch rejects backends without atomic publication before mutation", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/work");
  const fs = new Proxy(backing, { get(target, key) {
    if (key === "publish") return undefined;
    const value: unknown = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const shell = new Shell({ fs, cwd: "/work" }).register(createApplyPatchCommand());
  try {
    const result = await shell.exec("apply_patch", { stdin: "*** Begin Patch\n*** Add File: new\n+new\n*** End Patch\n" });
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /atomic|not supported/);
    await assert.rejects(statFusePath(backing, "/work/new", {followFinal:false}));
  } finally { await shell.dispose(); }
});

test("apply_patch supports add, update, move and delete within retained parents", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const shell = new Shell({ fs: fs, cwd: "/work" }).register(createApplyPatchCommand());
  try {
    for (const patch of [
      "*** Add File: sub/target\n+old\n",
      "*** Update File: sub/target\n@@\n-old\n+new\n",
      "*** Update File: sub/target\n*** Move to: nested/moved\n@@\n-new\n+moved\n",
    ]) {
      const result = await shell.exec("apply_patch", { stdin: `*** Begin Patch\n${patch}*** End Patch\n` });
      assert.equal(result.exitCode, 0, result.stderr);
    }
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/nested/moved")).toString(), "moved\n");
    await assert.rejects(statFusePath(fs, "/work/sub/target", {followFinal:false}));
    const result = await shell.exec("apply_patch", { stdin: "*** Begin Patch\n*** Delete File: nested/moved\n*** End Patch\n" });
    assert.equal(result.exitCode, 0, result.stderr);
    await assert.rejects(statFusePath(fs, "/work/nested/moved", {followFinal:false}));
  } finally { await shell.dispose(); }
});

test("apply_patch refuses a replaced destination identity at publication", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/work");
  await mkdirFusePath(backing, "/private");
  for (const path of ["/work/target", "/private/target"]) await writeFuseFile(backing, path, Buffer.from("old\n"));
  let swapped = false;
  const view: FuseFileSystem = { ...backing,
    async publish(...args) {
      if (!swapped) {
        swapped = true;
        await removeFusePath(backing, "/work/target");
        await linkFusePath(backing, "/private/target", "/work/target");
      }
      return backing.publish!(...args);
    },
  };
  const shell = new Shell({ fs: view, cwd: "/work" }).register(createApplyPatchCommand());
  try {
    const result = await shell.exec("apply_patch", { stdin: "*** Begin Patch\n*** Update File: target\n@@\n-old\n+new\n*** End Patch\n" });
    assert.equal(swapped, true);
    assert.notEqual(result.exitCode, 0);
    assert.equal(Buffer.from(await readFuseFile(backing, "/private/target")).toString(), "old\n");
  } finally { await shell.dispose(); }
});

test("apply_patch substitutions use native atomic publication on the default memory backend", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/target", Buffer.from("old\n"));
  const core = fs, publish = core.publish!.bind(core);
  let publications = 0;
  t.mock.method(core as Required<typeof core>, "publish", async (...args: Parameters<NonNullable<typeof core.publish>>) => {
    publications++;
    return publish(...args);
  });
  const shell = new Shell({ fs: fs }).register(createApplyPatchCommand());
  try {
    const result = await shell.exec("result=$(apply_patch <<'PATCH'\n*** Begin Patch\n*** Update File: /target\n@@\n-old\n+new\n*** End Patch\nPATCH\n)");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(publications, 1);
    assert.equal(Buffer.from(await readFuseFile(fs, "/target")).toString(), "new\n");
    assert.equal(result.stdout, "");
  } finally { await shell.dispose(); }
});
