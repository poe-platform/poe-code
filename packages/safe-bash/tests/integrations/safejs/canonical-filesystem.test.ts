import assert from "node:assert/strict";
import test from "node:test";
import * as canonical from "@poe-code/safe-fs";
import * as portable from "@poe-code/safe-fs/core";
import * as node from "@poe-code/safe-fs/node";
import { Budget, declareHostOperation, makeFsModule, run } from "@poe-code/safe-js";
import { standardCommands } from "../../../src/commands/index.js";
import { safeJsCommands, type SafeJsRuntime } from "../../../src/commands/safejs/index.js";
import { Shell } from "../../../src/shell/index.js";
import * as errors from "../../../src/contracts/errors.js";
import * as io from "../../../src/contracts/io.js";
import * as memory from "../../../src/fs/memory/index.js";
import * as real from "../../../src/fs/real/index.js";
import * as mounts from "../../../src/fs/mount/index.js";
import * as overlay from "../../../src/fs/overlay/index.js";
import * as readonly from "../../../src/fs/readonly/index.js";
import * as s3 from "../../../src/fs/s3/index.js";
import * as webdav from "../../../src/fs/webdav/index.js";
import { readFuseFile, writeFuseFile, mkdirFusePath, resolveFusePath, compareFuseInodes } from "@poe-code/safe-fs/core";

test("filesystem entries expose the installed native factories and neutral helpers", () => {
  for (const surface of [errors, memory, real, mounts, overlay, readonly, s3, webdav]) {
    for (const [name, value] of Object.entries(surface)) {
      assert.equal(value, Reflect.get(canonical, name), name);
    }
  }
  for (const name of ["collectBytes", "readBytes", "toByteSource"] as const) assert.equal(io[name], canonical[name], name);
  assert.equal(node.openRealFuseFileSystem, canonical.openRealFuseFileSystem);
});

test("mixed shell and canonical memory keep alias authority and exact error identity", async () => {
  const backend = memory.createMemoryFuseFileSystem(), root = canonical.createMemoryFuseFileSystem();
  await writeFuseFile(backend, "/file", new Uint8Array([1, 2, 3]));
  const view = canonical.createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/left", core: backend, readOnly: false }, { path: "/right", core: backend, readOnly: false }]);
  const left = await resolveFusePath(view, "/left/file"), right = await resolveFusePath(view, "/right/file");
  try {
    assert.equal(await compareFuseInodes(view, left.ino, view, right.ino, {}), true);
    await makeFsModule({ adapter: view }).copyFile("/left/file", "/right/file");
    assert.deepEqual(await readFuseFile(backend, "/file"), new Uint8Array([1, 2, 3]));
    await assert.rejects(readFuseFile(backend, "/missing"), error => error instanceof canonical.FsError && errors.isFsError(error, "ENOENT"));
    const reason = new canonical.FsError("EACCES");
    await assert.rejects(compareFuseInodes(view, left.ino, view, right.ino, { signal: AbortSignal.abort(reason) }), error => error === reason);
  } finally { await left.forget(); await right.forget(); await view.destroy(); await backend.destroy(); await root.destroy(); }
});

test("core and Node routes preserve canonical authority through shell wrappers", async () => {
  const backend = portable.createMemoryFuseFileSystem(), unrelated = portable.createMemoryFuseFileSystem();
  await writeFuseFile(backend, "/file", new Uint8Array([0, 255]));
  await writeFuseFile(unrelated, "/file", new Uint8Array([1]));
  const left = await resolveFusePath(backend, "/file"), right = await resolveFusePath(unrelated, "/file");
  try {
    assert.equal(await compareFuseInodes(backend, left.ino, unrelated, right.ino, {}), false);
    assert.deepEqual(await readFuseFile(backend, "/file"), new Uint8Array([0, 255]));
  } finally { await left.forget(); await right.forget(); await backend.destroy(); await unrelated.destroy(); }
});

test("published adapter factory confines aliases and preserves cancellation without native fallback", async () => {
  const backend = memory.createMemoryFuseFileSystem(), root = memory.createMemoryFuseFileSystem();
  await mkdirFusePath(backend, "/work");
  await writeFuseFile(backend, "/work/file", new Uint8Array([65]));
  const adapter = mounts.createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/safe", core: backend, readOnly: false }, { path: "/alias", core: backend, readOnly: false }]);
  const module = makeFsModule({ adapter, root: "/safe", cwd: "/safe/work" });
  try {
  assert.equal(await module.readFile("file", "utf8"), "A");
  await assert.rejects(module.readFile("/alias/work/file", "utf8"), { code: "EACCES" });
  await assert.rejects(module.writeFile("/outside", "blocked"), { code: "EACCES" });
  const reason = new Error("borrowed cancellation");
  const cancelled = makeFsModule({ adapter: backend, signal: AbortSignal.abort(reason) });
  await assert.rejects(cancelled.readFile("/work/file", "utf8"), error => error === reason);
  } finally { await adapter.destroy(); await backend.destroy(); await root.destroy(); }
});

test("actual Shell and published SDK share virtual cwd, filesystem effects and command output", async () => {
  const adapter = memory.createMemoryFuseFileSystem();
  await mkdirFusePath(adapter, "/work");
  const runtime: SafeJsRuntime<Budget> = {
    run,
    createBudget: options => new Budget(options),
    makeFsModule,
    declareHostOperation,
  };
  const shell = new Shell({ fs: adapter, cwd: "/work" });
  shell.use(standardCommands());
  shell.use(safeJsCommands({ runtime }));
  try {
    const result = await shell.exec(`printf before > file; node -e 'import * as fs from "fs"; await fs.appendFile("file", ":guest"); console.log(await fs.readFile("file", "utf8"));'; cat file`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "before:guest\nbefore:guest");
    assert.equal(new TextDecoder().decode(await readFuseFile(adapter, "/work/file")), "before:guest");
  } finally {
    await shell.dispose();
    await adapter.destroy();
  }
});
