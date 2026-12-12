import { createFs } from "../../../tests/helpers/fuse-filesystem.js";
import { entryPath } from "../../../tests/helpers/fuse-filesystem.js";
import { BytePath, type FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { mkdirFusePath, rmdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile, removeFusePath, renameFusePath, symlinkFusePath, statFusePath, readlinkFusePath } from "@poe-platform/safe-fs/runtime-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse, stringify } from "yaml";
import * as api from "./index.js";
import { addWorktreeEntry, removeWorktreeEntry, writeRegistry } from "./registry.js";
import type { ExecFn, Worktree } from "./types.js";

const REGISTRY = "/repo/.poe-code/worktrees.yaml";
const WORKTREES = "/repo/.poe-code/worktrees";

async function snapshot(fs: FuseFileSystem, directory = "/"): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {};
  for (const entry of await readFuseDirectory(fs, directory)) {
    const path = `${directory === "/" ? "" : directory}/${new TextDecoder().decode(entry.name)}`;
    result[path] = entry.type === "symlink" ? { type: entry.type, target: await readlinkFusePath(fs, path) }
      : entry.type === "file" ? { type: entry.type, bytes: await readFuseFile(fs, path) }
      : { type: entry.type };
    if (entry.type === "directory") Object.assign(result, await snapshot(fs, path));
  }
  return result;
}

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function gate() {
  const entered = signal();
  const released = signal();
  return {
    entered: entered.promise,
    release: released.resolve,
    wait: async () => {
      entered.resolve();
      await released.promise;
    }
  };
}

function entry(name: string): Worktree {
  return {
    name, path: `${WORKTREES}/${name}`, branch: `poe-code/${name}`,
    baseBranch: "main", createdAt: "2026-08-26T00:00:00.000Z",
    source: "test", agent: "test", status: "active"
  };
}

async function fixture(names: string[] = []) {
  const base = await createFs({
    [REGISTRY]: stringify({ worktrees: names.map(entry) })
  });
  const contended = signal();
  const checkouts = new Set(names);
  const exec = vi.fn<ExecFn>(async (command) => {
    for (const name of ["alpha", "beta"]) {
      if (command.startsWith(`git worktree remove '${WORKTREES}/${name}'`)) {
        checkouts.delete(name);
      }
      if (command.startsWith(`git worktree add -b 'poe-code/${name}'`)) {
        checkouts.add(name);
      }
    }
    return { stdout: command === "git rev-parse --is-inside-work-tree" ? "true\n" : "", stderr: "" };
  });
  function wrapper(): FuseFileSystem {
    return {
      ...base,
      mkdir: async (parent, name, mode, options) => {
        const path = await entryPath(base, parent, name);
        try {
          return await base.mkdir!(parent, name, mode, options);
        } catch (error) {
          if (path === `${REGISTRY}.lock` && (error as NodeJS.ErrnoException).code === "EEXIST") {
            contended.resolve();
          }
          throw error;
        }
      }
    } as FuseFileSystem;
  }
  const createOptions = (name: string, fs = wrapper(), run = exec) => ({
    cwd: "/repo", name, baseBranch: "main", source: "test", agent: "test",
    registryFile: REGISTRY, worktreeDir: WORKTREES, deps: { fs, exec: run }
  });
  const removeOptions = (name: string, fs = wrapper(), run = exec) => ({
    cwd: "/repo", name, registryFile: REGISTRY, deps: { fs, exec: run }
  });
  async function overlap<T>(held: ReturnType<typeof gate>, startSecond: () => Promise<T>) {
    await held.entered;
    const second = startSecond();
    try {
      await Promise.race([second.then(() => undefined, () => undefined), contended.promise]);
    } finally {
      held.release();
    }
    return second;
  }
  return { base, wrapper, exec, checkouts, createOptions, removeOptions, overlap };
}

describe("registry lifecycle concurrency", () => {
  it("preserves overlapping creates across separately loaded APIs and fs wrappers", async () => {
    const setup = await fixture();
    const held = gate();
    const firstExec = vi.fn<ExecFn>(async (command, options) => {
      if (command.startsWith("git worktree add")) await held.wait();
      return setup.exec(command, options);
    });
    vi.resetModules();
    const independentApi = await import("./index.js");
    const first = api.createWorktree(setup.createOptions("alpha", setup.wrapper(), firstExec));
    await setup.overlap(held, () => independentApi.createWorktree(setup.createOptions("beta")));
    await first;
    expect((await api.readRegistry(REGISTRY, setup.wrapper())).worktrees.map(({ name }) => name).sort())
      .toEqual(["alpha", "beta"]);
  });

  it.each(["alpha", "beta"])("preserves status and reconciliation updates on %s", async (updatedName) => {
    const setup = await fixture(["alpha", "beta"]);
    const held = gate();
    const fs = setup.wrapper();
    const read = fs.read;
    fs.read = async (ino, handle, offset, length, options) => {
      const content = await read(ino, handle, offset, length, options);
      if (offset === 0n) await held.wait();
      return content;
    };
    const first = api.updateWorktreeStatus(REGISTRY, "alpha", "done", { fs });
    const reconciliation: Worktree["reconciliation"] = {
      committed: "present", uncommitted: "none", removed: false,
      cleanup: "not_needed", conflictFiles: [], threadId: "thread"
    };
    await setup.overlap(held, () => api.updateWorktreeEntry(REGISTRY, updatedName, (current) => ({
      ...current, reconciledAt: "2026-08-26T01:00:00.000Z", reconciliation
    }), { fs: setup.wrapper() }));
    await first;
    const { worktrees } = await api.readRegistry(REGISTRY, setup.wrapper());
    expect(worktrees.find(({ name }) => name === "alpha")?.status).toBe("done");
    expect(worktrees.find(({ name }) => name === updatedName)).toMatchObject({
      reconciledAt: "2026-08-26T01:00:00.000Z", reconciliation
    });
  });

  it.each(["add", "remove"])("serializes overlapping %s helpers", async (operation) => {
    const setup = await fixture(operation === "remove" ? ["alpha", "beta"] : []);
    const held = gate();
    const fs = setup.wrapper();
    const read = fs.read;
    fs.read = async (ino, handle, offset, length, options) => {
      const content = await read(ino, handle, offset, length, options);
      if (offset === 0n) await held.wait();
      return content;
    };
    const mutate = (name: string, target: FuseFileSystem) => operation === "add"
      ? addWorktreeEntry(REGISTRY, entry(name), target)
      : removeWorktreeEntry(REGISTRY, name, target);
    const first = mutate("alpha", fs);
    await setup.overlap(held, () => mutate("beta", setup.wrapper()));
    await first;
    expect((await api.readRegistry(REGISTRY, setup.wrapper())).worktrees.map(({ name }) => name).sort())
      .toEqual(operation === "add" ? ["alpha", "beta"] : []);
  });

  it("does not restore an entry removed during another create", async () => {
    const setup = await fixture(["beta"]);
    const held = gate();
    const firstExec = vi.fn<ExecFn>(async (command, options) => {
      if (command.startsWith("git worktree add")) await held.wait();
      return setup.exec(command, options);
    });
    const first = api.createWorktree(setup.createOptions("alpha", setup.wrapper(), firstExec));
    await setup.overlap(held, () => api.removeWorktree(setup.removeOptions("beta")));
    await first;
    expect((await api.readRegistry(REGISTRY, setup.wrapper())).worktrees.map(({ name }) => name))
      .toEqual(["alpha"]);
  });

  it("does not resurrect simultaneous removals", async () => {
    const setup = await fixture(["alpha", "beta"]);
    const held = gate();
    const fs = setup.wrapper();
    const read = fs.read;
    let reads = 0;
    fs.read = async (ino, handle, offset, length, options) => {
      const content = await read(ino, handle, offset, length, options);
      if (offset === 0n && ++reads === 1) await held.wait();
      return content;
    };
    const first = api.removeWorktree(setup.removeOptions("alpha", fs));
    await setup.overlap(held, () => api.removeWorktree(setup.removeOptions("beta")));
    await first;
    expect((await api.readRegistry(REGISTRY, setup.wrapper())).worktrees).toEqual([]);
  });

  it.each(["git", "registry"])("keeps successful entries through create %s compensation", async (failure) => {
    const setup = await fixture(["alpha"]);
    const held = gate();
    const fs = setup.wrapper();
    const rename = fs.rename!;
    fs.rename = async (parent, name, destination, target, options) => {
      const registry = parse(new TextDecoder().decode(await readFuseFile(fs, new BytePath(name), { root: parent })));
      if (failure === "registry" && registry.worktrees.some((worktree: Worktree) => worktree.name === "alpha" && worktree.status === "active")) {
        throw new Error("registry failure");
      }
      return await rename(parent, name, destination, target, options);
    };
    const firstExec = vi.fn<ExecFn>(async (command, options) => {
      if (command.startsWith("git worktree add")) {
        await held.wait();
        if (failure === "git") throw new Error("git failure");
      }
      return setup.exec(command, options);
    });
    const first = api.createWorktree(setup.createOptions("alpha", fs, firstExec)).catch((error: unknown) => error);
    await setup.overlap(held, () => api.createWorktree(setup.createOptions("beta")));
    expect(await first).toEqual(new Error(`${failure} failure`));
    const { worktrees } = await api.readRegistry(REGISTRY, setup.wrapper());
    expect(worktrees.find(({ name }) => name === "alpha")?.status).toBe("failed");
    expect(worktrees.find(({ name }) => name === "beta")?.status).toBe("active");
  });

  it("keeps successful creates through remove compensation", async () => {
    const setup = await fixture(["alpha"]);
    const held = gate();
    const firstExec = vi.fn<ExecFn>(async () => {
      await held.wait();
      throw new Error("remove failure");
    });
    const first = api.removeWorktree(setup.removeOptions("alpha", setup.wrapper(), firstExec)).catch((error: unknown) => error);
    await setup.overlap(held, () => api.createWorktree(setup.createOptions("beta")));
    expect(await first).toEqual(new Error("remove failure"));
    expect((await api.readRegistry(REGISTRY, setup.wrapper())).worktrees.map(({ name, status }) => ({ name, status })))
      .toEqual([{ name: "alpha", status: "active" }, { name: "beta", status: "active" }]);
  });

  it("finishes same-name rollback before the next creator owns the checkout", async () => {
    const setup = await fixture();
    const held = gate();
    const fs = setup.wrapper();
    fs.rename = async () => { throw new Error("registry failure"); };
    const firstExec = vi.fn<ExecFn>(async (command, options) => {
      if (command.startsWith("git worktree add")) {
        await setup.exec(command, options);
        await held.wait();
        return { stdout: "", stderr: "" };
      }
      return setup.exec(command, options);
    });
    const first = api.createWorktree(setup.createOptions("alpha", fs, firstExec)).catch((error: unknown) => error);
    await setup.overlap(held, () => api.createWorktree({ ...setup.createOptions("alpha"), source: "second" }));
    expect(await first).toEqual(new Error("registry failure"));
    expect(setup.checkouts.has("alpha")).toBe(true);
    expect((await api.readRegistry(REGISTRY, setup.wrapper())).worktrees).toMatchObject([{ name: "alpha", source: "second" }]);
  });

  it("serializes same-name create/remove rather than reporting a missing in-flight create", async () => {
    const setup = await fixture();
    const held = gate();
    const firstExec = vi.fn<ExecFn>(async (command, options) => {
      if (command.startsWith("git worktree add")) await held.wait();
      return setup.exec(command, options);
    });
    const first = api.createWorktree(setup.createOptions("alpha", setup.wrapper(), firstExec));
    const second = await setup.overlap(held, () => api.removeWorktree(setup.removeOptions("alpha"))
      .then(() => "removed", (error: unknown) => error));
    await first;
    expect(second).toBe("removed");
    expect((await api.readRegistry(REGISTRY, setup.wrapper())).worktrees).toEqual([]);
    expect(setup.checkouts.has("alpha")).toBe(false);
  });

  it("coordinates direct registry replacement with field mutators", async () => {
    const setup = await fixture(["alpha"]);
    const held = gate();
    const fs = setup.wrapper();
    const rename = fs.rename!;
    fs.rename = async (parent, name, destination, target, options) => {
      await held.wait();
      return await rename(parent, name, destination, target, options);
    };
    const first = writeRegistry(REGISTRY, { worktrees: [entry("alpha"), entry("beta")] }, fs);
    await setup.overlap(held, () => api.updateWorktreeStatus(REGISTRY, "alpha", "done", { fs: setup.wrapper() }));
    await first;
    expect((await api.readRegistry(REGISTRY, setup.wrapper())).worktrees).toMatchObject([
      { name: "alpha", status: "done" }, { name: "beta", status: "active" }
    ]);
  });
});

describe("registry lock safety", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("holds a filesystem owner marker until the transaction finishes", async () => {
    const setup = await fixture(["alpha"]);
    const held = gate();
    const fs = setup.wrapper();
    const read = fs.read;
    fs.read = async (ino, handle, offset, length, options) => {
      if (offset === 0n) await held.wait();
      return read(ino, handle, offset, length, options);
    };
    const operation = api.updateWorktreeStatus(REGISTRY, "alpha", "done", { fs });
    await held.entered;
    let owners: unknown;
    try {
      owners = await readFuseDirectory(setup.base, `${REGISTRY}.lock`).then(entries => entries.map(entry => new TextDecoder().decode(entry.name)));
    } catch (error) {
      owners = error;
    } finally {
      held.release();
    }
    await operation;
    expect(owners).toHaveLength(1);
    await expect(statFusePath(setup.base, `${REGISTRY}.lock`, { followFinal: false })).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(["empty", "abandoned", "live"])("never steals a contended %s lock", async (owner) => {
    const setup = await fixture(["alpha"]);
    await mkdirFusePath(setup.base, `${REGISTRY}.lock`);
    if (owner !== "empty") await mkdirFusePath(setup.base, `${REGISTRY}.lock/${owner}`);
    const original = await snapshot(setup.base);
    let time = 0;
    vi.spyOn(Date, "now").mockImplementation(() => { time += 60_000; return time; });
    await expect(api.removeWorktree(setup.removeOptions("alpha"))).rejects.toThrow("lock");
    expect(setup.exec).not.toHaveBeenCalled();
    expect(await snapshot(setup.base)).toEqual(original);
  });

  it.each(["empty", "marked"])("does not remove a replaced owner's %s lock during release", async (replacement) => {
    const setup = await fixture(["alpha"]);
    const fs = setup.wrapper();
    const rename = fs.rename!;
    fs.rename = async (parent, name, destination, target, options) => {
      await rename(parent, name, destination, target, options);
      const owners = await readFuseDirectory(setup.base, `${REGISTRY}.lock`).then(entries => entries.map(entry => new TextDecoder().decode(entry.name)));
      for (const owner of owners) await rmdirFusePath(setup.base, `${REGISTRY}.lock/${owner}`);
      await rmdirFusePath(setup.base, `${REGISTRY}.lock`);
      await mkdirFusePath(setup.base, `${REGISTRY}.lock`);
      if (replacement === "marked") await mkdirFusePath(setup.base, `${REGISTRY}.lock/replacement-owner`);
    };
    await expect(api.updateWorktreeStatus(REGISTRY, "alpha", "done", { fs })).rejects.toThrow();
    expect(await readFuseDirectory(setup.base, `${REGISTRY}.lock`).then(entries => entries.map(entry => new TextDecoder().decode(entry.name)))).toEqual(replacement === "marked" ? ["replacement-owner"] : []);
  });

  it("does not remove unexpected files placed in the lock directory", async () => {
    const setup = await fixture(["alpha"]);
    const fs = setup.wrapper();
    const rename = fs.rename!;
    fs.rename = async (parent, name, destination, target, options) => {
      await rename(parent, name, destination, target, options);
      await writeFuseFile(setup.base, `${REGISTRY}.lock/keep`, new TextEncoder().encode("user data"));
    };
    await expect(api.updateWorktreeStatus(REGISTRY, "alpha", "done", { fs })).rejects.toThrow();
    expect(await readFuseFile(setup.base, `${REGISTRY}.lock/keep`).then(bytes => new TextDecoder().decode(bytes))).toBe("user data");
  });

  it("releases a lock when creating its owner marker fails", async () => {
    const setup = await fixture(["alpha"]);
    const fs = setup.wrapper();
    const mkdir = fs.mkdir!;
    fs.mkdir = async (parent, name, mode, options) => {
      const path = await entryPath(setup.base, parent, name);
      if (path.startsWith(`${REGISTRY}.lock/`)) throw new Error("owner marker failure");
      return mkdir(parent, name, mode, options);
    };
    await expect(api.updateWorktreeStatus(REGISTRY, "alpha", "done", { fs })).rejects.toThrow("owner marker failure");
    await expect(statFusePath(setup.base, `${REGISTRY}.lock`, { followFinal: false })).rejects.toMatchObject({ code: "ENOENT" });
    await api.updateWorktreeStatus(REGISTRY, "alpha", "done", { fs: setup.wrapper() });
  });

  it("waits while the owner is still initializing an empty lock", async () => {
    const setup = await fixture(["alpha", "beta"]);
    const held = gate();
    const fs = setup.wrapper();
    const mkdir = fs.mkdir!;
    fs.mkdir = async (parent, name, mode, options) => {
      const path = await entryPath(setup.base, parent, name);
      if (path.startsWith(`${REGISTRY}.lock/`)) await held.wait();
      return mkdir(parent, name, mode, options);
    };
    const first = api.updateWorktreeStatus(REGISTRY, "alpha", "done", { fs });
    await setup.overlap(held, () => api.updateWorktreeStatus(REGISTRY, "beta", "failed", { fs: setup.wrapper() }));
    await first;
    expect((await api.readRegistry(REGISTRY, setup.wrapper())).worktrees).toMatchObject([
      { name: "alpha", status: "done" }, { name: "beta", status: "failed" }
    ]);
    await expect(statFusePath(setup.base, `${REGISTRY}.lock`, { followFinal: false })).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("makes simultaneous abandoned-lock contenders fail without removing the owner", async () => {
    const setup = await fixture(["alpha", "beta"]);
    await mkdirFusePath(setup.base, `${REGISTRY}.lock`);
    await mkdirFusePath(setup.base, `${REGISTRY}.lock/abandoned`);
    const original = await snapshot(setup.base);
    let time = 0;
    vi.spyOn(Date, "now").mockImplementation(() => { time += 60_000; return time; });
    vi.resetModules();
    const independentApi = await import("./index.js");
    const results = await Promise.allSettled([
      api.removeWorktree(setup.removeOptions("alpha")),
      independentApi.removeWorktree(setup.removeOptions("beta"))
    ]);
    expect(results).toMatchObject([{ status: "rejected" }, { status: "rejected" }]);
    expect(setup.exec).not.toHaveBeenCalled();
    expect(await snapshot(setup.base)).toEqual(original);
  });

  it("coordinates normalized path aliases without a shared wrapper", async () => {
    const setup = await fixture(["alpha", "beta"]);
    const held = gate();
    const fs = setup.wrapper();
    const read = fs.read;
    fs.read = async (ino, handle, offset, length, options) => {
      const content = await read(ino, handle, offset, length, options);
      if (offset === 0n) await held.wait();
      return content;
    };
    const first = api.updateWorktreeStatus(REGISTRY, "alpha", "done", { fs });
    await setup.overlap(held, () => api.updateWorktreeStatus(
      "/repo/.poe-code/./worktrees.yaml", "beta", "failed", { fs: setup.wrapper() }
    ));
    await first;
    expect((await api.readRegistry(REGISTRY, setup.wrapper())).worktrees).toMatchObject([
      { name: "alpha", status: "done" }, { name: "beta", status: "failed" }
    ]);
  });

  it("preserves operation and cleanup errors and leaves an unreleasable lock closed", async () => {
    const setup = await fixture(["alpha"]);
    const fs = setup.wrapper();
    const rmdir = fs.rmdir!;
    fs.rmdir = async (parent, name, options) => {
      const path = await entryPath(setup.base, parent, name);
      if (path === `${REGISTRY}.lock`) throw new Error("release denied");
      return rmdir(parent, name, options);
    };
    const result = await api.updateWorktreeEntry(REGISTRY, "alpha", () => {
      throw new Error("callback failure");
    }, { fs }).catch((error: unknown) => error);
    expect(result).toBeInstanceOf(AggregateError);
    expect((result as AggregateError).errors).toEqual([new Error("callback failure"), new Error("release denied")]);
    expect(await readFuseDirectory(setup.base, `${REGISTRY}.lock`).then(entries => entries.map(entry => new TextDecoder().decode(entry.name)))).toEqual([]);
    let time = 0;
    vi.spyOn(Date, "now").mockImplementation(() => { time += 60_000; return time; });
    await expect(api.removeWorktree(setup.removeOptions("alpha"))).rejects.toThrow("lock");
    expect(setup.exec).not.toHaveBeenCalled();
  });

  it("does not treat acquisition permission errors as contention", async () => {
    const setup = await fixture(["alpha"]);
    const fs = setup.wrapper();
    const mkdir = fs.mkdir!;
    fs.mkdir = async (parent, name, mode, options) => {
      const path = await entryPath(setup.base, parent, name);
      if (path === `${REGISTRY}.lock`) throw Object.assign(new Error("lock denied"), { code: "EACCES" });
      return mkdir(parent, name, mode, options);
    };
    await expect(api.removeWorktree(setup.removeOptions("alpha", fs))).rejects.toThrow("lock denied");
    expect(setup.exec).not.toHaveBeenCalled();
    await expect(statFusePath(setup.base, `${REGISTRY}.lock`, { followFinal: false })).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(["read", "callback", "write"])("releases ownership after a %s failure", async (failure) => {
    const setup = await fixture(["alpha"]);
    const fs = setup.wrapper();
    if (failure === "read") fs.read = async () => { throw new Error("read failure"); };
    if (failure === "write") fs.rename = async () => { throw new Error("write failure"); };
    await expect(api.updateWorktreeEntry(REGISTRY, "alpha", (current) => {
      if (failure === "callback") throw new Error("callback failure");
      return { ...current, status: "done" };
    }, { fs })).rejects.toThrow(`${failure} failure`);
    await expect(statFusePath(setup.base, `${REGISTRY}.lock`, { followFinal: false })).rejects.toMatchObject({ code: "ENOENT" });
    await api.updateWorktreeStatus(REGISTRY, "alpha", "done", { fs: setup.wrapper() });
    expect(await readFuseDirectory(setup.base, "/repo/.poe-code").then(entries => entries.map(entry => new TextDecoder().decode(entry.name)))).toEqual(["worktrees.yaml"]);
  });

  it.each(["lock", "registry", "parent"])("rejects a symlinked %s before Git or mutation", async (target) => {
    const setup = await fixture(["alpha"]);
    await mkdirFusePath(setup.base, "/outside");
    await writeFuseFile(setup.base, "/outside/keep", new TextEncoder().encode("user data"));
    if (target === "lock") await symlinkFusePath(setup.base, "/outside", `${REGISTRY}.lock`);
    if (target === "registry") {
      await removeFusePath(setup.base, REGISTRY);
      await symlinkFusePath(setup.base, "/outside/keep", REGISTRY);
    }
    if (target === "parent") {
      await renameFusePath(setup.base, "/repo/.poe-code", "/repo/original");
      await symlinkFusePath(setup.base, "/outside", "/repo/.poe-code");
    }
    const original = await snapshot(setup.base);
    await expect(api.createWorktree(setup.createOptions("alpha"))).rejects.toThrow("symbolic link");
    expect(setup.exec).not.toHaveBeenCalled();
    expect(await snapshot(setup.base)).toEqual(original);
    expect(await readFuseFile(setup.base, "/outside/keep").then(bytes => new TextDecoder().decode(bytes))).toBe("user data");
  });
});
