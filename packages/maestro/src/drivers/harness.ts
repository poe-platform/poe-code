import type { WorkflowDriver } from "./types.js";
import { createUnsupportedWorkflowDriver } from "./unsupported.js";

export const harnessDriver: WorkflowDriver = createUnsupportedWorkflowDriver("harness");
