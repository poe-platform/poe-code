import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { createFs } from "../../testing/filesystem.js";
import {
  mkdirFusePath,
  readFuseFile,
  writeFuseFile,
  readFuseDirectory
} from "@poe-platform/safe-fs/runtime-core";

it("runs a superintendent plan on portable storage without Node compatibility", async () => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL("../index.ts", import.meta.url))],
    bundle: true,
    write: false,
    target: "es2022",
    loader: { ".wasm": "binary" },
    platform: "browser",
    conditions: ["workerd"],
    format: "iife",
    globalName: "superintendent",
    logLevel: "silent"
  });
  const runtime = new Function(`${bundle.outputFiles[0].text}; return superintendent;`)();
  const fs = await createFs();
  const document = [
    "---",
    "kind: superintendent",
    "version: 1",
    "builder:",
    "  agent: codex",
    "  prompt: Build café",
    "superintendent:",
    "  agent: codex",
    "  prompt: Review",
    "owner:",
    "  agent: codex",
    "  prompt: Approve",
    "status:",
    "  state: in_progress",
    "  round: 0",
    "  review_turn: 0",
    "---",
    "## Task Board",
    "- [ ] Build café"
  ].join("\n");
  await mkdirFusePath(fs, "/repo", { recursive: true });
  await writeFuseFile(fs, "/repo/plan.md", new TextEncoder().encode(document));
  const prompts: string[] = [];
  const result = await runtime.runLoop({
    fs,
    cwd: "/repo",
    homeDir: "/home/test",
    docPath: "plan.md",
    runAgent: async (input: { prompt: string }) => {
      prompts.push(input.prompt);
      await writeFuseFile(
        fs,
        "/repo/plan.md",
        new TextEncoder().encode(document.replace("state: in_progress", "state: completed"))
      );
      return { stdout: "Built café", stderr: "", exitCode: 0 };
    }
  });
  const commandRuntime = { fs, cwd: "/repo", homeDir: "/home/test", env: {} };
  const installed = await runtime.createInstallCommand(commandRuntime).handler({
    params: { agent: "codex", scope: "local" },
    runtime: commandRuntime
  });
  expect(installed.skillPath).toContain("poe-code-superintendent-plan");
  const skill = new TextDecoder().decode(
    await readFuseFile(fs, "/repo/.codex/skills/poe-code-superintendent-plan/SKILL.md")
  );
  expect(skill).toContain("kind: superintendent");
  const planDirectory = await runtime
    .createPlanPathCommand(commandRuntime)
    .handler({ runtime: commandRuntime });
  expect(planDirectory.planDirectory).toBe("/repo/docs/plans");
  expect(result.stopReason).toBe("completed");
  expect(prompts).toEqual(["Build café"]);
  expect(
    (await readFuseDirectory(fs, "/repo")).some(
      (entry) =>
        new TextDecoder().decode(entry.name).endsWith(".lock") ||
        new TextDecoder().decode(entry.name).endsWith(".tmp")
    )
  ).toBe(false);
});
