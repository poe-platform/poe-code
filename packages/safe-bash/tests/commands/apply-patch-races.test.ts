import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createApplyPatchCommand } from "../../src/commands/apply-patch/index.js";
import { createMemoryFileSystem } from "../../src/fs/memory/index.js";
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
    const backing = createMemoryFileSystem();
    await backing.mkdir("/work/sub", { recursive: true });
    await backing.mkdir("/private");
    for (const path of ["/work/sub/target", "/work/target", "/private/target"]) await backing.writeFile(path, Buffer.from("old\n"));
    let swapped = false;
    const core = backing.fuse!;
    const sub = await core.lookup((await core.lookup(core.root, Buffer.from("work"))).ino, Buffer.from("sub"));
    const view = new Proxy(core, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") return value;
        return async (...args: unknown[]) => {
          if (property === method && args[0] === sub.ino && !swapped) {
            swapped = true;
            await backing.rename("/work/sub", "/work/retired");
            await backing.symlink("/private", "/work/sub");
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
      assert.equal(Buffer.from(await backing.readFile("/private/target")).toString(), "old\n");
      assert.equal(Buffer.from(await backing.readFile("/work/retired/target")).toString(), "old\n");
      await assert.rejects(backing.lstat("/private/new"));
      await assert.rejects(backing.lstat("/private/nested"));
    } finally { await shell.dispose(); }
  });
}

test("apply_patch rejects backends without atomic publication before mutation", async () => {
  const backing = createMemoryFileSystem();
  await backing.mkdir("/work");
  const fs = new Proxy(backing.fuse!, { get(target, key) {
    if (key === "publish") return undefined;
    const value: unknown = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const shell = new Shell({ fs, cwd: "/work" }).register(createApplyPatchCommand());
  try {
    const result = await shell.exec("apply_patch", { stdin: "*** Begin Patch\n*** Add File: new\n+new\n*** End Patch\n" });
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /atomic|not supported/);
    await assert.rejects(backing.lstat("/work/new"));
  } finally { await shell.dispose(); }
});

test("apply_patch supports add, update, move and delete within retained parents", async () => {
  const fs = createMemoryFileSystem();
  await fs.mkdir("/work");
  const shell = new Shell({ fs: fs.fuse!, cwd: "/work" }).register(createApplyPatchCommand());
  try {
    for (const patch of [
      "*** Add File: sub/target\n+old\n",
      "*** Update File: sub/target\n@@\n-old\n+new\n",
      "*** Update File: sub/target\n*** Move to: nested/moved\n@@\n-new\n+moved\n",
    ]) {
      const result = await shell.exec("apply_patch", { stdin: `*** Begin Patch\n${patch}*** End Patch\n` });
      assert.equal(result.exitCode, 0, result.stderr);
    }
    assert.equal(Buffer.from(await fs.readFile("/work/nested/moved")).toString(), "moved\n");
    await assert.rejects(fs.lstat("/work/sub/target"));
    const result = await shell.exec("apply_patch", { stdin: "*** Begin Patch\n*** Delete File: nested/moved\n*** End Patch\n" });
    assert.equal(result.exitCode, 0, result.stderr);
    await assert.rejects(fs.lstat("/work/nested/moved"));
  } finally { await shell.dispose(); }
});

test("apply_patch refuses a replaced destination identity at publication", async () => {
  const backing = createMemoryFileSystem();
  await backing.mkdir("/work");
  await backing.mkdir("/private");
  for (const path of ["/work/target", "/private/target"]) await backing.writeFile(path, Buffer.from("old\n"));
  let swapped = false;
  const view: FuseFileSystem = { ...backing.fuse!,
    async publish(...args) {
      if (!swapped) {
        swapped = true;
        await backing.rm("/work/target");
        await backing.link("/private/target", "/work/target");
      }
      return backing.fuse!.publish!(...args);
    },
  };
  const shell = new Shell({ fs: view, cwd: "/work" }).register(createApplyPatchCommand());
  try {
    const result = await shell.exec("apply_patch", { stdin: "*** Begin Patch\n*** Update File: target\n@@\n-old\n+new\n*** End Patch\n" });
    assert.equal(swapped, true);
    assert.notEqual(result.exitCode, 0);
    assert.equal(Buffer.from(await backing.readFile("/private/target")).toString(), "old\n");
  } finally { await shell.dispose(); }
});

test("apply_patch substitutions use native atomic publication on the default memory backend", async t => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/target", Buffer.from("old\n"));
  const core = fs.fuse!, publish = core.publish!.bind(core);
  let publications = 0;
  t.mock.method(core as Required<typeof core>, "publish", async (...args: Parameters<NonNullable<typeof core.publish>>) => {
    publications++;
    return publish(...args);
  });
  const shell = new Shell({ fs: fs.fuse! }).register(createApplyPatchCommand());
  try {
    const result = await shell.exec("result=$(apply_patch <<'PATCH'\n*** Begin Patch\n*** Update File: /target\n@@\n-old\n+new\n*** End Patch\nPATCH\n)");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(publications, 1);
    assert.equal(Buffer.from(await fs.readFile("/target")).toString(), "new\n");
    assert.equal(result.stdout, "");
  } finally { await shell.dispose(); }
});
