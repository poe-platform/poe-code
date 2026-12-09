import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, createNodeFsBridge, readFuseFile } from "@poe-code/safe-fs";
import { installSkill, type InstallSkillFileSystem } from "./skills.js";

it("installs skill content through the Node bridge of a native FUSE provider", async () => {
  const fs = createMemoryFuseFileSystem();
  const bridge: InstallSkillFileSystem = createNodeFsBridge(fs, { cwd: "/" });
  expect(typeof bridge.unlink).toBe("function");
  await installSkill(
    "claude",
    { name: "demo", content: "---\nname: demo\ndescription: Virtual skill\n---\n# Demo" },
    { fs: bridge, cwd: "/workspace", homeDir: "/home" }
  );
  expect(
    new TextDecoder().decode(await readFuseFile(fs, "/workspace/.claude/skills/demo/SKILL.md"))
  ).toContain("# Demo");
});
