import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { installSkill } from "./skills.js";

it("installs skill content through a borrowed native FUSE provider", async () => {
  const fs = createMemoryFuseFileSystem();
  await installSkill(
    "claude",
    { name: "demo", content: "---\nname: demo\ndescription: Virtual skill\n---\n# Demo" },
    { fs, cwd: "/workspace", homeDir: "/home" }
  );
  expect(
    new TextDecoder().decode(await readFuseFile(fs, "/workspace/.claude/skills/demo/SKILL.md"))
  ).toContain("# Demo");
});
