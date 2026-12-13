import os from "node:os";
import { createJobRegistry, type JobRegistry } from "./jobs.js";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";

export interface StateManager {
  jobs: JobRegistry;
}

export async function loadStateManager(homeDir: string = os.homedir()): Promise<StateManager> {
  return {
    jobs: createJobRegistry(homeDir)
  };
}

export function createStateManager(homeDir: string, fs?: FuseFileSystem): StateManager {
  return {
    jobs: createJobRegistry(homeDir, fs)
  };
}

export {
  createJobRegistry,
  type JobEntry,
  type JobListFilter,
  type JobRegistry,
  type JobStatus
} from "./jobs.js";

