import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
export interface ExperimentGit {
  reset(commitHash: string, cwd: string): Promise<void>;
  currentHash(cwd: string): Promise<string>;
}

export type ExecFn = (
  command: string,
  options?: {
    cwd?: string;
    timeout?: number;
  }
) => Promise<{ stdout: string; stderr: string; exitCode: number }>;

export type MetricDirection = "minimize" | "maximize" | "stable";

export interface MetricDef {
  name: string;
  script: string;
  direction: MetricDirection;
  delta?: number;
}

export interface AgentRunInput {
  agent: string;
  prompt: string;
  cwd: string;
  model?: string;
  runtime?: "host" | "docker";
  runtimeImage?: string;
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

export type ExperimentCallbackResult = void | Promise<void>;

export interface ExperimentPlanSummary {
  docPath: string;
  agent: string;
  model?: string;
  maxExperiments: number;
  experimentsCompleted: number;
  logDir: string;
}

export interface ExperimentRunOptions {
  cwd: string;
  homeDir: string;
  docPath: string;
  agent?: string | string[];
  /** Other selected workflow documents and journals excluded from experiment commits and resets. */
  additionalManagedPaths?: readonly string[];
  runtime?: "host" | "docker";
  runtimeImage?: string;
  detach?: boolean;
  mountPoeCode?: boolean;
  runnerSync?: "both" | "upload" | "none";
  maxExperiments?: number;
  fs?: FuseFileSystem;
  git?: ExperimentGit;
  exec?: ExecFn;
  runAgent?: (input: AgentRunInput) => Promise<AgentRunResult>;
  onPlanResolved?: (summary: ExperimentPlanSummary) => ExperimentCallbackResult;
  onExperimentStart?: (index: number, agent: string) => ExperimentCallbackResult;
  onBaselineCollected?: (baseline: Record<string, number>) => ExperimentCallbackResult;
  onCommit?: (commitHash: string) => ExperimentCallbackResult;
  onMetricResult?: (metric: MetricDef, result: EvalResult) => ExperimentCallbackResult;
  onReset?: (targetHash: string) => ExperimentCallbackResult;
  onExperimentComplete?: (index: number, entry: JournalEntry) => ExperimentCallbackResult;
  onExperimentDiscarded?: (index: number, reason: string) => ExperimentCallbackResult;
  signal?: AbortSignal;
}

export type ExperimentStopReason = "max_experiments" | "cancelled";

export interface ExperimentRunResult {
  stopReason: ExperimentStopReason;
  docPath: string;
  experimentsCompleted: number;
  experimentsKept: number;
  totalDurationMs: number;
}

export interface EvalResult {
  score: number | null;
  passed: boolean;
  output: string;
}

export interface JournalEntry {
  commit: string;
  status: "keep" | "discard";
  scores?: Record<string, number>;
  output: string;
  agentOutput: string;
  durationMs: number;
  timestamp: string;
}

export interface RunConfig {
  prompt: string;
}
