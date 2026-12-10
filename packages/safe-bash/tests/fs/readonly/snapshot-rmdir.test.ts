import { mkdirFusePath, rmdirFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError, createMemoryFuseFileSystem, createMountFuseFileSystem, createReadOnlyFuseFileSystem } from "../../../src/index.js";

test("readonly snapshot delegate refuses before options, path checks and delegate access without claiming the profile", async () => {
  const storage = createMemoryFuseFileSystem();
  await mkdirFusePath(storage, "/empty");
  let calls = 0;
  const backend = new Proxy(storage, {
    get(target, property) {
      if (property === "getattr") return async (...args: Parameters<typeof storage.getattr>) => ({ ...await storage.getattr(...args), snapshotRmdir: true });
      if (property === "rmdir" || property === "unlink") return async () => { calls++; assert.fail("readonly delegation"); };
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const readonly = createReadOnlyFuseFileSystem(backend);
  assert.notEqual((await readonly.getattr(readonly.root)).snapshotRmdir, true);
  const controller = new AbortController();
  controller.abort(new FsError("ENOENT"));
  for (const path of ["/empty", "/missing", "/", "\0"]) {
    await assert.rejects(readonly.rmdir!(readonly.root, Buffer.from(path), { signal: controller.signal }), { code: "EROFS" });
    await assert.rejects(readonly.rmdir!(readonly.root, Buffer.from(path), { get signal() { return assert.fail("readonly options read"); } }), { code: "EROFS" });
  }
  const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/readonly",core:readonly,readOnly:false}]);
  assert.notEqual((await statFusePath(mount, "/readonly")).snapshotRmdir, true);
  await assert.rejects(rmdirFusePath(mount, "/readonly/empty"), { code: "EROFS" });
  await assert.rejects(rmdirFusePath(mount, "/readonly/empty", { signal: controller.signal }), error => error === controller.signal.reason);
  assert.equal(calls, 0);
  assert.equal((await statFusePath(storage, "/empty")).type, "directory");
});
