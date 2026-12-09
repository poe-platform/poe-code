import { expect, it, vi } from "vitest";
import { createFs, readText } from "../../../packages/config-mutations/testing/native.js";
import { createCliContainer } from "../container.js";
import { installSkillFile } from "./install-skill-file.js";

it.each([
  { existing: false, force: false, outcome: "created", content: "new" },
  { existing: true, force: false, outcome: "skipped", content: "old" },
  { existing: true, force: true, outcome: "overwritten", content: "new" }
])("installs skills using native storage: $outcome", async ({ existing, force, outcome, content }) => {
  const target = "/repo/.codex/skills/native/SKILL.md";
  const fs = await createFs(existing ? { [target]: "old" } : {});
  const lines: string[] = [];
  const container = createCliContainer({ fs, env: { cwd: "/repo", homeDir: "/home/test" }, prompts: vi.fn(), logger: line => lines.push(line) });
  const logger = container.loggerFactory.create();
  expect(await installSkillFile({ container, logger, agentId: "codex", skill: { name: "native", content: "new" }, scope: "local", force, dryRun: false })).toBe(outcome);
  expect(await readText(fs, target)).toBe(content);
  if (existing && force) {
    expect(lines.join("\n")).toContain("old");
    expect(lines.join("\n")).toContain("new");
  }
});
