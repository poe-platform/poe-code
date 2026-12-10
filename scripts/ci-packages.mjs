import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { affectedUnitWorkspaces, createWorkspaceBuildPlan } from "./build-workspaces.mjs";

export function packageChecks(plan, files) {
  const affected = files === null ? undefined : affectedUnitWorkspaces(plan, files);
  const selected = affected === undefined ? undefined : new Set(affected);
  let audit = files === null;
  for (const file of files ?? []) {
    if (["package.json", "package-lock.json", "eslint.config.js", "vitest.lint-stress.config.ts"].includes(file)
      || file.startsWith("scripts/lint-") || file === "scripts/run-lint-stress.mjs") audit = true;
  }
  const groups = { packages: [], safe: [] };
  if (!selected || selected.has(".")) groups.packages.push({ workspace: "." });
  let bash = false;
  for (const workspace of plan.workspaces) {
    if (selected && !selected.has(workspace.name)) continue;
    if (!workspace.manifest.scripts?.["test:unit"]) continue;
    if (workspace.name === "@poe-platform/safe-bash") { bash = true; continue; }
    const group = workspace.path.startsWith("packages/safe-bash-") ? groups.safe : groups.packages;
    group.push({ workspace: workspace.name });
  }
  // Stable buckets reuse task caches while sharing dependency installation and
  // build downloads. Root tests have their own job; Bash runs only in its shards.
  for (const [kind, workspaces] of Object.entries(groups)) {
    const batches = new Map();
    for (const { workspace } of workspaces) {
      const bucket = workspace === "." ? "root" : `${kind}-${createHash("sha256").update(workspace).digest().readUInt32BE(0) % 8}`;
      if (!batches.has(bucket)) batches.set(bucket, { group: bucket, workspaces: [] });
      batches.get(bucket).workspaces.push(workspace);
    }
    groups[kind] = [...batches.values()].sort((a, b) => a.group.localeCompare(b.group));
  }
  return { ...groups, bash, audit };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const before = process.env.TURBO_SCM_BASE;
  const files = before
    ? execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", before, process.env.GITHUB_SHA, "--"], { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).split("\0").filter(Boolean)
    : null;
  const plan = createWorkspaceBuildPlan(root);
  const checks = packageChecks(plan, files);
  for (const [name, value] of Object.entries(checks)) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${JSON.stringify(value)}\n`);
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    `Package checks include changed workspaces and their consumers since ${before || "the last unavailable successful run (full validation)"}. Isolated test edits select only their owner and root tests.\n\n`
    + [...checks.packages, ...checks.safe].map(item => `- ${item.group}: ${item.workspaces.join(", ")}\n`).join("")
    + (checks.bash ? "- @poe-platform/safe-bash (four shards)\n" : "")
    + (checks.audit ? "- Dependency audit and lint stress tests\n" : ""));
}
