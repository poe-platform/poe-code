import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
export interface RalphHooks {
  from: string;
  strategy?: "auto" | "symlink" | "transform";
  scope?: "project" | "user" | "merged";
}

export interface AgentRunInput {
  agent: string;
  prompt: string;
  cwd: string;
  model?: string;
  skills?: string[];
  hooks?: RalphHooks;
  runtime?: "host" | "docker";
  runtimeImage?: string;
  runtimeConfigCwd?: string;
  detach?: boolean;
  mountPoeCode?: boolean;
  runnerSync?: "both" | "upload" | "none";
  signal?: AbortSignal;
  logDir?: string;
  logFileName?: string;
}

export interface AgentRunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export type RalphStopReason = "completed" | "max_iterations" | "cancelled" | "failed";

export interface RalphRunResult {
  stopReason: RalphStopReason;
  docPath: string;
  archivedPath?: string;
  iterationsCompleted: number;
  totalDurationMs: number;
}

export interface RalphRunOptions {
  agent?: string | string[];
  cwd: string;
  homeDir: string;
  docPath: string;
  maxIterations?: number;
  archive?: boolean;
  runtime?: "host" | "docker";
  runtimeImage?: string;
  runtimeConfigCwd?: string;
  detach?: boolean;
  mountPoeCode?: boolean;
  runnerSync?: "both" | "upload" | "none";
  fs?: FuseFileSystem;
  runAgent?: (input: AgentRunInput) => Promise<AgentRunResult>;
  onIterationStart?: (iteration: number, maxIterations: number, agent: string) => void;
  onIterationComplete?: (iteration: number, durationMs: number, success: boolean) => void;
  signal?: AbortSignal;
}
