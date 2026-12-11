import { mkdirFusePath, writeFuseFile, readFuseFile, symlinkFusePath, statFusePath, readlinkFusePath, readFuseDirectory } from "@poe-platform/safe-fs/core";
import * as nodeFsPromises from "node:fs/promises";
import { resolve } from "node:path";
import { setImmediate as flushMicrotasks } from "node:timers/promises";
import {
  createMemoryFuseFileSystem,
  createMountFuseFileSystem,
  createOverlayFuseFileSystem,
  createReadOnlyFuseFileSystem,
  FsError,
} from "@poe-platform/safe-fs";
import { vol } from "memfs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { dump } from "../dump.js";
import { readHostOperationPolicy } from "../interp/host-bridge.js";
import { restore } from "../restore.js";
import { run } from "../run.js";
import { makeFsModule, type FsModuleOptions } from "./fs.js";

vi.mock("node:fs/promises", async () => {
  const { fs } = await import("memfs");
  return fs.promises;
});

beforeEach(() => {
  vol.reset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("shared filesystem adapters", () => {
  it("shares one memory instance with direct callers and explicitly registered guests", async () => {
    const adapter = createMemoryFuseFileSystem();
    await writeFuseFile(adapter, "/shared.txt", Buffer.from("from adapter"));
    const fs = makeFsModule({ adapter: adapter });

    await expect(fs.readFile("/shared.txt", "utf8")).resolves.toBe("from adapter");
    await fs.writeFile("/shared.txt", "from module");
    expect(Buffer.from(await readFuseFile(adapter, "/shared.txt")).toString()).toBe("from module");

    await expect(
      run(
        'import { readFile, appendFile } from "fs"; await appendFile("/shared.txt", " + guest"); return await readFile("/shared.txt", "utf8");',
        { modules: { fs } }
      )
    ).resolves.toMatchObject({ ok: true, returnValue: "from module + guest" });
    expect(Buffer.from(await readFuseFile(adapter, "/shared.txt")).toString()).toBe(
      "from module + guest"
    );
    await expect(
      run('import { readFile } from "fs"; return await readFile("/shared.txt", "utf8");')
    ).rejects.toThrow("Unknown module 'fs'. No modules are registered.");
    expect(vol.toJSON()).toEqual({});
  });

  it("resolves unrooted adapter paths from virtual /, never the host cwd", async () => {
    const adapter = createMemoryFuseFileSystem();
    await writeFuseFile(adapter, "/shared.txt", Buffer.from("virtual"));
    vol.fromJSON({ [resolve("shared.txt")]: "host" });
    const hostRead = vi.spyOn(nodeFsPromises, "readFile");
    const fs = makeFsModule({ adapter: adapter });

    await expect(fs.readFile("shared.txt", "utf8")).resolves.toBe("virtual");
    await expect(fs.realpath("shared.txt")).resolves.toBe("/shared.txt");
    expect(hostRead).not.toHaveBeenCalled();
  });



  it("rejects conflicting adapter and Node-shaped fs injection before any I/O", () => {
    const adapter = createMemoryFuseFileSystem();
    const read = vi.spyOn(adapter, "read");

    expect(() =>
      makeFsModule({ adapter: adapter, fs: nodeFsPromises } as unknown as FsModuleOptions)
    ).toThrow("fs module requires an explicit native FUSE adapter.");
    expect(read).not.toHaveBeenCalled();
    expect(vol.toJSON()).toEqual({});
  });

  it.each(["/project", "project"])(
    "interprets adapter root %s inside the adapter namespace",
    async (root) => {
      const adapter = createMemoryFuseFileSystem();
      await mkdirFusePath(adapter, "/project");
      await writeFuseFile(adapter, "/project/input.txt", Buffer.from("scoped"));
      const fs = makeFsModule({ adapter: adapter, root });

      await expect(fs.readFile("input.txt", "utf8")).resolves.toBe("scoped");
      await expect(fs.realpath("input.txt")).resolves.toBe("/project/input.txt");
      await fs.writeFile("output.txt", "created");
      expect(Buffer.from(await readFuseFile(adapter, "/project/output.txt")).toString()).toBe("created");
      expect((await fs.readdir(".", { withFileTypes: true }))[0].parentPath).toBe("/project");
    }
  );

  it.each(["", "   "])("rejects blank adapter roots before normalizing %j", (root) => {
    expect(() => makeFsModule({ adapter: createMemoryFuseFileSystem(), root })).toThrow(
      "fs module root must be a non-empty string."
    );
  });

  it("denies traversal, absolute paths, escaping symlinks and two-path destinations", async () => {
    const adapter = createMemoryFuseFileSystem();
    await mkdirFusePath(adapter, "/project");
    await writeFuseFile(adapter, "/secret.txt", Buffer.from("secret"));
    await writeFuseFile(adapter, "/project/input.txt", Buffer.from("safe"));
    await symlinkFusePath(adapter, "/secret.txt", "/project/escape");
    await symlinkFusePath(adapter, "/outside/missing.txt", "/project/dangling");
    const fs = makeFsModule({ adapter: adapter, root: "/project" });

    for (const path of ["../secret.txt", "/secret.txt", "escape"]) {
      await expect(fs.readFile(path, "utf8")).rejects.toMatchObject({ code: "EACCES" });
    }
    await expect(fs.writeFile("dangling", "escaped")).rejects.toMatchObject({ code: "EACCES" });
    await expect(fs.copyFile("input.txt", "/copied.txt")).rejects.toMatchObject({
      code: "EACCES",
      syscall: "copyfile",
      path: "/project/input.txt",
      dest: "/copied.txt"
    });
    await expect(fs.rename("input.txt", "../moved.txt")).rejects.toMatchObject({
      code: "EACCES",
      syscall: "rename"
    });
    await expect(fs.link("../secret.txt", "hardlink")).rejects.toMatchObject({
      code: "EACCES",
      syscall: "link"
    });
    await expect(fs.symlink("../secret.txt", "new-link")).rejects.toMatchObject({
      code: "EACCES"
    });
    await expect(statFusePath(adapter, "/copied.txt")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(statFusePath(adapter, "/moved.txt")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(statFusePath(adapter, "/project/new-link", { followFinal: false })).rejects.toMatchObject({ code: "ENOENT" });
    await expect(statFusePath(adapter, "/project/hardlink", { followFinal: false })).rejects.toMatchObject({ code: "ENOENT" });
    expect(Buffer.from(await readFuseFile(adapter, "/secret.txt")).toString()).toBe("secret");
    expect(Buffer.from(await readFuseFile(adapter, "/project/input.txt")).toString()).toBe("safe");
  });

  it("preserves relative symlink targets and allows links contained within the root", async () => {
    const adapter = createMemoryFuseFileSystem();
    await mkdirFusePath(adapter, "/project/nested", { recursive: true });
    await writeFuseFile(adapter, "/project/input.txt", Buffer.from("linked"));
    const fs = makeFsModule({ adapter: adapter, root: "/project" });

    await fs.symlink("../input.txt", "nested/link");
    await expect(readlinkFusePath(adapter, "/project/nested/link")).resolves.toBe("../input.txt");
    await expect(fs.readFile("nested/link", "utf8")).resolves.toBe("linked");
  });

  it("uses read-only wrappers without bypassing their mutation restrictions", async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/input.txt", Buffer.from("original"));
    const fs = makeFsModule({ adapter: createReadOnlyFuseFileSystem(memory) });

    await expect(fs.readFile("/input.txt", "utf8")).resolves.toBe("original");
    await expect(fs.writeFile("/input.txt", "changed")).rejects.toMatchObject({ code: "EROFS" });
    expect(Buffer.from(await readFuseFile(memory, "/input.txt")).toString()).toBe("original");
  });

  it("uses overlay copy-on-write without changing its lower filesystem", async () => {
    const lower = createMemoryFuseFileSystem();
    const upper = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/input.txt", Buffer.from("lower"));
    const adapter = createOverlayFuseFileSystem({ lower, upper });
    const fs = makeFsModule({ adapter: adapter });

    await expect(fs.readFile("/input.txt", "utf8")).resolves.toBe("lower");
    await fs.writeFile("/input.txt", "upper");
    expect(Buffer.from(await readFuseFile(adapter, "/input.txt")).toString()).toBe("upper");
    expect(Buffer.from(await readFuseFile(upper, "/input.txt")).toString()).toBe("upper");
    expect(Buffer.from(await readFuseFile(lower, "/input.txt")).toString()).toBe("lower");
  });

  it("confines a mounted namespace while sharing writes with the mounted instance", async () => {
    const root = createMemoryFuseFileSystem();
    const mounted = createMemoryFuseFileSystem();
    await writeFuseFile(root, "/outside.txt", Buffer.from("outside"));
    await writeFuseFile(mounted, "/input.txt", Buffer.from("mounted"));
    const adapter = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/workspace", core: mounted, readOnly: false }]);
    const fs = makeFsModule({ adapter: adapter, root: "/workspace" });

    await expect(fs.readFile("input.txt", "utf8")).resolves.toBe("mounted");
    await fs.writeFile("output.txt", "shared");
    expect(Buffer.from(await readFuseFile(mounted, "/output.txt")).toString()).toBe("shared");
    await expect(fs.readFile("/outside.txt", "utf8")).rejects.toMatchObject({ code: "EACCES" });
  });

  it("does not grant root authority from synthesized stat identities", async () => {
    const adapter = createMemoryFuseFileSystem();
    await mkdirFusePath(adapter, "/project");
    await writeFuseFile(adapter, "/project/input", Buffer.from("allowed"));
    await writeFuseFile(adapter, "/outside", Buffer.from("denied"));
    const core = adapter,
      original = core.getattr.bind(core);
    vi.spyOn(core, "getattr").mockImplementation(async (...args) => ({
      ...(await original(...args)),
      ino: 1n,
      dev: 1n
    }));
    const fs = makeFsModule({ adapter: core, root: "/project" });
    expect(await fs.readFile("input", "utf8")).toBe("allowed");
    await expect(fs.readFile("/outside", "utf8")).rejects.toMatchObject({ code: "EACCES" });
  });

  it("keeps repeated mounts in their own retained authority domains", async () => {
    const memory = createMemoryFuseFileSystem();
    await mkdirFusePath(memory, "/project");
    await writeFuseFile(memory, "/project/input.txt", Buffer.from("aliased"));
    await writeFuseFile(memory, "/outside.txt", Buffer.from("outside"));
    const adapter = createMountFuseFileSystem([{ path: "/", core: createMemoryFuseFileSystem(), readOnly: false }, { path: "/first", core: memory, readOnly: false }, { path: "/second", core: memory, readOnly: false }]);
    const fs = makeFsModule({ adapter: adapter, root: "/first/project" });

    await expect(fs.readFile("/second/project/input.txt", "utf8")).rejects.toMatchObject({
      code: "EACCES"
    });
    await expect(fs.writeFile("/second/project/output.txt", "denied")).rejects.toMatchObject({
      code: "EACCES"
    });
    await fs.writeFile("/first/project/output.txt", "shared");
    expect(Buffer.from(await readFuseFile(memory, "/project/output.txt")).toString()).toBe("shared");
    await expect(fs.readFile("/second/outside.txt", "utf8")).rejects.toMatchObject({
      code: "EACCES"
    });
  });

  it("propagates native root lookup failures before effects", async () => {
    const adapter = createMemoryFuseFileSystem();
    await mkdirFusePath(adapter, "/project");
    const failure = new FsError("EIO", { syscall: "lookup" });
    const lookup = vi.spyOn(adapter, "lookup").mockRejectedValue(failure);
    const write = vi.spyOn(adapter, "write");
    const fs = makeFsModule({ adapter: adapter, root: "/project" });
    await expect(fs.writeFile("/outside", "denied")).rejects.toMatchObject({
      code: failure.code,
      syscall: "lookup"
    });
    expect(lookup).toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it("preserves FsError metadata through host calls and sandbox error conversion", async () => {
    const adapter = createMemoryFuseFileSystem();
    const failure = new FsError("EXDEV", {
      syscall: "copyfile",
      path: "/source.txt",
      dest: "/destination.txt"
    });
    vi.spyOn(adapter, "lookup").mockRejectedValue(failure);
    const fs = makeFsModule({ adapter: adapter });

    await expect(fs.copyFile("/source.txt", "/destination.txt")).rejects.toBe(failure);
    await expect(
      run(
        'import { copyFile } from "fs"; try { await copyFile("/source.txt", "/destination.txt"); } catch (error) { return JSON.stringify({ code: error.code, errno: error.errno, syscall: error.syscall, path: error.path, dest: error.dest, message: error.message }); }',
        { modules: { fs } }
      )
    ).resolves.toMatchObject({
      ok: true,
      returnValue: JSON.stringify({
        code: failure.code,
        errno: failure.errno,
        syscall: failure.syscall,
        path: failure.path,
        dest: failure.dest,
        message: failure.message
      })
    });
  });

  it("keeps stat and dirent sandbox conversions in SafeJS", async () => {
    const adapter = createMemoryFuseFileSystem();
    await writeFuseFile(adapter, "/input.txt", Buffer.from("data"));
    const fs = makeFsModule({ adapter: adapter });

    await expect(
      run(
        'import { stat, readdir } from "fs"; const info = await stat("/input.txt"); const entries = await readdir("/", { withFileTypes: true }); return JSON.stringify([info.size, info.isFile(), typeof info.mtimeMs, typeof info.mtime, entries[0].name, entries[0].parentPath, entries[0].isFile()]);',
        { modules: { fs } }
      )
    ).resolves.toMatchObject({
      ok: true,
      returnValue: JSON.stringify([4, true, "number", "undefined", "input.txt", "/", true])
    });
  });

  it("rejects unsupported paths and options before calling the adapter", async () => {
    const adapter = createMemoryFuseFileSystem();
    const read = vi.spyOn(adapter, "read");
    const copy = vi.spyOn(adapter, "publish");
    const fs = makeFsModule({ adapter: adapter, root: "/project" });
    const untyped = fs as unknown as typeof nodeFsPromises;

    await expect(untyped.readFile("input.txt")).rejects.toThrow("cannot return a Buffer");
    await expect(untyped.readFile(42 as unknown as string, "utf8")).rejects.toMatchObject({
      code: "ERR_INVALID_ARG_TYPE"
    });
    await expect(untyped.readFile("bad\0path", "utf8")).rejects.toMatchObject({
      code: "ERR_INVALID_ARG_VALUE"
    });
    await expect(
      untyped.readFile("input.txt", { encoding: "utf8", signal: undefined })
    ).rejects.toThrow("cannot honour the 'signal' option");
    const unknownOptions = { encoding: "utf8" as const, unexpected: true };
    await expect(untyped.readFile("input.txt", unknownOptions)).rejects.toThrow(
      "cannot honour the 'unexpected' option"
    );
    await expect(untyped.stat("input.txt", { bigint: true })).rejects.toThrow(
      "cannot return BigInt fields"
    );
    await expect(untyped.cp("input.txt", "copy.txt", { filter: () => true })).rejects.toThrow(
      "cannot honour the 'filter' option"
    );
    await expect(untyped.cp("input.txt", "copy.txt", { dereference: true })).rejects.toThrow(
      "cannot honour the 'dereference' option"
    );
    expect(read).not.toHaveBeenCalled();
    expect(copy).not.toHaveBeenCalled();
  });

  it("retains read re-issue and mutation reconciliation policies for every operation", () => {
    const fs = makeFsModule({ adapter: createMemoryFuseFileSystem() });
    const reads = new Set([
      "access",
      "lstat",
      "readFile",
      "readdir",
      "readlink",
      "realpath",
      "stat"
    ]);

    for (const [name, operation] of Object.entries(fs)) {
      if (typeof operation === "function") {
        expect(readHostOperationPolicy(operation), name).toBe(
          reads.has(name) ? "re-issue" : "read-side-effect"
        );
      }
    }
  });

  it("requires reconciliation for a pending write instead of repeating its effect", async () => {
    const adapter = createMemoryFuseFileSystem();
    const writeFile = adapter.write!.bind(adapter);
    let release!: () => void;
    const pending = new Promise<void>((resolvePending) => {
      release = resolvePending;
    });
    let entered!: () => void;
    const admitted = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const write = vi.spyOn(adapter, "write").mockImplementation(async (...args) => {
      entered();
      const count = await writeFile(...args);
      await pending;
      return count;
    });
    const fs = makeFsModule({ adapter: adapter });
    const source =
      'import { writeFile } from "fs"; await writeFile("/effect.txt", "once"); return "done";';
    const first = run(source, { modules: { fs } });
    const settled = Promise.allSettled([first]);
    const checkpoint = dump(first);

    try {
      await admitted;
      const snapshot = JSON.parse(await checkpoint);
      expect(write).toHaveBeenCalledTimes(1);
      expect(Buffer.from(await readFuseFile(adapter, "/effect.txt")).toString()).toBe("once");
      await expect(
        run(source, { modules: { fs }, snapshot: restore(snapshot, { source }) })
      ).rejects.toMatchObject({
        action: "external-reconciliation",
        name: "HostCallResumabilityError"
      });
      await expect(
        run(source, {
          modules: { fs },
          snapshot: restore(snapshot, { source }),
          hostCallResumeProvider: (request) => ({
            callId: request.callId,
            sourceHash: request.sourceHash,
            moduleId: request.moduleId,
            operation: request.operation,
            argumentDigest: request.argumentDigest,
            outcome: { status: "fulfilled", value: undefined }
          })
        })
      ).resolves.toMatchObject({ ok: true, returnValue: "done" });
      expect(write).toHaveBeenCalledTimes(1);
    } finally {
      release();
      expect(await settled).toMatchObject([
        { status: "fulfilled", value: { ok: true, returnValue: "done" } }
      ]);
    }
  });

  it("re-issues pending reads against the same adapter on restore", async () => {
    const adapter = createMemoryFuseFileSystem();
    await writeFuseFile(adapter, "/input.txt", Buffer.from("original"));
    let release!: (value: Uint8Array) => void;
    const pending = new Promise<Uint8Array>((resolvePending) => {
      release = resolvePending;
    });
    let admitted!: () => void;
    const entered = new Promise<void>((resolve) => {
      admitted = resolve;
    });
    const read = vi.spyOn(adapter, "read").mockImplementationOnce(() => {
      admitted();
      return pending;
    });
    const fs = makeFsModule({ adapter: adapter });
    const source = 'import { readFile } from "fs"; return await readFile("/input.txt", "utf8");';
    const first = run(source, { modules: { fs } });
    const settled = Promise.allSettled([first]);
    const checkpoint = dump(first);

    try {
      await entered;
      const snapshot = JSON.parse(await checkpoint);
      expect(read).toHaveBeenCalledTimes(1);
      await writeFuseFile(adapter, "/input.txt", Buffer.from("updated"));
      await expect(
        run(source, { modules: { fs }, snapshot: restore(snapshot, { source }) })
      ).resolves.toMatchObject({ ok: true, returnValue: "updated" });
      expect(read.mock.calls.filter((call) => call[2] === 0n)).toHaveLength(2);
    } finally {
      release(Buffer.from("original"));
      expect(await settled).toMatchObject([
        { status: "fulfilled", value: { ok: true, returnValue: "original" } }
      ]);
    }
  });
});

describe("adapter cwd and host signal", () => {


  it("control: retains root-relative adapter paths when cwd is omitted", async () => {
    const adapter = createMemoryFuseFileSystem();
    await mkdirFusePath(adapter, "/project");
    await writeFuseFile(adapter, "/project/input", Buffer.from("root default"));
    await expect(
      makeFsModule({ adapter: adapter, root: "project" }).readFile("input", "utf8")
    ).resolves.toBe("root default");
  });

  it("confines unrooted adapter paths to virtual cwd without outside effects", async () => {
    const adapter = createMemoryFuseFileSystem();
    await mkdirFusePath(adapter, "/work");
    await writeFuseFile(adapter, "/work/input", Buffer.from("cwd"));
    await writeFuseFile(adapter, "/outside", Buffer.from("absolute"));
    const options = { adapter: adapter, cwd: "/work" };
    const fs = makeFsModule(options);
    await expect(fs.readFile("input", "utf8")).resolves.toBe("cwd");
    const core = adapter;
    const read = vi.spyOn(core, "read");
    const write = vi.spyOn(core, "write");
    await expect(fs.readFile("/outside", "utf8")).rejects.toMatchObject({ code: "EACCES" });
    await expect(fs.writeFile("../outside", "denied")).rejects.toMatchObject({ code: "EACCES" });
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(Buffer.from(await readFuseFile(adapter, "/outside")).toString()).toBe("absolute");
    await fs.writeFile("output", "relative write");
    expect(Buffer.from(await readFuseFile(adapter, "/work/output")).toString()).toBe("relative write");
    expect(vol.toJSON()).toEqual({});
  });

  it("denies unrooted symlink-before-parent escapes without backing data effects", async () => {
    const adapter = createMemoryFuseFileSystem();
    await mkdirFusePath(adapter, "/work");
    await mkdirFusePath(adapter, "/other/deep", { recursive: true });
    await writeFuseFile(adapter, "/work/input", Buffer.from("lexical"));
    await writeFuseFile(adapter, "/other/input", Buffer.from("followed"));
    await symlinkFusePath(adapter, "/other/deep", "/work/link");
    const options = { adapter: adapter, cwd: "/work" };
    const core = adapter;
    const read = vi.spyOn(core, "read");
    const write = vi.spyOn(core, "write");
    const fs = makeFsModule(options);
    await expect(fs.readFile("link/../input", "utf8")).rejects.toMatchObject({ code: "EACCES" });
    await expect(fs.writeFile("link/../input", "denied")).rejects.toMatchObject({ code: "EACCES" });
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(Buffer.from(await readFuseFile(adapter, "/other/input")).toString()).toBe("followed");
  });

  it("uses adapter cwd through an explicitly registered guest module", async () => {
    const adapter = createMemoryFuseFileSystem();
    await mkdirFusePath(adapter, "/work");
    await writeFuseFile(adapter, "/work/input", Buffer.from("guest cwd"));
    const options = { adapter: adapter, cwd: "/work" };
    await expect(
      run('import * as fs from "fs"; return await fs.readFile("input", "utf8");', {
        modules: { fs: makeFsModule(options) }
      })
    ).resolves.toMatchObject({ ok: true, returnValue: "guest cwd" });
  });

  it("uses explicit cwd inside rooted normalization but keeps relative root anchored at virtual /", async () => {
    const adapter = createMemoryFuseFileSystem();
    await mkdirFusePath(adapter, "/project/work", { recursive: true });
    await writeFuseFile(adapter, "/project/work/input", Buffer.from("cwd"));
    await writeFuseFile(adapter, "/project/input", Buffer.from("root"));
    await writeFuseFile(adapter, "/outside", Buffer.from("outside"));
    const options = { adapter: adapter, root: "project", cwd: "/project/work" };
    const fs = makeFsModule(options);
    await expect(fs.readFile("input", "utf8")).resolves.toBe("cwd");
    await expect(fs.readFile("../input", "utf8")).resolves.toBe("root");
    await expect(fs.readFile("../../outside", "utf8")).rejects.toMatchObject({ code: "EACCES" });
    await expect(fs.rename("input", "../../outside")).rejects.toMatchObject({ code: "EACCES" });
    expect(Buffer.from(await readFuseFile(adapter, "/outside")).toString()).toBe("outside");
  });

  it("resolves a symlink link path from cwd, but its relative target from the link directory", async () => {
    const adapter = createMemoryFuseFileSystem();
    await mkdirFusePath(adapter, "/project/work", { recursive: true });
    await writeFuseFile(adapter, "/project/input", Buffer.from("target"));
    const options = { adapter: adapter, root: "/project", cwd: "/project/work" };
    const fs = makeFsModule(options);
    await fs.symlink("../input", "link");
    await expect(readlinkFusePath(adapter, "/project/work/link")).resolves.toBe("../input");
    await expect(fs.readFile("link", "utf8")).resolves.toBe("target");
  });

  it.each(["", "relative", "/bad\0cwd", null, 1, {}, true])(
    "rejects invalid adapter cwd %j before effects",
    (cwd) => {
      const adapter = createMemoryFuseFileSystem();
      const realpath = vi.spyOn(adapter, "lookup");
      const stat = vi.spyOn(adapter, "getattr");
      const options = { adapter: adapter, root: "/project", cwd: cwd as string };
      expect(() => makeFsModule(options)).toThrow(TypeError);
      expect(realpath).not.toHaveBeenCalled();
      expect(stat).not.toHaveBeenCalled();
      expect(vol.toJSON()).toEqual({});
    }
  );

  it("defaults unrooted adapter cwd to virtual slash without host cwd leakage", async () => {
    const adapter = createMemoryFuseFileSystem();
    await writeFuseFile(adapter, "/input", Buffer.from("virtual root"));
    await expect(makeFsModule({ adapter: adapter }).readFile("input", "utf8")).resolves.toBe(
      "virtual root"
    );
  });

  it("does not turn cwd into the root boundary or reject absolute in-root paths", async () => {
    const adapter = createMemoryFuseFileSystem();
    await mkdirFusePath(adapter, "/project");
    await writeFuseFile(adapter, "/project/input", Buffer.from("inside"));
    const options = { adapter: adapter, root: "/project", cwd: "/elsewhere" };
    const fs = makeFsModule(options);
    await expect(fs.readFile("/project/input", "utf8")).resolves.toBe("inside");
    await expect(fs.writeFile("output", "denied")).rejects.toMatchObject({ code: "EACCES" });
  });

  it("keeps the host signal borrowed after success and confinement rejection", async () => {
    const adapter = createMemoryFuseFileSystem();
    await mkdirFusePath(adapter, "/project");
    const controller = new AbortController();
    const abort = vi.fn();
    controller.signal.addEventListener("abort", abort);
    const options = { adapter: adapter, root: "/project", signal: controller.signal };
    const fs = makeFsModule(options);
    await fs.writeFile("inside", "ok");
    await expect(fs.writeFile("/outside", "denied")).rejects.toMatchObject({ code: "EACCES" });
    expect(controller.signal.aborted).toBe(false);
    expect(abort).not.toHaveBeenCalled();
  });

  it("forwards the host signal through native root lookup and writes", async () => {
    const adapter = createMemoryFuseFileSystem();
    await mkdirFusePath(adapter, "/project");
    const core = adapter,
      lookup = vi.spyOn(core, "lookup"),
      write = vi.spyOn(core, "write");
    const controller = new AbortController();
    await makeFsModule({ adapter: core, root: "/project", signal: controller.signal }).writeFile(
      "new",
      "ok"
    );
    expect(lookup).toHaveBeenCalled();
    expect(lookup.mock.calls.every((call) => call[2]?.signal === controller.signal)).toBe(true);
    expect(write.mock.calls[0]?.[4]?.signal).toBe(controller.signal);
  });

  it.each(["lookup", "getattr"] as const)(
    "drains pending native %s confinement work before cancelled cleanup",
    async (probe) => {
      const adapter = createMemoryFuseFileSystem();
      await mkdirFusePath(adapter, "/project");
      const core = adapter,
        controller = new AbortController();
      let entered!: () => void, resume!: () => void;
      const started = new Promise<void>((resolve) => {
          entered = resolve;
        }),
        held = new Promise<void>((resolve) => {
          resume = resolve;
        });
      if (probe === "lookup") {
        const original = core.lookup.bind(core);
        vi.spyOn(core, "lookup").mockImplementationOnce(async (...args) => {
          entered();
          await held;
          return original(...args);
        });
      } else {
        const original = core.getattr.bind(core);
        vi.spyOn(core, "getattr").mockImplementationOnce(async (...args) => {
          entered();
          await held;
          return original(...args);
        });
      }
      const write = vi.spyOn(core, "write");
      let settled = false;
      // Child lookups supply metadata; resolving the root itself exercises getattr.
      const outcome = makeFsModule({ adapter: core, root: probe === "getattr" ? "/" : "/project", signal: controller.signal })
        .writeFile(probe === "getattr" ? "/project/new" : "new", "denied")
        .catch((error) => error)
        .finally(() => {
          settled = true;
        });
      await started;
      controller.abort();
      await flushMicrotasks();
      expect(settled).toBe(false);
      resume();
      expect(await outcome).toBe(controller.signal.reason);
      expect(write).not.toHaveBeenCalled();
    }
  );

  it.each(["default", "injected"])(
    "rejects cwd/signal in legacy %s Node mode rather than ignoring them",
    (mode) => {
      const node = mode === "injected" ? { fs: nodeFsPromises } : {};
      const options = { ...node, root: "/project", cwd: "/work" };
      expect(() => makeFsModule(options as unknown as FsModuleOptions)).toThrow();
      const signalOptions = { ...node, root: "/project", signal: new AbortController().signal };
      expect(() => makeFsModule(signalOptions as unknown as FsModuleOptions)).toThrow();
    }
  );

  it("forwards the borrowed signal and rejects pre-aborted writes before effects", async () => {
    const adapter = createMemoryFuseFileSystem();
    await writeFuseFile(adapter, "/input", Buffer.from("read"));
    const core = adapter;
    const read = vi.spyOn(core, "read");
    const write = vi.spyOn(core, "write");
    const controller = new AbortController();
    const options = { adapter: adapter, signal: controller.signal };
    const fs = makeFsModule(options);
    await expect(fs.readFile("/input", "utf8")).resolves.toBe("read");
    expect(read.mock.calls[0]?.[4]?.signal).toBe(controller.signal);
    controller.abort();
    await expect(fs.writeFile("/output", "denied")).rejects.toMatchObject({
      name: "AbortError"
    });
    expect(write).not.toHaveBeenCalled();
  });

  it("propagates signal into rooted alias authority checks", async () => {
    const memory = createMemoryFuseFileSystem();
    await mkdirFusePath(memory, "/project");
    await writeFuseFile(memory, "/project/input", Buffer.from("alias"));
    const adapter = createMountFuseFileSystem([{ path: "/", core: createMemoryFuseFileSystem(), readOnly: false }, { path: "/first", core: memory, readOnly: false }, { path: "/second", core: memory, readOnly: false }]);
    const compare = vi.spyOn(adapter, "lookup");
    const controller = new AbortController();
    const options = { adapter: adapter, root: "/first/project", signal: controller.signal };
    await expect(
      makeFsModule(options).readFile("/second/project/input", "utf8")
    ).rejects.toMatchObject({ code: "EACCES" });
    expect(compare).toHaveBeenCalled();
    expect(compare.mock.calls.every((call) => call[2]?.signal === controller.signal)).toBe(true);
  });

  it("drains admitted native reads before cancellation settles", async () => {
    const adapter = createMemoryFuseFileSystem();
    await writeFuseFile(adapter, "/pending", new TextEncoder().encode("pending"));
    const controller = new AbortController();
    let admit!: () => void;
    let release!: (bytes: Uint8Array) => void;
    const entered = new Promise<void>((resolveEntered) => {
      admit = resolveEntered;
    });
    const pending = new Promise<Uint8Array>((resolvePending) => {
      release = resolvePending;
    });
    vi.spyOn(adapter, "read").mockImplementationOnce(() => {
      admit();
      return pending;
    });
    const options = { adapter: adapter, signal: controller.signal };
    let settled = false;
    const outcome = makeFsModule(options)
      .readFile("/pending", "utf8")
      .then(
        (value) => {
          settled = true;
          return { value };
        },
        (error) => {
          settled = true;
          return { error };
        }
      );
    try {
      await entered;
      controller.abort();
      await flushMicrotasks();
      expect(settled).toBe(false);
      release(Buffer.from("late completion"));
      expect(await outcome).toEqual({ error: controller.signal.reason });
    } finally {
      release(Buffer.from("late completion"));
      await outcome;
    }
  });

  it.each(["ENOENT", "ENOTDIR"] as const)(
    "preserves %s-shaped abort during native root lookup",
    async (code) => {
      const adapter = createMemoryFuseFileSystem();
      await mkdirFusePath(adapter, "/project");
      const core = adapter,
        controller = new AbortController();
      const reason = new FsError(code, { message: "host cancelled" });
      const lookup = vi.spyOn(core, "lookup").mockImplementationOnce(async () => {
        controller.abort(reason);
        throw reason;
      });
      const write = vi.spyOn(core, "write");
      await expect(
        makeFsModule({ adapter: core, root: "/project", signal: controller.signal }).writeFile(
          "/outside",
          "denied"
        )
      ).rejects.toBe(reason);
      expect(lookup).toHaveBeenCalledTimes(1);
      expect(write).not.toHaveBeenCalled();
    }
  );

  it("cancels native alias authority lookup without admitting the protected write", async () => {
    const adapter = createMemoryFuseFileSystem();
    await mkdirFusePath(adapter, "/project");
    const core = adapter,
      controller = new AbortController();
    let entered!: () => void, resume!: () => void;
    const started = new Promise<void>((r) => {
        entered = r;
      }),
      held = new Promise<void>((r) => {
        resume = r;
      });
    const original = core.lookup.bind(core);
    vi.spyOn(core, "lookup").mockImplementationOnce(async (...args) => {
      entered();
      await held;
      return original(...args);
    });
    const write = vi.spyOn(core, "write");
    const outcome = makeFsModule({ adapter: core, root: "/project", signal: controller.signal })
      .writeFile("/outside", "denied")
      .catch((error) => error);
    await started;
    controller.abort();
    resume();
    expect(await outcome).toBe(controller.signal.reason);
    expect(write).not.toHaveBeenCalled();
  });

  it("observes a pending native authority rejection after cancellation", async () => {
    const adapter = createMemoryFuseFileSystem();
    await mkdirFusePath(adapter, "/project");
    const core = adapter,
      controller = new AbortController();
    let entered!: () => void, reject!: (error: unknown) => void;
    const started = new Promise<void>((r) => {
        entered = r;
      }),
      held = new Promise<never>((_, r) => {
        reject = r;
      });
    vi.spyOn(core, "lookup").mockImplementationOnce(() => {
      entered();
      return held;
    });
    const outcome = makeFsModule({ adapter: core, root: "/project", signal: controller.signal })
      .writeFile("/outside", "denied")
      .catch((error) => error);
    await started;
    controller.abort();
    reject(controller.signal.reason);
    expect(await outcome).toBe(controller.signal.reason);
  });
});

it("preserves recursive mkdir and absolute symlinks in an unconfined native grant", async () => {
  const adapter = createMemoryFuseFileSystem();
  const fs = makeFsModule({ adapter: adapter });
  await fs.mkdir("/new/nested", { recursive: true });
  expect((await fs.stat("/new/nested")).isDirectory()).toBe(true);
  await fs.writeFile("/new/input", "native");
  await fs.symlink("/new/input", "/new/absolute");
  expect(await fs.readlink("/new/absolute")).toBe("/new/input");
  expect(await fs.readFile("/new/absolute", "utf8")).toBe("native");
});

type TestedFsModule = ReturnType<typeof makeFsModule>;

const rootedOperations: readonly {
  operation: Exclude<keyof TestedFsModule, "constants">;
  operand: string;
  inside: string;
  call(fs: TestedFsModule, path: string): Promise<unknown>;
}[] = [
  { operation: "access", operand: "path", inside: "input", call: (fs, path) => fs.access(path) },
  {
    operation: "appendFile",
    operand: "path",
    inside: "input",
    call: (fs, path) => fs.appendFile(path, "added")
  },
  {
    operation: "chmod",
    operand: "path",
    inside: "input",
    call: (fs, path) => fs.chmod(path, 0o600)
  },
  {
    operation: "copyFile",
    operand: "source",
    inside: "input",
    call: (fs, path) => fs.copyFile(path, "/project/output")
  },
  {
    operation: "copyFile",
    operand: "destination",
    inside: "output",
    call: (fs, path) => fs.copyFile("/project/input", path)
  },
  {
    operation: "cp",
    operand: "source",
    inside: "input",
    call: (fs, path) => fs.cp(path, "/project/output")
  },
  {
    operation: "cp",
    operand: "destination",
    inside: "output",
    call: (fs, path) => fs.cp("/project/input", path)
  },
  {
    operation: "link",
    operand: "source",
    inside: "input",
    call: (fs, path) => fs.link(path, "/project/hardlink")
  },
  {
    operation: "link",
    operand: "destination",
    inside: "hardlink",
    call: (fs, path) => fs.link("/project/input", path)
  },
  { operation: "lstat", operand: "path", inside: "input", call: (fs, path) => fs.lstat(path) },
  { operation: "mkdir", operand: "path", inside: "new", call: (fs, path) => fs.mkdir(path) },
  {
    operation: "mkdtemp",
    operand: "prefix",
    inside: "prefix-",
    call: (fs, path) => fs.mkdtemp(path)
  },
  {
    operation: "readFile",
    operand: "path",
    inside: "input",
    call: (fs, path) => fs.readFile(path, "utf8")
  },
  { operation: "readdir", operand: "path", inside: "empty", call: (fs, path) => fs.readdir(path) },
  { operation: "readlink", operand: "path", inside: "link", call: (fs, path) => fs.readlink(path) },
  {
    operation: "realpath",
    operand: "path",
    inside: "input",
    call: (fs, path) => fs.realpath(path)
  },
  {
    operation: "rename",
    operand: "source",
    inside: "input",
    call: (fs, path) => fs.rename(path, "/project/output")
  },
  {
    operation: "rename",
    operand: "destination",
    inside: "output",
    call: (fs, path) => fs.rename("/project/input", path)
  },
  { operation: "rm", operand: "path", inside: "input", call: (fs, path) => fs.rm(path) },
  { operation: "rmdir", operand: "path", inside: "empty", call: (fs, path) => fs.rmdir(path) },
  { operation: "stat", operand: "path", inside: "input", call: (fs, path) => fs.stat(path) },
  {
    operation: "symlink",
    operand: "target",
    inside: "input",
    call: (fs, path) => fs.symlink(path, "/project/new-link")
  },
  {
    operation: "symlink",
    operand: "link",
    inside: "new-link",
    call: (fs, path) => fs.symlink("input", path)
  },
  {
    operation: "truncate",
    operand: "path",
    inside: "input",
    call: (fs, path) => fs.truncate(path, 1)
  },
  {
    operation: "utimes",
    operand: "path",
    inside: "input",
    call: (fs, path) => fs.utimes(path, 1, 2)
  },
  {
    operation: "writeFile",
    operand: "path",
    inside: "input",
    call: (fs, path) => fs.writeFile(path, "changed")
  }
];

describe("explicit adapter root confinement", () => {
  const facade = "Node";
  const createModule = makeFsModule;

  it(`${facade} resolves a new relative symlink against its actual destination parent`, async () => {
    const adapter = createMemoryFuseFileSystem();
    await mkdirFusePath(adapter, "/work/deep", { recursive: true });
    await mkdirFusePath(adapter, "/outside/deep", { recursive: true });
    const fs = createModule({ adapter: adapter, root: "/work", cwd: "/work" });
    await fs.symlink("..", "deep/up");
    const symlink = vi.spyOn(adapter, "symlink");
    await expect(fs.symlink("../../outside/deep", "deep/up/sub")).rejects.toMatchObject({
      code: "EACCES"
    });
    expect(symlink).not.toHaveBeenCalled();
    await expect(statFusePath(adapter, "/work/sub", { followFinal: false })).rejects.toMatchObject({ code: "ENOENT" });
    expect((await readFuseDirectory(adapter, "/outside")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["deep"]);
  });

  it.each(["writeFile", "copyFile"] as const)(
    `${facade} %s refuses an existing dangling link without collapsing symlink-before-parent traversal`,
    async (operation) => {
      const adapter = createMemoryFuseFileSystem();
      await mkdirFusePath(adapter, "/work/deep", { recursive: true });
      await mkdirFusePath(adapter, "/outside/deep", { recursive: true });
      await writeFuseFile(adapter, "/work/input", new TextEncoder().encode("ESCAPED"));
      await symlinkFusePath(adapter, "..", "/work/deep/up");
      await symlinkFusePath(adapter, "../../outside/deep", "/work/deep/up/sub");
      await symlinkFusePath(adapter, "sub/../new", "/work/link");
      const write = vi.spyOn(adapter, "write");
      const copy = vi.spyOn(adapter, "publish");
      const fs = createModule({ adapter: adapter, root: "/work", cwd: "/work" });
      await expect(
        operation === "writeFile" ? fs.writeFile("link", "ESCAPED") : fs.copyFile("input", "link")
      ).rejects.toMatchObject({ code: "EACCES" });
      expect(write).not.toHaveBeenCalled();
      expect(copy).not.toHaveBeenCalled();
      await expect(statFusePath(adapter, "/outside/new", { followFinal: false })).rejects.toMatchObject({ code: "ENOENT" });
      await expect(statFusePath(adapter, "/work/new", { followFinal: false })).rejects.toMatchObject({ code: "ENOENT" });
    }
  );

  it(`${facade} preserves contained dangling-link traversal and destination-parent aliases`, async () => {
    const adapter = createMemoryFuseFileSystem();
    await mkdirFusePath(adapter, "/work/deep/sub", { recursive: true });
    await writeFuseFile(adapter, "/work/input", new TextEncoder().encode("inside"));
    await symlinkFusePath(adapter, "deep/sub", "/work/sub");
    await symlinkFusePath(adapter, "sub/../new", "/work/link");
    const fs = createModule({ adapter: adapter, root: "/work", cwd: "/work" });
    await fs.writeFile("link", "contained");
    expect(new TextDecoder().decode(await readFuseFile(adapter, "/work/deep/new"))).toBe("contained");
    await expect(statFusePath(adapter, "/work/new", { followFinal: false })).rejects.toMatchObject({ code: "ENOENT" });
    await fs.symlink("..", "deep/up");
    await fs.symlink("input", "deep/up/relative");
    expect(await readlinkFusePath(adapter, "/work/relative")).toBe("input");
    expect(await fs.readFile("relative", "utf8")).toBe("inside");
  });

  it(`${facade} rejects a root-equal mkdtemp prefix before generating an outside sibling`, async () => {
    const adapter = createMemoryFuseFileSystem();
    await mkdirFusePath(adapter, "/work");
    const mkdir = vi.spyOn(adapter, "mkdir");
    const fs = createModule({ adapter: adapter, root: "/work", cwd: "/work" });
    await expect(fs.mkdtemp("/work")).rejects.toMatchObject({ code: "EACCES" });
    expect(mkdir).not.toHaveBeenCalled();
    expect((await readFuseDirectory(adapter, "/")).map((entry) => new TextDecoder().decode(entry.name))).toEqual(["work"]);
  });

  it.each(["/work/", "/work/.", "./", "tmp-"])(
    `${facade} preserves mkdtemp prefix semantics for %s and contains the actual allocation`,
    async (prefix) => {
      const adapter = createMemoryFuseFileSystem();
      await mkdirFusePath(adapter, "/work");
      const mkdir = vi.spyOn(adapter, "mkdir");
      const fs = createModule({ adapter: adapter, root: "/work", cwd: "/work" });
      const created = await fs.mkdtemp(prefix);
      expect(created.startsWith("/work/")).toBe(true);
      if (prefix === "/work/.") expect(created.startsWith("/work/.")).toBe(true);
      if (prefix === "tmp-") expect(created.startsWith("/work/tmp-")).toBe(true);
      expect(mkdir).toHaveBeenCalledTimes(1);
      expect(new TextDecoder().decode(mkdir.mock.calls[0]?.[1])).toBe(created.split("/").at(-1));
      expect((await statFusePath(adapter, created)).type).toBe("directory");
      expect((await readFuseDirectory(adapter, "/")).map((entry) => new TextDecoder().decode(entry.name))).toEqual(["work"]);
    }
  );

  it(`${facade} explicit root cannot recursively create a missing outside ancestor`, async () => {
    const adapter = createMemoryFuseFileSystem();
    const mkdir = vi.spyOn(adapter, "mkdir");
    const fs = createModule({ adapter: adapter, root: "/new/root", cwd: "/new/root" });
    await expect(fs.mkdir("nested", { recursive: true })).rejects.toMatchObject({ code: "EACCES" });
    expect(mkdir).not.toHaveBeenCalled();
    expect(await readFuseDirectory(adapter, "/")).toEqual([]);
  });

  it(`${facade} creates a missing root beneath an existing parent and recursively creates only contained directories`, async () => {
    const adapter = createMemoryFuseFileSystem();
    await mkdirFusePath(adapter, "/new");
    const fs = createModule({ adapter: adapter, root: "/new/root", cwd: "/new/root" });
    expect(await fs.mkdir("nested", { recursive: true })).toBe("/new/root");
    expect((await statFusePath(adapter, "/new/root/nested")).type).toBe("directory");
    expect(await fs.mkdir("nested/deep/inside", { recursive: true })).toBe("/new/root/nested/deep");
    expect((await statFusePath(adapter, "/new/root/nested/deep/inside")).type).toBe("directory");
    expect((await readFuseDirectory(adapter, "/")).map((entry) => new TextDecoder().decode(entry.name))).toEqual(["new"]);
  });

  it(`${facade} refuses recursive mkdir when canonical parent inspection is unsupported`, async () => {
    const adapter = createMemoryFuseFileSystem();
    await mkdirFusePath(adapter, "/project/work", { recursive: true });
    const failure = new FsError("ENOTSUP", { syscall: "lookup", path: "/" });
    const lookup = vi.spyOn(adapter, "lookup").mockRejectedValueOnce(failure);
    const mkdir = vi.spyOn(adapter, "mkdir");
    const fs = createModule({ adapter: adapter, root: "/project", cwd: "/project/work" });
    await expect(fs.mkdir("new/deep", { recursive: true })).rejects.toBe(failure);
    expect(lookup).toHaveBeenCalled();
    expect(mkdir).not.toHaveBeenCalled();
    await expect(statFusePath(adapter, "/project/work/new")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(["/project", "/"])(
    `${facade} adapter root %s refuses absolute link creation but preserves relative and existing targets`,
    async (root) => {
      const adapter = createMemoryFuseFileSystem();
      await mkdirFusePath(adapter, "/project/work", { recursive: true });
      await mkdirFusePath(adapter, "/outside");
      await writeFuseFile(adapter, "/project/input", new TextEncoder().encode("inside"));
      await symlinkFusePath(adapter, "/project/input", "/project/existing-absolute");
      const symlink = vi.spyOn(adapter, "symlink");
      const fs = createModule({ adapter: adapter, root, cwd: "/project/work" });
      for (const target of ["/project/input", "/project/missing"]) {
        await expect(fs.symlink(target, "absolute")).rejects.toMatchObject({ code: "ENOTSUP" });
      }
      if (root !== "/") {
        await expect(fs.symlink("/outside/input", "outside-target")).rejects.toMatchObject({
          code: "EACCES"
        });
        await expect(fs.symlink("/project/input", "/outside/link")).rejects.toMatchObject({
          code: "EACCES"
        });
      }
      expect(symlink).not.toHaveBeenCalled();
      await fs.symlink("../input", "relative");
      expect(await readlinkFusePath(adapter, "/project/work/relative")).toBe("../input");
      expect(await fs.readFile("relative", "utf8")).toBe("inside");
      expect(await fs.readFile("/project/existing-absolute", "utf8")).toBe("inside");
      const unrooted = createModule({ adapter: adapter });
      await unrooted.symlink("/project/input", "/project/default-absolute");
      expect(await unrooted.readlink("/project/default-absolute")).toBe("/project/input");
      expect(await unrooted.readFile("/project/default-absolute", "utf8")).toBe("inside");
    }
  );

  it.each(["/project/input", "/outside/input"])(
    `${facade} cancellation precedes absolute target rejection for %s`,
    async (target) => {
      const adapter = createMemoryFuseFileSystem();
      await mkdirFusePath(adapter, "/project");
      const controller = new AbortController();
      controller.abort({ target });
      const symlink = vi.spyOn(adapter, "symlink");
      const realpath = vi.spyOn(adapter, "lookup");
      const fs = createModule({
        adapter: adapter,
        root: "/project",
        signal: controller.signal
      });
      await expect(fs.symlink(target, "new-link")).rejects.toBe(controller.signal.reason);
      expect(symlink).not.toHaveBeenCalled();
      expect(realpath).not.toHaveBeenCalled();
    }
  );

  it(`${facade} explicit root refuses mount-local absolute creation and accepts checked relative migration`, async () => {
    const backend = createMemoryFuseFileSystem();
    await mkdirFusePath(backend, "/work");
    await mkdirFusePath(backend, "/mnt/work", { recursive: true });
    await writeFuseFile(backend, "/work/input", new TextEncoder().encode("inside"));
    await writeFuseFile(backend, "/mnt/work/input", new TextEncoder().encode("outside"));
    const adapter = createMountFuseFileSystem([{ path: "/", core: createMemoryFuseFileSystem(), readOnly: false }, { path: "/mnt", core: backend, readOnly: false }]);
    const symlink = vi.spyOn(backend, "symlink");
    const fs = createModule({ adapter: adapter, root: "/mnt/work", cwd: "/mnt/work" });
    await expect(fs.symlink("/mnt/work/input", "absolute")).rejects.toMatchObject({
      code: "ENOTSUP"
    });
    expect(symlink).not.toHaveBeenCalled();
    await expect(statFusePath(backend, "/work/absolute", { followFinal: false })).rejects.toMatchObject({ code: "ENOENT" });
    await fs.symlink("input", "relative");
    expect(await fs.readlink("relative")).toBe("input");
    expect(await fs.readFile("relative", "utf8")).toBe("inside");
    expect(new TextDecoder().decode(await readFuseFile(backend, "/mnt/work/input"))).toBe("outside");
  });

  it.each(rootedOperations)(
    `${facade} explicit root guards $operation $operand independently of cwd`,
    async ({ operation, operand, inside, call }) => {
      const adapter = createMemoryFuseFileSystem();
      await mkdirFusePath(adapter, "/project/work", { recursive: true });
      await mkdirFusePath(adapter, "/project/empty");
      await mkdirFusePath(adapter, "/outside");
      await mkdirFusePath(adapter, "/project-sibling");
      await writeFuseFile(adapter, "/project/input", new TextEncoder().encode("inside"));
      await writeFuseFile(adapter, "/outside/input", new TextEncoder().encode("outside"));
      await writeFuseFile(adapter, "/project-sibling/input", new TextEncoder().encode("sibling"));
      await symlinkFusePath(adapter, "input", "/project/link");
      await symlinkFusePath(adapter, "/outside/input", "/project/escape");
      await symlinkFusePath(adapter, "/outside/missing", "/project/dangling");
      const core = adapter;
      const effects = (["create", "write", "append", "setattr", "mkdir", "unlink", "rmdir", "removeTree", "rename", "publish", "symlink", "link"] as const)
        .map(name => vi.spyOn(core, name));
      const read = vi.spyOn(core, "read");
      const readdir = vi.spyOn(adapter, "readdir");
      const fs = createModule({ adapter: adapter, root: "/project", cwd: "/project/work" });
      expect(new Set(rootedOperations.map((entry) => entry.operation)).size).toBe(21);
      expect(readHostOperationPolicy(fs[operation])).toBe(
        ["access", "lstat", "readFile", "readdir", "readlink", "realpath", "stat"].includes(
          operation
        )
          ? "re-issue"
          : "read-side-effect"
      );
      for (const outside of [
        "/outside/input",
        "../../outside/input",
        "/project-sibling/input",
        "/project/escape",
        "/project/dangling"
      ]) {
        const absoluteTarget =
          operation === "symlink" && operand === "target" && outside.startsWith("/project/");
        await expect(call(fs, outside)).rejects.toMatchObject({
          code: absoluteTarget ? "ENOTSUP" : "EACCES"
        });
      }
      for (const effect of effects) expect(effect).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
      expect(readdir).not.toHaveBeenCalled();
      expect(new TextDecoder().decode(await readFuseFile(adapter, "/outside/input"))).toBe("outside");
      expect(new TextDecoder().decode(await readFuseFile(adapter, "/project-sibling/input"))).toBe(
        "sibling"
      );
      await call(
        fs,
        operation === "symlink" && operand === "target" ? inside : `/project/${inside}`
      );
    }
  );
});

it("confines native mkdtemp names while preserving prefix separators", async () => {
  const adapter = createMemoryFuseFileSystem();
  await mkdirFusePath(adapter, "/work");
  const fs = makeFsModule({ adapter: adapter, root: "/work" });
  await expect(fs.mkdtemp("/work")).rejects.toMatchObject({ code: "EACCES" });
  expect((await readFuseDirectory(adapter, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["work"]);
  const created = await fs.mkdtemp("/work/");
  expect(created.startsWith("/work/")).toBe(true);
  expect((await fs.stat(created)).isDirectory()).toBe(true);
  expect((await readFuseDirectory(adapter, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["work"]);
});

it.each([
  'import fs from "node:fs";',
  'import fs from "node:fs/promises";',
  'import { promises as fs } from "node:fs";',
  'import { readFile } from "node:fs/promises"; const fs = { readFile };'
])("supports standard filesystem ESM imports: %s", async (statement) => {
  const adapter = createMemoryFuseFileSystem();
  await writeFuseFile(adapter, "/input.txt", new TextEncoder().encode("portable"));
  const fs = makeFsModule({ adapter: adapter });
  await expect(
    run(statement + ' export const text = await fs.readFile("/input.txt", "utf8");', {
      sourceType: "module",
      modules: { "node:fs": fs, "node:fs/promises": fs }
    })
  ).resolves.toMatchObject({ ok: true, returnValue: { text: "portable" } });
});

it("rejects safe-fs in the fs option at construction with actionable guidance", () => {
  expect(() =>
    makeFsModule({ fs: createMemoryFuseFileSystem() } as never)
  ).toThrow("fs module requires an explicit native FUSE adapter.");
});
