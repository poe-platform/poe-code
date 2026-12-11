import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import rootUnitConfig from "../../vitest.root.config.js";
import { createWorkspaceTestPlan } from "../../scripts/build-workspaces.mjs";
import { sharedVitestStages } from "../../scripts/test-vitest-workspaces.mjs";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const PACKAGES_DIR = path.join(ROOT, "packages");

function readJson(filePath: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function getWorkspacePackagesWithTests(): string[] {
  const dirs = fs.readdirSync(PACKAGES_DIR, { withFileTypes: true });
  const result: string[] = [];
  const manifest = readJson(path.join(ROOT, "package.json")) as { workspaces: string[] };

  for (const dir of dirs) {
    if (!dir.isDirectory()) continue;
    if (!manifest.workspaces.includes("packages/*") && !manifest.workspaces.includes("packages/" + dir.name)) continue;
    const pkgPath = path.join(PACKAGES_DIR, dir.name, "package.json");
    if (!fs.existsSync(pkgPath)) continue;

    const srcDir = path.join(PACKAGES_DIR, dir.name, "src");
    if (!fs.existsSync(srcDir)) continue;

    const hasTests = findTestFiles(srcDir);
    if (hasTests) {
      const pkg = readJson(pkgPath) as { name: string };
      // The optional E2E workspace intentionally has no maintained unit task.
      if (pkg.name !== "safe-bash-e2e") result.push(pkg.name);
    }
  }

  return result;
}

function findTestFiles(dir: string): boolean {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith(".test.ts")) return true;
    if (entry.isDirectory()) {
      if (findTestFiles(path.join(dir, entry.name))) return true;
    }
  }
  return false;
}

describe("workspace dependency completeness", () => {
  let plan: ReturnType<typeof createWorkspaceTestPlan>;
  beforeAll(() => { plan = createWorkspaceTestPlan(ROOT); });
  it.each(["safe-bash-command-xz", "safe-bash-compression-engine", "safe-bash-command-truncate", "safe-bash-command-csvcut", "safe-bash-command-op", "safe-bash-command-fold", "safe-bash-command-htmlq"])("leaves %s to its independent package pipeline", name => {
    expect(plan.buildStages.some(stage => stage.name === name)).toBe(false);
    expect(plan.testStages.some(stage => stage.name === name)).toBe(false);
    expect(() => createWorkspaceTestPlan(ROOT, { workspaces: [name] }))
      .toThrow("Unknown literal workspace: " + name);
    expect(readJson(path.join(PACKAGES_DIR, name, "package.json"))).toMatchObject({
      scripts: { "test:unit": expect.any(String) }
    });
  });

  it("keeps the optional safe-bash E2E suite out of maintained unit tasks", () => {
    expect(rootUnitConfig.test?.exclude).toContain("packages/safe-bash-e2e/**");
    expect(plan.testStages.some(stage => stage.name === "safe-bash-e2e")).toBe(false);
    const manifest = readJson(path.join(PACKAGES_DIR, "safe-bash-e2e", "package.json")) as {
      scripts: Record<string, string>;
    };
    expect(manifest.scripts["test:unit"]).toBeUndefined();
    expect(manifest.scripts["test:e2e"]).toBeDefined();
  });

  it("schedules each package with unit tests once through its declared unit task", () => {
    const scheduled = sharedVitestStages(plan).flatMap(stage => stage.event === "test:unit:shared"
      ? stage.phases.map(phase => phase.name)
      : [stage.name]);
    for (const name of getWorkspacePackagesWithTests()) {
      expect(scheduled.filter(owner => owner === name),
        `Expected one maintained unit task for ${name}; declare test:unit in its workspace package.json.`
      ).toEqual([name]);
    }
  });
});
