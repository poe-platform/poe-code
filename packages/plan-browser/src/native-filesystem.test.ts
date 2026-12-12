import type { FuseEntry, FuseInode } from "@poe-platform/safe-fs/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import {
  renameFusePath,
  mkdirFusePath,
  readFuseFile,
  writeFuseFile,
  statFusePath,
  symlinkFusePath
} from "@poe-platform/safe-fs/runtime-core";
import { discoverAllPlans } from "./discovery.js";
import {
  archivePlan,
  savePlanForLater,
  unarchivePlan,
  restorePlanFromLater,
  setPlanReadiness
} from "./actions.js";

let host: ReturnType<typeof createMemoryFuseFileSystem>;
vi.mock("@poe-platform/safe-fs/node", () => ({ openRealFuseFileSystem: async () => host }));
afterEach(async () => {
  if (host) await host.destroy();
});
const bytes = (value: string) => new TextEncoder().encode(value);

async function fixture() {
  host = createMemoryFuseFileSystem();
  await mkdirFusePath(host, "/repo/docs/plans", { recursive: true });
  await writeFuseFile(host, "/repo/docs/plans/plan.md", bytes("# Native plan\n"));
  return {
    cwd: "/repo",
    homeDir: "/home/test",
    configPath: "/home/test/.poe-code/config.yaml",
    projectConfigPath: "/repo/.poe-code/config.yaml"
  };
}

it("discovers native plans through a borrowed core without destroying it", async () => {
  const options = await fixture(),
    destroy = vi.spyOn(host, "destroy");
  const entries = await discoverAllPlans({ ...options, fs: host });
  expect(entries).toMatchObject([
    { title: "Native plan", absolutePath: "/repo/docs/plans/plan.md" }
  ]);
  expect(destroy).not.toHaveBeenCalled();
  expect(await readFuseFile(host, "/repo/docs/plans/plan.md")).toEqual(bytes("# Native plan\n"));
});

it("destroys the default discovery core after completion", async () => {
  const options = await fixture(),
    destroy = vi.spyOn(host, "destroy");
  expect(await discoverAllPlans(options)).toHaveLength(1);
  expect(destroy).toHaveBeenCalledOnce();
});

it("archives through native inodes and refuses an occupied destination", async () => {
  await fixture();
  const entry = { absolutePath: "/repo/docs/plans/plan.md" };
  expect(await archivePlan(entry, host)).toBe("/repo/docs/plans/archive/plan.md");
  await writeFuseFile(host, entry.absolutePath, bytes("replacement"));
  await expect(archivePlan(entry, host)).rejects.toThrow("destination already exists");
  expect(await readFuseFile(host, entry.absolutePath)).toEqual(bytes("replacement"));
  expect(await readFuseFile(host, "/repo/docs/plans/archive/plan.md")).toEqual(
    bytes("# Native plan\n")
  );
});

it("does not save through a symlinked later directory", async () => {
  await fixture();
  await mkdirFusePath(host, "/outside");
  await symlinkFusePath(host, "/outside", "/repo/docs/plans/later");
  await expect(
    savePlanForLater({ absolutePath: "/repo/docs/plans/plan.md", format: "markdown" }, host, {
      reason: "later"
    })
  ).rejects.toThrow("symbolic link");
  await expect(statFusePath(host, "/outside/plan.md")).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFuseFile(host, "/repo/docs/plans/plan.md")).toEqual(bytes("# Native plan\n"));
});

it.each([false, true])(
  "retains the admitted archive directory when its pathname is replaced before rename (existing=%s)",
  async (existing) => {
    await fixture();
    await mkdirFusePath(host, "/outside");
    if (existing) await mkdirFusePath(host, "/repo/docs/plans/archive");
    let swapped = false;
    async function swap(parent: FuseInode, name: Uint8Array, entry: FuseEntry): Promise<FuseEntry> {
      if (!swapped && new TextDecoder().decode(name) === "archive") {
        swapped = true;
        await host.rename!(parent, name, parent, bytes("retained-archive"));
        await host.symlink!(parent, name, bytes("/outside"));
      }
      return entry;
    }
    if (existing) {
      const lookup = host.lookup.bind(host);
      vi.spyOn(host, "lookup").mockImplementation(async (parent, name, options) =>
        swap(parent, name, await lookup(parent, name, options))
      );
    } else {
      const mkdir = host.mkdir!.bind(host);
      vi.spyOn(host, "mkdir").mockImplementation(async (parent, name, mode, options) =>
        swap(parent, name, await mkdir(parent, name, mode, options))
      );
    }
    await archivePlan({ absolutePath: "/repo/docs/plans/plan.md" }, host);
    expect(swapped).toBe(true);
    await expect(statFusePath(host, "/outside/plan.md")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFuseFile(host, "/repo/docs/plans/retained-archive/plan.md")).toEqual(
      bytes("# Native plan\n")
    );
  }
);

it.each(["archive", "later"])(
  "retains the admitted %s directory while restoring a plan",
  async (directory) => {
    await fixture();
    await mkdirFusePath(host, "/outside");
    await writeFuseFile(host, "/outside/plan.md", bytes("outside"));
    if (directory === "archive")
      await archivePlan({ absolutePath: "/repo/docs/plans/plan.md" }, host);
    else
      await savePlanForLater(
        { absolutePath: "/repo/docs/plans/plan.md", format: "markdown" },
        host,
        { reason: "later" }
      );
    const lookup = host.lookup.bind(host);
    let swapped = false;
    vi.spyOn(host, "lookup").mockImplementation(async (parent, name, options) => {
      const entry = await lookup(parent, name, options);
      if (!swapped && new TextDecoder().decode(name) === directory) {
        swapped = true;
        await host.rename!(parent, name, parent, bytes("retained"));
        await host.symlink!(parent, name, bytes("/outside"));
      }
      return entry;
    });
    const restore = directory === "archive" ? unarchivePlan : restorePlanFromLater;
    await restore({ absolutePath: `/repo/docs/plans/${directory}/plan.md` }, host);
    expect(swapped).toBe(true);
    expect(await readFuseFile(host, "/outside/plan.md")).toEqual(bytes("outside"));
    expect(
      new TextDecoder().decode(await readFuseFile(host, "/repo/docs/plans/plan.md"))
    ).toContain("# Native plan");
  }
);

it.each(["readiness", "save"])(
  "keeps %s metadata writes in the admitted parent after pathname replacement",
  async (action) => {
    await fixture();
    await mkdirFusePath(host, "/outside");
    await writeFuseFile(host, "/outside/plan.md", bytes("outside"));
    const release = host.release.bind(host);
    let swapped = false;
    vi.spyOn(host, "release").mockImplementation(async (...args) => {
      await release(...args);
      if (!swapped) {
        swapped = true;
        await renameFusePath(host, "/repo/docs/plans", "/repo/docs/retained");
        await symlinkFusePath(host, "/outside", "/repo/docs/plans");
      }
    });
    if (action === "readiness") await setPlanReadiness("/repo/docs/plans/plan.md", "ready", host);
    else
      await savePlanForLater(
        { absolutePath: "/repo/docs/plans/plan.md", format: "markdown" },
        host,
        { reason: "later" }
      );
    expect(swapped).toBe(true);
    expect(await readFuseFile(host, "/outside/plan.md")).toEqual(bytes("outside"));
    await expect(statFusePath(host, "/outside/later")).rejects.toMatchObject({ code: "ENOENT" });
    expect(
      new TextDecoder().decode(
        await readFuseFile(host, `/repo/docs/retained/${action === "save" ? "later/" : ""}plan.md`)
      )
    ).toContain(action === "save" ? "saved_for_later:" : "readiness: ready");
  }
);

it("destroys an owned discovery core when parsing fails, preserving the primary error", async () => {
  const options = await fixture();
  await writeFuseFile(host, "/repo/docs/plans/plan.md", bytes("---\nkind: unknown\n---\n"));
  const destroy = host.destroy.bind(host);
  const cleanup = vi.spyOn(host, "destroy").mockImplementation(async () => {
    await destroy();
    throw new Error("cleanup failed");
  });
  try {
    await expect(discoverAllPlans(options)).rejects.toThrow("unsupported frontmatter kind");
    expect(cleanup).toHaveBeenCalledOnce();
  } finally {
    cleanup.mockRestore();
  }
});

it("reads discovered plans through the retained directory after its pathname is replaced", async () => {
  const options = await fixture();
  await mkdirFusePath(host, "/outside");
  await writeFuseFile(host, "/outside/plan.md", bytes("# Outside"));
  const readdir = host.readdir.bind(host);
  let swapped = false;
  vi.spyOn(host, "readdir").mockImplementation(async (...args) => {
    const page = await readdir(...args);
    if (!swapped) {
      swapped = true;
      await renameFusePath(host, "/repo/docs/plans", "/repo/docs/retained");
      await symlinkFusePath(host, "/outside", "/repo/docs/plans");
    }
    return page;
  });
  const entries = await discoverAllPlans({ ...options, fs: host });
  expect(swapped).toBe(true);
  expect(entries).toMatchObject([{ title: "Native plan" }]);
});

it.each(["readiness", "save"])(
  "refuses a final symlink introduced before the %s write",
  async (action) => {
    await fixture();
    await writeFuseFile(host, "/outside.md", bytes("outside"));
    const release = host.release.bind(host);
    let swapped = false;
    vi.spyOn(host, "release").mockImplementation(async (...args) => {
      await release(...args);
      if (!swapped) {
        swapped = true;
        await renameFusePath(host, "/repo/docs/plans/plan.md", "/repo/docs/plans/retained.md");
        await symlinkFusePath(host, "/outside.md", "/repo/docs/plans/plan.md");
      }
    });
    const pending =
      action === "readiness"
        ? setPlanReadiness("/repo/docs/plans/plan.md", "ready", host)
        : savePlanForLater({ absolutePath: "/repo/docs/plans/plan.md", format: "markdown" }, host, {
            reason: "later"
          });
    await expect(pending).rejects.toMatchObject({ code: "ELOOP" });
    expect(swapped).toBe(true);
    expect(await readFuseFile(host, "/outside.md")).toEqual(bytes("outside"));
  }
);

it.each(["rename", "mkdir", "rmdir"] as const)(
  "refuses archive before effects when %s is unsupported",
  async (method) => {
    await fixture();
    await expect(
      archivePlan({ absolutePath: "/repo/docs/plans/plan.md" }, { ...host, [method]: undefined })
    ).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(await readFuseFile(host, "/repo/docs/plans/plan.md")).toEqual(bytes("# Native plan\n"));
    await expect(statFusePath(host, "/repo/docs/plans/archive")).rejects.toMatchObject({
      code: "ENOENT"
    });
  }
);
