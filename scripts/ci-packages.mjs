import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { affectedUnitWorkspaces, createWorkspaceBuildPlan, selectBuildStages } from "./build-workspaces.mjs";

export function packageChecks(plan, files, { rootOnly = false } = {}) {
  const affected = files === null ? undefined : affectedUnitWorkspaces(plan, files);
  const selected = affected === undefined ? undefined : new Set(affected);
  let workspaces = plan.workspaces;
  if (rootOnly) {
    const closure = selectBuildStages(plan, plan.rootDependencies);
    const names = new Set([...closure.stages, ...closure.noBuild].map(workspace => workspace.name));
    workspaces = workspaces.filter(workspace => names.has(workspace.name));
  }
  const groups = { packages: [], safe: [] };
  if (!selected || selected.has(".")) groups.packages.push({ workspace: "." });
  let bash = false;
  for (const workspace of workspaces) {
    // Keep the private Safe Bash Rust runtime's checks local.
    if (workspace.name === "@poe-code/safe-bash-rust") continue;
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
  return { ...groups, bash };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const before = process.env.TURBO_SCM_BASE;
  const files = before
    ? execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", before, process.env.GITHUB_SHA, "--"], { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).split("\0").filter(Boolean)
    : null;
  const plan = createWorkspaceBuildPlan(root);
  const rootOnly = process.env.GITHUB_WORKFLOW === "Release";
  const checks = packageChecks(plan, files, { rootOnly });
  for (const [name, value] of Object.entries(checks)) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${JSON.stringify(value)}\n`);
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    (rootOnly ? "CLI release checks include root and its local dependency closure.\n\n"
      : `Package checks include changed workspaces and their consumers since ${before || "an unavailable comparison commit (full validation)"}. Root source edits select root tests and declared consumers; isolated test edits select only their owner and root tests.\n\n`)
    + [...checks.packages, ...checks.safe].map(item => `- ${item.group}: ${item.workspaces.join(", ")}\n`).join("")
    + (checks.bash ? "- @poe-platform/safe-bash (four shards)\n" : ""));
}
