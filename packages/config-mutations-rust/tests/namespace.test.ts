import { expect, it, vi } from "vitest";
import { createFs, readText } from "../../../tests/helpers/config-filesystem.js";
import { posix } from "node:path";
vi.mock("node:path", async () => {
  const actual = await vi.importActual<typeof import("node:path")>("node:path");
  return { ...actual, default: actual.win32 };
});
import { runMutations, fileMutation, templateMutation } from "../dist/execution.js";

it("uses supplied namespace paths for native directory and template mutations", async () => {
  const fs = await createFs({ "/workspace/sentinel": "original" });
  await runMutations([
    fileMutation.ensureDirectory({ path: "~/skills" }),
    templateMutation.write({ target: "~/skills/SKILL.md", templateId: "skill" })
  ], { fs, homeDir: "/workspace", paths: posix, templates: async () => "# Virtual skill" });
  expect(await readText(fs, "/workspace/skills/SKILL.md")).toBe("# Virtual skill");
  expect(await readText(fs, "/workspace/sentinel")).toBe("original");
});
