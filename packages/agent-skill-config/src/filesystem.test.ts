import {
  mkdirFusePath,
  writeFuseFile,
  readFuseFile,
  statFusePath,
  readFuseDirectory
} from "@poe-platform/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs";
import {
  resolveSkillReferenceAsync,
  bridgeActiveSkillsAsync,
  cleanupBridgedSkillsAsync,
  appendExcludeBlockAsync
} from "./index.js";

it("discovers and bridges skills with cleanup and git excludes inside a virtual provider", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/workspace/.poe-code/skills/demo", { recursive: true });
  await mkdirFusePath(fs, "/workspace/.git/info", { recursive: true });
  await writeFuseFile(fs, "/workspace/.git/info/exclude", new TextEncoder().encode("sentinel\n"));
  await writeFuseFile(
    fs,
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
  expect(
    new TextDecoder().decode(await readFuseFile(fs, "/workspace/.git/info/exclude"))
  ).toContain(".claude/skills/demo");
  await cleanupBridgedSkillsAsync(manifest, options);
  await expect(statFusePath(fs, "/workspace/.claude/skills/demo")).rejects.toMatchObject({
    code: "ENOENT"
  });
  expect(new TextDecoder().decode(await readFuseFile(fs, "/workspace/.git/info/exclude"))).toBe(
    "sentinel\n"
  );
});

it("shares bridge ownership and preserves skills modified by the caller", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/workspace/.poe-code/skills/demo", { recursive: true });
  await writeFuseFile(
    fs,
    "/workspace/.poe-code/skills/demo/SKILL.md",
    new TextEncoder().encode("original")
  );
  const options = { fs, cwd: "/workspace", homeDir: "/home" };
  const first = await bridgeActiveSkillsAsync("claude", ["demo"], "first", options);
  const second = await bridgeActiveSkillsAsync("claude", ["demo"], "second", options);
  expect(second.entries).toHaveLength(1);
  await cleanupBridgedSkillsAsync(first, options);
  expect((await statFusePath(fs, "/workspace/.claude/skills/demo")).type).toBe("directory");
  await writeFuseFile(
    fs,
    "/workspace/.claude/skills/demo/SKILL.md",
    new TextEncoder().encode("caller change")
  );
  await cleanupBridgedSkillsAsync(second, options);
  expect(
    new TextDecoder().decode(await readFuseFile(fs, "/workspace/.claude/skills/demo/SKILL.md"))
  ).toBe("caller change");
  await cleanupBridgedSkillsAsync(second, options);
});

it("does not overwrite collisions or accept cleanup from a different provider", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/workspace/.poe-code/skills/demo", { recursive: true });
  await mkdirFusePath(fs, "/workspace/.claude/skills/demo", { recursive: true });
  await writeFuseFile(
    fs,
    "/workspace/.poe-code/skills/demo/SKILL.md",
    new TextEncoder().encode("source")
  );
  await writeFuseFile(
    fs,
    "/workspace/.claude/skills/demo/SKILL.md",
    new TextEncoder().encode("sentinel")
  );
  const options = { fs, cwd: "/workspace", homeDir: "/home" };
  const manifest = await bridgeActiveSkillsAsync("claude", ["demo"], "collision", options);
  expect(manifest.warnings[0].kind).toBe("local-collision");
  const unrelated = createMemoryFuseFileSystem();
  onTestFinished(() => unrelated.destroy());
  await expect(cleanupBridgedSkillsAsync(manifest, { ...options, fs: unrelated })).rejects.toThrow(
    "filesystem conflicts"
  );
  await cleanupBridgedSkillsAsync(manifest, options);
  expect(
    new TextDecoder().decode(await readFuseFile(fs, "/workspace/.claude/skills/demo/SKILL.md"))
  ).toBe("sentinel");
});

it("rolls back its own partially copied target when cancellation arrives", async () => {
  const backing = createMemoryFuseFileSystem();
  onTestFinished(() => backing.destroy());
  await mkdirFusePath(backing, "/workspace/.poe-code/skills/demo", { recursive: true });
  await writeFuseFile(
    backing,
    "/workspace/.poe-code/skills/demo/SKILL.md",
    new TextEncoder().encode("source")
  );
  const controller = new AbortController();
  const reason = new Error("cancel copy");
  const fs: import("@poe-platform/safe-fs").FuseFileSystem = {
    ...backing,
    async write(...args) {
      const result = await backing.write(...args);
      controller.abort(reason);
      return result;
    }
  };
  await expect(
    bridgeActiveSkillsAsync("claude", ["demo"], "cancelled", {
      fs,
      cwd: "/workspace",
      homeDir: "/home",
      signal: controller.signal
    })
  ).rejects.toBe(reason);
  await expect(statFusePath(backing, "/workspace/.claude/skills/demo")).rejects.toMatchObject({
    code: "ENOENT"
  });
  expect(
    new TextDecoder().decode(
      await readFuseFile(backing, "/workspace/.poe-code/skills/demo/SKILL.md")
    )
  ).toBe("source");
});

it("rejects a regular file used as a skill directory", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/repo/.poe-code/skills", { recursive: true });
  await writeFuseFile(fs, "/repo/.poe-code/skills/demo", new TextEncoder().encode("file"));
  expect(
    await resolveSkillReferenceAsync("demo", { fs, cwd: "/repo", homeDir: "/home" })
  ).toMatchObject({ kind: "not-found" });
});

it("preserves executable skill files while copying incrementally", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/repo/.poe-code/skills/demo", { recursive: true });
  const file = "/repo/.poe-code/skills/demo/run.sh";
  await writeFuseFile(fs, file, new Uint8Array(200_000), { mode: 0o751 });
  const read = vi.spyOn(fs, "read");
  const options = { fs, cwd: "/repo", homeDir: "/home" };
  const manifest = await bridgeActiveSkillsAsync("claude", ["demo"], "copy", options);
  expect((await statFusePath(fs, "/repo/.claude/skills/demo/run.sh")).mode & 0o7777).toBe(0o751);
  expect(read.mock.calls.every((args) => args[3] <= 65536)).toBe(true);
  await cleanupBridgedSkillsAsync(manifest, options);
});

it("removes partial Git exclude scratch after cancellation", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/repo/.git/info", { recursive: true });
  await writeFuseFile(fs, "/repo/.git/info/exclude", new TextEncoder().encode("original\n"));
  const controller = new AbortController();
  const reason = new Error("cancel exclude write");
  const write = fs.write!;
  vi.spyOn(fs, "write").mockImplementation(async (...args) => {
    await write(...args);
    controller.abort(reason);
    throw reason;
  });
  await expect(
    appendExcludeBlockAsync(
      { fs, cwd: "/repo", homeDir: "/home", signal: controller.signal },
      "run",
      [".claude"]
    )
  ).rejects.toBe(reason);
  expect(
    (await readFuseDirectory(fs, "/repo/.git/info")).map((entry) =>
      new TextDecoder().decode(entry.name)
    )
  ).toEqual(["exclude"]);
  expect(new TextDecoder().decode(await readFuseFile(fs, "/repo/.git/info/exclude"))).toBe(
    "original\n"
  );
});
