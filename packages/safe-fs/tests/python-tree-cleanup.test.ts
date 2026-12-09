import { mkdirFusePath, symlinkFusePath, renameFusePath } from '../src/fs/fuse-path-mutations.js';
import { writeFuseFile, statFusePath, readFuseFile } from '../src/fs/fuse-runtime.js';
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { PythonFileSystem } from "../src/python/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/index.js";

it("removes a Python directory tree without following a contained symlink", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/temporary/nested", { recursive: true });
  await writeFuseFile(fs, "/temporary/nested/file", new Uint8Array([1]));
  await writeFuseFile(fs, "/unrelated", new Uint8Array([2]));
  await symlinkFusePath(fs, "/unrelated", "/temporary/link");
  const service = new PythonFileSystem( fs, { cwd: "/" });
  try {
    await expect(service.dispatch({ op: "rmtree", args: ["/temporary"] })).resolves.toBeUndefined();
    await expect(statFusePath(fs, "/temporary", { followFinal: false })).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFuseFile(fs, "/unrelated")).toEqual(new Uint8Array([2]));
  } finally { await service.close(); }
});

it("refuses a replacement tree raced after Python selects its cleanup identity", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/temporary");
  await writeFuseFile(fs, "/temporary/owned", new Uint8Array([1]));
  const original = fs.lookup.bind(fs);
  let replaced = false;
  fs.lookup = async (parent, name, options) => {
    const stat = await original(parent, name, options);
    if (new TextDecoder().decode(name) === "temporary" && !replaced) {
      replaced = true;
      await renameFusePath(fs, "/temporary", "/retained");
      await mkdirFusePath(fs, "/temporary");
      await writeFuseFile(fs, "/temporary/unrelated", new Uint8Array([2]));
    }
    return stat;
  };
  const service = new PythonFileSystem( fs, { cwd: "/" });
  try {
    await expect(service.dispatch({ op: "rmtree", args: ["/temporary"] })).rejects.toMatchObject({ code: "EAGAIN" });
    expect(await readFuseFile(fs, "/retained/owned")).toEqual(new Uint8Array([1]));
    expect(await readFuseFile(fs, "/temporary/unrelated")).toEqual(new Uint8Array([2]));
  } finally { await service.close(); }
});

it("preserves mounted, readonly, quota and scoped cleanup authority", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/temporary");
  await writeFuseFile(fs, "/temporary/file", new Uint8Array([1]));
  const mount = createDeviceFuseFileSystem(createMountFuseFileSystem([{ path: "/", core: fs, readOnly: false }]));
  const readonly = new PythonFileSystem( createReadOnlyFuseFileSystem(mount), { cwd: "/" });
  await expect(readonly.dispatch({ op: "rmtree", args: ["/temporary"] })).rejects.toMatchObject({ code: "EROFS" });
  await readonly.close();
  const controller = new AbortController();
  let charged = 0;
  const quota = createQuotaFuseFileSystem((mount), { maxBytes: 1 });
  const scoped = scopeFuseFileSystem(quota, () => { charged++; }, controller.signal);
  const service = new PythonFileSystem( scoped, { cwd: "/" });
  try {
    await service.dispatch({ op: "rmtree", args: ["/temporary"] });
    expect(charged).toBeGreaterThanOrEqual(4);
    await writeFuseFile(quota, "/next", new Uint8Array([2]));
    await expect(writeFuseFile(quota, "/overflow", new Uint8Array([3]))).rejects.toMatchObject({ code: "ENOSPC" });
  } finally { await service.close(); }
});

it("refuses removal across a nested mount boundary", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/temporary/nested", { recursive: true });
  await writeFuseFile(fs, "/temporary/owned", new Uint8Array([1]));
  const remote = createMemoryFuseFileSystem();
  await writeFuseFile(remote, "/unrelated", new Uint8Array([2]));
  const mount = createMountFuseFileSystem([{ path: "/", core: fs, readOnly: false }, { path: "/temporary/nested", core: remote, readOnly: false }]);
  const service = new PythonFileSystem( mount, { cwd: "/" });
  try {
    await expect(service.dispatch({ op: "rmtree", args: ["/temporary"] })).rejects.toMatchObject({ code: "EBUSY" });
    expect(await readFuseFile(remote, "/unrelated")).toEqual(new Uint8Array([2]));
    expect(await readFuseFile(fs, "/temporary/owned")).toEqual(new Uint8Array([1]));
  } finally { await service.close(); }
});

it("does not substitute unchecked recursive rm when atomic cleanup is unavailable", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/temporary");
  Object.defineProperty(fs, "removeTree", { value: undefined });
  const service = new PythonFileSystem( fs, { cwd: "/" });
  try {
    await expect(service.dispatch({ op: "rmtree", args: ["/temporary"] })).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(await statFusePath(fs, "/temporary", { followFinal: false })).toMatchObject({ type: "directory" });
  } finally { await service.close(); }
});

it("reports atomic tree removal for the selected writable inode only", async () => {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, '/writable');await mkdirFusePath(memory, '/ancestor');
  const readonly = createReadOnlyFuseFileSystem(createMemoryFuseFileSystem());
  const core = createDeviceFuseFileSystem(createMountFuseFileSystem([
    { path: "/", core: memory, readOnly: false }, { path: "/ancestor/readonly", core: readonly, readOnly: false },
  ]));
  const service = new PythonFileSystem(core,{cwd:'/'});
  try {
    for (const [path,supported] of [['/writable',true],['/ancestor',false],['/ancestor/readonly',false],['/dev',false]] as const)
      expect(await service.dispatch({op:'rmtreeSupported',args:[path]})).toBe(supported);
  } finally { await service.close();await core.destroy(); }
});
