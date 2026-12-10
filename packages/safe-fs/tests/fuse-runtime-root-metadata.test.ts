import assert from "node:assert/strict";
import { test } from "vitest";
import type { FuseFileSystem } from "../src/contracts/fuse.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { mkdirFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { resolveFusePath, walkFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

const bytes = (value: string) => new TextEncoder().encode(value);

test("ordinary lookups and missing publication targets do not acquire root metadata", async () => {
  const core = createMemoryFuseFileSystem();
  await writeFuseFile(core, "/file", bytes("data"));
  await mkdirFusePath(core, "/dir");
  await symlinkFusePath(core, "/file", "/link");
  let retained = 0;
  const fs: FuseFileSystem = { ...core,
    get getattr(): FuseFileSystem["getattr"] { throw new Error("unnecessary root metadata"); },
    async lookup(...args) { const entry = await core.lookup(...args); retained++; return entry; },
    async forget(ino, count) { retained -= count; await core.forget(ino, count); },
  };
  try {
    for (const path of ["/file", "/dir", "/link"]) {
      const resolved = await resolveFusePath(fs, path);
      await resolved.forget();
      assert.equal(retained, 0);
    }
    const target = await walkFusePath(fs, bytes("/dir/new"), {}, "target");
    assert.deepEqual(target.name, bytes("new"));
    await target.forget();
    assert.equal(retained, 0);
  } finally { await core.destroy(); }
});

test("root results and dot components load real root attributes", async () => {
  const core = createMemoryFuseFileSystem();
  await mkdirFusePath(core, "/dir");
  await symlinkFusePath(core, "/", "/link");
  let metadata = 0;
  const fs: FuseFileSystem = { ...core,
    async getattr(...args) { metadata++; return core.getattr(...args); },
  };
  try {
    for (const path of ["/", ".", "..", "/dir/..", "/link", "/./dir"]) {
      metadata = 0;
      const resolved = await resolveFusePath(fs, path);
      assert.equal(resolved.attr.type, "directory");
      assert.equal(metadata, 1, path);
      if (path !== "/./dir") assert.equal(resolved.ino, core.root);
      await resolved.forget();
    }
    await assert.rejects(resolveFusePath(fs, ""), { code: "ENOENT" });
  } finally { await core.destroy(); }
});

test("file roots, search permissions and confinement remain enforced", async () => {
  const core = createMemoryFuseFileSystem();
  await writeFuseFile(core, "/file", bytes("data"));
  await mkdirFusePath(core, "/dir");
  const file = await resolveFusePath(core, "/file");
  const dir = await resolveFusePath(core, "/dir");
  try {
    for (const path of ["child", ".", "..", "/"]) {
      await assert.rejects(resolveFusePath(core, path, { root: file.ino }), { code: "ENOTDIR" });
    }
    await assert.rejects(resolveFusePath(core, "/file/.."), { code: "ENOTDIR" });
    await assert.rejects(resolveFusePath(core, "..", { root: dir.ino }), { code: "EACCES" });
    await core.setattr!(core.root, { mode: 0o600 });
    for (const path of ["/file", "/missing", ".", ".."]) {
      await assert.rejects(resolveFusePath(core, path), { code: "EACCES" });
    }
  } finally { await file.forget(); await dir.forget(); await core.destroy(); }
});

test("lazy root metadata and lookup getters respect cancellation before dispatch", async () => {
  const core = createMemoryFuseFileSystem();
  const reason = new Error("cancelled by method getter");
  try {
    for (const path of ["/", ".", "/file"]) {
      const controller = new AbortController();
      let calls = 0;
      const fs: FuseFileSystem = { ...core,
        get getattr() {
          controller.abort(reason);
          return async (...args: Parameters<FuseFileSystem["getattr"]>) => { calls++; return core.getattr(...args); };
        },
        get lookup() {
          controller.abort(reason);
          return async (...args: Parameters<FuseFileSystem["lookup"]>) => { calls++; return core.lookup(...args); };
        },
      };
      await assert.rejects(resolveFusePath(fs, path, { signal: controller.signal }), error => error === reason);
      assert.equal(calls, 0);
    }
  } finally { await core.destroy(); }
});

test("cancellation after lookup releases the acquired entry without reading root metadata", async () => {
  const core = createMemoryFuseFileSystem();
  await writeFuseFile(core, "/file", bytes("data"));
  const controller = new AbortController(), reason = new Error("cancelled after lookup");
  let retained = 0, metadata = 0;
  const fs: FuseFileSystem = { ...core,
    async getattr(...args) { metadata++; return core.getattr(...args); },
    async lookup(...args) {
      const entry = await core.lookup(...args);
      retained++;
      controller.abort(reason);
      return entry;
    },
    async forget(ino, count) { retained -= count; await core.forget(ino, count); },
  };
  try {
    await assert.rejects(resolveFusePath(fs, "/file", { signal: controller.signal }), error => error === reason);
    assert.equal(retained, 0);
    assert.equal(metadata, 0);
  } finally { await core.destroy(); }
});

test("cancellation while loading a returned root retires prior child lookups", async () => {
  const core = createMemoryFuseFileSystem();
  await mkdirFusePath(core, "/dir");
  const controller = new AbortController(), reason = new Error("cancelled at returned root");
  let retained = 0, calls = 0;
  const fs: FuseFileSystem = { ...core,
    get getattr() {
      controller.abort(reason);
      return async (...args: Parameters<FuseFileSystem["getattr"]>) => { calls++; return core.getattr(...args); };
    },
    async lookup(...args) { const entry = await core.lookup(...args); retained++; return entry; },
    async forget(ino, count) { retained -= count; await core.forget(ino, count); },
  };
  try {
    await assert.rejects(resolveFusePath(fs, "/dir/..", { signal: controller.signal }), error => error === reason);
    assert.equal(retained, 0);
    assert.equal(calls, 0);
  } finally { await core.destroy(); }
});
