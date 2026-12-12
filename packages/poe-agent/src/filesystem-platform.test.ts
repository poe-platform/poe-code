import { mkdirFusePath, writeFuseFile, readFuseFile, statFusePath } from "@poe-platform/safe-fs/core";
import { expect, it, vi } from "vitest";
vi.mock("node:path", async () => {
  const actual = await vi.importActual<typeof import("node:path")>("node:path");
  return { ...actual, default: actual.win32 };
});
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs";
import { agent } from "./agent.js";
import filesPlugin from "./plugins/poe-agent-plugin-files.js";
import memoryPlugin from "./plugins/poe-agent-plugin-memory.js";
import skillsPlugin from "./plugins/poe-agent-plugin-skills.js";
import { installSkill } from "../../../src/skills.js";
import { createAgentSessionStore } from "./session-store.js";
import { toAcpModelResponse } from "./testing/model-response.js";

it("keeps custom namespaces POSIX when the platform path implementation is Windows", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = (s: string) => new TextEncoder().encode(s);
  await mkdirFusePath(fs, "/workspace/skills/demo", { recursive: true });
  await writeFuseFile(fs, "/workspace/AGENTS.md", bytes("@./import.md"));
  await writeFuseFile(fs, "/workspace/import.md", bytes("virtual imported memory"));
  await writeFuseFile(fs, "/workspace/skills/demo/SKILL.md", bytes("# Demo"));
  await writeFuseFile(fs, "/workspace/sample.txt", bytes("sample"));
  await installSkill(
    "claude",
    { name: "installed", content: "# Installed" },
    { fs, cwd: "/workspace", homeDir: "/home" }
  );
  expect(
    new TextDecoder().decode(await readFuseFile(fs, "/workspace/.claude/skills/installed/SKILL.md"))
  ).toContain("Installed");
  const store = createAgentSessionStore({ fs, homeDir: "/home" });
  await store.save({
    version: 1,
    threadId: "virtual",
    model: "synthetic",
    cwd: "/workspace",
    createdAt: "now",
    updatedAt: "now",
    messages: []
  });
  expect(await store.load("virtual")).toMatchObject({ threadId: "virtual" });
  let system = "";
  await agent({ fs, cwd: "/workspace", homeDir: "/home" })
    .use(memoryPlugin())
    .use(filesPlugin())
    .use(skillsPlugin({ directories: ["skills"] }))
    .use({
      name: "inspect",
      async setup(api) {
        const ctx = { runtime: api.runtime, signal: api.signal, fork: vi.fn(), spawn: vi.fn() };
        expect(
          (await api.getTool("read_file")!.invoke({ path: "sample.txt" }, ctx).next()).value
        ).toBe("sample");
        await api
          .getTool("edit_file")!
          .invoke(
            { command: "str_replace", path: "sample.txt", old_str: "sample", new_str: "updated" },
            ctx
          )
          .next();
      },
      prompt(ctx) {
        system = ctx.system ?? "";
        return ctx;
      }
    })
    .run("hello", {
      logPath: "/workspace/logs/transcript.jsonl",
      acpModel: { complete: async () => toAcpModelResponse({ content: "done" }) }
    });
  expect((await statFusePath(fs, "/workspace/logs/transcript.jsonl")).type).toBe("file");
  expect(system).toContain("virtual imported memory");
  expect(system).toContain("/workspace/skills/demo/SKILL.md");
  expect(new TextDecoder().decode(await readFuseFile(fs, "/workspace/sample.txt"))).toBe("updated");
});
