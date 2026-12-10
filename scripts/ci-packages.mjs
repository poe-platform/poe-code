import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { affectedUnitWorkspaces, createWorkspaceBuildPlan } from "./build-workspaces.mjs";

export function packageChecks(plan, files, node22Workspaces) {
  const affected = files === null ? undefined : affectedUnitWorkspaces(plan, files);
  const selected = affected === undefined ? undefined : new Set(affected);
  let audit = files === null;
  for (const file of files ?? []) {
    if (["package.json", "package-lock.json", "eslint.config.js", "vitest.lint-stress.config.ts"].includes(file)
      || file.startsWith("scripts/lint-") || file === "scripts/run-lint-stress.mjs") audit = true;
  }
  const groups = { packages: [], safe: [] };
  if (!selected || selected.has(".")) groups.packages.push({ workspace: ".", node: "24.22.3" });
  let bash = false;
  for (const workspace of plan.workspaces) {
    if (selected && !selected.has(workspace.name)) continue;
    if (!workspace.manifest.scripts?.["test:unit"]) continue;
    if (workspace.name === "@poe-platform/safe-bash") { bash = true; continue; }
    const group = workspace.path.startsWith("packages/safe-bash-") ? groups.safe : groups.packages;
    group.push({ workspace: workspace.name, node: node22Workspaces.includes(workspace.name) ? "22" : "24.22.3" });
  }
  // Separate matrices keep a full run below GitHub's 256-job limit per matrix.
  for (const group of Object.values(groups)) assert.ok(group.length <= 256, "Package matrix exceeds GitHub's 256-job limit");
  return { ...groups, bash, audit };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const before = process.env.TURBO_SCM_BASE;
  const files = before
    ? execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", before, process.env.GITHUB_SHA, "--"], { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).split("\0").filter(Boolean)
    : null;
  const plan = createWorkspaceBuildPlan(root);
  const node22 = JSON.parse(fs.readFileSync(path.join(root, "scripts/ci-unit-cache.json"), "utf8")).workspaces;
  const checks = packageChecks(plan, files, node22);
  for (const [name, value] of Object.entries(checks)) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${JSON.stringify(value)}\n`);
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    `Package checks include changed workspaces and their consumers since ${before || "the last unavailable successful run (full validation)"}. Isolated test edits select only their owner and root tests.\n\n`
    + [...checks.packages, ...checks.safe].map(item => `- ${item.workspace === "." ? "Root tests" : item.workspace}\n`).join("")
    + (checks.bash ? "- @poe-platform/safe-bash (four shards)\n" : "")
    + (checks.audit ? "- Dependency audit and lint stress tests\n" : ""));
}
