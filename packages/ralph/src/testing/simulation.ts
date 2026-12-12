import { posixPath as path } from "@poe-platform/safe-fs/contracts";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { mkdirFusePath, writeFuseFile, readFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { resolveWorkflowPath } from "@poe-code/agent-harness-tools";
import { runRalph } from "../run/ralph.js";
import type { AgentRunInput, AgentRunResult, RalphRunResult } from "../types.js";

type SimulationFs = FuseFileSystem;

type TurnContext = {
  fs: SimulationFs;
  readFile: (filePath: string) => Promise<string>;
  writeFile: (filePath: string, content: string) => Promise<void>;
};

type TurnOutput = {
  stdout: string;
  stderr?: string;
  exitCode?: number;
};

export type TurnSpec = {
  assertPrompt?: (prompt: string, ctx: TurnContext) => void | Promise<void>;
  fileChanges?: Record<string, string>;
  output: TurnOutput;
};

export type SimulationOptions = {
  agent?: string | string[];
  docContent?: string;
  docPath?: string;
  maxIterations: number;
  archive?: boolean;
  turns: TurnSpec[];
  files?: Record<string, string>;
  signal?: AbortSignal;
};

export type SimulationRun = AgentRunInput;

export type SimulationResult = {
  result: RalphRunResult;
  prompts: string[];
  runs: SimulationRun[];
  fs: SimulationFs;
  readFile: (filePath: string) => Promise<string>;
};

async function createSimulationFs(options: SimulationOptions): Promise<{
  fs: SimulationFs;
  docPath: string;
  cwd: string;
  homeDir: string;
}> {
  const cwd = "/repo";
  const homeDir = "/home/test";
  const docPath = options.docPath ?? ".poe-code/ralph/plans/plan.md";
  const absoluteDocPath = resolveWorkflowPath(docPath, cwd, homeDir);
  const files: Record<string, string> = {
    [absoluteDocPath]: options.docContent ?? "Run the loop",
    ...Object.fromEntries(
      Object.entries(options.files ?? {}).map(([filePath, content]) => [
        path.join(cwd, filePath),
        content
      ])
    )
  };
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [filePath, content] of Object.entries(files))
      await fsWriteFile(fs, filePath, content);
  } catch (error) {
    await fs.destroy().catch(() => {});
    throw error;
  }

  return {
    fs,
    docPath,
    cwd,
    homeDir
  };
}

async function applyFileChanges(
  rawFs: SimulationFs,
  cwd: string,
  changes: Record<string, string>
): Promise<void> {
  for (const [filePath, content] of Object.entries(changes)) {
    const absolutePath = path.join(cwd, filePath);
    await fsWriteFile(rawFs, absolutePath, content);
  }
}

async function fsWriteFile(
  rawFs: SimulationFs,
  absolutePath: string,
  content: string
): Promise<void> {
  await mkdirFusePath(rawFs, path.dirname(absolutePath), { recursive: true });
  await writeFuseFile(rawFs, absolutePath, new TextEncoder().encode(content));
}

function normalizeAgentResult(output: TurnOutput): AgentRunResult {
  return {
    stdout: output.stdout,
    stderr: output.stderr ?? "",
    exitCode: output.exitCode ?? 0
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

export function failTurn(
  stderr: string,
  assertPrompt?: TurnSpec["assertPrompt"],
  fileChanges?: Record<string, string>
): TurnSpec {
  return {
    ...(assertPrompt ? { assertPrompt } : {}),
    ...(fileChanges ? { fileChanges } : {}),
    output: {
      stdout: "",
      stderr,
      exitCode: 1
    }
  };
}

export function createRalphSimulation(options: SimulationOptions): {
  run: () => Promise<SimulationResult>;
} {
  return {
    async run(): Promise<SimulationResult> {
      const { fs, docPath, cwd, homeDir } = await createSimulationFs(options);
      const turns = [...options.turns];
      const prompts: string[] = [];
      const runs: SimulationRun[] = [];

      const readFile = async (filePath: string): Promise<string> =>
        new TextDecoder("utf-8", { ignoreBOM: true }).decode(
          await readFuseFile(fs, path.join(cwd, filePath))
        );
      const writeFile = async (filePath: string, content: string): Promise<void> =>
        fsWriteFile(fs, path.join(cwd, filePath), content);

      const result = await runRalph({
        agent: options.agent ?? "codex",
        cwd,
        homeDir,
        docPath,
        maxIterations: options.maxIterations,
        archive: options.archive,
        ...(options.signal ? { signal: options.signal } : {}),
        fs,
        runAgent: async (input) => {
          const turn = turns.shift();
          if (!turn) {
            throw new Error("Ralph simulation ran out of turns.");
          }

          prompts.push(input.prompt);
          runs.push(input);

          if (turn.assertPrompt) {
            await turn.assertPrompt(input.prompt, {
              fs,
              readFile,
              writeFile
            });
          }

          if (turn.fileChanges) {
            await applyFileChanges(fs, cwd, turn.fileChanges);
          }

          return normalizeAgentResult(turn.output);
        }
      }).catch(async (error) => {
        await fs.destroy().catch(() => {});
        throw error;
      });

      return {
        result,
        prompts,
        runs,
        fs,
        readFile
      };
    }
  };
}
