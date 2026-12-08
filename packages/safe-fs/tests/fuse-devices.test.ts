import { expect, it, vi } from "vitest";
import { scopeFileSystem } from "../src/fs/scoped.js";
import { MemoryFileSystem } from "../src/fs/memory/index.js";
import { createDeviceFileSystem } from "../src/fs/devices/index.js";
import { readFuseFile, readFuseFileStream, resolveFusePath } from "../src/fs/fuse-runtime.js";

const bytes = (value: string) => new TextEncoder().encode(value);

for (const name of ["zero", "random", "urandom"]) it(`bounds native /dev/${name} reads to 64 KiB`, async () => {
  const fs = createDeviceFileSystem(new MemoryFileSystem()).fuse!;
  const entry = await resolveFusePath(fs, `/dev/${name}`);
  const fh = await fs.open(entry.ino, { special: "character" });
  try {
    for (const size of [65537, 1024 * 1024, Number.MAX_SAFE_INTEGER]) {
      const result = await fs.read(entry.ino, fh, 0n, size);
      expect(result.length).toBe(65536);
      if (name === "zero") expect(result.every(value => value === 0)).toBe(true);
    }
  } finally {
    await fs.release(entry.ino, fh);
    await entry.forget();
  }
});

it("routes ordinary native reads without legacy methods and retains open files across unlink", async () => {
  const backing = new MemoryFileSystem();
  await backing.writeFile("/file", bytes("original"));
  const fs = createDeviceFileSystem(backing).fuse!;
  expect(fs).toBeDefined();
  vi.spyOn(backing, "readFile").mockImplementation(async () => { throw new Error("legacy read"); });
  expect(await readFuseFile(fs, "/file")).toEqual(bytes("original"));
  const entry = await fs.lookup(fs.root, bytes("file"));
  const handle = await fs.open(entry.ino);
  await fs.forget(entry.ino, 1);
  await backing.unlink("/file");
  expect(await fs.read(entry.ino, handle, 0n, 20)).toEqual(bytes("original"));
  await fs.release(entry.ino, handle);
  await expect(fs.read(entry.ino, handle, 0n, 1)).rejects.toMatchObject({ code: "EBADF" });
});

it("masks historical device files through aliases while keeping ordinary /dev children", async () => {
  const backing = new MemoryFileSystem();
  await backing.mkdir("/dev");
  await backing.writeFile("/dev/null", bytes("private historical bytes"));
  await backing.writeFile("/dev/sibling", bytes("sibling"));
  await backing.symlink("/dev/null", "/alias");
  await backing.symlink("/dev", "/devices");
  const fs = createDeviceFileSystem(backing).fuse!;
  expect(fs).toBeDefined();
  expect(await readFuseFile(fs, "/alias")).toEqual(new Uint8Array());
  expect(await readFuseFile(fs, "/devices/null")).toEqual(new Uint8Array());
  expect(await readFuseFile(fs, "/dev/sibling")).toEqual(bytes("sibling"));
  const chunks: Uint8Array[] = [];
  for await (const chunk of readFuseFileStream(fs, "/dev/zero", { endExclusive: 4 })) chunks.push(chunk);
  expect(chunks).toEqual([new Uint8Array(4)]);
  await expect(readFuseFile(fs, "/dev/zero", { maxBytes: 3 })).rejects.toMatchObject({ code: "EFBIG" });
  await expect(readFuseFile(fs, "/dev/null/..")).rejects.toMatchObject({ code: "ENOTDIR" });
});

it("qualifies native inodes and handles to the device view and balances virtual references", async () => {
  const memory = new MemoryFileSystem();
  await memory.writeFile("/file", bytes("x"));
  const fs = createDeviceFileSystem(memory).fuse!;
  expect(fs).toBeDefined();
  const bare = await memory.fuse!.lookup(memory.fuse!.root, bytes("file"));
  await expect(fs.getattr(bare.ino)).rejects.toMatchObject({ code: "EBADF" });
  await memory.fuse!.forget(bare.ino, 1);
  const entry = await resolveFusePath(fs, "/dev/null");
  const handle = await fs.open(entry.ino, { special: "character" });
  await entry.forget();
  expect(await fs.getattr(entry.ino, handle)).toMatchObject({ type: "character", size: 0n });
  await fs.release(entry.ino, handle);
  await expect(fs.getattr(entry.ino)).rejects.toMatchObject({ code: "EBADF" });
  const next = await resolveFusePath(fs, "/dev/null");
  expect(next.ino).not.toBe(entry.ino);
  await expect(fs.forget(next.ino, 2)).rejects.toMatchObject({ code: "EINVAL" });
  await next.forget();
});

it("retires a backing lookup acquired while cancellation wins", async () => {
  const memory = new MemoryFileSystem();
  await memory.writeFile("/file", bytes("x"));
  const backing = memory.fuse!;
  const controller = new AbortController();
  const forget = vi.fn(backing.forget.bind(backing));
  Object.defineProperty(memory, "fuse", { value: { ...backing, forget,
    async lookup(...args: Parameters<typeof backing.lookup>) {
      const entry = await backing.lookup(...args);
      controller.abort(false);
      return entry;
    },
  } });
  const fs = createDeviceFileSystem(memory).fuse!;
  await expect(fs.lookup(fs.root, bytes("file"), { signal: controller.signal })).rejects.toBe(false);
  expect(forget).toHaveBeenCalledOnce();
  expect(forget.mock.calls[0]![1]).toBe(1);
});

it("releases a backing open acquired while cancellation wins", async () => {
  const memory = new MemoryFileSystem();
  await memory.writeFile("/file", bytes("x"));
  const backing = memory.fuse!;
  const controller = new AbortController();
  const release = vi.fn(backing.release.bind(backing));
  Object.defineProperty(memory, "fuse", { value: { ...backing, release,
    async open(...args: Parameters<typeof backing.open>) {
      const fh = await backing.open(...args);
      controller.abort(0);
      return fh;
    },
  } });
  const fs = createDeviceFileSystem(memory).fuse!;
  const entry = await fs.lookup(fs.root, bytes("file"));
  await expect(fs.open(entry.ino, { signal: controller.signal })).rejects.toBe(0);
  expect(release).toHaveBeenCalledOnce();
  await fs.forget(entry.ino, 1);
  await expect(fs.getattr(entry.ino)).rejects.toMatchObject({ code: "EBADF" });
});

it("keeps an admitted inode until an in-flight open has acquired its independent hold", async () => {
  const memory = new MemoryFileSystem();
  await memory.writeFile("/file", bytes("x"));
  const backing = memory.fuse!;
  let proceed!: () => void;
  const pending = new Promise<void>(resolve => { proceed = resolve; });
  const forget = vi.fn(backing.forget.bind(backing));
  Object.defineProperty(memory, "fuse", { value: { ...backing, forget,
    async open(...args: Parameters<typeof backing.open>) { await pending; return backing.open(...args); },
  } });
  const fs = createDeviceFileSystem(memory).fuse!;
  const entry = await fs.lookup(fs.root, bytes("file"));
  const opening = fs.open(entry.ino);
  const forgetting = fs.forget(entry.ino, 1);
  await Promise.resolve();
  expect(forget).not.toHaveBeenCalled();
  proceed();
  const fh = await opening;
  await forgetting;
  expect(forget).toHaveBeenCalledOnce();
  expect(await fs.read(entry.ino, fh, 0n, 1)).toEqual(bytes("x"));
  await fs.release(entry.ino, fh);
});

it("preserves root search permission and virtual device access policy", async () => {
  const memory = new MemoryFileSystem();
  const fs = createDeviceFileSystem(memory).fuse!;
  const directory = await fs.lookup(fs.root, bytes("dev"));
  const device = await fs.lookup(directory.ino, bytes("zero"));
  await expect(fs.access(directory.ino, 2)).rejects.toMatchObject({ code: "EACCES" });
  await expect(fs.access(device.ino, 1)).rejects.toMatchObject({ code: "EACCES" });
  await expect(fs.open(device.ino)).rejects.toMatchObject({ code: "ENOTSUP" });
  await fs.forget(device.ino, 1);
  await fs.forget(directory.ino, 1);
  await memory.chmod("/", 0);
  await expect(fs.lookup(fs.root, bytes("dev"))).rejects.toMatchObject({ code: "EACCES" });
});

it("snapshots special-file authorization before deferred device open", async () => {
  const fs = createDeviceFileSystem(new MemoryFileSystem()).fuse!;
  const entry = await resolveFusePath(fs, "/dev/zero");
  const options: { special?: "character" } = {};
  const opening = fs.open(entry.ino, options);
  options.special = "character";
  await expect(opening).rejects.toMatchObject({ code: "ENOTSUP" });
  await entry.forget();
});

it("destroy retires owned device resources without closing the borrowed backend", async () => {
  const memory = new MemoryFileSystem();
  await memory.writeFile("/file", bytes("native"));
  const raw = memory.fuse!, backingDestroy = vi.spyOn(raw, "destroy");
  const independent = await raw.lookup(raw.root, bytes("file"));
  const fs = createDeviceFileSystem(memory).fuse!;
  const entry = await fs.lookup(fs.root, bytes("file"));
  const fh = await fs.open(entry.ino);
  await memory.unlink("/file");
  const closing = fs.destroy();
  expect(fs.destroy()).toBe(closing);
  await expect(fs.getattr(fs.root)).rejects.toMatchObject({ code: "EBADF" });
  await closing;
  expect(backingDestroy).not.toHaveBeenCalled();
  await expect(raw.getattr(independent.ino)).resolves.toMatchObject({ size: 6n });
  await expect(fs.read(entry.ino, fh, 0n, 1)).rejects.toMatchObject({ code: "EBADF" });
  await expect(fs.forget(entry.ino, 1)).rejects.toMatchObject({ code: "EBADF" });
  await raw.forget(independent.ino, 1);
  await expect(raw.getattr(independent.ino)).rejects.toMatchObject({ code: "EBADF" });
});

it("destroy waits for an admitted backing lookup then retires its late result", async () => {
  const memory = new MemoryFileSystem();
  await memory.writeFile("/file", bytes("native"));
  const raw = memory.fuse!;
  let entered!: () => void, proceed!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { proceed = resolve; });
  const forget = vi.fn(raw.forget.bind(raw));
  Object.defineProperty(memory, "fuse", { value: { ...raw, forget,
    async lookup(...args: Parameters<typeof raw.lookup>) {
      const result = await raw.lookup(...args);
      entered();
      await gate;
      return result;
    },
  } });
  const fs = createDeviceFileSystem(memory).fuse!;
  const lookup = fs.lookup(fs.root, bytes("file"));
  await ready;
  let settled = false;
  const closing = fs.destroy().then(() => { settled = true; });
  await Promise.resolve();
  expect(settled).toBe(false);
  proceed();
  await lookup;
  await closing;
  expect(forget).toHaveBeenCalledOnce();
});

it("virtual device lookup rejects dot names like every native backend", async () => {
  const fs = createDeviceFileSystem(new MemoryFileSystem()).fuse!;
  const entry = await fs.lookup(fs.root, bytes("dev"));
  for (const name of [".", ".."]) {
    await expect(fs.lookup(entry.ino, bytes(name))).rejects.toMatchObject({ code: "EINVAL" });
  }
  await fs.forget(entry.ino, 1);
});

it("destroy drains admitted reads before releasing their backing handles", async () => {
  const memory = new MemoryFileSystem();
  await memory.writeFile("/file", bytes("native"));
  const raw = memory.fuse!;
  let entered!: () => void, proceed!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { proceed = resolve; });
  const release = vi.fn(raw.release.bind(raw));
  Object.defineProperty(memory, "fuse", { value: { ...raw, release,
    async read(...args: Parameters<typeof raw.read>) { entered(); await gate; return raw.read(...args); },
  } });
  const fs = createDeviceFileSystem(memory).fuse!;
  const entry = await fs.lookup(fs.root, bytes("file"));
  const fh = await fs.open(entry.ino);
  const read = fs.read(entry.ino, fh, 0n, 6);
  await ready;
  const closing = fs.destroy();
  await Promise.resolve();
  expect(release).not.toHaveBeenCalled();
  proceed();
  expect(await read).toEqual(bytes("native"));
  await closing;
  expect(release).toHaveBeenCalledOnce();
});

it("destroy attempts every owned cleanup and memoizes the first failure", async () => {
  const memory = new MemoryFileSystem();
  await memory.writeFile("/file", bytes("native"));
  const raw = memory.fuse!, reason = new Error("release failed after retirement");
  const forget = vi.fn(raw.forget.bind(raw));
  Object.defineProperty(memory, "fuse", { value: { ...raw, forget,
    async release(...args: Parameters<typeof raw.release>) { await raw.release(...args); throw reason; },
  } });
  const fs = createDeviceFileSystem(memory).fuse!;
  const entry = await fs.lookup(fs.root, bytes("file"));
  await fs.lookup(fs.root, bytes("file"));
  await fs.open(entry.ino);
  await memory.unlink("/file");
  const closing = fs.destroy();
  await expect(closing).rejects.toBe(reason);
  expect(fs.destroy()).toBe(closing);
  expect(forget).toHaveBeenCalledOnce();
  expect(forget.mock.calls[0]![1]).toBe(2);
  await expect(raw.getattr(forget.mock.calls[0]![0])).rejects.toMatchObject({ code: "EBADF" });
});

it("failed intermediate cleanup retires the child that lookup never returned", async () => {
  const memory = new MemoryFileSystem();
  await memory.mkdir("/dev");
  await memory.writeFile("/dev/x", bytes("native"));
  const raw = memory.fuse!;
  let directory: Parameters<typeof raw.forget>[0] | undefined;
  let child: Parameters<typeof raw.forget>[0] | undefined;
  const reason = new Error("directory retirement failed after settlement");
  Object.defineProperty(memory, "fuse", { value: { ...raw,
    async lookup(...args: Parameters<typeof raw.lookup>) {
      const entry = await raw.lookup(...args);
      if (new TextDecoder().decode(args[1]) === "dev") directory = entry.ino;
      if (new TextDecoder().decode(args[1]) === "x") child = entry.ino;
      return entry;
    },
    async forget(...args: Parameters<typeof raw.forget>) {
      await raw.forget(...args);
      if (args[0] === directory) throw reason;
    },
  } });
  const device = createDeviceFileSystem(memory);
  const core = scopeFileSystem(device, () => {}, new AbortController().signal).fuse!;
  await expect(readFuseFile(core, "/dev/x")).rejects.toBe(reason);
  await core.destroy();
  expect(child).toBeDefined();
  await expect(raw.getattr(child!)).rejects.toMatchObject({ code: "EBADF" });
});

for (const operation of ["lookup", "open"] as const) {
  it(`device destroy reports failed internal ${operation} retirement while preserving the abort reason`, async () => {
    const memory = new MemoryFileSystem();
    await memory.writeFile("/file", bytes("native"));
    const raw = memory.fuse!;
    const controller = new AbortController();
    const failure = new Error("retired but acknowledgement failed");
    const cleanup = operation === "lookup" ? "forget" : "release";
    const retire = vi.fn(async (...args: never[]) => {
      await Reflect.apply(raw[cleanup], raw, args);
      throw failure;
    });
    let acquired: Parameters<typeof raw.getattr>[0] | undefined;
    Object.defineProperty(memory, "fuse", { value: { ...raw,
      [cleanup]: retire,
      [operation]: async (...args: never[]) => {
        const value = await Reflect.apply(raw[operation], raw, args);
        if (operation === "lookup") acquired = value.ino;
        controller.abort(false);
        return value;
      },
    } });
    const fs = createDeviceFileSystem(memory).fuse!;
    let held: Awaited<ReturnType<typeof fs.lookup>> | undefined;
    if (operation === "open") held = await fs.lookup(fs.root, bytes("file"));
    const pending = operation === "lookup"
      ? fs.lookup(fs.root, bytes("file"), { signal: controller.signal })
      : fs.open(held!.ino, { signal: controller.signal });
    await expect(pending).rejects.toBe(false);
    const closing = fs.destroy();
    await expect(closing).rejects.toBe(failure);
    expect(fs.destroy()).toBe(closing);
    expect(retire).toHaveBeenCalledOnce();
    if (acquired) await expect(raw.getattr(acquired)).rejects.toMatchObject({ code: "EBADF" });
    await raw.destroy();
  });
}
