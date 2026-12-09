import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";

const { resolveSkillReferenceAsyncMock } = vi.hoisted(() => {
  return { resolveSkillReferenceAsyncMock: vi.fn() };
});

// Resolution rules are covered by agent-skill-config; this suite checks CLI rendering.
vi.mock("@poe-code/agent-skill-config/node", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@poe-code/agent-skill-config/node");
  return {
    ...actual,
    resolveSkillReferenceAsync: resolveSkillReferenceAsyncMock
  };
});

import { createProgram } from "../program.js";

const cwd = "/repo";
const homeDir = "/home/test";

async function createMemFs(): Promise<FuseFileSystem> {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, cwd, { recursive: true });
  await mkdirFusePath(fs, homeDir, { recursive: true });
  return fs;
}

async function createTestProgram(logs: string[]) {
  return createProgram({
    fs: await createMemFs(),
    prompts: vi.fn().mockResolvedValue({}),
    env: { cwd, homeDir },
    logger: (message) => {
      logs.push(message);
    },
    suppressCommanderOutput: true
  });
}

describe("skill bridge command", () => {
  beforeEach(() => {
    resolveSkillReferenceAsyncMock.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("previews where a reference resolves and where it would be bridged", async () => {
    resolveSkillReferenceAsyncMock.mockReturnValue({
      kind: "resolved",
      ref: "claude-code/reviewer",
      name: "reviewer",
      sourceAgentId: "claude-code",
      sourcePath: `${cwd}/.claude/skills/reviewer`,
      scope: "project"
    });
    const logs: string[] = [];

    await (await createTestProgram(logs)).parseAsync([
      "node",
      "cli",
      "skill",
      "bridge",
      "claude-code/reviewer",
      "--agent",
      "codex"
    ]);

    const output = logs.join("\n");
    expect(resolveSkillReferenceAsyncMock).toHaveBeenCalledWith("claude-code/reviewer", { fs: expect.objectContaining({ lookup: expect.any(Function) }), cwd, homeDir });
    expect(output).toContain("claude-code/reviewer");
    expect(output).toContain(".claude/skills/reviewer");
    expect(output).toContain(".codex/skills/reviewer");
  });

  it("shortens a user-scope source to ~ and targets the spawn agent's local dir", async () => {
    resolveSkillReferenceAsyncMock.mockReturnValue({
      kind: "resolved",
      ref: "shared",
      name: "shared",
      sourcePath: `${homeDir}/.poe-code/skills/shared`,
      scope: "user"
    });
    const logs: string[] = [];
    const program = await createTestProgram(logs);

    await program.parseAsync(["node", "cli", "skill", "bridge", "shared", "--agent", "codex"]);

    const output = logs.join("\n");
    expect(output).toContain("~/.poe-code/skills/shared");
    expect(output).toContain(".codex/skills/shared");
  });

  it("reports every searched path for an unresolved reference", async () => {
    resolveSkillReferenceAsyncMock.mockReturnValue({
      kind: "not-found",
      ref: "missing",
      searchedPaths: [`${cwd}/.poe-code/skills/missing`, `${homeDir}/.poe-code/skills/missing`]
    });

    await expect(
      (await createTestProgram([])).parseAsync([
        "node",
        "cli",
        "skill",
        "bridge",
        "missing",
        "--agent",
        "codex"
      ])
    ).rejects.toThrow(/missing[\s\S]*\.poe-code\/skills\/missing/);
  });

  it("reports a malformed reference with the expected syntax", async () => {
    resolveSkillReferenceAsyncMock.mockReturnValue({ kind: "malformed", ref: "a/b/c" });

    await expect(
      (await createTestProgram([])).parseAsync(["node", "cli", "skill", "bridge", "a/b/c", "--agent", "codex"])
    ).rejects.toThrow(/<agentId>\/<name>/);
  });

  it("rejects an unknown bridge target agent", async () => {
    await expect(
      (await createTestProgram([])).parseAsync([
        "node",
        "cli",
        "skill",
        "bridge",
        "shared",
        "--agent",
        "unknown"
      ])
    ).rejects.toThrow(/^Unknown agent "unknown"\. Agents supporting skill: /);
  });
});
