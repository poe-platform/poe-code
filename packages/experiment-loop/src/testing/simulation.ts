import {
  mkdirFusePath,
  writeFuseFile,
  readFuseDirectory,
  statFusePath,
  readFuseFile,
  removeFusePath
} from "@poe-platform/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { path } from "../portable-path.js";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { resolveWorkflowPath } from "@poe-code/agent-harness-tools";
import { stringify } from "yaml";
import { hasOwnErrorCode } from "../errors.js";
import { baselineFromEntry, ExperimentJournal } from "../journal/journal.js";
import { runExperimentLoop } from "../run/loop.js";
import {
  experimentDocumentSchemaId,
  parseExperimentFrontmatter
} from "../frontmatter/frontmatter.js";
import { evaluateChain } from "../evaluator/evaluator.js";
import type {
  AgentRunInput,
  AgentRunResult,
  EvalResult,
  ExecFn,
  ExperimentGit,
  ExperimentRunResult,
  JournalEntry,
  MetricDef
} from "../types.js";
type TurnContext = {
  fs: FuseFileSystem;
  readFile: (filePath: string) => Promise<string>;
  writeFile: (filePath: string, content: string) => Promise<void>;
};
type MetricResultQueue = Record<string, SimulationMetricResult | SimulationMetricResult[]>;
type GitSnapshot = Record<string, string>;
export type SimulationExecCall = {
  command: string;
  cwd?: string;
  timeout?: number;
};
export type AgentTurnSpec = {
  assertPrompt?: (prompt: string, ctx: TurnContext) => void | Promise<void>;
  fileChanges?: Record<string, string>;
  output: AgentRunResult;
};
export type SimulationMetricResult = {
  stdout: string;
  stderr: string;
  exitCode: number;
};
export type CreateExperimentDocOptions = {
  agent?: string | string[];
  metric?: MetricDef | MetricDef[];
  baseline?: Record<string, number> | null;
  body?: string;
};
export type ExperimentLoopSimulationOptions = {
  docPath?: string;
  docContent?: string;
  files?: Record<string, string>;
  maxExperiments: number;
  metricResults?: MetricResultQueue;
  signal?: AbortSignal;
  turns: AgentTurnSpec[];
};
export type SimulationGit = ExperimentGit & {
  commitAll: (message: string, cwd: string) => Promise<string>;
  currentHashCalls: string[];
  commitAllCalls: Array<{
    message: string;
    cwd: string;
  }>;
  resetCalls: Array<{
    commitHash: string;
    cwd: string;
  }>;
  getHeadHash: () => string;
};
export type SimulationResult = {
  result: ExperimentRunResult;
  prompts: string[];
  runs: AgentRunInput[];
  fs: FuseFileSystem;
  git: SimulationGit;
  execCalls: SimulationExecCall[];
  cwd: string;
  homeDir: string;
  docPath: string;
  journalPath: string;
  readDoc: () => Promise<string>;
  readFile: (filePath: string) => Promise<string>;
  readJournal: () => Promise<JournalEntry[]>;
};
function resolveJournalPath(docPath: string): string {
  return path.join(
    path.dirname(docPath),
    `${path.basename(docPath, path.extname(docPath))}.journal.jsonl`
  );
}
function normalizeMetricResult(result: SimulationMetricResult | SimulationMetricResult[]): {
  queue: SimulationMetricResult[];
} {
  return {
    queue: Array.isArray(result) ? [...result] : [result]
  };
}
async function createSimulationFs(options: ExperimentLoopSimulationOptions): Promise<{
  fs: FuseFileSystem;
  cwd: string;
  homeDir: string;
  docPath: string;
  journalPath: string;
}> {
  const cwd = "/repo";
  const homeDir = "/home/test";
  const docPath = resolveWorkflowPath(
    options.docPath ?? ".poe-code/experiments/plan.md",
    cwd,
    homeDir
  );
  const journalPath = resolveJournalPath(docPath);
  const files: Record<string, string> = {
    [docPath]: options.docContent ?? createExperimentDoc(),
    ...Object.fromEntries(
      Object.entries(options.files ?? {}).map(([filePath, content]) => [
        resolveWorkflowPath(filePath, cwd, homeDir),
        content
      ])
    )
  };
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [filePath, content] of Object.entries(files)) {
      await mkdirFusePath(fs, path.dirname(filePath), { recursive: true });
      await writeFuseFile(fs, filePath, new TextEncoder().encode(content), {});
    }
    return {
      fs,
      cwd,
      homeDir,
      docPath,
      journalPath
    };
  } catch (error) {
    await fs.destroy().catch(() => {});
    throw error;
  }
}
async function fsWriteFile(
  fs: FuseFileSystem,
  absolutePath: string,
  content: string
): Promise<void> {
  await mkdirFusePath(fs, path.dirname(absolutePath), { recursive: true });
  await writeFuseFile(fs, absolutePath, new TextEncoder().encode(content), {});
}
async function readTree(fs: FuseFileSystem, rootPath: string): Promise<GitSnapshot> {
  const snapshot: GitSnapshot = {};
  async function visit(currentPath: string): Promise<void> {
    const entries = await readFuseDirectory(fs, currentPath).then((entries) =>
      entries.map((entry) =>
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(entry.name)
      )
    );
    for (const entry of entries) {
      const entryPath = path.join(currentPath, entry);
      const stat = await statFusePath(fs, entryPath);
      if (stat.type === "file") {
        snapshot[entryPath] = await readFuseFile(fs, entryPath).then((bytes) =>
          new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)
        );
        continue;
      }
      if (stat.type === "directory") {
        await visit(entryPath);
      }
    }
  }
  try {
    await visit(rootPath);
  } catch (error) {
    if (isFileNotFoundError(error)) {
      return snapshot;
    }
    throw error;
  }
  return snapshot;
}
function omitPaths(snapshot: GitSnapshot, excludedPaths: Set<string>): GitSnapshot {
  return Object.fromEntries(
    Object.entries(snapshot).filter(([filePath]) => !excludedPaths.has(filePath))
  );
}
function snapshotsEqual(left: GitSnapshot, right: GitSnapshot): boolean {
  const leftEntries = Object.entries(left).sort(([a], [b]) => a.localeCompare(b));
  const rightEntries = Object.entries(right).sort(([a], [b]) => a.localeCompare(b));
  if (leftEntries.length !== rightEntries.length) {
    return false;
  }
  return leftEntries.every(([leftPath, leftContent], index) => {
    const rightEntry = rightEntries[index];
    return rightEntry?.[0] === leftPath && rightEntry[1] === leftContent;
  });
}
async function restoreSnapshot(
  fs: FuseFileSystem,
  current: GitSnapshot,
  target: GitSnapshot
): Promise<void> {
  for (const filePath of Object.keys(current)) {
    if (filePath in target) {
      continue;
    }
    await removeFusePath(fs, filePath);
  }
  for (const [filePath, content] of Object.entries(target)) {
    await fsWriteFile(fs, filePath, content);
  }
}
async function createSimulationGit(options: {
  fs: FuseFileSystem;
  cwd: string;
  excludedPaths: Set<string>;
}): Promise<SimulationGit> {
  const currentHashCalls: string[] = [];
  const commitAllCalls: Array<{
    message: string;
    cwd: string;
  }> = [];
  const resetCalls: Array<{
    commitHash: string;
    cwd: string;
  }> = [];
  const snapshots = new Map<string, GitSnapshot>();
  let nextCommitNumber = 1;
  let headHash = "base-1";
  snapshots.set(
    headHash,
    omitPaths(await readTree(options.fs, options.cwd), options.excludedPaths)
  );
  return {
    async currentHash(cwd): Promise<string> {
      currentHashCalls.push(cwd);
      return headHash;
    },
    async commitAll(message, cwd): Promise<string> {
      commitAllCalls.push({ message, cwd });
      const currentSnapshot = omitPaths(
        await readTree(options.fs, options.cwd),
        options.excludedPaths
      );
      const headSnapshot = snapshots.get(headHash) ?? {};
      if (snapshotsEqual(currentSnapshot, headSnapshot)) {
        return headHash;
      }
      headHash = `commit-${nextCommitNumber}`;
      nextCommitNumber += 1;
      snapshots.set(headHash, currentSnapshot);
      return headHash;
    },
    async reset(commitHash, cwd): Promise<void> {
      resetCalls.push({ commitHash, cwd });
      const targetSnapshot = snapshots.get(commitHash);
      if (!targetSnapshot) {
        throw new Error(`Unknown commit hash: ${commitHash}`);
      }
      const currentSnapshot = omitPaths(
        await readTree(options.fs, options.cwd),
        options.excludedPaths
      );
      await restoreSnapshot(options.fs, currentSnapshot, targetSnapshot);
      headHash = commitHash;
    },
    currentHashCalls,
    commitAllCalls,
    resetCalls,
    getHeadHash: () => headHash
  };
}
function createSimulationExec(metricResults: MetricResultQueue | undefined): {
  exec: ExecFn;
  execCalls: SimulationExecCall[];
} {
  const queues = new Map(
    Object.entries(metricResults ?? {}).map(([key, result]) => [
      key,
      normalizeMetricResult(result).queue
    ])
  );
  const execCalls: SimulationExecCall[] = [];
  const exec: ExecFn = async (command, options) => {
    execCalls.push({
      command,
      ...(options?.cwd ? { cwd: options.cwd } : {}),
      ...(options?.timeout !== undefined ? { timeout: options.timeout } : {})
    });
    const queue = queues.get(command);
    const nextResult = queue?.shift();
    if (!nextResult) {
      throw new Error(`No metric result configured for command: ${command}`);
    }
    return nextResult;
  };
  return {
    exec,
    execCalls
  };
}
async function applyFileChanges(
  fs: FuseFileSystem,
  cwd: string,
  homeDir: string,
  changes: Record<string, string>
): Promise<void> {
  for (const [filePath, content] of Object.entries(changes)) {
    await fsWriteFile(fs, resolveWorkflowPath(filePath, cwd, homeDir), content);
  }
}
function isFileNotFoundError(error: unknown): error is NodeJS.ErrnoException {
  return hasOwnErrorCode(error, "ENOENT");
}
function scoresPassBaseline(
  metrics: MetricDef[],
  results: EvalResult[],
  baseline: Record<string, number>
): boolean {
  if (results.length !== metrics.length) {
    return false;
  }
  return metrics.every((metric, i) => {
    const result = results[i];
    if (!result?.passed || result.score === null) {
      return false;
    }
    const baselineScore = baseline[metric.name];
    if (baselineScore === undefined) {
      return true;
    }
    const delta = metric.delta ?? 0;
    if (metric.direction === "maximize") {
      return result.score > baselineScore - delta;
    }
    if (metric.direction === "minimize") {
      return result.score < baselineScore + delta;
    }
    return Math.abs(result.score - baselineScore) <= delta;
  });
}
export function createExperimentDoc(options: CreateExperimentDocOptions = {}): string {
  const body = options.body ?? "# Improve the implementation\n\nShip a better change.\n";
  const yaml = stringify({
    $schema: experimentDocumentSchemaId,
    kind: "experiment",
    version: 1,
    agent: options.agent ?? "claude-code",
    metric: options.metric ?? {
      name: "tests",
      script: "node scripts/metric-tests.mjs",
      direction: "maximize"
    },
    baseline: options.baseline ?? null
  }).trimEnd();
  return `---\n${yaml}\n---\n${body}`;
}
export function metricResult(
  options: {
    score?: number;
    stdout?: string;
    stderr?: string;
    exitCode?: number;
    passed?: boolean;
  } = {}
): SimulationMetricResult {
  const stdout = options.stdout ?? (options.score === undefined ? "" : `${options.score}\n`);
  return {
    stdout,
    stderr: options.stderr ?? "",
    exitCode: options.exitCode ?? (options.passed === false ? 1 : 0)
  };
}
export function agentOutput(
  output: Partial<AgentRunResult> = {},
  options: {
    assertPrompt?: AgentTurnSpec["assertPrompt"];
    fileChanges?: Record<string, string>;
  } = {}
): AgentTurnSpec {
  return {
    ...(options.assertPrompt ? { assertPrompt: options.assertPrompt } : {}),
    ...(options.fileChanges ? { fileChanges: options.fileChanges } : {}),
    output: {
      stdout: output.stdout ?? "",
      stderr: output.stderr ?? "",
      exitCode: output.exitCode ?? 0
    }
  };
}
export function agentMakesChanges(
  fileChanges: Record<string, string> = {},
  options: {
    assertPrompt?: AgentTurnSpec["assertPrompt"];
    stdout?: string;
    stderr?: string;
  } = {}
): AgentTurnSpec {
  return agentOutput(
    {
      stdout: options.stdout ?? "",
      stderr: options.stderr ?? "",
      exitCode: 0
    },
    {
      ...(options.assertPrompt ? { assertPrompt: options.assertPrompt } : {}),
      fileChanges
    }
  );
}
export function createExperimentLoopSimulation(options: ExperimentLoopSimulationOptions): {
  run: () => Promise<SimulationResult>;
} {
  return {
    async run(): Promise<SimulationResult> {
      const { fs, cwd, homeDir, docPath, journalPath } = await createSimulationFs(options);
      try {
        const turns = [...options.turns];
        const prompts: string[] = [];
        const runs: AgentRunInput[] = [];
        const git = await createSimulationGit({
          fs,
          cwd,
          excludedPaths: new Set([docPath, journalPath])
        });
        const { exec, execCalls } = createSimulationExec(options.metricResults);
        const readFile = async (filePath: string): Promise<string> =>
          readFuseFile(fs, resolveWorkflowPath(filePath, cwd, homeDir)).then((bytes) =>
            new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)
          );
        const readDoc = async (): Promise<string> =>
          readFuseFile(fs, docPath).then((bytes) =>
            new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)
          );
        const readJournal = async (): Promise<JournalEntry[]> =>
          new ExperimentJournal(journalPath, fs).readAll();
        let collectedBaseline: Record<string, number> | null = null;
        const result = await runExperimentLoop({
          cwd,
          homeDir,
          docPath,
          maxExperiments: options.maxExperiments,
          ...(options.signal ? { signal: options.signal } : {}),
          fs,
          git,
          exec,
          onBaselineCollected: (b) => {
            collectedBaseline = b;
          },
          runAgent: async (input) => {
            const turn = turns.shift();
            if (!turn) {
              throw new Error("Experiment-loop simulation ran out of turns.");
            }
            prompts.push(input.prompt);
            runs.push(input);
            if (turn.assertPrompt) {
              await turn.assertPrompt(input.prompt, {
                fs,
                readFile,
                writeFile: async (filePath, content) => {
                  await fsWriteFile(fs, resolveWorkflowPath(filePath, cwd, homeDir), content);
                }
              });
            }
            if (turn.fileChanges) {
              await applyFileChanges(fs, cwd, homeDir, turn.fileChanges);
            }
            // Simulate the agent evaluating metrics and writing a journal entry.
            const docContent = await readFuseFile(fs, docPath).then((bytes) =>
              new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)
            );
            const { frontmatter } = parseExperimentFrontmatter(docContent);
            const metrics = Array.isArray(frontmatter.metric)
              ? frontmatter.metric
              : frontmatter.metric
                ? [frontmatter.metric]
                : [];
            // Derive current baseline: journal's last keep → frontmatter seed → collected baseline.
            const allJournalEntries = await new ExperimentJournal(journalPath, fs).readAll();
            const lastKeep = allJournalEntries.filter((e) => e.status === "keep").at(-1);
            const currentBaseline = lastKeep
              ? baselineFromEntry(lastKeep)
              : (frontmatter.baseline ?? collectedBaseline);
            const experimentStart = Date.now();
            const preHash = await git.currentHash(cwd);
            const results = await evaluateChain(metrics, cwd, exec);
            const passed =
              currentBaseline !== null && scoresPassBaseline(metrics, results, currentBaseline);
            let commitHash: string;
            let status: "keep" | "discard";
            if (passed) {
              commitHash = await git.commitAll("simulation", cwd);
              status = "keep";
            } else {
              commitHash = preHash;
              status = "discard";
            }
            const scores = Object.fromEntries(
              metrics
                .map((m, i) => [m.name, results[i]?.score] as const)
                .filter(
                  (entry): entry is [string, number] => entry[1] !== undefined && entry[1] !== null
                )
            );
            const agentOutputStr = `${turn.output.stdout}${turn.output.stderr}`;
            const entry: JournalEntry = {
              commit: commitHash,
              status,
              ...(Object.keys(scores).length > 0 ? { scores } : {}),
              output: agentOutputStr,
              agentOutput: agentOutputStr,
              durationMs: Date.now() - experimentStart,
              timestamp: new Date().toISOString()
            };
            await writeFuseFile(
              fs,
              journalPath,
              new TextEncoder().encode(JSON.stringify(entry) + "\n"),
              { flag: "a" }
            );
            return turn.output;
          }
        });
        return {
          result,
          prompts,
          runs,
          fs,
          git,
          execCalls,
          cwd,
          homeDir,
          docPath,
          journalPath,
          readDoc,
          readFile,
          readJournal
        };
      } catch (error) {
        await fs.destroy().catch(() => {});
        throw error;
      }
    }
  };
}
