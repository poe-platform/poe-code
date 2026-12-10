import { afterEach, expect, it, vi } from "vitest";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { createFs } from "../../../tests/helpers/fuse-filesystem.js";
import { openTaskList } from "./open.js";
import { moveTasks } from "./move.js";

const host = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("#task-list-host", () => ({ openDefaultFileSystem: host.open }));
afterEach(() => vi.clearAllMocks());

it.each(["yaml-file", "markdown-dir"] as const)(
  "owns the default %s filesystem until close, once",
  async (type) => {
    const fs = await createFs();
    const destroy = vi.spyOn(fs, "destroy");
    host.open.mockResolvedValue(fs);
    const tasks = await openTaskList({ type, path: "/tasks", create: true });
    await tasks.list("work").create({ id: "test", name: "Test" });
    expect(destroy).not.toHaveBeenCalled();
    await tasks.close();
    await tasks.close();
    expect(destroy).toHaveBeenCalledOnce();
  }
);

it("leaves an injected filesystem usable after closing its task list", async () => {
  const fs = await createFs();
  const tasks = await openTaskList({ type: "markdown-dir", path: "/tasks", create: true, fs });
  const destroy = vi.spyOn(fs, "destroy");
  await tasks.close();
  expect(destroy).not.toHaveBeenCalled();
  expect(await readFuseDirectory(fs, "/tasks")).toEqual([]);
});

it.each(["lookup", "options"])(
  "closes an owned filesystem after a %s failure and preserves that failure",
  async (stage) => {
    const fs = await createFs();
    const failure = new Error("open failed");
    if (stage === "lookup")
      fs.lookup = async () => {
        throw failure;
      };
    const destroy = vi.spyOn(fs, "destroy").mockRejectedValue(new Error("close failed"));
    host.open.mockResolvedValue(fs);
    try {
      await expect(
        openTaskList({
          type: "yaml-file",
          get path() {
            if (stage === "options") throw failure;
            return "/tasks";
          }
        })
      ).rejects.toBe(failure);
      expect(destroy).toHaveBeenCalledOnce();
    } finally {
      destroy.mockRestore();
    }
  }
);

it("closes the default source after moveTasks cannot initialize its target", async () => {
  const sourceFs = await createFs();
  const source = await openTaskList({
    type: "markdown-dir",
    path: "/tasks",
    create: true,
    fs: sourceFs
  });
  await source.list("work").create({ id: "test", name: "Test" });
  const targetFs = await createFs();
  const failure = new Error("target denied");
  targetFs.lookup = async () => {
    throw failure;
  };
  host.open.mockResolvedValueOnce(sourceFs).mockResolvedValueOnce(targetFs);
  const sourceDestroy = vi.spyOn(sourceFs, "destroy"),
    targetDestroy = vi.spyOn(targetFs, "destroy");
  await expect(
    moveTasks({
      source: { type: "markdown-dir", path: "/tasks" },
      target: { type: "markdown-dir", path: "/tasks" }
    })
  ).rejects.toBe(failure);
  expect(sourceDestroy).toHaveBeenCalledOnce();
  expect(targetDestroy).toHaveBeenCalledOnce();
});
