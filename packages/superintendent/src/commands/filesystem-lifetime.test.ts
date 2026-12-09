import { afterEach, expect, it, vi } from "vitest";
import { defineGroup } from "toolcraft/runtime";
import { createCommandTestHarness } from "toolcraft/testing";
import { createFs, readText } from "../../testing/filesystem.js";
import { createCompleteCommand } from "./complete.js";
import { createValidateCommand } from "./superintendent-group.js";
import { createBuilderRunCommand } from "./builder-group.js";
import { createInspectorListCommand, createInspectorRunCommand } from "./inspector-group.js";

const host = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("#superintendent-filesystem", () => ({
  openDefaultFileSystem: host.open,
  defaultCwd: () => "/repo",
  defaultHome: () => "/home/test"
}));
afterEach(() => vi.clearAllMocks());
const document = [
  "---",
  "kind: superintendent",
  "version: 1",
  "builder:",
  "  agent: codex",
  "  prompt: Build",
  "superintendent:",
  "  agent: codex",
  "  prompt: Review",
  "owner:",
  "  agent: codex",
  "  prompt: Approve",
  "status:",
  "  state: review",
  "  round: 1",
  "  review_turn: 0",
  "---",
  "## Task Board",
  "- [x] Done"
].join("\n");
const builders = {
  complete: createCompleteCommand,
  validate: createValidateCommand,
  builder: (runtime: Parameters<typeof createCompleteCommand>[0]) =>
    createBuilderRunCommand(
      { runBuilder: vi.fn(async () => ({ summary: "done", log: "", log_path: "" })) },
      runtime
    ),
  list: createInspectorListCommand,
  inspector: (runtime: Parameters<typeof createCompleteCommand>[0]) =>
    createInspectorRunCommand({ runAllInspectors: vi.fn(async () => []) }, runtime)
};
for (const [name, create] of Object.entries(builders)) {
  it.each([false, true])(
    `${name} uses native filesystem and retires only an owned core (%s)`,
    async (borrowed) => {
      const fs = await createFs({ "/repo/plan.md": document });
      const destroy = vi.spyOn(fs, "destroy");
      host.open.mockResolvedValue(fs);
      const command = create(borrowed ? { fs, cwd: "/repo", homeDir: "/home/test" } : undefined);
      const harness = createCommandTestHarness(defineGroup({ name: "test", children: [command] }));
      const result = await harness.run([command.name], {
        path: borrowed ? "plan.md" : "/repo/plan.md"
      });
      expect(result.error).toBeUndefined();
      expect(result.ok).toBe(true);
      expect(destroy).toHaveBeenCalledTimes(borrowed ? 0 : 1);
      if (borrowed && name === "complete")
        expect(await readText(fs, "/repo/plan.md")).toContain("state: completed");
    }
  );
}
