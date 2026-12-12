import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { discoverPlans, formatPlanReadinessLabel } from "@poe-code/agent-harness-tools";
export async function discoverDocs(options: {
  cwd: string;
  homeDir: string;
  planDirectory?: string;
  fs?: FuseFileSystem;
}): Promise<Array<{ path: string; displayPath: string }>> {
  const plans = await discoverPlans({
    cwd: options.cwd,
    homeDir: options.homeDir,
    planDirectory: options.planDirectory?.trim() || ".poe-code/ralph/plans",
    kinds: ["ralph"],
    fs: options.fs
  });

  return plans.map((plan) => ({
    path: plan.displayPath,
    displayPath: formatPlanReadinessLabel(plan.displayPath, plan.readiness)
  }));
}
