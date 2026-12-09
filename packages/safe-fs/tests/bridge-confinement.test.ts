import { mkdirFusePath, writeFuseFile, readFuseDirectory, statFusePath, readFuseFile, symlinkFusePath, realpathFusePath } from '@poe-code/safe-fs/core';
import { Buffer } from "node:buffer";
import { describe, expect, it, vi } from "vitest";
import {
  createFsBridge,
  FsError,
  createMemoryFuseFileSystem,
  createMountFuseFileSystem,
  createOverlayFuseFileSystem,
  createReadOnlyFuseFileSystem
} from "../src/core.js";
import type { FuseFileSystem, FsBridgeCodec } from "../src/core.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";

const codec: FsBridgeCodec = {
  isEncoding: Buffer.isEncoding,
  encode(text, encoding) {
    return Buffer.from(text, encoding as BufferEncoding);
  },
  decode(bytes, encoding) {
    return Buffer.from(bytes).toString(encoding as BufferEncoding);
  }
};
type Bridge = ReturnType<typeof createNodeFsBridge> | ReturnType<typeof createFsBridge>;
const operations: ReadonlyArray<
  readonly [string, (bridge: Bridge, path: string) => Promise<unknown>]
> = [
  ["readFile", (bridge, path) => bridge.readFile(path)],
  ["writeFile", (bridge, path) => bridge.writeFile(path, "changed")],
  ["appendFile", (bridge, path) => bridge.appendFile(path, "changed")],
  ["stat", (bridge, path) => bridge.stat(path)],
  ["lstat", (bridge, path) => bridge.lstat(path)],
  ["readdir", (bridge, path) => bridge.readdir(path)],
  ["mkdir", (bridge, path) => bridge.mkdir(path, { recursive: true })],
  ["access", (bridge, path) => bridge.access(path)],
  ["rm", (bridge, path) => bridge.rm(path, { recursive: true, force: true })],
  ["rmdir", (bridge, path) => bridge.rmdir(path)],
  ["rename source", (bridge, path) => bridge.rename(path, "new")],
  ["rename destination", (bridge, path) => bridge.rename("file", path)],
  ["copyFile source", (bridge, path) => bridge.copyFile(path, "new")],
  ["copyFile destination", (bridge, path) => bridge.copyFile("file", path)],
  ["cp source", (bridge, path) => bridge.cp(path, "new", { recursive: true })],
  ["cp destination", (bridge, path) => bridge.cp("file", path)],
  ["readlink", (bridge, path) => bridge.readlink(path)],
  ["realpath", (bridge, path) => bridge.realpath(path)],
  ["mkdtemp", (bridge, path) => bridge.mkdtemp(path)],
  ["symlink path", (bridge, path) => bridge.symlink("file", path)],
  ["symlink target", (bridge, path) => bridge.symlink(path, "new-link")],
  ["link source", (bridge, path) => bridge.link(path, "new-link")],
  ["link destination", (bridge, path) => bridge.link("file", path)],
  ["chmod", (bridge, path) => bridge.chmod(path, 0o600)],
  ["utimes", (bridge, path) => bridge.utimes(path, 1, 2)],
  ["truncate", (bridge, path) => bridge.truncate(path)]
];

async function files() {
  const filesystem = createMemoryFuseFileSystem();
  await mkdirFusePath(filesystem, "/work/sub", { recursive: true });
  await mkdirFusePath(filesystem, "/outside");
  await mkdirFusePath(filesystem, "/work-sibling");
  for (const path of ["/work/file", "/outside/file", "/work-sibling/file"]) {
    await writeFuseFile(filesystem, path, new TextEncoder().encode(path));
  }
  return filesystem;
}

describe.each([false, true])("bridge cwd confinement (node=%s)", (node) => {
  function bridge(filesystem: FuseFileSystem, cwd = "/work", signal?: AbortSignal): Bridge {
    const options = { cwd, ...(signal === undefined ? {} : { signal }) };
    return node
      ? createNodeFsBridge((filesystem), options)
      : createFsBridge((filesystem), { codec, ...options });
  }

  it("checks the generated mkdtemp name before creating a root-prefix sibling", async () => {
    const filesystem = await files();
    const before = await readFuseDirectory(filesystem, "/");
    const mkdir = vi.spyOn(filesystem, "mkdir");
    await expect(bridge(filesystem).mkdtemp("/work")).rejects.toMatchObject({ code: "EACCES" });
    expect(mkdir).not.toHaveBeenCalled();
    expect(await readFuseDirectory(filesystem, "/")).toEqual(before);
  });

  it("preserves the trailing separator of a contained mkdtemp prefix", async () => {
    const filesystem = await files();
    const mkdir = vi.spyOn(filesystem, "mkdir");
    const created = await bridge(filesystem).mkdtemp("/work/");
    expect(typeof created).toBe("string");
    expect((created as string).startsWith("/work/")).toBe(true);
    expect(mkdir).toHaveBeenCalledTimes(1);
    expect(new TextDecoder().decode(mkdir.mock.calls[0]![1])).toBe((created as string).slice("/work/".length));
    expect((await statFusePath(filesystem, created as string)).type).toBe("directory");
  });

  it.each(operations)(
    "denies %s outside both operands before any backing IO",
    async (_name, invoke) => {
      const filesystem = await files();
      const calls = ["lookup", "getattr", "read", "write", "readdir", "mkdir", "unlink", "rmdir", "rename", "create", "access", "readlink", "symlink", "link", "setattr"] as const;
      const spies = calls.map((method) => vi.spyOn(filesystem, method));
      try {
        for (const path of [
          "/outside/file",
          "../outside/file",
          "/work-sibling/file",
          "sub/../../outside/file",
          "/work/../work/file",
          "/outside/../work/file"
        ]) {
          await expect(invoke(bridge(filesystem), path)).rejects.toMatchObject({ code: "EACCES" });
          for (const spy of spies) expect(spy).not.toHaveBeenCalled();
        }
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    }
  );

  it("keeps bounded absolute and normalized relative paths, shared writes and recursive creation", async () => {
    const filesystem = await files();
    const confined = bridge(filesystem, "/work//.");
    expect(await confined.readFile("/work/file", "utf8")).toBe("/work/file");
    expect(await confined.readFile("sub/.././file", "utf8")).toBe("/work/file");
    await confined.mkdir("new/deep", { recursive: true });
    await confined.writeFile("new/deep/file", "inside");
    expect(new TextDecoder().decode(await readFuseFile(filesystem, "/work/new/deep/file"))).toBe(
      "inside"
    );
    expect(await confined.realpath("new/../file")).toBe("/work/file");
    await expect(confined.readFile("/file")).rejects.toMatchObject({ code: "EACCES" });
  });

  it("keeps the default whole virtual root, without inventing a second virtual namespace", async () => {
    const filesystem = await files();
    const whole = node ? createNodeFsBridge((filesystem)) : createFsBridge((filesystem), { codec });
    expect(await whole.readFile("/outside/file", "utf8")).toBe("/outside/file");
    expect(await bridge(filesystem, "/").readFile("work/../outside/file", "utf8")).toBe(
      "/outside/file"
    );
  });

  it("follows contained links but denies escaping, dangling and link-before-parent traversal", async () => {
    const filesystem = await files();
    await symlinkFusePath(filesystem, "/outside", "/work/escape");
    await symlinkFusePath(filesystem, "../outside/missing", "/work/dangling");
    await symlinkFusePath(filesystem, "/work", "/work/up");
    await symlinkFusePath(filesystem, "sub", "/work/inside");
    const confined = bridge(filesystem);
    const read = vi.spyOn(filesystem, "read");
    const write = vi.spyOn(filesystem, "write");
    try {
      for (const path of ["escape/file", "escape/../file", "up/../outside/file", "dangling"]) {
        await expect(confined.readFile(path)).rejects.toMatchObject({ code: "EACCES" });
        await expect(confined.writeFile(path, "denied")).rejects.toMatchObject({ code: "EACCES" });
      }
      expect(read).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();
      expect(await confined.readFile("inside/../file", "utf8")).toBe("/work/file");
      expect((await confined.lstat("escape")).isSymbolicLink()).toBe(true);
      expect(await confined.readlink("escape")).toBe("/outside");
      await confined.rm("escape");
      expect(new TextDecoder().decode(await readFuseFile(filesystem, "/outside/file"))).toBe(
        "/outside/file"
      );
      await confined.symlink("../file", "sub/relative");
      expect(await confined.readFile("sub/relative", "utf8")).toBe("/work/file");
      await expect(confined.symlink("../../outside/file", "sub/bad")).rejects.toMatchObject({
        code: "EACCES"
      });
    } finally {
      read.mockRestore();
      write.mockRestore();
    }
  });

  it("checks both resolved copy/rename/link operands before mutation", async () => {
    const filesystem = await files();
    await symlinkFusePath(filesystem, "/outside", "/work/link");
    const confined = bridge(filesystem);
    const mutations = [
      vi.spyOn(filesystem, "create"),
      vi.spyOn(filesystem, "rename"),
      vi.spyOn(filesystem, "link")
    ];
    try {
      for (const invoke of [
        () => confined.copyFile("file", "link/new"),
        () => confined.rename("file", "link/new"),
        () => confined.link("file", "link/new")
      ]) {
        await expect(invoke()).rejects.toMatchObject({ code: "EACCES" });
      }
      for (const mutation of mutations) expect(mutation).not.toHaveBeenCalled();
    } finally {
      for (const mutation of mutations) mutation.mockRestore();
    }
  });

  it("refuses a symlink cwd rather than rebasing authority to its target", async () => {
    const filesystem = await files();
    await symlinkFusePath(filesystem, "/outside", "/alias");
    const read = vi.spyOn(filesystem, "read");
    try {
      await expect(bridge(filesystem, "/alias").readFile("file")).rejects.toMatchObject({
        code: "EACCES"
      });
      expect(read).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
    }
  });

  it("fails closed when link inspection or canonical paths cannot establish containment", async () => {
    const filesystem = await files();
    await symlinkFusePath(filesystem, "/outside/file", "/work/link");
    filesystem.readlink = async () => { throw new FsError("ENOTSUP"); };
    await expect(bridge(filesystem).readFile("link")).rejects.toMatchObject({ code: "ENOTSUP" });
    const other = await files();
    const canonical = vi.spyOn(other, "lookup").mockRejectedValue(new FsError("EACCES"));
    const read = vi.spyOn(other, "read");
    try {
      await expect(bridge(other).readFile("file")).rejects.toMatchObject({ code: "EACCES" });
      expect(read).not.toHaveBeenCalled();
    } finally {
      canonical.mockRestore();
      read.mockRestore();
    }
  });

  it("keeps readonly, mounted and overlay adapters portable and confined", async () => {
    const lower = await files();
    const upper = createMemoryFuseFileSystem();
    const overlay = createOverlayFuseFileSystem({ lower, upper });
    const mounted = createMountFuseFileSystem([{path: '/', core: createMemoryFuseFileSystem(), readOnly: false}, {path: "/work", core: overlay, readOnly: false}]);
    const confined = bridge(mounted);
    expect(await confined.readFile("work/file", "utf8")).toBe("/work/file");
    await confined.writeFile("new", "upper");
    expect(new TextDecoder().decode(await readFuseFile(upper, "/new"))).toBe("upper");
    await expect(
      bridge(createReadOnlyFuseFileSystem(lower)).writeFile("file", "no")
    ).rejects.toMatchObject({ code: "EROFS" });
    await expect(confined.readFile("../outside/file")).rejects.toMatchObject({ code: "EACCES" });
  });

  it("keeps borrowed abort priority over a denied path with no backing IO", async () => {
    const filesystem = await files();
    const controller = new AbortController();
    const reason = { stop: true };
    controller.abort(reason);
    const stat = vi.spyOn(filesystem, "getattr");
    try {
      await expect(
        bridge(filesystem, "/work", controller.signal).readFile("../outside/file")
      ).rejects.toMatchObject({ name: "AbortError", code: "ABORT_ERR" });
      await expect(
        bridge(filesystem).writeFile("../outside/file", "no", { signal: controller.signal })
      ).rejects.toMatchObject({ code: "ABORT_ERR" });
      expect(stat).not.toHaveBeenCalled();
      expect(controller.signal.reason).toBe(reason);
    } finally {
      stat.mockRestore();
    }
  });

  it("treats backslashes as virtual filename characters, not parent separators", async () => {
    const filesystem = await files();
    const confined = bridge(filesystem);
    await confined.writeFile("..\\outside", "literal");
    expect(new TextDecoder().decode(await readFuseFile(filesystem, "/work/..\\outside"))).toBe(
      "literal"
    );
    expect(await confined.readFile("..\\outside", "utf8")).toBe("literal");
    await expect(confined.writeFile("/work\\..\\outside", "no")).rejects.toMatchObject({
      code: "EACCES"
    });
    await expect(confined.writeFile("../outside\\file", "no")).rejects.toMatchObject({
      code: "EACCES"
    });
    expect(new TextDecoder().decode(await readFuseFile(filesystem, "/outside/file"))).toBe(
      "/outside/file"
    );
  });

  it("enforces containment during readonly metadata operations", async () => {
    const filesystem = await files();
    await symlinkFusePath(filesystem, "/outside/file", "/work/escape");
    const confined = bridge(createReadOnlyFuseFileSystem(filesystem));
    expect((await confined.lstat("escape")).isSymbolicLink()).toBe(true);
    expect(await confined.readlink("escape")).toBe("/outside/file");
    expect(await confined.readdir(".")).toContain("escape");
    await expect(confined.stat("escape")).rejects.toMatchObject({ code: "EACCES" });
    await expect(confined.realpath("escape")).rejects.toMatchObject({ code: "EACCES" });
    await expect(confined.access("escape")).rejects.toMatchObject({ code: "EACCES" });
    await expect(confined.writeFile("file", "no")).rejects.toMatchObject({ code: "EROFS" });
  });

  it("keeps missing-parent, terminal-dot and symlink-loop failures without effects", async () => {
    const filesystem = await files();
    await symlinkFusePath(filesystem, "/outside", "/work/escape");
    await symlinkFusePath(filesystem, "cycle", "/work/cycle");
    const confined = bridge(filesystem);
    const write = vi.spyOn(filesystem, "write");
    try {
      await expect(confined.writeFile("missing/../escape/file", "no")).rejects.toMatchObject({
        code: "ENOENT"
      });
      await expect(confined.writeFile("cycle", "no")).rejects.toMatchObject({ code: "ELOOP" });
      expect(write).not.toHaveBeenCalled();
      await expect(confined.rm("sub/..", { recursive: true })).rejects.toMatchObject({
        code: "EINVAL"
      });
      expect(await confined.readFile("file", "utf8")).toBe("/work/file");
      await expect(confined.stat("file/.")).rejects.toMatchObject({ code: "ENOTDIR" });
    } finally {
      write.mockRestore();
    }
  });

  it("refuses recursive creation of a missing ancestor outside the boundary without effects", async () => {
    const filesystem = createMemoryFuseFileSystem();
    const confined = bridge(filesystem, "/new/root");
    const mkdir = vi.spyOn(filesystem, "mkdir");
    await expect(confined.mkdir("nested", { recursive: true })).rejects.toMatchObject({
      code: "EACCES"
    });
    expect(mkdir).not.toHaveBeenCalled();
    expect(await readFuseDirectory(filesystem, "/")).toEqual([]);
  });

  it("permits recursive creation inside a missing boundary only with a verified existing parent", async () => {
    const filesystem = createMemoryFuseFileSystem();
    await mkdirFusePath(filesystem, "/new");
    const confined = bridge(filesystem, "/new/root");
    expect(await confined.mkdir("nested", { recursive: true })).toBe("/new/root");
    await confined.writeFile("nested/file", "created");
    expect(await confined.readFile("nested/file", "utf8")).toBe("created");
  });

  it("rejects missing-boundary creation through a symlink parent", async () => {
    const filesystem = createMemoryFuseFileSystem();
    await mkdirFusePath(filesystem, "/elsewhere");
    await symlinkFusePath(filesystem, "/elsewhere", "/new");
    await expect(bridge(filesystem, "/new/root").mkdir("nested", { recursive: true }))
      .rejects.toMatchObject({ code: "EACCES" });
    expect(await readFuseDirectory(filesystem, "/elsewhere")).toEqual([]);
  });

  it.each<readonly [string, (confined: Bridge) => Promise<unknown>]>([
    ["read file link", (confined) => confined.readFile("link", "utf8")],
    ["write file link", (confined) => confined.writeFile("link", "escaped")],
    ["copy source", (confined) => confined.copyFile("dir/file", "copy")],
    ["copy existing destination", (confined) => confined.copyFile("file", "dir/file")],
    ["copy missing destination", (confined) => confined.copyFile("file", "dir/new")],
    ["rename source", (confined) => confined.rename("dir/file", "moved")],
    ["rename existing destination", (confined) => confined.rename("file", "dir/file")],
    ["rename missing destination", (confined) => confined.rename("file", "dir/new")],
    ["hardlink source", (confined) => confined.link("dir/file", "hard")],
    ["hardlink destination", (confined) => confined.link("file", "dir/new")],
    ["symlink target", (confined) => confined.symlink("dir/file", "new-link")],
    ["symlink destination", (confined) => confined.symlink("file", "dir/new-link")],
    ["recursive directory", (confined) => confined.mkdir("dir/new/deep", { recursive: true })],
    ["metadata through directory link", (confined) => confined.lstat("dir/file")],
    ["remove through directory link", (confined) => confined.rm("dir/file")]
  ])("rejects mount-relative absolute target disagreement before %s", async (_name, invoke) => {
    const backend = createMemoryFuseFileSystem();
    await mkdirFusePath(backend, "/work");
    await mkdirFusePath(backend, "/mnt/work", { recursive: true });
    await writeFuseFile(backend, "/work/file", new TextEncoder().encode("decoy"));
    await writeFuseFile(backend, "/mnt/work/file", new TextEncoder().encode("outside"));
    await symlinkFusePath(backend, "/mnt/work/file", "/work/link");
    await symlinkFusePath(backend, "/mnt/work", "/work/dir");
    const mounted = createMountFuseFileSystem([{path: '/', core: createMemoryFuseFileSystem(), readOnly: false}, {path: "/mnt", core: backend, readOnly: false}]);
    expect(await realpathFusePath(mounted, "/mnt/work/link")).toBe("/mnt/mnt/work/file");
    const methods = ["read", "write", "create", "rename", "link", "symlink", "mkdir", "unlink", "rmdir"] as const;
    const effects = methods.map((method) => vi.spyOn(backend, method));
    const confined = bridge(mounted, "/mnt/work");
    await expect(invoke(confined)).rejects.toMatchObject({ code: "EACCES" });
    for (const effect of effects) expect(effect).not.toHaveBeenCalled();
    expect(new TextDecoder().decode(await readFuseFile(backend, "/work/file"))).toBe("decoy");
    expect(new TextDecoder().decode(await readFuseFile(backend, "/mnt/work/file"))).toBe("outside");
    await expect(statFusePath(backend, "/mnt/work/new")).rejects.toMatchObject({ code: "ENOENT" });
    expect((await confined.lstat("link")).isSymbolicLink()).toBe(true);
    expect(await confined.readlink("link")).toBe("/mnt/work/file");
  });

  it("keeps genuine contained mounted relative links and parent-checked creation", async () => {
    const backend = createMemoryFuseFileSystem();
    await mkdirFusePath(backend, "/work/sub", { recursive: true });
    await writeFuseFile(backend, "/work/file", new TextEncoder().encode("inside"));
    await writeFuseFile(backend, "/work/sub/new", new TextEncoder().encode("existing"));
    await symlinkFusePath(backend, "file", "/work/link");
    await symlinkFusePath(backend, "sub", "/work/dir");
    const mounted = createMountFuseFileSystem([{path: '/', core: createMemoryFuseFileSystem(), readOnly: false}, {path: "/mnt", core: backend, readOnly: false}]);
    const confined = bridge(mounted, "/mnt/work");
    expect(await confined.readFile("link", "utf8")).toBe("inside");
    await confined.copyFile("file", "dir/new");
    await confined.rename("dir/new", "dir/moved");
    expect(await confined.readFile("dir/moved", "utf8")).toBe("inside");
    await confined.mkdir("sub/deep/new", { recursive: true });
    expect((await statFusePath(backend, "/work/sub/deep/new")).type).toBe("directory");
  });

  it("uses the shared mount-local absolute symlink semantics within the grant", async () => {
    const backend = createMemoryFuseFileSystem();
    await mkdirFusePath(backend, "/work");
    await mkdirFusePath(backend, "/mnt/work", { recursive: true });
    await writeFuseFile(backend, "/work/file", new TextEncoder().encode("decoy"));
    await writeFuseFile(backend, "/mnt/work/file", new TextEncoder().encode("different"));
    await symlinkFusePath(backend, "/mnt/work/file", "/work/link");
    const mounted = createMountFuseFileSystem([{path: '/', core: createMemoryFuseFileSystem(), readOnly: false}, {path: "/mnt", core: backend, readOnly: false}]);
    await expect(bridge(mounted, "/mnt").readFile("work/link", "utf8")).resolves.toBe("different");

  });

  it("does not infer canonical authority through an existing dangling link", async () => {
    const filesystem = await files();
    const confined = bridge(filesystem);
    await confined.symlink("missing/file", "dangling-inside");
    const write = vi.spyOn(filesystem, "write");
    await expect(confined.writeFile("dangling-inside", "denied")).rejects.toMatchObject({
      code: "ENOENT"
    });
    expect(write).not.toHaveBeenCalled();
    expect((await confined.lstat("dangling-inside")).isSymbolicLink()).toBe(true);
  });

  it("refuses confined absolute link creation after lexical checks without metadata or mutation", async () => {
    const filesystem = await files();
    const confined = bridge(filesystem);
    const symlink = vi.spyOn(filesystem, "symlink");
    const realpath = vi.spyOn(filesystem, "lookup");
    const lstat = vi.spyOn(filesystem, "getattr");
    for (const target of ["/work/file", "/work/missing"]) {
      await expect(confined.symlink(target, "absolute")).rejects.toMatchObject({ code: "ENOTSUP" });
    }
    await expect(confined.symlink("/outside/file", "outside-target")).rejects.toMatchObject({
      code: "EACCES"
    });
    await expect(confined.symlink("/work/file", "/outside/link")).rejects.toMatchObject({
      code: "EACCES"
    });
    expect(symlink).not.toHaveBeenCalled();
    expect(realpath).not.toHaveBeenCalled();
    expect(lstat).not.toHaveBeenCalled();
    await confined.symlink("file", "relative");
    expect(await confined.readlink("relative")).toBe("file");
    expect(await confined.readFile("relative", "utf8")).toBe("/work/file");
    await symlinkFusePath(filesystem, "/work/file", "/work/existing-absolute");
    expect(await confined.readFile("existing-absolute", "utf8")).toBe("/work/file");
  });

  it("does not create a mount-local absolute target outside cwd or rewrite whole-namespace targets", async () => {
    const backend = createMemoryFuseFileSystem();
    await mkdirFusePath(backend, "/work");
    await mkdirFusePath(backend, "/mnt/work", { recursive: true });
    await writeFuseFile(backend, "/work/file", new TextEncoder().encode("decoy"));
    await writeFuseFile(backend, "/mnt/work/file", new TextEncoder().encode("outside"));
    const mounted = createMountFuseFileSystem([{path: '/', core: createMemoryFuseFileSystem(), readOnly: false}, {path: "/mnt", core: backend, readOnly: false}]);
    const symlink = vi.spyOn(backend, "symlink");
    await expect(
      bridge(mounted, "/mnt/work").symlink("/mnt/work/file", "new-link")
    ).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(symlink).not.toHaveBeenCalled();
    await expect(statFusePath(backend, "/work/new-link", { followFinal: false })).rejects.toMatchObject({ code: "ENOENT" });
    const whole = node ? createNodeFsBridge((mounted)) : createFsBridge((mounted), { codec });
    await whole.symlink("/mnt/work/file", "/mnt/work/default-link");
    expect(await whole.readlink("/mnt/work/default-link")).toBe("/mnt/work/file");
    expect(await whole.realpath("/mnt/work/default-link")).toBe("/mnt/mnt/work/file");
    expect(await whole.readFile("/mnt/work/default-link", "utf8")).toBe("outside");
  });

  it.each(["/work/file", "/outside/file"])(
    "retains cancellation priority over absolute target policy for %s",
    async (target) => {
      const filesystem = await files();
      const controller = new AbortController();
      controller.abort({ target });
      const symlink = vi.spyOn(filesystem, "symlink");
      const realpath = vi.spyOn(filesystem, "lookup");
      await expect(
        bridge(filesystem, "/work", controller.signal).symlink(target, "new-link")
      ).rejects.toMatchObject({ code: "ABORT_ERR" });
      expect(symlink).not.toHaveBeenCalled();
      expect(realpath).not.toHaveBeenCalled();
    }
  );

  it.each(["host", "operation"] as const)(
    "stops after held inspection when %s cancellation wins",
    async (origin) => {
      const filesystem = await files();
      const original = filesystem.getattr.bind(filesystem);
      let enter!: () => void;
      let release!: () => void;
      const entered = new Promise<void>((resolve) => {
        enter = resolve;
      });
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const metadata = vi.spyOn(filesystem, "getattr").mockImplementation(async (...args) => {
        enter();
        await held;
        return original(...args);
      });
      const write = vi.spyOn(filesystem, "write");
      const host = new AbortController();
      const operation = new AbortController();
      const added = vi.spyOn(host.signal, "addEventListener");
      const removed = vi.spyOn(host.signal, "removeEventListener");
      const reason = { origin };
      const result = expect(
        bridge(filesystem, "/work", host.signal).writeFile("file", "no", {
          signal: operation.signal
        })
      ).rejects.toMatchObject({ code: "ABORT_ERR" });
      try {
        await entered;
        (origin === "host" ? host : operation).abort(reason);
        await result;
        release();
        await expect(metadata.mock.results[0]!.value).rejects.toBe(reason);
        await Promise.resolve();
        expect(write).not.toHaveBeenCalled();
        expect((origin === "host" ? host : operation).signal.reason).toBe(reason);
        expect((origin === "host" ? operation : host).signal.aborted).toBe(false);
        expect(removed.mock.calls.length).toBe(added.mock.calls.length);
      } finally {
        release();
        await result;
        metadata.mockRestore();
        write.mockRestore();
        added.mockRestore();
        removed.mockRestore();
      }
    }
  );
});
