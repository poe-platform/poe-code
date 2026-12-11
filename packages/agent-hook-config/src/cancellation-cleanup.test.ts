import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import {
  mkdirFusePath,
  writeFuseFile,
  readFuseFile,
  readFuseDirectory
} from "@poe-platform/safe-fs/runtime-core";
import { writeCodexHooks } from "./write-hooks-async.js";
import { bridgeHooks } from "./bridge-hooks-async.js";
import { symlinkHooks } from "./symlink-hooks-async.js";

it.each(["write", "rename"] as const)(
  "cleans hook scratch after cancelled %s",
  async (operation) => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await mkdirFusePath(fs, "/repo/.codex", { recursive: true });
    const original = '{"hooks":{},"keep":true}';
    await writeFuseFile(fs, "/repo/.codex/hooks.json", new TextEncoder().encode(original));
    const controller = new AbortController();
    const reason = new Error("cancel hook mutation");
    if (operation === "write") {
      const write = fs.write!;
      vi.spyOn(fs, "write").mockImplementation(async (...args) => {
        await write(...args);
        controller.abort(reason);
        throw reason;
      });
    } else
      vi.spyOn(fs, "rename").mockImplementation(async () => {
        controller.abort(reason);
        throw reason;
      });
    await expect(
      writeCodexHooks("/repo/.codex/hooks.json", [], "run", undefined, {
        fs,
        signal: controller.signal
      })
    ).rejects.toBe(reason);
    expect(new TextDecoder().decode(await readFuseFile(fs, "/repo/.codex/hooks.json"))).toBe(
      original
    );
    expect(
      (await readFuseDirectory(fs, "/repo/.codex")).map((entry) =>
        new TextDecoder().decode(entry.name)
      )
    ).toEqual(["hooks.json"]);
  }
);

it("restores a generated hook file when symlink creation is cancelled", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/repo/.claude", { recursive: true });
  const original = JSON.stringify({
    hooks: {
      SessionStart: [
        {
          hooks: [
            {
              type: "command",
              command: "echo generated",
              statusMessage: "[generated:poe-code:run]"
            }
          ]
        }
      ]
    }
  });
  await writeFuseFile(fs, "/repo/.claude/settings.json", new TextEncoder().encode(original));
  const controller = new AbortController();
  const reason = new Error("cancel hook symlink");
  vi.spyOn(fs, "symlink").mockImplementation(async () => {
    controller.abort(reason);
    throw reason;
  });
  await expect(
    symlinkHooks("claude-code", "claude-code", "/repo", "/home", "project", {
      fs,
      signal: controller.signal
    })
  ).rejects.toBe(reason);
  expect(new TextDecoder().decode(await readFuseFile(fs, "/repo/.claude/settings.json"))).toBe(
    original
  );
});

it("rolls back transformed hooks when cancellation stops Git exclude publication", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/repo/.claude", { recursive: true });
  await mkdirFusePath(fs, "/repo/.git/info", { recursive: true });
  await writeFuseFile(
    fs,
    "/repo/.claude/settings.json",
    new TextEncoder().encode(
      JSON.stringify({
        hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo generated" }] }] }
      })
    )
  );
  const controller = new AbortController();
  const reason = new Error("cancel hook excludes");
  const create = fs.create!;
  vi.spyOn(fs, "create").mockImplementation(async (...args) => {
    if (new TextDecoder().decode(args[1]).startsWith("exclude.")) {
      controller.abort(reason);
      throw reason;
    }
    return create(...args);
  });
  await expect(
    bridgeHooks(
      "claude-code",
      "codex",
      "/repo",
      "/home",
      "run",
      { strategy: "transform" },
      { fs, signal: controller.signal }
    )
  ).rejects.toBe(reason);
  expect(
    (await readFuseDirectory(fs, "/repo")).map((entry) => new TextDecoder().decode(entry.name))
  ).toEqual([".claude", ".git"]);
});
