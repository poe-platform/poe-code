import { expect, it } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { resolveFusePath, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { renameFusePath, rmdirFusePath } from "../src/fs/fuse-path-mutations.js";

for (const nested of [false, true]) for (const custom of [false, true]) {
  it("maps backing lookup and removal paths through " + (nested ? "nested mounts" : "one mount") + ", custom message=" + custom, async () => {
    const backing = createMemoryFuseFileSystem();
    const failure = new FsError("EACCES", {syscall: "provider", path: "/empty", ...(custom ? {message: "specific backend refusal"} : {})});
    const view = {...backing, async lookup() { throw failure; }, async rmdir() { throw failure; }};
    const inner = createMountFuseFileSystem([{path: "/", core: backing, readOnly: false}, {path: "/child", core: view, readOnly: false}]);
    const mounted = createMountFuseFileSystem([{path: "/", core: backing, readOnly: false}, {path: "/remote", core: nested ? inner : view, readOnly: false}]);
    const path = nested ? "/remote/child/empty" : "/remote/empty";
    try {
      for (const operation of [statFusePath, rmdirFusePath]) {
        await expect(operation(mounted, path)).rejects.toMatchObject({code: "EACCES", syscall: "provider", path, message: custom ? failure.message : new FsError("EACCES", {syscall: "provider", path}).message});
      }
      expect(failure.path).toBe("/empty");
    } finally { await mounted.destroy(); await inner.destroy(); await backing.destroy(); }
  });
}

it("maps rename operands once and preserves the provider cause and message", async () => {
  const backing = createMemoryFuseFileSystem();
  const failure = new FsError("EACCES", {syscall: "rename", path: "/from", dest: "/to", message: "backend policy"});
  const mounted = createMountFuseFileSystem([{path: "/", core: backing, readOnly: false}, {
    path: "/remote", core: {...backing, async rename() { throw failure; }}, readOnly: false,
  }]);
  try {
    await writeFuseFile(backing, "/from", Uint8Array.of(1));
    await expect(renameFusePath(mounted, "/remote/from", "/remote/to")).rejects.toMatchObject({
      code: "EACCES", path: "/remote/from", dest: "/remote/to", cause: failure, message: failure.message,
    });
  } finally { await mounted.destroy(); await backing.destroy(); }
});

for (const path of [undefined, "relative", "https://example.test/dav/empty"]) {
  it("preserves provider errors without a backing absolute path: " + String(path), async () => {
    const backing = createMemoryFuseFileSystem();
    const failure = new FsError("EACCES", {...(path === undefined ? {} : {path})});
    const mounted = createMountFuseFileSystem([{path: "/", core: backing, readOnly: false}, {
      path: "/remote", core: {...backing, async rmdir() { throw failure; }}, readOnly: false,
    }]);
    try {
      const parent = await resolveFusePath(mounted, "/remote");
      try { await expect(mounted.rmdir!(parent.ino, new TextEncoder().encode("empty"))).rejects.toBe(failure); }
      finally { await parent.forget(); }
    } finally { await mounted.destroy(); await backing.destroy(); }
  });
}

it("preserves an absolute-path FsError cancellation reason in mount dispatch", async () => {
  const backing = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const failure = new FsError("EACCES", {path: "/empty"});
  const view = {...backing, async rmdir() { controller.abort(failure); throw failure; }};
  const mounted = createMountFuseFileSystem([{path: "/", core: backing, readOnly: false}, {path: "/remote", core: view, readOnly: false}]);
  try {
    const parent = await resolveFusePath(mounted, "/remote");
    try { await expect(mounted.rmdir!(parent.ino, new TextEncoder().encode("empty"), {signal: controller.signal})).rejects.toBe(failure); }
    finally { await parent.forget(); }
  } finally { await mounted.destroy(); await backing.destroy(); }
});
