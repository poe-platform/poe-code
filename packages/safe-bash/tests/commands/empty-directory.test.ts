import { mkdirFusePath, readFuseDirectory, readFuseFile, renameFusePath, rmdirFusePath, statFusePath, symlinkFusePath, type FuseFileSystem, type FuseInode, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { FsError, type FsOptions } from "../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { standardCommands } from "../../src/commands/index.js";
import { Shell } from "../../src/shell/index.js";
import { run } from "./helpers.js";

interface RemovalHooks {
  absent?: boolean;
  beforeRemove?: (path: string, options: FsOptions) => Promise<void>;
  afterList?: (path: string) => Promise<void>;
}

async function harness(context: TestContext, hooks: RemovalHooks = {}) {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/work");
  const core = backing;
  context.after(() => core.destroy());
  const removals: { path: string; options: FsOptions }[] = [];
  const ordinary: { path: string }[] = [];
  const listings: string[] = [];
  const internalErrors: unknown[] = [];
  const pathFor = async (parent: FuseInode, name: Uint8Array) => {
    const path = new TextDecoder().decode((await core.getpath!(parent)).bytes());
    return `${path === "/" ? "" : path}/${new TextDecoder().decode(name)}`;
  };
  const filesystem: FuseFileSystem = {
    ...core,
    async rmdir(parent, name, options = {}) {
      const path = await pathFor(parent, name);
      removals.push({ path, options });
      options.signal?.throwIfAborted();
      await hooks.beforeRemove?.(path, options);
      options.signal?.throwIfAborted();
      return core.rmdir!(parent, name, options);
    },
    async unlink(parent, name, options) {
      ordinary.push({ path: await pathFor(parent, name) });
      return core.unlink!(parent, name, options);
    },
    async readdir(ino, dh, offset, count, options) {
      const path = new TextDecoder().decode((await core.getpath!(ino)).bytes());
      listings.push(path);
      const entries = await core.readdir(ino, dh, offset, count, options);
      await hooks.afterList?.(path);
      return entries;
    },
  };
  if (hooks.absent) delete filesystem.rmdir;
  return { fs: filesystem, backing, removals, ordinary, listings, internalErrors,
    onInternalError(error: unknown) { internalErrors.push(error); } };
}

function assertBackendFailure(_command: string, result: { stderr: string }, observed: Awaited<ReturnType<typeof harness>>, code: string) {
  assert.match(result.stderr, new RegExp(code, "u"));
  assert.deepEqual(observed.internalErrors, []);
}

const consumers = [
  { command: "rmdir", flags: [] },
  { command: "rm", flags: ["-d"] },
] as const;

for (const { command, flags } of consumers) {
  test(`${command} empty-directory removal rejects missing capability without fallback`, async context => {
    const observed = await harness(context, { absent: true });
    await mkdirFusePath(observed.backing, "/work/empty");
    const result = await run(command, [...flags, "empty"], { fs: observed.fs });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /ENOTSUP/u);
    assert.equal((await statFusePath(observed.backing, "/work/empty")).type, "directory");
    assert.deepEqual(observed.ordinary, []);
    assert.deepEqual(observed.listings, []);
  });

  test(`${command} uses native nonrecursive removal with the original signal`, async context => {
    const observed = await harness(context);
    const signal = new AbortController().signal;
    await mkdirFusePath(observed.backing, "/work/empty");
    const result = await run(command, [...flags, "empty"], { fs: observed.fs, signal });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(observed.removals, [{ path: "/work/empty", options: { signal } }]);
    assert.deepEqual(observed.ordinary, []);
    assert.deepEqual(observed.listings, []);
    await assert.rejects(statFusePath(observed.backing, "/work/empty"), { code: "ENOENT" });
  });

  test(`${command} preserves a child inserted after an empty observation`, async context => {
    let inserted = false;
    const observed = await harness(context, {
      beforeRemove: insert,
      afterList: insert,
    });
    async function insert(path: string) {
      if (path !== "/work/empty" || inserted) return;
      inserted = true;
      await writeFuseFile(observed.backing, "/work/empty/concurrent-child", Uint8Array.of(0, 255, 13, 10));
    }
    await mkdirFusePath(observed.backing, "/work/empty");
    assert.deepEqual(await readFuseDirectory(observed.backing, "/work/empty"), []);
    const result = await run(command, [...flags, "empty"], { fs: observed.fs, onInternalError: observed.onInternalError });
    assert.equal(inserted, true);
    assert.equal(result.exitCode, 1, "must not recursively delete the newly inserted child");
    assertBackendFailure(command, result, observed, "ENOTEMPTY");
    assert.deepEqual(await readFuseFile(observed.backing, "/work/empty/concurrent-child"), Uint8Array.of(0, 255, 13, 10));
    assert.deepEqual(observed.ordinary, []);
    assert.equal(observed.removals.length, 1);
  });

  for (const code of ["ENOTSUP", "EACCES", "EROFS", "EIO", "ENOTEMPTY"] as const) {
    test(`${command} preserves ${code} and directory contents without a fallback`, async context => {
      const observed = await harness(context, {
        async beforeRemove(path) { throw new FsError(code, { syscall: "rmdir", path }); },
      });
      await mkdirFusePath(observed.backing, "/work/empty");
      const result = await run(command, [...flags, "empty"], { fs: observed.fs, onInternalError: observed.onInternalError });
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, new RegExp(code, "u"));
      assert.deepEqual(observed.internalErrors, []);
      assert.equal((await statFusePath(observed.backing, "/work/empty")).type, "directory");
      assert.deepEqual(observed.ordinary, []);
    });
  }

  test(`${command} reports unexpected backend errors only to the host`, async context => {
    const failure = new Error("private backend detail");
    const observed = await harness(context, { async beforeRemove() { throw failure; } });
    await mkdirFusePath(observed.backing, "/work/empty");
    const result = await run(command, [...flags, "empty"], { fs: observed.fs, onInternalError: observed.onInternalError });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, `${command}: internal error\n`);
    assert.deepEqual(observed.internalErrors, [failure]);
    assert.equal((await statFusePath(observed.backing, "/work/empty")).type, "directory");
    assert.deepEqual(observed.ordinary, []);
  });

  test(`${command} rejects pre-aborted removal without entering the filesystem`, async context => {
    const observed = await harness(context);
    await mkdirFusePath(observed.backing, "/work/empty");
    const controller = new AbortController();
    const reason = new Error("pre-aborted directory removal");
    controller.abort(reason);
    await assert.rejects(run(command, [...flags, "empty"], { fs: observed.fs, signal: controller.signal }), error => error === reason);
    assert.deepEqual(observed.removals, []);
    assert.deepEqual(observed.ordinary, []);
    assert.equal((await statFusePath(observed.backing, "/work/empty")).type, "directory");
  });

  test(`${command} propagates cancellation during removal without deleting`, async context => {
    const controller = new AbortController();
    const reason = new Error("cancel in directory operation");
    const observed = await harness(context, {
      async beforeRemove(_path, options) {
        assert.equal(options.signal, controller.signal);
        controller.abort(reason);
      },
    });
    await mkdirFusePath(observed.backing, "/work/empty");
    await assert.rejects(run(command, [...flags, "empty"], { fs: observed.fs, signal: controller.signal }), error => error === reason);
    assert.equal((await statFusePath(observed.backing, "/work/empty")).type, "directory");
    assert.deepEqual(observed.ordinary, []);
  });

  for (const name of ["-leading", "a b", "a\nb", "$(touch injected);*?[x]", "quote'\\é"]) {
    test(`${command} treats ${JSON.stringify(name)} as a literal directory operand`, async context => {
      const observed = await harness(context);
      await mkdirFusePath(observed.backing, `/work/${name}`);
      const result = await run(command, [...flags, "--", name], { fs: observed.fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(observed.removals[0]?.path, `/work/${name}`);
      assert.deepEqual(await readFuseDirectory(observed.backing, "/work"), []);
      assert.deepEqual(observed.ordinary, []);
    });
  }

  test(`${command} retains a nonempty directory and reports the native filesystem error`, async context => {
    const observed = await harness(context);
    await mkdirFusePath(observed.backing, "/work/parent");
    await writeFuseFile(observed.backing, "/work/parent/child", Uint8Array.of(1));
    const result = await run(command, [...flags, "parent"], { fs: observed.fs, onInternalError: observed.onInternalError });
    assert.equal(result.exitCode, 1);
    assertBackendFailure(command, result, observed, "ENOTEMPTY");
    assert.deepEqual(await readFuseFile(observed.backing, "/work/parent/child"), Uint8Array.of(1));
    assert.deepEqual(observed.ordinary, []);
  });

  test(`${command} rejects a file substituted for the directory at removal`, async context => {
    const observed = await harness(context, {
      async beforeRemove(path) {
        await renameFusePath(observed.backing, path, "/work/original");
        await writeFuseFile(observed.backing, path, Uint8Array.of(0, 255));
      },
    });
    await mkdirFusePath(observed.backing, "/work/empty");
    const result = await run(command, [...flags, "empty"], { fs: observed.fs, onInternalError: observed.onInternalError });
    assert.equal(result.exitCode, 1);
    assertBackendFailure(command, result, observed, "ENOTDIR");
    assert.deepEqual(await readFuseFile(observed.backing, "/work/empty"), Uint8Array.of(0, 255));
    assert.equal((await statFusePath(observed.backing, "/work/original")).type, "directory");
    assert.deepEqual(observed.ordinary, []);
  });

  test(`${command} preserves filesystem traversal errors rather than normalizing them away`, async context => {
    const observed = await harness(context);
    await mkdirFusePath(observed.backing, "/work/kept");
    await writeFuseFile(observed.backing, "/work/file", Uint8Array.of(5));
    for (const [path, code] of [["missing/../kept", "ENOENT"], ["file/../kept", "ENOTDIR"]]) {
      await assert.rejects(rmdirFusePath(observed.backing, `/work/${path}`), { code });
      const removalsBefore = observed.removals.length;
      const result = await run(command, [...flags, path!], { fs: observed.fs, onInternalError: observed.onInternalError });
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, new RegExp(code!, "u"));
      assert.equal(observed.removals.length, removalsBefore);
      assert.deepEqual(observed.internalErrors, []);
      assert.equal((await statFusePath(observed.backing, "/work/kept")).type, "directory");
    }
    assert.deepEqual(observed.ordinary, []);
  });

  test(`${command} leaves symlink-parent dot traversal to the filesystem`, async context => {
    const observed = await harness(context);
    await mkdirFusePath(observed.backing, "/work/parent/child", { recursive: true });
    await mkdirFusePath(observed.backing, "/work/parent/victim");
    await mkdirFusePath(observed.backing, "/work/victim");
    await symlinkFusePath(observed.backing, "parent/child", "/work/link");
    const result = await run(command, [...flags, "link/../victim"], { fs: observed.fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(observed.removals[0]?.path, "/work/parent/victim");
    await assert.rejects(statFusePath(observed.backing, "/work/parent/victim"), { code: "ENOENT" });
    assert.equal((await statFusePath(observed.backing, "/work/victim")).type, "directory");
    assert.equal((await statFusePath(observed.backing, "/work/link", {followFinal:false})).type, "symlink");
  });

  test(`${command} protects root and rejects invalid operands without removal`, async context => {
    const observed = await harness(context);
    for (const path of ["/", "", "bad\0path"]) {
      assert.equal((await run(command, [...flags, "--", path], { fs: observed.fs })).exitCode, 1);
    }
    assert.deepEqual(observed.removals, []);
    assert.deepEqual(observed.ordinary, []);
  });
}

test("rmdir never unlinks a final symlink or file and reports missing paths", async context => {
  const observed = await harness(context);
  await mkdirFusePath(observed.backing, "/work/directory");
  await writeFuseFile(observed.backing, "/work/file", Uint8Array.of(9));
  await symlinkFusePath(observed.backing, "directory", "/work/link");
  for (const path of ["file", "link"]) {
    await assert.rejects(rmdirFusePath(observed.backing, `/work/${path}`), { code: "ENOTDIR" });
    const result = await run("rmdir", [path], { fs: observed.fs, onInternalError: observed.onInternalError });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /ENOTDIR/);
    assert.deepEqual(observed.removals, []);
    assert.deepEqual(observed.internalErrors, []);
  }
  await assert.rejects(rmdirFusePath(observed.backing, "/work/missing"), { code: "ENOENT" });
  const missing = await run("rmdir", ["missing"], { fs: observed.fs, onInternalError: observed.onInternalError });
  assert.equal(missing.exitCode, 1);
  assertBackendFailure("rmdir", missing, observed, "ENOENT");
  assert.deepEqual(observed.removals.map(({ path }) => path), ["/work/missing"]);
  assert.equal((await statFusePath(observed.backing, "/work/directory")).type, "directory");
  assert.equal((await statFusePath(observed.backing, "/work/link", {followFinal:false})).type, "symlink");
  assert.deepEqual(await readFuseFile(observed.backing, "/work/file"), Uint8Array.of(9));
  assert.deepEqual(observed.ordinary, []);
});

test("rmdir -p removes only empty parents and stops before a concurrent sibling", async context => {
  const observed = await harness(context, {
    async beforeRemove(path) {
      if (path === "/work/parent") await writeFuseFile(observed.backing, "/work/parent/sibling", Uint8Array.of(7));
    },
  });
  await mkdirFusePath(observed.backing, "/work/parent/child", { recursive: true });
  const result = await run("rmdir", ["-p", "parent/child"], { fs: observed.fs, onInternalError: observed.onInternalError });
  assert.equal(result.exitCode, 1);
  assertBackendFailure("rmdir", result, observed, "ENOTEMPTY");
  assert.deepEqual(observed.removals.map(entry => entry.path), ["/work/parent/child", "/work/parent"]);
  await assert.rejects(statFusePath(observed.backing, "/work/parent/child"), { code: "ENOENT" });
  assert.deepEqual(await readFuseFile(observed.backing, "/work/parent/sibling"), Uint8Array.of(7));
  assert.deepEqual(observed.ordinary, []);
});

test("rmdir -pv uses directory-only removal for each parent and preserves cwd", async context => {
  const observed = await harness(context);
  await mkdirFusePath(observed.backing, "/work/parent/child", { recursive: true });
  const result = await run("rmdir", ["-pv", "parent/child"], { fs: observed.fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "rmdir: removing directory, 'parent/child'\nrmdir: removing directory, 'parent'\n");
  assert.deepEqual(observed.removals.map(entry => entry.path), ["/work/parent/child", "/work/parent"]);
  assert.equal((await statFusePath(observed.backing, "/work")).type, "directory");
});

test("rm -d retains ordinary file, symlink, force and explicit recursive semantics", async context => {
  const observed = await harness(context);
  await mkdirFusePath(observed.backing, "/work/tree");
  await writeFuseFile(observed.backing, "/work/tree/file", Uint8Array.of(2));
  await writeFuseFile(observed.backing, "/work/file", Uint8Array.of(3));
  await symlinkFusePath(observed.backing, "tree", "/work/link");
  assert.equal((await run("rm", ["-d", "file", "link"], { fs: observed.fs })).exitCode, 0);
  assert.deepEqual(observed.ordinary.map(entry => entry.path), ["/work/file", "/work/link"]);
  assert.deepEqual(observed.removals, []);
  await assert.rejects(statFusePath(observed.backing, "/work/file"), { code: "ENOENT" });
  await assert.rejects(statFusePath(observed.backing, "/work/link", { followFinal: false }), { code: "ENOENT" });
  assert.deepEqual(await readFuseFile(observed.backing, "/work/tree/file"), Uint8Array.of(2));
  assert.equal((await run("rm", ["-df", "missing"], { fs: observed.fs })).exitCode, 0);
  assert.equal((await run("rm", ["-dr", "tree"], { fs: observed.fs })).exitCode, 0);
  await assert.rejects(statFusePath(observed.backing, "/work/tree"), { code: "ENOENT" });
  await assert.rejects(statFusePath(observed.backing, "/work/tree/file"), { code: "ENOENT" });
});

for (const code of ["ENOENT", "ENOTDIR", "ENOTEMPTY", "ENOTSUP", "EACCES"] as const) {
  test(`rm -df suppresses only missing paths, not ${code} capability/type errors`, async context => {
    const observed = await harness(context, {
      async beforeRemove(path) { throw new FsError(code, { syscall: "rmdir", path }); },
    });
    await mkdirFusePath(observed.backing, "/work/empty");
    const result = await run("rm", ["-df", "empty"], { fs: observed.fs });
    assert.equal(result.exitCode, code === "ENOENT" ? 0 : 1);
    if (code !== "ENOENT") assert.match(result.stderr, new RegExp(code, "u"));
    assert.equal((await statFusePath(observed.backing, "/work/empty")).type, "directory");
    assert.deepEqual(observed.ordinary, []);
  });
}

test("shell quoted directory operands use the optional primitive without evaluation", async context => {
  const observed = await harness(context);
  const name = "$(touch injected); *?";
  await mkdirFusePath(observed.backing, `/work/${name}`);
  const shell = new Shell({ fs: observed.fs, cwd: "/work" }).use(standardCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec(`rmdir -- '${name}'; printf done`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "done");
  assert.equal(observed.removals[0]?.path, `/work/${name}`);
  assert.deepEqual(await readFuseDirectory(observed.backing, "/work"), []);
});

test("rm -df does not suppress an ENOENT-shaped cancellation reason", async context => {
  const controller = new AbortController();
  const reason = new FsError("ENOENT", { message: "caller cancelled with an errno-shaped reason" });
  const observed = await harness(context, {
    async beforeRemove() { controller.abort(reason); },
  });
  await mkdirFusePath(observed.backing, "/work/empty");
  await assert.rejects(run("rm", ["-df", "empty"], { fs: observed.fs, signal: controller.signal }), error => error === reason);
  assert.equal((await statFusePath(observed.backing, "/work/empty")).type, "directory");
  assert.deepEqual(observed.ordinary, []);
});

test("rm -df reports absent capability even with force", async context => {
  const observed = await harness(context, { absent: true });
  await mkdirFusePath(observed.backing, "/work/empty");
  const result = await run("rm", ["-df", "empty"], { fs: observed.fs });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ENOTSUP/u);
  assert.equal((await statFusePath(observed.backing, "/work/empty")).type, "directory");
  assert.deepEqual(observed.ordinary, []);
});

test("rm -df tolerates actual concurrent disappearance, without recursive fallback", async context => {
  const observed = await harness(context, {
    async beforeRemove(path) { await rmdirFusePath(observed.backing, path); },
  });
  await mkdirFusePath(observed.backing, "/work/empty");
  const result = await run("rm", ["-df", "empty"], { fs: observed.fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  await assert.rejects(statFusePath(observed.backing, "/work/empty"), { code: "ENOENT" });
  assert.deepEqual(observed.ordinary, []);
});
