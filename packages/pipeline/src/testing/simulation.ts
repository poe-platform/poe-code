import { mkdirFusePath, writeFuseFile, readFuseFile } from "@poe-platform/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { posixPath as path } from "@poe-platform/safe-fs/contracts";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { stringify } from "yaml";
import { loadResolvedSteps } from "../config/loader.js";
import { parsePlan, pipelineDocumentSchemaId } from "../plan/parser.js";
import { runPipeline } from "../run/pipeline.js";
import type {
  AgentRunInput,
  AgentRunResult,
  AgentRunUsage,
  PipelinePlan,
  PipelineRunOptions,
  PipelineRunResult,
  PipelineTask,
  ResolvedStepDefinitions,
  StepDefinition
} from "../types.js";
type TurnContext = {
  fs: FuseFileSystem;
  readFile: (filePath: string) => Promise<string>;
  writeFile: (filePath: string, content: string) => Promise<void>;
  readPlan: () => Promise<PipelinePlan>;
};
type TurnOutput = {
  stdout: string;
  stderr?: string;
  exitCode?: number;
  usage?: AgentRunUsage;
};
export type TurnSpec = {
  assertPrompt?: (prompt: string, ctx: TurnContext) => void | Promise<void>;
  fileChanges?: Record<string, string>;
  output: TurnOutput;
};
export type SimulationOptions = {
  plan: PipelinePlan;
  globalSteps?: ResolvedStepDefinitions;
  globalStepsSetup?: StepDefinition;
  globalStepsTeardown?: StepDefinition;
  projectSteps?: ResolvedStepDefinitions;
  projectStepsSetup?: StepDefinition;
  projectStepsTeardown?: StepDefinition;
  turns: TurnSpec[];
  files?: Record<string, string>;
  config?: {
    maxRuns?: number;
    logDir?: string;
  };
  onPlanReloadError?: (error: Error) => void;
};
export type SimulationRun = AgentRunInput;
export type SimulationTaskCompletion = Parameters<
  NonNullable<PipelineRunOptions["onTaskComplete"]>
>[0];
export type SimulationResult = {
  result: PipelineRunResult;
  prompts: string[];
  runs: SimulationRun[];
  taskCompletions: SimulationTaskCompletion[];
  fs: FuseFileSystem;
  readFile: (filePath: string) => Promise<string>;
  readPlan: () => Promise<PipelinePlan>;
  getTask: (taskId: string) => Promise<PipelineTask | undefined>;
};
async function createSimulationFs(options: SimulationOptions): Promise<{
  fs: FuseFileSystem;
  planPath: string;
}> {
  const planPath = "/repo/docs/plans/plan.md";
  const files: Record<string, string> = {
    [planPath]: [
      "---",
      stringify({
        $schema: pipelineDocumentSchemaId,
        kind: "pipeline",
        version: 1,
        ...options.plan
      }).trimEnd(),
      "---",
      ""
    ].join("\n"),
    ...Object.fromEntries(
      Object.entries(options.files ?? {}).map(([filePath, content]) => [
        path.join("/repo", filePath),
        content
      ])
    )
  };
  if (options.globalSteps || options.globalStepsSetup || options.globalStepsTeardown) {
    files["/home/test/.poe-code/pipeline/steps/default.yaml"] = stringify({
      ...(options.globalStepsSetup ? { setup: options.globalStepsSetup } : {}),
      ...(options.globalStepsTeardown ? { teardown: options.globalStepsTeardown } : {}),
      ...(options.globalSteps ? { steps: options.globalSteps } : {})
    });
  }
  if (options.projectSteps || options.projectStepsSetup || options.projectStepsTeardown) {
    files["/repo/.poe-code/pipeline/steps/default.yaml"] = stringify({
      ...(options.projectStepsSetup ? { setup: options.projectStepsSetup } : {}),
      ...(options.projectStepsTeardown ? { teardown: options.projectStepsTeardown } : {}),
      ...(options.projectSteps ? { steps: options.projectSteps } : {})
    });
  }
  const fs = createMemoryFuseFileSystem();
  let failed = false;
  try {
    for (const [filePath, content] of Object.entries(files)) {
      await mkdirFusePath(fs, path.dirname(filePath), { recursive: true });
      await writeFuseFile(fs, filePath, new TextEncoder().encode(content));
    }
    return { fs, planPath };
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    if (failed) await fs.destroy().catch(() => {});
  }
}
async function applyFileChanges(
  fs: FuseFileSystem,
  changes: Record<string, string>
): Promise<void> {
  for (const [filePath, content] of Object.entries(changes)) {
    const absolutePath = path.join("/repo", filePath);
    await mkdirFusePath(fs, path.dirname(absolutePath), { recursive: true });
    await writeFuseFile(fs, absolutePath, new TextEncoder().encode(content), {});
  }
}
function normalizeAgentResult(output: TurnOutput): AgentRunResult {
  return {
    stdout: output.stdout,
    stderr: output.stderr ?? "",
    exitCode: output.exitCode ?? 0,
    ...(output.usage ? { usage: output.usage } : {})
  };
}
export function successTurn(
  assertPrompt?: TurnSpec["assertPrompt"],
  fileChanges?: Record<string, string>
): TurnSpec {
  return {
    ...(assertPrompt ? { assertPrompt } : {}),
    ...(fileChanges ? { fileChanges } : {}),
    output: {
      stdout: "",
      exitCode: 0
    }
  };
}
export function failTurn(stderr: string, assertPrompt?: TurnSpec["assertPrompt"]): TurnSpec {
  return {
    ...(assertPrompt ? { assertPrompt } : {}),
    output: {
      stdout: "",
      stderr,
      exitCode: 1
    }
  };
}
export function createPipelineSimulation(options: SimulationOptions): {
  run: () => Promise<SimulationResult>;
} {
  return {
    async run(): Promise<SimulationResult> {
      const { fs, planPath } = await createSimulationFs(options);
      try {
        const turns = [...options.turns];
        const prompts: string[] = [];
        const runs: SimulationRun[] = [];
        const taskCompletions: SimulationTaskCompletion[] = [];
        const readPlan = async (): Promise<PipelinePlan> => {
          try {
            const content = await readFuseFile(fs, planPath, { noFollow: true }).then((bytes) =>
              new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)
            );
            const draftPlan = parsePlan(content);
            const stepsConfig = await loadResolvedSteps({
              cwd: "/repo",
              homeDir: "/home/test",
              fs,
              name: draftPlan.extends,
              stepOverrides: draftPlan.stepOverrides
            });
            return parsePlan(content, { availableSteps: stepsConfig.steps });
          } catch {
            const archivePath = path.join(
              path.dirname(planPath),
              "archive",
              path.basename(planPath)
            );
            const content = await readFuseFile(fs, archivePath, { noFollow: true }).then((bytes) =>
              new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)
            );
            const draftPlan = parsePlan(content);
            const stepsConfig = await loadResolvedSteps({
              cwd: "/repo",
              homeDir: "/home/test",
              fs,
              name: draftPlan.extends,
              stepOverrides: draftPlan.stepOverrides
            });
            return parsePlan(content, { availableSteps: stepsConfig.steps });
          }
        };
        const readFile = async (filePath: string): Promise<string> =>
          readFuseFile(fs, path.join("/repo", filePath), { noFollow: true }).then((bytes) =>
            new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)
          );
        const writeFile = async (filePath: string, content: string): Promise<void> => {
          const absolutePath = path.join("/repo", filePath);
          await mkdirFusePath(fs, path.dirname(absolutePath), { recursive: true });
          await writeFuseFile(fs, absolutePath, new TextEncoder().encode(content), {});
        };
        const result = await runPipeline({
          agent: "codex",
          cwd: "/repo",
          homeDir: "/home/test",
          plan: "docs/plans/plan.md",
          maxRuns: options.config?.maxRuns,
          logDir: options.config?.logDir,
          onPlanReloadError: options.onPlanReloadError,
          fs,
          onTaskComplete: (progress) => {
            taskCompletions.push(progress);
          },
          runAgent: async (input) => {
            const turn = turns.shift();
            if (!turn) {
              throw new Error("Pipeline simulation ran out of turns.");
            }
            prompts.push(input.prompt);
            runs.push(input);
            if (turn.assertPrompt) {
              await turn.assertPrompt(input.prompt, {
                fs,
                readFile,
                writeFile,
                readPlan
              });
            }
            if (turn.fileChanges) {
              await applyFileChanges(fs, turn.fileChanges);
            }
            return normalizeAgentResult(turn.output);
          }
        });
        return {
          result,
          prompts,
          runs,
          taskCompletions,
          fs,
          readFile,
          readPlan,
          getTask: async (taskId: string) =>
            (await readPlan()).tasks.find((task) => task.id === taskId)
        };
      } catch (error) {
        await fs.destroy().catch(() => {});
        throw error;
      }
    }
  };
}
