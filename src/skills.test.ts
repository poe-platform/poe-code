import {
  readFuseFile,
  mkdirFusePath,
  writeFuseFile,
  statFusePath
} from "@poe-code/safe-fs/runtime-core";
import { describe, expect, it } from "vitest";
import { createFs } from "../packages/config-mutations/testing/native.js";
import { installSkill } from "./skills.js";

const cwd = "/repo";
const homeDir = "/home/test";

describe("skills SDK", () => {
  it("installs arbitrary skill content through the public helper", async () => {
    const fs = await createFs();

    const result = await installSkill(
      "codex",
      { name: "poe-agent-tools", content: "# Poe Agent Tools\n" },
      { fs, cwd, homeDir, scope: "local" }
    );

    expect(result).toEqual({
      displayPath: ".codex/skills/poe-agent-tools/SKILL.md",
      skillPath: "/repo/.codex/skills/poe-agent-tools/SKILL.md"
    });
    await expect(
      readFuseFile(fs, "/repo/.codex/skills/poe-agent-tools/SKILL.md").then((bytes) =>
        new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)
      )
    ).resolves.toBe("# Poe Agent Tools\n");
  });

  it("reads skill content from a source file and honors dry-run", async () => {
    const fs = await createFs();
    await mkdirFusePath(fs, "/repo/.agents/skills/poe-agent-tools", { recursive: true });
    await writeFuseFile(
      fs,
      "/repo/.agents/skills/poe-agent-tools/SKILL.md",
      new TextEncoder().encode("# Poe Agent Tools\n")
    );

    const result = await installSkill(
      "codex",
      {
        name: "poe-agent-tools",
        file: ".agents/skills/poe-agent-tools/SKILL.md"
      },
      { fs, cwd, homeDir, scope: "local", dryRun: true }
    );

    expect(result.displayPath).toBe(".codex/skills/poe-agent-tools/SKILL.md");
    await expect(statFusePath(fs, "/repo/.codex/skills/poe-agent-tools/SKILL.md")).rejects.toThrow(
      "ENOENT"
    );
  });
});
