import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, FsError, readFuseFile } from "@poe-platform/safe-fs/core";
import { installSkill } from "@poe-code/agent-skill-config-rust";

test("native skill installation shares the caller's public SafeFS runtime", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const skill = { name: "example", content: "# Example skill\n" };
  const options = { fs, cwd: "/repo", homeDir: "/home", scope: "global" };
  const result = await installSkill("claude", skill, options);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, result.skillPath)), skill.content);
  await assert.rejects(installSkill("claude", skill, { ...options, homeDir: "/invalid\0" }),
    error => error.constructor === FsError && error.code === "EINVAL");
});
