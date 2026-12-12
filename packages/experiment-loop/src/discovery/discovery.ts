import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { discoverPlans, formatPlanReadinessLabel } from "@poe-code/agent-harness-tools";

export interface DiscoverExperimentDocsOptions {
  cwd: string;
  homeDir: string;
  planDirectory?: string;
  fs?: FuseFileSystem;
}

export const discoverExperimentDocs = async (
  options: DiscoverExperimentDocsOptions
): Promise<Array<{ path: string; displayPath: string }>> => {
  const fs = options.fs;
  const plans = await discoverPlans({
    cwd: options.cwd,
    homeDir: options.homeDir,
    planDirectory: options.planDirectory?.trim() || ".poe-code/experiments",
    kinds: ["experiment"],
    fs
  });

  return plans.map((plan) => ({
    path: plan.displayPath,
    displayPath: formatPlanReadinessLabel(plan.displayPath, plan.readiness)
  }));
};
