import { expect, it, vi } from "vitest";
import { createFs, readText } from "../packages/config-mutations/testing/native.js";
import { installSkill } from "./skills.js";

const host = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@poe-code/safe-fs/fs/real", () => ({ openRealFuseFileSystem: host.open }));

it("owns default skill storage until installation completes", async () => {
  const fs = await createFs(),
    destroy = vi.fn(async () => {
      expect(await readText(fs, "/workspace/.claude/skills/demo/SKILL.md")).toBe("# Demo");
    });
  host.open.mockResolvedValueOnce({ ...fs, destroy });
  await installSkill(
    "claude",
    { name: "demo", content: "# Demo" },
    { cwd: "/workspace", homeDir: "/home/test" }
  );
  expect(destroy).toHaveBeenCalledOnce();
});
it("keeps source read errors when owned cleanup also fails", async () => {
  const fs = await createFs(),
    failure = new Error("read denied");
  const destroy = vi.fn(async () => {
    throw new Error("cleanup failed");
  });
  host.open.mockResolvedValueOnce({
    ...fs,
    lookup: async () => {
      throw failure;
    },
    destroy
  });
  await expect(
    installSkill("claude", { name: "demo", file: "skill.md" }, { cwd: "/workspace" })
  ).rejects.toBe(failure);
  expect(destroy).toHaveBeenCalledOnce();
});
it("surfaces owned cleanup errors after successful installation", async () => {
  const fs = await createFs(),
    failure = new Error("cleanup failed");
  host.open.mockResolvedValueOnce({
    ...fs,
    destroy: async () => {
      throw failure;
    }
  });
  await expect(
    installSkill(
      "claude",
      { name: "demo", content: "# Demo" },
      { cwd: "/workspace", homeDir: "/home/test" }
    )
  ).rejects.toBe(failure);
});
