import { expect, it } from "vitest";
import { MemoryFileSystem } from "../src/fs/memory/index.js";
import { PythonFileSystem } from "../src/python/index.js";
import { MountFileSystem } from "../src/fs/mount/index.js";
import { ReadOnlyFileSystem } from "../src/fs/readonly/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { scopeFileSystem } from "../src/fs/scoped.js";
import { DeviceFileSystem } from "../src/fs/devices/index.js";

it("removes a Python directory tree without following a contained symlink", async () => {
  const fs = new MemoryFileSystem();
  await fs.mkdir("/temporary/nested", { recursive: true });
  await fs.writeFile("/temporary/nested/file", new Uint8Array([1]));
  await fs.writeFile("/unrelated", new Uint8Array([2]));
  await fs.symlink("/unrelated", "/temporary/link");
  const service = new PythonFileSystem( fs.fuse!, { cwd: "/" });
  try {
    await expect(service.dispatch({ op: "rmtree", args: ["/temporary"] })).resolves.toBeUndefined();
    await expect(fs.lstat("/temporary")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await fs.readFile("/unrelated")).toEqual(new Uint8Array([2]));
  } finally { await service.close(); }
});

it("refuses a replacement tree raced after Python selects its cleanup identity", async () => {
  const fs = new MemoryFileSystem();
  await fs.mkdir("/temporary");
  await fs.writeFile("/temporary/owned", new Uint8Array([1]));
  const original = fs.fuse!.lookup.bind(fs.fuse!);
  let replaced = false;
  fs.fuse!.lookup = async (parent, name, options) => {
    const stat = await original(parent, name, options);
    if (new TextDecoder().decode(name) === "temporary" && !replaced) {
      replaced = true;
      await fs.rename("/temporary", "/retained");
      await fs.mkdir("/temporary");
      await fs.writeFile("/temporary/unrelated", new Uint8Array([2]));
    }
    return stat;
  };
  const service = new PythonFileSystem( fs.fuse!, { cwd: "/" });
  try {
    await expect(service.dispatch({ op: "rmtree", args: ["/temporary"] })).rejects.toMatchObject({ code: "EAGAIN" });
    expect(await fs.readFile("/retained/owned")).toEqual(new Uint8Array([1]));
    expect(await fs.readFile("/temporary/unrelated")).toEqual(new Uint8Array([2]));
  } finally { await service.close(); }
});

it("preserves mounted, readonly, quota and scoped cleanup authority", async () => {
  const fs = new MemoryFileSystem();
  await fs.mkdir("/temporary");
  await fs.writeFile("/temporary/file", new Uint8Array([1]));
  const mount = new DeviceFileSystem(new MountFileSystem({ root: fs }));
  const readonly = new PythonFileSystem( new ReadOnlyFileSystem(mount).fuse!, { cwd: "/" });
  await expect(readonly.dispatch({ op: "rmtree", args: ["/temporary"] })).rejects.toMatchObject({ code: "EROFS" });
  await readonly.close();
  const controller = new AbortController();
  let charged = 0;
  const quota = createQuotaFuseFileSystem((mount).fuse!, { maxBytes: 1 });
  const scoped = scopeFileSystem(quota, () => { charged++; }, controller.signal);
  const service = new PythonFileSystem( scoped.fuse!, { cwd: "/" });
  try {
    await service.dispatch({ op: "rmtree", args: ["/temporary"] });
    expect(charged).toBeGreaterThanOrEqual(4);
    await quota.writeFile("/next", new Uint8Array([2]));
    await expect(quota.writeFile("/overflow", new Uint8Array([3]))).rejects.toMatchObject({ code: "ENOSPC" });
  } finally { await service.close(); }
});

it("refuses removal across a nested mount boundary", async () => {
  const fs = new MemoryFileSystem();
  await fs.mkdir("/temporary/nested", { recursive: true });
  await fs.writeFile("/temporary/owned", new Uint8Array([1]));
  const remote = new MemoryFileSystem();
  await remote.writeFile("/unrelated", new Uint8Array([2]));
  const mount = new MountFileSystem({ root: fs, mounts: { "/temporary/nested": remote } });
  const service = new PythonFileSystem( mount.fuse!, { cwd: "/" });
  try {
    await expect(service.dispatch({ op: "rmtree", args: ["/temporary"] })).rejects.toMatchObject({ code: "EBUSY" });
    expect(await remote.readFile("/unrelated")).toEqual(new Uint8Array([2]));
    expect(await fs.readFile("/temporary/owned")).toEqual(new Uint8Array([1]));
  } finally { await service.close(); }
});

it("does not substitute unchecked recursive rm when atomic cleanup is unavailable", async () => {
  const fs = new MemoryFileSystem();
  await fs.mkdir("/temporary");
  Object.defineProperty(fs.fuse!, "removeTree", { value: undefined });
  const service = new PythonFileSystem( fs.fuse!, { cwd: "/" });
  try {
    await expect(service.dispatch({ op: "rmtree", args: ["/temporary"] })).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(await fs.lstat("/temporary")).toMatchObject({ type: "directory" });
  } finally { await service.close(); }
});

it("reports atomic tree removal for the selected writable inode only", async () => {
  const memory = new MemoryFileSystem();
  await memory.mkdir('/writable');await memory.mkdir('/ancestor');
  const readonly = new ReadOnlyFileSystem(new MemoryFileSystem());
  const core = new DeviceFileSystem(new MountFileSystem({root:memory,mounts:{'/ancestor/readonly':readonly}})).fuse!;
  const service = new PythonFileSystem(core,{cwd:'/'});
  try {
    for (const [path,supported] of [['/writable',true],['/ancestor',false],['/ancestor/readonly',false],['/dev',false]] as const)
      expect(await service.dispatch({op:'rmtreeSupported',args:[path]})).toBe(supported);
  } finally { await service.close();await core.destroy(); }
});
