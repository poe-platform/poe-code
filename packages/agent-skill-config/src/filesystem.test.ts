import { mkdirFusePath, writeFuseFile, readFuseFile, statFusePath } from '@poe-code/safe-fs/core';
import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import {
  resolveSkillReferenceAsync,
  bridgeActiveSkillsAsync,
  cleanupBridgedSkillsAsync
} from "./index.js";

it("discovers and bridges skills with cleanup and git excludes inside a virtual provider", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/workspace/.poe-code/skills/demo", { recursive: true });
  await mkdirFusePath(fs, "/workspace/.git/info", { recursive: true });
  await writeFuseFile(fs, "/workspace/.git/info/exclude", new TextEncoder().encode("sentinel\n"));
  await writeFuseFile(fs, 
    "/workspace/.poe-code/skills/demo/SKILL.md",
    new TextEncoder().encode("# Demo\nVirtual skill.")
  );
  const options = { fs, cwd: "/workspace", homeDir: "/home", signal: new AbortController().signal };
  expect(await resolveSkillReferenceAsync("demo", options)).toMatchObject({
    kind: "resolved",
    scope: "project"
  });
  const manifest = await bridgeActiveSkillsAsync("claude", ["demo"], "probe", options);
  expect(
    new TextDecoder().decode(await readFuseFile(fs, "/workspace/.claude/skills/demo/SKILL.md"))
  ).toContain("Virtual skill");
  expect(new TextDecoder().decode(await readFuseFile(fs, "/workspace/.git/info/exclude"))).toContain(
    ".claude/skills/demo"
  );
  await cleanupBridgedSkillsAsync(manifest, options);
  await expect(statFusePath(fs, "/workspace/.claude/skills/demo")).rejects.toMatchObject({ code: "ENOENT" });
  expect(new TextDecoder().decode(await readFuseFile(fs, "/workspace/.git/info/exclude"))).toBe(
    "sentinel\n"
  );
});

it("shares bridge ownership and preserves skills modified by the caller", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/workspace/.poe-code/skills/demo", { recursive: true });
  await writeFuseFile(fs, "/workspace/.poe-code/skills/demo/SKILL.md", new TextEncoder().encode("original"));
  const options = { fs, cwd: "/workspace", homeDir: "/home" };
  const first = await bridgeActiveSkillsAsync("claude", ["demo"], "first", options);
  const second = await bridgeActiveSkillsAsync("claude", ["demo"], "second", options);
  expect(second.entries).toHaveLength(1);
  await cleanupBridgedSkillsAsync(first, options);
  expect((await statFusePath(fs, "/workspace/.claude/skills/demo")).type).toBe("directory");
  await writeFuseFile(fs, "/workspace/.claude/skills/demo/SKILL.md", new TextEncoder().encode("caller change"));
  await cleanupBridgedSkillsAsync(second, options);
  expect(new TextDecoder().decode(await readFuseFile(fs, "/workspace/.claude/skills/demo/SKILL.md"))).toBe("caller change");
  await cleanupBridgedSkillsAsync(second, options);
});

it("does not overwrite collisions or accept cleanup from a different provider", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/workspace/.poe-code/skills/demo", { recursive: true });
  await mkdirFusePath(fs, "/workspace/.claude/skills/demo", { recursive: true });
  await writeFuseFile(fs, "/workspace/.poe-code/skills/demo/SKILL.md", new TextEncoder().encode("source"));
  await writeFuseFile(fs, "/workspace/.claude/skills/demo/SKILL.md", new TextEncoder().encode("sentinel"));
  const options = { fs, cwd: "/workspace", homeDir: "/home" };
  const manifest = await bridgeActiveSkillsAsync("claude", ["demo"], "collision", options);
  expect(manifest.warnings[0].kind).toBe("local-collision");
  const unrelated = createMemoryFuseFileSystem();
  onTestFinished(() => unrelated.destroy());
  await expect(cleanupBridgedSkillsAsync(manifest, { ...options, fs: unrelated })).rejects.toThrow("filesystem conflicts");
  await cleanupBridgedSkillsAsync(manifest, options);
  expect(new TextDecoder().decode(await readFuseFile(fs, "/workspace/.claude/skills/demo/SKILL.md"))).toBe("sentinel");
});

it("rolls back its own partially copied target when cancellation arrives", async () => {
  const backing = createMemoryFuseFileSystem();
  onTestFinished(() => backing.destroy());
  await mkdirFusePath(backing, "/workspace/.poe-code/skills/demo", { recursive: true });
  await writeFuseFile(backing, "/workspace/.poe-code/skills/demo/SKILL.md", new TextEncoder().encode("source"));
  const controller = new AbortController();
  const fs: import("@poe-code/safe-fs").FuseFileSystem = {
    ...backing,
    async write(...args) {
      const result = await backing.write(...args);
      controller.abort(new Error("cancel copy"));
      return result;
    }
  };
  await expect(bridgeActiveSkillsAsync("claude", ["demo"], "cancelled", {
    fs, cwd: "/workspace", homeDir: "/home", signal: controller.signal
  })).rejects.toMatchObject({ name: "AbortError" });
  await expect(statFusePath(backing, "/workspace/.claude/skills/demo")).rejects.toMatchObject({ code: "ENOENT" });
  expect(new TextDecoder().decode(await readFuseFile(backing, "/workspace/.poe-code/skills/demo/SKILL.md"))).toBe("source");
});
