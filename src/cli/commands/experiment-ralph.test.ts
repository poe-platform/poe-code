import * as fuseRuntime from "@poe-code/safe-fs/runtime-core";
import { entryPath } from "../../../tests/helpers/fuse-filesystem.js";
import { mkdirFusePath, writeFuseFile, readFuseFile, readFuseDirectory, statFusePath, symlinkFusePath, removeFusePath, renameFusePath } from "@poe-code/safe-fs/runtime-core";
import { createNativeFs } from "../../../packages/plan-browser/testing/filesystem.js";
import { readTree } from "../../../tests/helpers/config-filesystem.js";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { core, resetFs, seedFs } from "./testing/filesystem.js";
import { Command, Help } from "commander";
import { createCliContainer, type CliContainer } from "../container.js";
import { hasOwnErrorCode } from "../../utils/error-codes.js";
import type { FuseFileSystem, FuseInode } from "@poe-code/safe-fs/contracts";
import { registerExperimentCommand } from "./experiment.js";
import { registerRalphCommand } from "./ralph.js";
import { allAgents } from "@poe-code/agent-defs";
import { ValidationError } from "../errors.js";
import type { Dashboard } from "toolcraft-design";
import experimentSkillPlan from "../../templates/experiment/SKILL_experiment.md";
import experimentRunYaml from "../../templates/experiment/run.yaml.mustache";
import { skillPlanConfigSection } from "@poe-code/agent-harness-tools";
import { parseFrontmatter } from "../../../packages/ralph/src/frontmatter/frontmatter.js";

vi.mock("@poe-code/safe-fs/runtime-core", { spy: true });
vi.mock("@poe-code/agent-harness-tools", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/agent-harness-tools")>();
  const { createDashboard } = await import("toolcraft-design");
  return { ...actual, createHarnessDashboard: (options: Parameters<typeof actual.createHarnessDashboard>[0]) =>
    actual.createHarnessDashboard({ ...options, dashboardFactory: createDashboard }) };
});

const { selectMock, promptTextMock, isCancelMock, cancelMock } = vi.hoisted(() => ({
  selectMock: vi.fn(),
  promptTextMock: vi.fn(),
  isCancelMock: vi.fn(() => false),
  cancelMock: vi.fn()
}));

vi.mock("../../sdk/experiment.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../sdk/experiment.js")>(),
  runExperiment: vi.fn().mockResolvedValue({
    stopReason: "max_experiments",
    docPath: ".poe-code/experiments/plan-a.md",
    experimentsCompleted: 2,
    experimentsKept: 1,
    totalDurationMs: 1000
  }),
  readExperimentJournal: vi.fn().mockResolvedValue([]),
  appendExperimentJournalEntry: vi.fn().mockResolvedValue(undefined)
}));

vi.mock("../../sdk/ralph.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../sdk/ralph.js")>(),
  runRalph: vi.fn().mockResolvedValue({
    stopReason: "max_iterations",
    docPath: ".poe-code/ralph/plans/plan-a.md",
    iterationsCompleted: 3,
    totalDurationMs: 1000
  })
}));

vi.mock("../../sdk/worktree.js", () => ({
  runWithOptionalWorktree: vi.fn(async (options) => ({ value: await options.run({ worktreeCwd: options.cwd }) }))
}));

vi.mock("../../sdk/spawn.js", () => ({
  spawn: Object.assign(vi.fn(), {
    autonomous: vi.fn()
  })
}));

vi.mock("toolcraft-design", async (importOriginal) => {
  const actual = await importOriginal<typeof import("toolcraft-design")>();
  return {
    ...actual,
    createDashboard: vi.fn(),
    select: selectMock,
    promptText: promptTextMock,
    isCancel: isCancelMock,
    cancel: cancelMock
  };
});

import {
  runExperiment as sdkRunExperiment,
  readExperimentJournal as sdkReadExperimentJournal,
  appendExperimentJournalEntry as sdkAppendExperimentJournalEntry
} from "../../sdk/experiment.js";
import { runRalph as sdkRunRalph } from "../../sdk/ralph.js";
import { runWithOptionalWorktree } from "../../sdk/worktree.js";
import { spawn as sdkSpawn } from "../../sdk/spawn.js";
import { createDashboard, withOutputFormat } from "toolcraft-design";

const cwd = "/repo";
const homeDir = "/home/test";

beforeEach(async () => {
  vi.mocked(sdkRunExperiment).mockResolvedValue({
    stopReason: "max_experiments",
    docPath: ".poe-code/experiments/plan-a.md",
    experimentsCompleted: 2,
    experimentsKept: 1,
    totalDurationMs: 1000
  });
  vi.mocked(sdkReadExperimentJournal).mockResolvedValue([]);
  vi.mocked(sdkAppendExperimentJournalEntry).mockResolvedValue(undefined);
  vi.mocked(sdkRunRalph).mockResolvedValue({
    stopReason: "max_iterations",
    docPath: ".poe-code/ralph/plans/plan-a.md",
    iterationsCompleted: 3,
    totalDurationMs: 1000
  });
});

async function createMemFs(files: Record<string, string> = {}): Promise<FuseFileSystem> {
  await resetFs(cwd, homeDir);
  await seedFs(files);
  return core;
}

async function withObjectPrototypeCode<T>(code: string, callback: () => Promise<T>): Promise<T> {
  const descriptor = Object.getOwnPropertyDescriptor(Object.prototype, "code");
  Object.defineProperty(Object.prototype, "code", {
    configurable: true,
    value: code,
    writable: true
  });

  try {
    return await callback();
  } finally {
    if (descriptor) {
      Object.defineProperty(Object.prototype, "code", descriptor);
    } else {
      delete (Object.prototype as { code?: unknown }).code;
    }
  }
}

async function replaceWithSymlink(
  fs: FuseFileSystem,
  path: string,
  target: string
): Promise<void> {
  try {
    await removeFusePath(fs, path);
  } catch (error) {
    if (!hasOwnErrorCode(error, "ENOENT")) {
      throw error;
    }
  }
  await symlinkFusePath(fs, target, path);
}

function createBaseProgram(): Command {
  const program = new Command();
  program.exitOverride();
  program.name("poe-code").option("-y, --yes").option("--dry-run").option("--verbose");
  return program;
}

function getExperimentAgentOptions() {
  return allAgents
    .filter((agent) => agent.binaryName !== undefined)
    .map((agent) => ({
      label: agent.label,
      value: agent.id,
      hint: agent.summary
    }));
}

function withMockedTerminal<T>(
  run: () => Promise<T>,
  options: { stdin?: boolean; stdout?: boolean } = {}
): Promise<T> {
  const stdinDescriptor = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  const stdoutDescriptor = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");

  Object.defineProperty(process.stdin, "isTTY", {
    configurable: true,
    value: options.stdin ?? true
  });
  Object.defineProperty(process.stdout, "isTTY", {
    configurable: true,
    value: options.stdout ?? true
  });

  return run().finally(() => {
    if (stdinDescriptor) {
      Object.defineProperty(process.stdin, "isTTY", stdinDescriptor);
    } else {
      Reflect.deleteProperty(process.stdin, "isTTY");
    }

    if (stdoutDescriptor) {
      Object.defineProperty(process.stdout, "isTTY", stdoutDescriptor);
    } else {
      Reflect.deleteProperty(process.stdout, "isTTY");
    }
  });
}

function createDashboardMock(): {
  dashboard: Dashboard;
  appendOutput: ReturnType<typeof vi.fn>;
  updateStats: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  onCommand: ReturnType<typeof vi.fn>;
  commandHandlers: Array<(command: string) => void>;
} {
  const appendOutput = vi.fn();
  const updateStats = vi.fn();
  const start = vi.fn();
  const stop = vi.fn();
  const destroy = vi.fn();
  const commandHandlers: Array<(command: string) => void> = [];
  const onCommand = vi.fn((handler: (command: string) => void) => {
    commandHandlers.push(handler);
  });

  return {
    dashboard: {
      appendOutput,
      updateStats,
      start,
      stop,
      destroy,
      onCommand,
      getPerformance: vi.fn<Dashboard["getPerformance"]>()
    },
    appendOutput,
    updateStats,
    start,
    stop,
    destroy,
    onCommand,
    commandHandlers
  };
}

function ralphPlanDoc(name: string): string {
  return [
    "---",
    "kind: ralph",
    "version: 1",
    "status:",
    "  state: open",
    "  iteration: 0",
    "---",
    `# ${name}`
  ].join("\n");
}

function experimentPlanDoc(name: string): string {
  return ["---", "kind: experiment", "version: 1", "baseline: null", "---", `# ${name}`].join("\n");
}

describe.each([
  { command: "ralph", register: registerRalphCommand, planDoc: ralphPlanDoc },
  { command: "experiment", register: registerExperimentCommand, planDoc: experimentPlanDoc }
])("$command batch dry-run previews", ({ command, register, planDoc }) => {
  let fs: FuseFileSystem;
  let initialFiles: Record<string, string>;
  let program: Command;
  let logs: string[];
  let prompts: ReturnType<typeof vi.fn<() => Promise<Record<string, unknown>> >>;
  const forbiddenCalls = [
    sdkRunRalph,
    sdkRunExperiment,
    sdkReadExperimentJournal,
    sdkAppendExperimentJournalEntry,
    sdkSpawn,
    sdkSpawn.autonomous,
    selectMock,
    promptTextMock,
    createDashboard
  ];

  beforeEach(async () => {
    for (const callback of forbiddenCalls) {
      vi.mocked(callback).mockImplementation(() => {
        throw new Error("Unexpected dry-run side effect");
      });
    }
    fs = await createNativeFs({
      "/repo/docs/a.md": planDoc("A").replace(
        "---",
        `---\nagent: claude${command === "ralph" ? "\niterations: 2" : ""}`
      ),
      "/repo/docs/b.md": planDoc("B").replace(
        "---",
        `---\nagent: codex${command === "ralph" ? "\niterations: 5" : ""}`
      )
    });
    await mkdirFusePath(fs, homeDir, { recursive: true });
    initialFiles = await readTree(fs);
    logs = [];
    prompts = vi.fn(() => {
      throw new Error("Unexpected dry-run prompt");
    });
    const container = createCliContainer({
      fs,
      prompts,
      env: { cwd, homeDir },
      logger: (message) => logs.push(message)
    });
    program = createBaseProgram();
    register(program, container);
  });

  afterEach(async () => {
    try {
      expect(await readTree(fs)).toEqual(initialFiles);
      expect(prompts).not.toHaveBeenCalled();
      for (const callback of forbiddenCalls) {
        expect(callback).not.toHaveBeenCalled();
      }
    } finally {
      for (const callback of forbiddenCalls) {
        vi.mocked(callback).mockReset();
      }
      vi.restoreAllMocks();
      vi.clearAllMocks();
    }
  });

  it.each([
    { label: "per-document configuration", override: false },
    { label: "CLI overrides", override: true }
  ])("previews both docs in order with $label", async ({ override }) => {
    const docs = ["/repo/docs/a.md", "/repo/docs/b.md"];
    const read = vi.spyOn(fuseRuntime, "readFuseFile").mockClear();
    const cliOptions = override
      ? ["--agent", "codex", command === "ralph" ? "--iterations" : "--max-experiments", "7"]
      : [];

    await program.parseAsync([
      "node",
      "cli",
      "--yes",
      "--dry-run",
      command,
      "run",
      "docs/a.md",
      "docs/b.md",
      ...cliOptions
    ]);

    const previews = logs.filter((message) => message.includes("Dry run: would run"));
    const firstAgent = override ? "codex" : "claude-code";
    expect(previews).toEqual(
      command === "ralph"
        ? [
            expect.stringContaining(
              `Dry run: would run Ralph with Agent: ${firstAgent} · Iterations: ${override ? 7 : 2} · Cwd: /repo · Doc: docs/a.md.`
            ),
            expect.stringContaining(
              `Dry run: would run Ralph with Agent: codex · Iterations: ${override ? 7 : 5} · Cwd: /repo · Doc: docs/b.md.`
            )
          ]
        : [
            expect.stringContaining(
              `Dry run: would run experiment doc docs/a.md with ${firstAgent} for up to ${override ? 7 : "unlimited"} experiments.`
            ),
            expect.stringContaining(
              `Dry run: would run experiment doc docs/b.md with codex for up to ${override ? 7 : "unlimited"} experiments.`
            )
          ]
    );
    expect(read.mock.calls.filter(([reader, file]) => reader === fs && docs.some(doc => doc === file))
      .map(([, file]) => file)).toEqual(docs);
  });

  it.each(["missing", "malformed"])(
    "rejects a %s second doc after previewing the first",
    async (failure) => {
      if (failure === "missing") {
        await removeFusePath(fs, "/repo/docs/b.md");
      } else {
        await writeFuseFile(fs, "/repo/docs/b.md", new TextEncoder().encode("---\nagent: [\n---\n# B"));
      }
      initialFiles = await readTree(fs);

      await expect(
        program.parseAsync([
          "node",
          "cli",
          "--yes",
          "--dry-run",
          command,
          "run",
          "docs/a.md",
          "docs/b.md",
          "--agent",
          "codex"
        ])
      ).rejects.toThrow(
        expect.objectContaining({
          name: "ValidationError",
          message: expect.stringContaining("docs/b.md")
        })
      );
      expect(logs.filter((message) => message.includes("Dry run: would run"))).toEqual([
        expect.stringContaining("docs/a.md")
      ]);
    }
  );
});

describe.each([
  { command: "ralph", register: registerRalphCommand, run: sdkRunRalph, planDoc: ralphPlanDoc },
  {
    command: "experiment",
    register: registerExperimentCommand,
    run: sdkRunExperiment,
    planDoc: experimentPlanDoc
  }
])("$command CLI array override", ({ command, register, run, planDoc }) => {
  describe.each([false, true])("dryRun: %s", (dryRun) => {
    let fs: FuseFileSystem;
    let initialFiles: Record<string, string>;
    let program: Command;
    let logs: string[];
    let prompts: ReturnType<typeof vi.fn<() => Promise<Record<string, unknown>> >>;
    const configuredAgents = ["claude-code:front-claude", "codex:front-codex"];

    beforeEach(async () => {
      fs = await createNativeFs({
        "/repo/docs/loop.md": planDoc("Loop").replace(
          "---",
          `---\nagent: [claude:front-claude, codex:front-codex]${command === "ralph" ? "\niterations: 4" : ""}`
        ),
        "/repo/.poe-code/config.json": JSON.stringify({
          core: { defaultAgent: "goose:core-model" }
        })
      });
      await mkdirFusePath(fs, homeDir, { recursive: true });
      initialFiles = await readTree(fs);
      logs = [];
      prompts = vi.fn(() => {
        throw new Error("Unexpected agent prompt");
      });
      const container = createCliContainer({
        fs,
        prompts,
        env: { cwd, homeDir },
        logger: (message) => logs.push(message)
      });
      program = createBaseProgram();
      register(program, container);
      if (dryRun) {
        for (const callback of [sdkRunRalph, sdkRunExperiment,]) {
          vi.mocked(callback).mockImplementation(() => {
            throw new Error("Unexpected dry-run execution");
          });
        }
      }
    });

    afterEach(async () => {
      try {
        expect(await readTree(fs)).toEqual(initialFiles);
        expect(prompts).not.toHaveBeenCalled();
        expect(selectMock).not.toHaveBeenCalled();
        expect(promptTextMock).not.toHaveBeenCalled();
        expect(sdkSpawn).not.toHaveBeenCalled();
        expect(sdkSpawn.autonomous).not.toHaveBeenCalled();
        if (dryRun) {
          expect(sdkRunRalph).not.toHaveBeenCalled();
          expect(sdkRunExperiment).not.toHaveBeenCalled();
        }
      } finally {
        vi.clearAllMocks();
      }
    });

    it.each([
      { provided: "codex", expected: "codex" },
      { provided: "claude", expected: "claude-code" },
      { provided: "claude:cli-model", expected: "claude-code:cli-model" },
      { provided: undefined, expected: configuredAgents },
      { provided: "", expected: configuredAgents },
      { provided: "   ", expected: command === "ralph" ? configuredAgents : "claude-code" }
    ])(
      "resolves explicit agent $provided without changing fallback semantics",
      async ({ provided, expected }) => {
        await program.parseAsync([
          "node",
          "cli",
          "--yes",
          ...(dryRun ? ["--dry-run"] : []),
          command,
          "run",
          "docs/loop.md",
          "--no-tui",
          ...(provided === undefined ? [] : ["--agent", provided])
        ]);

        if (dryRun) {
          const agentSummary = Array.isArray(expected) ? expected.join(", ") : expected;
          expect(logs.filter((message) => message.includes("Dry run: would run"))).toEqual([
            expect.stringContaining(
              command === "ralph"
                ? `Agent: ${agentSummary} · Iterations: 4`
                : `with ${agentSummary} for up to unlimited experiments.`
            )
          ]);
        } else {
          expect(run).toHaveBeenCalledTimes(1);
          expect(run).toHaveBeenCalledWith(
            expect.objectContaining({
              agent: expected,
              docPath: "docs/loop.md"
            })
          );
        }
      }
    );

    it("rejects an invalid explicit agent instead of using the array", async () => {
      await expect(
        program.parseAsync([
          "node",
          "cli",
          "--yes",
          ...(dryRun ? ["--dry-run"] : []),
          command,
          "run",
          "docs/loop.md",
          "--no-tui",
          "--agent",
          "mystery-agent"
        ])
      ).rejects.toThrow(
        expect.objectContaining({
          name: "ValidationError",
          message: expect.stringContaining("mystery-agent")
        })
      );

      expect(sdkRunRalph).not.toHaveBeenCalled();
      expect(sdkRunExperiment).not.toHaveBeenCalled();
      expect(logs.some((message) => message.includes("Dry run: would run"))).toBe(false);
    });
  });
});

describe.each(["ralph", "experiment"] as const)("%s queued-work summary", (command) => {
  afterEach(async () => {
    vi.clearAllMocks();
    vi.mocked(sdkSpawn.autonomous).mockReset();
    process.exitCode = undefined;
  });

  it("reports failed follow-ups and preserves unstarted work without claiming success", async () => {
    vi.mocked(sdkRunRalph).mockImplementation(async (input) => {
      await input.runAgent!({ agent: "codex", prompt: "Implement", cwd: input.cwd });
      return { docPath: input.docPath, stopReason: "max_iterations", iterationsCompleted: 1, totalDurationMs: 1000 };
    });
    vi.mocked(sdkRunExperiment).mockImplementation(async (input) => {
      await input.runAgent!({ agent: "codex", prompt: "Improve", cwd: input.cwd });
      return { docPath: input.docPath, stopReason: "max_experiments", experimentsCompleted: 1, experimentsKept: 1, totalDurationMs: 1000 };
    });
    vi.mocked(sdkSpawn.autonomous).mockReset()
      .mockResolvedValueOnce({ stdout: "Done", stderr: "", exitCode: 0 })
      .mockResolvedValueOnce({ stdout: "", stderr: "Review failed", exitCode: 1 });
    const logs: string[] = [];
    const container = createCliContainer({
      fs: await createMemFs({ "/repo/one.md": "# First", "/repo/two.md": "# Second" }),
      prompts: vi.fn(), env: { cwd, homeDir }, logger: (message) => { logs.push(message); }
    });
    const program = createBaseProgram();
    if (command === "ralph") registerRalphCommand(program, container);
    else registerExperimentCommand(program, container);

    await program.parseAsync(["node", "cli", "--yes", command, "run", "one.md", "two.md", "--no-tui", "--agent", "codex", "--after-plan", "Review", "--after-plan", "Verify"]);

    expect(process.exitCode).toBe(1);
    expect(logs.join("\n")).toContain("1/2 plans · 0/4 messages · 4 pending");
    expect(logs.join("\n")).not.toContain("queued messages finished");
    expect(logs.join("\n")).not.toContain("Run summary");
    expect(command === "ralph" ? sdkRunRalph : sdkRunExperiment).toHaveBeenCalledTimes(1);
  });
});

describe("experiment run command", () => {
  it("keeps one experiment dashboard while adding messages and more plans", async () => {
    const ui = createDashboardMock();
    vi.mocked(createDashboard).mockReturnValueOnce(ui.dashboard);
    const container = createCliContainer({
      fs: await createMemFs({ "/repo/one.md": "# First", "/repo/two.md": "# Second", "/repo/three.md": "# Third" }),
      prompts: vi.fn(), env: { cwd, homeDir }, logger: () => {}
    });
    vi.mocked(sdkSpawn).mockImplementation(() => ({ events: (async function* () {})(), result: Promise.resolve({ stdout: "Done", stderr: "", exitCode: 0 }) }) as ReturnType<typeof sdkSpawn>);
    vi.mocked(sdkRunExperiment).mockImplementation(async (input) => {
      await input.runAgent!({ agent: "codex", model: "chosen-model", prompt: "Improve", cwd: input.cwd });
      if (input.docPath === "one.md") {
        const submit = vi.mocked(createDashboard).mock.calls.at(-1)![0]!.onSubmit!;
        await submit({ kind: "message", text: "Review the retained changes" });
        await submit({ kind: "plan", text: "three.md" });
      }
      return { docPath: input.docPath, stopReason: "max_experiments", experimentsCompleted: 1, experimentsKept: 1, totalDurationMs: 1 };
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);
    await withMockedTerminal(() => program.parseAsync(["node", "cli", "--yes", "experiment", "run", "one.md", "two.md", "--agent", "codex", "--max-experiments", "1", "--tui"]));
    expect(createDashboard).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sdkRunExperiment).mock.calls.map(([input]) => input.docPath)).toEqual(["one.md", "two.md", "three.md"]);
    expect(sdkSpawn).toHaveBeenCalledTimes(4);
    expect(vi.mocked(sdkSpawn).mock.calls[1]).toEqual(["codex", expect.objectContaining({ model: "chosen-model", prompt: expect.stringContaining("Review the retained changes") })]);
  });

  it("runs repeatable experiment follow-ups through the SDK without a TUI", async () => {
    vi.mocked(sdkRunExperiment).mockImplementation(async (input) => {
      await input.runAgent!({ agent: "codex", prompt: "Improve", cwd: input.cwd });
      return { docPath: input.docPath, stopReason: "max_experiments", experimentsCompleted: 1, experimentsKept: 1, totalDurationMs: 0 };
    });
    vi.mocked(sdkSpawn.autonomous).mockResolvedValue({ stdout: "", stderr: "", exitCode: 0 });
    const container = createCliContainer({ fs: await createMemFs({ "/repo/one.md": "# First" }), prompts: vi.fn(), env: { cwd, homeDir }, logger: () => {} });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);
    await program.parseAsync(["node", "cli", "--yes", "experiment", "run", "one.md", "--after-plan", "Review", "--after-plan", "Verify"]);
    expect(sdkSpawn.autonomous).toHaveBeenCalledTimes(3);
  });

  afterEach(async () => {
    vi.clearAllMocks();
    isCancelMock.mockReturnValue(false);
  });

  it("calls the experiment SDK with explicit CLI options and logs progress hooks", async () => {
    vi.mocked(sdkRunExperiment).mockImplementationOnce(async (options) => {
      options.onExperimentStart?.(1, "claude-code");
      options.onExperimentComplete?.(1, {
        commit: "abc123",
        status: "keep",
        scores: { score: 2 },
        agentOutput: "",
        output: "tests: score=2, passed=true",
        durationMs: 1500,
        timestamp: "2026-04-01T00:00:00.000Z"
      });

      return {
        stopReason: "max_experiments",
        docPath: options.docPath,
        experimentsCompleted: 1,
        experimentsKept: 1,
        totalDurationMs: 1500
      };
    });

    let loggerOutput = "";
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: (message) => {
        loggerOutput += `${message}\n`;
      }
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await program.parseAsync([
      "node",
      "cli",
      "experiment",
      "run",
      "docs/loop.md",
      "--agent",
      "claude",
      "--max-experiments",
      "5"
    ]);

    expect(vi.mocked(sdkRunExperiment)).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: "claude-code",
        cwd,
        homeDir,
        docPath: "docs/loop.md",
        maxExperiments: 5,
        onExperimentStart: expect.any(Function),
        onExperimentComplete: expect.any(Function)
      })
    );
    expect(loggerOutput).toContain("Experiment 1 (claude-code)");
    expect(loggerOutput).toContain("Experiment 1 keep");
    expect(loggerOutput).toContain("docs/loop.md · 1 experiment · 1 kept · 2s");
    expect(loggerOutput).not.toContain("Run summary");
  });

  it("rejects removed runtime flags before calling the experiment SDK", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await expect(program.parseAsync([
      "node",
      "cli",
      "experiment",
      "run",
      "docs/loop.md",
      "--agent",
      "claude",
      "--runtime",
      "host",
      "--detach",
      "--runner-sync",
      "none"
    ])).rejects.toThrow("unknown option");
    expect(sdkRunExperiment).not.toHaveBeenCalled();
  });

  it("passes worktree flags to the experiment SDK", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await program.parseAsync([
      "node",
      "cli",
      "experiment",
      "run",
      "docs/loop.md",
      "--agent",
      "claude",
      "--worktree"
    ]);

    expect(runWithOptionalWorktree).toHaveBeenCalledWith(expect.objectContaining({ worktree: true }));
    expect(vi.mocked(sdkRunExperiment)).toHaveBeenCalledWith(
      expect.objectContaining({
        worktree: false
      })
    );
  });

  it("rejects malformed max-experiments values before starting the loop", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await expect(
      program.parseAsync([
        "node",
        "cli",
        "experiment",
        "run",
        "docs/loop.md",
        "--agent",
        "claude",
        "--max-experiments",
        "1.5"
      ])
    ).rejects.toBeInstanceOf(ValidationError);

    expect(vi.mocked(sdkRunExperiment)).not.toHaveBeenCalled();
  });

  it("previews experiment runs without executing the loop", async () => {
    const logs: string[] = [];
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: (message) => logs.push(message)
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await program.parseAsync([
      "node",
      "cli",
      "--dry-run",
      "experiment",
      "run",
      "docs/loop.md",
      "--agent",
      "claude",
      "--max-experiments",
      "0"
    ]);

    expect(vi.mocked(sdkRunExperiment)).not.toHaveBeenCalled();
    expect(logs.join("\n")).toContain(
      "Dry run: would run experiment doc docs/loop.md with claude-code for up to 0 experiments."
    );
  });

  it("runs multiple positional experiment docs sequentially", async () => {
    const container = createCliContainer({
      fs: await createMemFs({ "/repo/docs/a.md": "# A", "/repo/docs/b.md": "# B" }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await program.parseAsync([
      "node",
      "cli",
      "experiment",
      "run",
      "docs/a.md",
      "docs/b.md",
      "--agent",
      "codex"
    ]);

    expect(vi.mocked(sdkRunExperiment)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(sdkRunExperiment)).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ docPath: "docs/a.md" })
    );
    expect(vi.mocked(sdkRunExperiment)).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ docPath: "docs/b.md" })
    );
  });

  it("discovers the first doc and default agent with --yes", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/plans/plan-b.md": experimentPlanDoc("B"),
        "/repo/docs/plans/plan-a.md": experimentPlanDoc("A")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await program.parseAsync(["node", "cli", "--yes", "experiment", "run"]);

    expect(selectMock).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunExperiment)).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: "claude-code",
        docPath: "docs/plans/plan-a.md"
      })
    );
  });

  it("uses core.defaultAgent for experiment run with --yes and preserves the model", async () => {
    const fs = await createMemFs({
      "/repo/docs/loop.md": "# Loop"
    });
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    await mkdirFusePath(fs, `${homeDir}/.poe-code`, { recursive: true });
    await writeFuseFile(fs, container.env.configPath, new TextEncoder().encode(`${JSON.stringify(
        { core: { defaultAgent: "claude-code:anthropic/claude-sonnet-4.6" } },
        null,
        2
      )}
`), {  });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await program.parseAsync(["node", "cli", "--yes", "experiment", "run", "docs/loop.md"]);

    expect(selectMock).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunExperiment)).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: "claude-code:anthropic/claude-sonnet-4.6",
        docPath: "docs/loop.md"
      })
    );
  });

  it("prompts for the experiment agent when core.defaultAgent exists without --yes", async () => {
    selectMock.mockResolvedValueOnce("codex");
    const fs = await createMemFs({
      "/repo/docs/loop.md": "# Loop"
    });
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    await mkdirFusePath(fs, `${homeDir}/.poe-code`, { recursive: true });
    await writeFuseFile(fs, container.env.configPath, new TextEncoder().encode(`${JSON.stringify(
        { core: { defaultAgent: "claude-code:anthropic/claude-sonnet-4.6" } },
        null,
        2
      )}
`), {  });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await withMockedTerminal(
      () => program.parseAsync(["node", "cli", "experiment", "run", "docs/loop.md"]),
      { stdin: true }
    );

    expect(selectMock).toHaveBeenCalledWith({
      message: "Select agent to run the experiment with:",
      options: getExperimentAgentOptions()
    });
    expect(vi.mocked(sdkRunExperiment)).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: "codex",
        docPath: "docs/loop.md"
      })
    );
  });

  it("prefers the single frontmatter agent over core.defaultAgent and --yes for experiment run", async () => {
    const fs = await createMemFs({
      "/repo/docs/loop.md": [
        "---",
        "agent: claude:anthropic/claude-sonnet-4.6",
        "---",
        "# Loop"
      ].join("\n")
    });
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    await mkdirFusePath(fs, `${homeDir}/.poe-code`, { recursive: true });
    await writeFuseFile(fs, container.env.configPath, new TextEncoder().encode(`${JSON.stringify({ core: { defaultAgent: "codex" } }, null, 2)}\n`), {  });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await program.parseAsync(["node", "cli", "--yes", "experiment", "run", "docs/loop.md"]);

    expect(selectMock).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunExperiment)).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: "claude-code:anthropic/claude-sonnet-4.6",
        docPath: "docs/loop.md"
      })
    );
  });

  it("discovers docs from the shared plan directory config when it points home", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/.poe-code/config.json": JSON.stringify({
          plan: { plan_directory: "~/docs/plans" }
        }),
        "/home/test/docs/plans/plan-a.md": experimentPlanDoc("A")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await program.parseAsync(["node", "cli", "--yes", "experiment", "run"]);

    expect(selectMock).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunExperiment)).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: "claude-code",
        docPath: "~/docs/plans/plan-a.md"
      })
    );
  });

  it("prompts for missing doc and agent when frontmatter does not provide them", async () => {
    selectMock.mockResolvedValueOnce("docs/plans/plan-a.md").mockResolvedValueOnce("codex");

    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/plans/plan-b.md": experimentPlanDoc("B"),
        "/repo/docs/plans/plan-a.md": experimentPlanDoc("A")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await withMockedTerminal(() => program.parseAsync(["node", "cli", "experiment", "run"]), {
      stdin: true
    });

    expect(selectMock).toHaveBeenCalledTimes(2);
    expect(selectMock).toHaveBeenNthCalledWith(1, {
      message: "Select the experiment doc to run:",
      options: [
        {
          label: "docs/plans/plan-a.md",
          value: "docs/plans/plan-a.md"
        },
        {
          label: "docs/plans/plan-b.md",
          value: "docs/plans/plan-b.md"
        }
      ]
    });
    expect(selectMock).toHaveBeenNthCalledWith(2, {
      message: "Select agent to run the experiment with:",
      options: getExperimentAgentOptions()
    });
    expect(vi.mocked(sdkRunExperiment)).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: "codex",
        docPath: "docs/plans/plan-a.md"
      })
    );
  });

  it("rejects missing doc selection in non-interactive mode", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/plans/plan-a.md": experimentPlanDoc("A")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await expect(
      withMockedTerminal(() => program.parseAsync(["node", "cli", "experiment", "run"]), {
        stdin: false
      })
    ).rejects.toThrow(
      "Experiment doc selection requires a doc path or --yes when running without an interactive TTY."
    );

    expect(selectMock).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunExperiment)).not.toHaveBeenCalled();
  });

  it("rejects missing run agent selection in non-interactive mode", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await expect(
      withMockedTerminal(
        () => program.parseAsync(["node", "cli", "experiment", "run", "docs/loop.md"]),
        { stdin: false }
      )
    ).rejects.toThrow(
      "Experiment agent selection requires --agent, frontmatter agent, or --yes when running without an interactive TTY."
    );

    expect(selectMock).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunExperiment)).not.toHaveBeenCalled();
  });

  it("preserves multi-agent frontmatter arrays for experiment run", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": ["---", "agent:", "  - claude", "  - codex", "---", "# Loop"].join(
          "\n"
        )
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await program.parseAsync(["node", "cli", "experiment", "run", "docs/loop.md"]);

    expect(selectMock).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunExperiment)).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: ["claude-code", "codex"],
        docPath: "docs/loop.md"
      })
    );
  });

  it("preserves comma-separated CLI agents for experiment run", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "---\nagent: [goose, codex]\n---\n# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await program.parseAsync([
      "node",
      "cli",
      "experiment",
      "run",
      "docs/loop.md",
      "--agent",
      "claude:cli-model,codex"
    ]);

    expect(selectMock).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunExperiment)).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: ["claude-code:cli-model", "codex"],
        docPath: "docs/loop.md"
      })
    );
  });

  it("rejects unsupported single CLI agents with a validation error", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await expect(
      program.parseAsync([
        "node",
        "cli",
        "experiment",
        "run",
        "docs/loop.md",
        "--agent",
        "mystery-agent"
      ])
    ).rejects.toBeInstanceOf(ValidationError);

    expect(selectMock).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunExperiment)).not.toHaveBeenCalled();
  });

  it("fails fast on unknown single frontmatter agents", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": ["---", "agent: mystery-agent", "---", "# Loop"].join("\n")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await expect(
      program.parseAsync(["node", "cli", "experiment", "run", "docs/loop.md"])
    ).rejects.toBeInstanceOf(ValidationError);

    expect(selectMock).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunExperiment)).not.toHaveBeenCalled();
  });

  it("fails before prompting when no experiment docs exist", async () => {
    const container = createCliContainer({
      fs: await createMemFs(),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await expect(program.parseAsync(["node", "cli", "experiment", "run"])).rejects.toBeInstanceOf(
      ValidationError
    );

    expect(selectMock).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunExperiment)).not.toHaveBeenCalled();
  });

  it("routes experiment progress through the dashboard when --tui is enabled", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));

    const dashboardMock = createDashboardMock();
    vi.mocked(createDashboard).mockReturnValueOnce(dashboardMock.dashboard);

    vi.mocked(sdkRunExperiment).mockImplementationOnce(async (options) => {
      await options.onPlanResolved?.({ docPath: options.docPath, agent: "claude-code", maxExperiments: 5, experimentsCompleted: 0, logDir: "/logs" });
      options.onExperimentStart?.(1, "claude-code");
      options.onBaselineCollected?.({ accuracy: 0.91, latency: 120 });
      options.onMetricResult?.(
        { name: "accuracy", script: "npm run eval", direction: "maximize" },
        { score: 0.94, passed: true, output: "ok" }
      );
      options.onCommit?.("abc1234def");
      options.onExperimentComplete?.(1, {
        commit: "abc1234def",
        status: "keep",
        scores: { accuracy: 0.94, latency: 110 },
        output: "ok",
        agentOutput: "done",
        durationMs: 2_000,
        timestamp: "2026-04-01T00:00:00.000Z"
      });

      return {
        stopReason: "max_experiments",
        docPath: options.docPath,
        experimentsCompleted: 1,
        experimentsKept: 1,
        totalDurationMs: 2_000
      };
    });

    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await withMockedTerminal(() =>
      program.parseAsync([
        "node",
        "cli",
        "experiment",
        "run",
        "docs/loop.md",
        "--agent",
        "claude",
        "--max-experiments",
        "5",
        "--tui"
      ])
    );

    expect(vi.mocked(createDashboard)).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Experiment",
        appearance: "conversation",
        onSubmit: expect.any(Function)
      })
    );
    expect(dashboardMock.start).toHaveBeenCalledTimes(1);
    expect(dashboardMock.onCommand).toHaveBeenCalledTimes(1);
    expect(dashboardMock.appendOutput.mock.calls.map(([item]) => item.text)).toEqual([
      "Baseline · accuracy 0.91 · latency 120",
      "accuracy · passed · 0.94",
      "Changes kept · abc1234"
    ]);
    expect(dashboardMock.updateStats).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "done",
        iterations: 1,
        tokensIn: 0,
        tokensOut: 0,
        currentAction: "Completed"
      })
    );
    expect(vi.mocked(sdkRunExperiment)).toHaveBeenCalledWith(
      expect.objectContaining({
        signal: expect.any(AbortSignal)
      })
    );
    expect(dashboardMock.stop).toHaveBeenCalledTimes(1);
    expect(dashboardMock.destroy).toHaveBeenCalledTimes(1);
  });

  it("uses the experiment.tui config value when set", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));

    const dashboardMock = createDashboardMock();
    vi.mocked(createDashboard).mockReturnValueOnce(dashboardMock.dashboard);

    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/.poe-code/config.json": JSON.stringify({
          experiment: { tui: true }
        }),
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await withMockedTerminal(() =>
      program.parseAsync([
        "node",
        "cli",
        "experiment",
        "run",
        "docs/loop.md",
        "--agent",
        "claude",
        "--max-experiments",
        "5"
      ])
    );

    expect(vi.mocked(createDashboard)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sdkRunExperiment)).toHaveBeenCalledWith(
      expect.objectContaining({
        signal: expect.any(AbortSignal)
      })
    );
  });

  it("lets --no-tui override the experiment.tui config value", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));

    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/.poe-code/config.json": JSON.stringify({
          experiment: { tui: true }
        }),
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await withMockedTerminal(() =>
      program.parseAsync([
        "node",
        "cli",
        "experiment",
        "run",
        "docs/loop.md",
        "--agent",
        "claude",
        "--max-experiments",
        "5",
        "--no-tui"
      ])
    );

    expect(vi.mocked(createDashboard)).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunExperiment)).toHaveBeenCalledWith(
      expect.not.objectContaining({
        signal: expect.any(AbortSignal)
      })
    );
  });

  it("uses the POE_EXPERIMENT_TUI env value when set", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));

    const dashboardMock = createDashboardMock();
    vi.mocked(createDashboard).mockReturnValueOnce(dashboardMock.dashboard);

    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: {
        cwd,
        homeDir,
        variables: {
          POE_EXPERIMENT_TUI: "1"
        }
      },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await withMockedTerminal(() =>
      program.parseAsync([
        "node",
        "cli",
        "experiment",
        "run",
        "docs/loop.md",
        "--agent",
        "claude",
        "--max-experiments",
        "5"
      ])
    );

    expect(vi.mocked(createDashboard)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sdkRunExperiment)).toHaveBeenCalledWith(
      expect.objectContaining({
        signal: expect.any(AbortSignal)
      })
    );
  });

  it("lets --no-tui override the POE_EXPERIMENT_TUI env value", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));

    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: {
        cwd,
        homeDir,
        variables: {
          POE_EXPERIMENT_TUI: "1"
        }
      },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await withMockedTerminal(() =>
      program.parseAsync([
        "node",
        "cli",
        "experiment",
        "run",
        "docs/loop.md",
        "--agent",
        "claude",
        "--max-experiments",
        "5",
        "--no-tui"
      ])
    );

    expect(vi.mocked(createDashboard)).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunExperiment)).toHaveBeenCalledWith(
      expect.not.objectContaining({
        signal: expect.any(AbortSignal)
      })
    );
  });

  it("falls back to the logger path when --tui is used without a TTY stdout", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await withMockedTerminal(
      () =>
        program.parseAsync([
          "node",
          "cli",
          "experiment",
          "run",
          "docs/loop.md",
          "--agent",
          "claude",
          "--max-experiments",
          "5",
          "--tui"
        ]),
      { stdout: false }
    );

    expect(vi.mocked(createDashboard)).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunExperiment)).toHaveBeenCalledWith(
      expect.not.objectContaining({
        signal: expect.any(AbortSignal)
      })
    );
  });

  it("streams experiment child-agent output into the dashboard as structured events and stderr", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));

    const dashboardMock = createDashboardMock();
    vi.mocked(createDashboard).mockReturnValueOnce(dashboardMock.dashboard);

    vi.mocked(sdkSpawn).mockImplementationOnce((_agent, input) => {
      input.tee?.stderr?.write("Metric warning\npartial stderr");
      return {
        events: (async function* () {
          yield { event: "agent_message", text: "Running experiment step" };
          yield { event: "agent_message", text: "Evaluating metrics" };
        })(),
        result: Promise.resolve({ stdout: "", stderr: "", exitCode: 0 })
      } as ReturnType<typeof sdkSpawn>;
    });

    vi.mocked(sdkRunExperiment).mockImplementationOnce(async (options) => {
      options.onExperimentStart?.(1, "claude-code");
      await options.runAgent?.({
        agent: "claude-code",
        prompt: "Run experiment iteration",
        cwd,
        signal: options.signal
      });
      options.onExperimentComplete?.(1, {
        commit: "abc1234def",
        status: "keep",
        scores: { accuracy: 0.95 },
        output: "ok",
        agentOutput: "done",
        durationMs: 2_000,
        timestamp: "2026-04-01T00:00:00.000Z"
      });

      return {
        stopReason: "max_experiments",
        docPath: options.docPath,
        experimentsCompleted: 1,
        experimentsKept: 1,
        totalDurationMs: 2_000
      };
    });

    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await withMockedTerminal(() =>
      program.parseAsync([
        "node",
        "cli",
        "experiment",
        "run",
        "docs/loop.md",
        "--agent",
        "claude",
        "--max-experiments",
        "3",
        "--tui"
      ])
    );

    expect(vi.mocked(sdkRunExperiment)).toHaveBeenCalledWith(
      expect.objectContaining({
        runAgent: expect.any(Function),
        signal: expect.any(AbortSignal)
      })
    );
    expect(vi.mocked(sdkSpawn)).toHaveBeenCalledWith(
      "claude-code",
      expect.objectContaining({
        prompt: "Run experiment iteration",
        cwd,
        signal: expect.any(AbortSignal),
        tee: expect.objectContaining({
          stderr: expect.any(Object)
        })
      })
    );
    expect(vi.mocked(sdkSpawn).mock.calls[0]?.[1]).not.toHaveProperty("mode");

    const outputs = dashboardMock.appendOutput.mock.calls.map(([item]) => item);
    expect(
      outputs.some(
        (item) =>
          item.role === "agent" && item.text.includes("Running experiment step")
      )
    ).toBe(true);
    expect(
      outputs.some(
        (item) => item.role === "agent" && item.text.includes("Evaluating metrics")
      )
    ).toBe(true);
    expect(
      outputs.some(
        (item) => item.kind === "error" && item.text.includes("Metric warning")
      )
    ).toBe(true);
    expect(
      outputs.some(
        (item) => item.kind === "error" && item.text.includes("partial stderr")
      )
    ).toBe(true);
  });

  it("aborts experiment when the dashboard quit command is used", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));

    const dashboardMock = createDashboardMock();
    vi.mocked(createDashboard).mockReturnValueOnce(dashboardMock.dashboard);

    vi.mocked(sdkRunExperiment).mockImplementationOnce(async (options) => {
      dashboardMock.commandHandlers[0]?.("quit");

      expect(options.signal?.aborted).toBe(true);

      return {
        stopReason: "cancelled",
        docPath: options.docPath,
        experimentsCompleted: 0,
        experimentsKept: 0,
        totalDurationMs: 1_000
      };
    });

    const logs: string[] = [];
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: (message) => logs.push(message)
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await withMockedTerminal(() =>
      program.parseAsync([
        "node",
        "cli",
        "experiment",
        "run",
        "docs/loop.md",
        "--agent",
        "claude",
        "--max-experiments",
        "5",
        "--tui"
      ])
    );

    expect(dashboardMock.updateStats).toHaveBeenCalledWith(expect.objectContaining({ currentAction: "Cancelling" }));
    expect(process.exitCode).toBe(130);
    expect(logs.some((message) => message.includes("Experiment run cancelled."))).toBe(true);
  });

  it("cancels experiment when SIGINT is received in dashboard mode", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));

    const dashboardMock = createDashboardMock();
    vi.mocked(createDashboard).mockReturnValueOnce(dashboardMock.dashboard);
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);

    try {
      vi.mocked(sdkRunExperiment).mockImplementationOnce(async (options) => {
        process.emit("SIGINT");

        expect(options.signal?.aborted).toBe(true);

        return {
          stopReason: "cancelled",
          docPath: options.docPath,
          experimentsCompleted: 0,
          experimentsKept: 0,
          totalDurationMs: 1_000
        };
      });

      const logs: string[] = [];
      const container = createCliContainer({
        fs: await createMemFs({
          "/repo/docs/loop.md": "# Loop"
        }),
        prompts: vi.fn().mockResolvedValue({}),
        env: { cwd, homeDir },
        logger: (message) => logs.push(message)
      });
      const program = createBaseProgram();
      registerExperimentCommand(program, container);

      await withMockedTerminal(() =>
        program.parseAsync([
          "node",
          "cli",
          "experiment",
          "run",
          "docs/loop.md",
          "--agent",
          "claude",
          "--max-experiments",
          "5",
          "--tui"
        ])
      );

      expect(exitSpy).not.toHaveBeenCalled();
      expect(dashboardMock.updateStats).toHaveBeenCalledWith(expect.objectContaining({ currentAction: "Cancelling" }));
      expect(process.exitCode).toBe(130);
      expect(logs.some((message) => message.includes("Experiment run cancelled."))).toBe(true);
    } finally {
      exitSpy.mockRestore();
    }
  });
});

describe("experiment journal command", () => {
  afterEach(async () => {
    vi.clearAllMocks();
    isCancelMock.mockReturnValue(false);
  });

  it("renders the experiment journal as a table", async () => {
    vi.mocked(sdkReadExperimentJournal).mockResolvedValueOnce([
      {
        commit: "abc1234",
        status: "keep",
        scores: { score: 2 },
        agentOutput: "",
        output: "tests: score=2, passed=true",
        durationMs: 1500,
        timestamp: "2026-04-01T00:00:00.000Z"
      },
      {
        commit: "def5678",
        status: "discard",
        scores: { score: 1 },
        agentOutput: "",
        output: "tests: score=1, passed=true",
        durationMs: 900,
        timestamp: "2026-04-01T00:10:00.000Z"
      }
    ]);

    let loggerOutput = "";
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: (message) => {
        loggerOutput += `${message}\n`;
      }
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await program.parseAsync(["node", "cli", "experiment", "journal", "docs/loop.md"]);

    expect(vi.mocked(sdkReadExperimentJournal)).toHaveBeenCalledWith({
      cwd,
      homeDir,
      docPath: "docs/loop.md"
    });
    expect(loggerOutput).toContain("#");
    expect(loggerOutput).toContain("status");
    expect(loggerOutput).toContain("abc1234");
    expect(loggerOutput).toContain("discard");
  });

  it("does not repair invalid project config while displaying a journal", async () => {
    const fs = await createMemFs({
      "/repo/docs/loop.md": "# Loop",
      "/repo/.poe-code/config.json": "{ invalid json\n"
    });
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await expect(
      program.parseAsync(["node", "cli", "experiment", "journal", "docs/loop.md"])
    ).rejects.toThrow();

    await expect(readFuseFile(fs, container.env.projectConfigPath).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe(
      "{ invalid json\n"
    );
    await expect(readFuseDirectory(fs, "/repo/.poe-code").then(entries => entries.map(entry => new TextDecoder().decode(entry.name)))).resolves.toEqual(["config.json"]);
  });

  it("does not repair invalid project config while previewing a journal entry", async () => {
    const fs = await createMemFs({
      "/repo/docs/loop.md": "# Loop",
      "/repo/.poe-code/config.json": "{ invalid json\n"
    });
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await expect(
      program.parseAsync([
        "node",
        "cli",
        "--dry-run",
        "experiment",
        "journal",
        "log",
        "docs/loop.md",
        "--status",
        "keep",
        "--commit",
        "abc123"
      ])
    ).rejects.toThrow();

    await expect(readFuseFile(fs, container.env.projectConfigPath).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe(
      "{ invalid json\n"
    );
    await expect(readFuseDirectory(fs, "/repo/.poe-code").then(entries => entries.map(entry => new TextDecoder().decode(entry.name)))).resolves.toEqual(["config.json"]);
  });

  it("rejects journal scores with non-numeric metric values", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await expect(
      program.parseAsync([
        "node",
        "cli",
        "experiment",
        "journal",
        "log",
        "docs/loop.md",
        "--status",
        "keep",
        "--commit",
        "abc123",
        "--scores",
        '{"tests":"bad"}'
      ])
    ).rejects.toThrow("--scores.tests must be a finite number.");

    expect(vi.mocked(sdkAppendExperimentJournalEntry)).not.toHaveBeenCalled();
  });

  it("rejects journal duration values with trailing text", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await expect(
      program.parseAsync([
        "node",
        "cli",
        "experiment",
        "journal",
        "log",
        "docs/loop.md",
        "--status",
        "keep",
        "--commit",
        "abc123",
        "--duration-ms",
        "2abc"
      ])
    ).rejects.toThrow('Invalid --duration-ms "2abc". Expected a non-negative finite number.');

    expect(vi.mocked(sdkAppendExperimentJournalEntry)).not.toHaveBeenCalled();
  });

  it("discovers the first doc with --yes", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/plans/plan-b.md": experimentPlanDoc("B"),
        "/repo/docs/plans/plan-a.md": experimentPlanDoc("A")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await program.parseAsync(["node", "cli", "--yes", "experiment", "journal"]);

    expect(selectMock).not.toHaveBeenCalled();
    expect(vi.mocked(sdkReadExperimentJournal)).toHaveBeenCalledWith({
      cwd,
      homeDir,
      docPath: "docs/plans/plan-a.md"
    });
  });
});

describe("experiment validate command", () => {
  afterEach(async () => {
    vi.clearAllMocks();
    isCancelMock.mockReturnValue(false);
  });

  it("validates a valid experiment doc and reports success", async () => {
    let loggerOutput = "";
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": [
          "---",
          "agent: claude-code",
          "metric:",
          "  name: tests",
          "  script: npm test",
          "  direction: maximize",
          "baseline: null",
          "status:",
          "  state: open",
          "  experiment: 0",
          "  kept: 0",
          "---",
          "# Loop"
        ].join("\n")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: (message) => {
        loggerOutput += `${message}\n`;
      }
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await program.parseAsync(["node", "cli", "experiment", "validate", "docs/loop.md"]);

    expect(loggerOutput).toContain("claude-code");
    expect(loggerOutput).toContain("tests: npm test (maximize)");
    expect(loggerOutput).toContain("valid");
  });

  it("does not repair invalid project config while previewing validation", async () => {
    const fs = await createMemFs({
      "/repo/docs/loop.md": [
        "---",
        "agent: claude-code",
        "metric:",
        "  name: tests",
        "  script: npm test",
        "  direction: maximize",
        "---",
        "# Loop"
      ].join("\n"),
      "/repo/.poe-code/config.json": "{ invalid json\n"
    });
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await expect(
      program.parseAsync(["node", "cli", "--dry-run", "experiment", "validate", "docs/loop.md"])
    ).rejects.toThrow();

    await expect(readFuseFile(fs, container.env.projectConfigPath).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe(
      "{ invalid json\n"
    );
    await expect(readFuseDirectory(fs, "/repo/.poe-code").then(entries => entries.map(entry => new TextDecoder().decode(entry.name)))).resolves.toEqual(["config.json"]);
  });

  it("reports errors for missing required fields", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/bad.md": [
          "---",
          "baseline: null",
          "status:",
          "  state: open",
          "  experiment: 0",
          "  kept: 0",
          "---",
          "# Bad"
        ].join("\n")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await expect(
      program.parseAsync(["node", "cli", "experiment", "validate", "docs/bad.md"])
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("reports status inconsistency when kept exceeds experiment count", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/inconsistent.md": [
          "---",
          "agent: claude-code",
          "metric:",
          "  name: tests",
          "  direction: maximize",
          "baseline: null",
          "status:",
          "  state: open",
          "  experiment: 2",
          "  kept: 5",
          "---",
          "# Inconsistent"
        ].join("\n")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await expect(
      program.parseAsync(["node", "cli", "experiment", "validate", "docs/inconsistent.md"])
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("validates a chain of metrics", async () => {
    let loggerOutput = "";
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/chain.md": [
          "---",
          "agent: claude-code",
          "metric:",
          "  - name: tests",
          "    script: npm test",
          "    direction: maximize",
          "  - name: test_duration",
          "    script: npm run measure:duration",
          "    direction: minimize",
          "baseline: null",
          "status:",
          "  state: open",
          "  experiment: 0",
          "  kept: 0",
          "---",
          "# Chain"
        ].join("\n")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: (message) => {
        loggerOutput += `${message}\n`;
      }
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await program.parseAsync(["node", "cli", "experiment", "validate", "docs/chain.md"]);

    expect(loggerOutput).toContain("tests: npm test (maximize)");
    expect(loggerOutput).toContain("test_duration: npm run measure:duration (minimize)");
    expect(loggerOutput).toContain("valid");
  });

  it("discovers doc with --yes", async () => {
    let loggerOutput = "";
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/plans/plan-a.md": [
          "---",
          "kind: experiment",
          "agent: claude-code",
          "metric:",
          "  name: tests",
          "  script: npm test",
          "  direction: maximize",
          "baseline: null",
          "status:",
          "  state: open",
          "  experiment: 0",
          "  kept: 0",
          "---",
          "# A"
        ].join("\n")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: (message) => {
        loggerOutput += `${message}\n`;
      }
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await program.parseAsync(["node", "cli", "--yes", "experiment", "validate"]);

    expect(selectMock).not.toHaveBeenCalled();
    expect(loggerOutput).toContain("valid");
  });
});

describe("experiment plan directory help surface", () => {
  it("lists the plan directory query as a verb command keeping plan-path as an alias", async () => {
    const container = createCliContainer({
      fs: await createMemFs(),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd: "/repo", homeDir: "/home/test" },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    const experiment = program.commands.find((command) => command.name() === "experiment")!;
    const visible = new Help().visibleCommands(experiment);

    expect(visible.map((command) => command.name())).not.toContain("plan-path");
    expect(visible.map((command) => command.name())).toContain("show-plan-path");
    expect(visible.find((command) => command.name() === "show-plan-path")?.aliases()).toEqual([
      "plan-path"
    ]);
  });

  it("does not add plan-path to the options of experiment subcommands", async () => {
    const container = createCliContainer({
      fs: await createMemFs(),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd: "/repo", homeDir: "/home/test" },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    const experiment = program.commands.find((command) => command.name() === "experiment")!;

    expect(experiment.options.map((option) => option.long)).not.toContain("--plan-path");
  });

  it("describes install without leaking the internal skill path", async () => {
    const container = createCliContainer({
      fs: await createMemFs(),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd: "/repo", homeDir: "/home/test" },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    const install = program.commands
      .find((command) => command.name() === "experiment")!
      .commands.find((command) => command.name() === "install")!;

    expect(install.description()).toBe("Install the Experiment skill and scaffold experiment files.");
    expect(install.options.find((option) => option.long === "--agent")?.description).toBe(
      "Target agent"
    );
  });
});

describe("experiment plan-path command", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
  });

  it("prints the resolved plans path for the verb-form command", async () => {
    const fs = await createMemFs();
    const writeSpy = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd: "/repo", homeDir: "/home/test" },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await program.parseAsync(["node", "cli", "experiment", "show-plan-path"]);

    expect(writeSpy).toHaveBeenCalledWith("/repo/docs/plans\n");
  });

  it("prints the resolved plans path", async () => {
    const fs = await createMemFs();
    const writeSpy = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd: "/repo", homeDir: "/home/test" },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await program.parseAsync(["node", "cli", "experiment", "plan-path"]);

    expect(writeSpy).toHaveBeenCalledWith("/repo/docs/plans\n");
  });

  it("does not repair invalid project config while printing the plan path", async () => {
    const fs = await createMemFs({
      "/repo/.poe-code/config.json": "{ invalid json\n"
    });
    const writeSpy = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await expect(program.parseAsync(["node", "cli", "experiment", "plan-path"])).rejects.toThrow();

    expect(writeSpy).not.toHaveBeenCalled();
    await expect(readFuseFile(fs, container.env.projectConfigPath).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe(
      "{ invalid json\n"
    );
    await expect(readFuseDirectory(fs, "/repo/.poe-code").then(entries => entries.map(entry => new TextDecoder().decode(entry.name)))).resolves.toEqual(["config.json"]);
  });
});

describe("experiment install command", () => {
  afterEach(async () => {
    vi.clearAllMocks();
    isCancelMock.mockReturnValue(false);
  });

  it("ships shared docs/plans instructions with canonical experiment frontmatter", () => {
    expect(experimentSkillPlan).toContain("<plan-directory>/<name>.md");
    expect(experimentSkillPlan).toContain("kind: experiment");
    expect(experimentSkillPlan).toContain("version: 1");
    expect(experimentSkillPlan).toContain("max_experiments");
    expect(experimentSkillPlan).toContain("metric_timeout");
  });

  it("installs the experiment skill and scaffolds local experiments directory", async () => {
    const fs = await createMemFs();
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await program.parseAsync([
      "node",
      "cli",
      "experiment",
      "install",
      "--agent",
      "claude-code",
      "--local"
    ]);

    await expect(
      readFuseFile(fs, "/repo/.claude/skills/poe-code-experiment-plan/SKILL.md").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))
    ).resolves.toBe(experimentSkillPlan + "\n\n" + skillPlanConfigSection("experiment"));
    await expect(statFusePath(fs, "/repo/.poe-code/experiments")).resolves.toBeDefined();
    await expect(readFuseFile(fs, "/repo/.poe-code/experiments/run.yaml").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe(
      experimentRunYaml
    );
  });

  it("skips an existing experiment skill instead of failing without --force", async () => {
    const fs = await createMemFs({
      "/repo/.claude/skills/poe-code-experiment-plan/SKILL.md": "# Customized\n"
    });
    const logs: string[] = [];
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: (message) => logs.push(message)
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await program.parseAsync([
      "node",
      "cli",
      "experiment",
      "install",
      "--agent",
      "claude-code",
      "--local"
    ]);

    await expect(
      readFuseFile(fs, "/repo/.claude/skills/poe-code-experiment-plan/SKILL.md").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))
    ).resolves.toBe("# Customized\n");
    expect(
      logs.some((message) =>
        message.includes("Skip: .claude/skills/poe-code-experiment-plan/SKILL.md (already exists)")
      )
    ).toBe(true);
  });

  it("overwrites an existing experiment skill with --force and shows the diff", async () => {
    const fs = await createMemFs({
      "/repo/.claude/skills/poe-code-experiment-plan/SKILL.md": "# Customized\n"
    });
    const logs: string[] = [];
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: (message) => logs.push(message)
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await program.parseAsync([
      "node",
      "cli",
      "experiment",
      "install",
      "--agent",
      "claude-code",
      "--local",
      "--force"
    ]);

    await expect(
      readFuseFile(fs, "/repo/.claude/skills/poe-code-experiment-plan/SKILL.md").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))
    ).resolves.toBe(experimentSkillPlan + "\n\n" + skillPlanConfigSection("experiment"));
    expect(
      logs.some((message) =>
        message.includes("Overwrite: .claude/skills/poe-code-experiment-plan/SKILL.md")
      )
    ).toBe(true);
    expect(logs.some((message) => message.includes("# Customized"))).toBe(true);
  });

  it("reports a forced experiment skill overwrite as a dry-run overwrite", async () => {
    const fs = await createMemFs({
      "/repo/.claude/skills/poe-code-experiment-plan/SKILL.md": "# Customized\n"
    });
    const logs: string[] = [];
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: (message) => logs.push(message)
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await program.parseAsync([
      "node",
      "cli",
      "--dry-run",
      "experiment",
      "install",
      "--agent",
      "claude-code",
      "--local",
      "--force"
    ]);

    await expect(
      readFuseFile(fs, "/repo/.claude/skills/poe-code-experiment-plan/SKILL.md").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))
    ).resolves.toBe("# Customized\n");
    expect(
      logs.some((message) =>
        message.includes("Would overwrite: .claude/skills/poe-code-experiment-plan/SKILL.md")
      )
    ).toBe(true);
  });

  it("does not treat inherited stat codes as missing experiment install paths", async () => {
    const fs = await createMemFs();
    const statError = new Error("experiment stat denied");
    await mkdirFusePath(fs, "/repo/.poe-code", { recursive: true });
    const lookup = fs.lookup.bind(fs);
    vi.spyOn(fs, "lookup").mockImplementation(async (parent, name, options) => {
      const filePath = await entryPath(fs, parent, name);
      if (String(filePath) === "/repo/.poe-code/experiments") {
        throw statError;
      }
      return lookup(parent, name, options);
    });
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await withObjectPrototypeCode("ENOENT", async () => {
      await expect(
        program.parseAsync([
          "node",
          "cli",
          "experiment",
          "install",
          "--agent",
          "claude-code",
          "--local"
        ])
      ).rejects.toBe(statError);
    });
  });

  it("does not install the skill when run.yaml scaffolding fails", async () => {
    const fs = await createMemFs();
    const paths = new Map<FuseInode, string>();
    const create = fs.create!.bind(fs);
    vi.spyOn(fs, "create").mockImplementation(async (parent, name, options) => {
      const path = await entryPath(fs, parent, name);
      const entry = await create(parent, name, options);
      paths.set(entry.ino, path);
      return entry;
    });
    const write = fs.write!.bind(fs);
    vi.spyOn(fs, "write").mockImplementation(async (ino, handle, offset, data, options) => {
      const filePath = paths.get(ino) ?? "";
      if (filePath === "/repo/.poe-code/experiments/run.yaml") {
        throw new Error("run.yaml write failed");
      }
      return write(ino, handle, offset, data, options);
    });
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await withObjectPrototypeCode("EEXIST", async () => {
      await expect(
        program.parseAsync([
          "node",
          "cli",
          "experiment",
          "install",
          "--agent",
          "claude-code",
          "--local"
        ])
      ).rejects.toThrow("run.yaml write failed");
    });

    await expect(
      readFuseFile(fs, "/repo/.claude/skills/poe-code-experiment-plan/SKILL.md").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))
    ).rejects.toThrow();
    await expect(statFusePath(fs, "/repo/.poe-code/experiments")).rejects.toThrow();
  });

  it.each(["file", "directory", "child"])("preserves foreign scaffold data during experiment rollback (%s)", async (kind) => {
    const directory = "/repo/.poe-code/experiments";
    const target = `${directory}/run.yaml`;
    const fs = await createMemFs();
    const create = fs.create!.bind(fs);
    let failed = false;
    vi.spyOn(fs, "create").mockImplementation(async (parent, name, options) => {
      const entry = await entryPath(fs, parent, name);
      if (!failed && entry.includes("poe-code-experiment-plan")) {
        failed = true;
        const folder = directory;
        if (kind === "file") {
          await renameFusePath(fs, target, `${target}.moved`);
          await writeFuseFile(fs, target, new TextEncoder().encode("foreign"));
        } else if (kind === "directory") {
          await renameFusePath(fs, folder, `${folder}.moved`);
          await mkdirFusePath(fs, folder);
          await writeFuseFile(fs, `${folder}/foreign`, new TextEncoder().encode("foreign"));
        } else {
          await writeFuseFile(fs, `${folder}/foreign`, new TextEncoder().encode("foreign"));
        }
        throw new Error("injected skill failure");
      }
      return create(parent, name, options);
    });
    const container = createCliContainer({ fs, prompts: vi.fn(), env: { cwd, homeDir }, logger: () => {} });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);
    await expect(program.parseAsync(["node", "cli", "experiment", "install", "--agent", "claude-code", "--local"])).rejects.toThrow("injected skill failure");
    expect(failed).toBe(true);
    const foreign = kind === "file" ? target : `${directory}/foreign`;
    expect(new TextDecoder().decode(await readFuseFile(fs, foreign))).toBe("foreign");
  });

  it("cleans a partial run.yaml when scaffolding fails in an existing experiments directory", async () => {
    const fs = await createMemFs({
      "/repo/.poe-code/experiments/existing.md": "# Existing\n"
    });
    const paths = new Map<FuseInode, string>();
    const create = fs.create!.bind(fs);
    vi.spyOn(fs, "create").mockImplementation(async (parent, name, options) => {
      const path = await entryPath(fs, parent, name);
      const entry = await create(parent, name, options);
      paths.set(entry.ino, path);
      return entry;
    });
    const write = fs.write!.bind(fs);
    vi.spyOn(fs, "write").mockImplementation(async (ino, handle, offset, data, options) => {
      const filePath = paths.get(ino) ?? "";
      if (filePath === "/repo/.poe-code/experiments/run.yaml") {
        await write(ino, handle, offset, new TextEncoder().encode("partial run yaml\n"), options);
        throw new Error("run.yaml write failed");
      }
      return write(ino, handle, offset, data, options);
    });
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await withObjectPrototypeCode("EEXIST", async () => {
      await expect(
        program.parseAsync([
          "node",
          "cli",
          "experiment",
          "install",
          "--agent",
          "claude-code",
          "--local"
        ])
      ).rejects.toThrow("run.yaml write failed");
    });

    await expect(readFuseFile(fs, "/repo/.poe-code/experiments/existing.md").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe(
      "# Existing\n"
    );
    await expect(readFuseFile(fs, "/repo/.poe-code/experiments/run.yaml").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).rejects.toMatchObject(
      { code: "ENOENT" }
    );
  });

  it("does not follow a run.yaml symlink inserted before experiment scaffolding", async () => {
    const runYamlPath = "/repo/.poe-code/experiments/run.yaml";
    const outsidePath = "/outside/run.yaml";
    const fs = await createMemFs({
      [outsidePath]: "outside-state\n"
    });
    const create = fs.create!.bind(fs);
    vi.spyOn(fs, "create").mockImplementation(async (parent, name, options) => {
      if (await entryPath(fs, parent, name) === runYamlPath) await replaceWithSymlink(fs, runYamlPath, outsidePath);
      return create(parent, name, options);
    });
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await expect(
      program.parseAsync([
        "node",
        "cli",
        "experiment",
        "install",
        "--agent",
        "claude-code",
        "--local"
      ])
    ).rejects.toMatchObject({ code: "EEXIST" });

    await expect(readFuseFile(fs, outsidePath).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe("outside-state\n");
    await expect(
      readFuseFile(fs, "/repo/.claude/skills/poe-code-experiment-plan/SKILL.md").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))
    ).rejects.toThrow();
    expect((await statFusePath(fs, runYamlPath, { followFinal: false })).type).toBe("symlink");
  });

  it("defaults to claude-code and local scope with --yes", async () => {
    const fs = await createMemFs();
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await program.parseAsync(["node", "cli", "--yes", "experiment", "install"]);

    await expect(
      readFuseFile(fs, "/repo/.claude/skills/poe-code-experiment-plan/SKILL.md").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))
    ).resolves.toBe(experimentSkillPlan + "\n\n" + skillPlanConfigSection("experiment"));
    await expect(statFusePath(fs, "/repo/.poe-code/experiments")).resolves.toBeDefined();
    await expect(readFuseFile(fs, "/repo/.poe-code/experiments/run.yaml").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe(
      experimentRunYaml
    );
  });

  it("does not repair invalid global config while previewing experiment installation", async () => {
    const fs = await createMemFs({
      "/home/test/.poe-code/config.json": "{ invalid json\n"
    });
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await expect(
      program.parseAsync(["node", "cli", "--dry-run", "--yes", "experiment", "install", "--local"])
    ).rejects.toThrow();

    await expect(readFuseFile(fs, container.env.configPath).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe("{ invalid json\n");
    await expect(readFuseDirectory(fs, "/home/test/.poe-code").then(entries => entries.map(entry => new TextDecoder().decode(entry.name)))).resolves.toEqual(["config.json"]);
  });

  it("uses core.defaultAgent for install with --yes and drops the model portion", async () => {
    const fs = await createMemFs();
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    await mkdirFusePath(fs, `${homeDir}/.poe-code`, { recursive: true });
    await writeFuseFile(fs, container.env.configPath, new TextEncoder().encode(`${JSON.stringify({ core: { defaultAgent: "codex:openai/gpt-5.4" } }, null, 2)}
`), {  });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await program.parseAsync(["node", "cli", "--yes", "experiment", "install", "--local"]);

    expect(selectMock).not.toHaveBeenCalled();
    await expect(
      readFuseFile(fs, "/repo/.codex/skills/poe-code-experiment-plan/SKILL.md").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))
    ).resolves.toBe(experimentSkillPlan + "\n\n" + skillPlanConfigSection("experiment"));
  });

  it("rejects --local and --global together", async () => {
    const fs = await createMemFs();
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await expect(
      program.parseAsync(["node", "cli", "experiment", "install", "--local", "--global"])
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("rejects missing install agent selection in non-interactive mode", async () => {
    const container = createCliContainer({
      fs: await createMemFs(),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await expect(
      withMockedTerminal(() => program.parseAsync(["node", "cli", "experiment", "install"]), {
        stdin: false
      })
    ).rejects.toThrow(
      "Experiment install agent selection requires --agent or --yes when running without an interactive TTY."
    );

    expect(selectMock).not.toHaveBeenCalled();
  });

  it("rejects missing install scope selection in non-interactive mode", async () => {
    const container = createCliContainer({
      fs: await createMemFs(),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await expect(
      withMockedTerminal(
        () =>
          program.parseAsync(["node", "cli", "experiment", "install", "--agent", "claude-code"]),
        { stdin: false }
      )
    ).rejects.toThrow(
      "Experiment install scope selection requires --local, --global, or --yes when running without an interactive TTY."
    );

    expect(selectMock).not.toHaveBeenCalled();
  });

  it("installs to global scope when --global is specified", async () => {
    const fs = await createMemFs();
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await program.parseAsync([
      "node",
      "cli",
      "experiment",
      "install",
      "--agent",
      "claude-code",
      "--global"
    ]);

    await expect(
      readFuseFile(fs, "/home/test/.claude/skills/poe-code-experiment-plan/SKILL.md").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))
    ).resolves.toBe(experimentSkillPlan + "\n\n" + skillPlanConfigSection("experiment"));
    await expect(statFusePath(fs, "/home/test/.poe-code/experiments")).resolves.toBeDefined();
    await expect(readFuseFile(fs, "/home/test/.poe-code/experiments/run.yaml").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe(
      experimentRunYaml
    );
  });

  it("does not recreate experiments directory if it already exists", async () => {
    const fs = await createMemFs();
    await mkdirFusePath(fs, "/repo/.poe-code/experiments", { recursive: true });
    await writeFuseFile(fs, "/repo/.poe-code/experiments/existing.md", new TextEncoder().encode("# Existing"), {

    });

    let loggerOutput = "";
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: (message) => {
        loggerOutput += `${message}\n`;
      }
    });
    const program = createBaseProgram();
    registerExperimentCommand(program, container);

    await program.parseAsync([
      "node",
      "cli",
      "experiment",
      "install",
      "--agent",
      "claude-code",
      "--local"
    ]);

    await expect(readFuseFile(fs, "/repo/.poe-code/experiments/existing.md").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe(
      "# Existing"
    );
    await expect(
      readFuseFile(fs, "/repo/.claude/skills/poe-code-experiment-plan/SKILL.md").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))
    ).resolves.toBe(experimentSkillPlan + "\n\n" + skillPlanConfigSection("experiment"));
    const lines = loggerOutput.split("\n");
    expect(
      lines.some((l) => l.includes("Create: .poe-code/experiments") && !l.includes("run.yaml"))
    ).toBe(false);
    await expect(readFuseFile(fs, "/repo/.poe-code/experiments/run.yaml").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe(
      experimentRunYaml
    );
  });
});

describe("ralph run command", () => {
  it("keeps one live dashboard for multiple plans and queues messages with the configured agent", async () => {
    const ui = createDashboardMock();
    vi.mocked(createDashboard).mockReturnValueOnce(ui.dashboard);
    const container = createCliContainer({
      fs: await createMemFs({ "/repo/one.md": "# First", "/repo/two.md": "# Second", "/repo/three.md": "# Third" }),
      prompts: vi.fn(), env: { cwd, homeDir }, logger: () => {}
    });
    vi.mocked(sdkSpawn).mockImplementation(() => ({
      events: (async function* () {})(),
      result: Promise.resolve({ stdout: "Done", stderr: "", exitCode: 0 })
    }) as ReturnType<typeof sdkSpawn>);
    vi.mocked(sdkRunRalph).mockImplementation(async (input) => {
      await input.runAgent!({ agent: "codex", model: "chosen-model", prompt: "Implement", cwd: input.cwd });
      if (input.docPath === "one.md") {
        const submit = vi.mocked(createDashboard).mock.calls.at(-1)![0]!.onSubmit!;
        await submit({ kind: "message", text: "Review this plan" });
        await submit({ kind: "plan", text: "three.md" });
      }
      return { docPath: input.docPath, stopReason: "max_iterations", iterationsCompleted: 1, totalDurationMs: 1 };
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);
    await withMockedTerminal(() => program.parseAsync(["node", "cli", "--yes", "ralph", "run", "one.md", "two.md", "--agent", "codex", "--iterations", "1", "--tui"]));
    expect(createDashboard).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sdkRunRalph).mock.calls.map(([input]) => input.docPath)).toEqual(["one.md", "two.md", "three.md"]);
    expect(sdkSpawn).toHaveBeenCalledTimes(4);
    expect(vi.mocked(sdkSpawn).mock.calls[1]).toEqual(["codex", expect.objectContaining({ model: "chosen-model", prompt: expect.stringContaining("Review this plan") })]);
  });

  it("passes repeatable after-plan messages through the SDK without a TUI", async () => {
    vi.mocked(sdkRunRalph).mockImplementation(async (input) => {
      await input.runAgent!({ agent: "codex", prompt: "Implement", cwd: input.cwd });
      return { docPath: input.docPath, stopReason: "max_iterations", iterationsCompleted: 1, totalDurationMs: 0 };
    });
    vi.mocked(sdkSpawn.autonomous).mockResolvedValue({ stdout: "", stderr: "", exitCode: 0 });
    const container = createCliContainer({ fs: await createMemFs({ "/repo/one.md": "# First" }), prompts: vi.fn(), env: { cwd, homeDir }, logger: () => {} });
    const program = createBaseProgram();
    registerRalphCommand(program, container);
    await program.parseAsync(["node", "cli", "--yes", "ralph", "run", "one.md", "--after-plan", "Review", "--after-plan", "Verify"]);
    expect(sdkSpawn.autonomous).toHaveBeenCalledTimes(3);
    expect(vi.mocked(sdkSpawn.autonomous).mock.calls[1]?.[1]).toMatchObject({ prompt: expect.stringContaining("Review") });
    expect(vi.mocked(sdkSpawn.autonomous).mock.calls[2]?.[1]).toMatchObject({ prompt: expect.stringContaining("Verify") });
  });

  afterEach(async () => {
    vi.clearAllMocks();
    isCancelMock.mockReturnValue(false);
    process.exitCode = undefined;
    vi.useRealTimers();
  });

  it("calls the Ralph SDK with explicit CLI options", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await program.parseAsync([
      "node",
      "cli",
      "ralph",
      "run",
      "docs/loop.md",
      "--agent",
      "claude",
      "--iterations",
      "5",
      "--cwd",
      "/tmp/ralph-work"
    ]);

    expect(vi.mocked(sdkRunRalph)).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: "claude-code",
        cwd: "/tmp/ralph-work",
        homeDir,
        docPath: "docs/loop.md",
        maxIterations: 5,
        runtimeConfigCwd: cwd
      })
    );
  });

  it("passes ralph archive config to the SDK", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/.poe-code/config.json": JSON.stringify({
          ralph: { "auto-archive": false }
        }),
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await program.parseAsync([
      "node",
      "cli",
      "ralph",
      "run",
      "docs/loop.md",
      "--agent",
      "claude",
      "--iterations",
      "5"
    ]);

    expect(vi.mocked(sdkRunRalph)).toHaveBeenCalledWith(
      expect.objectContaining({
        archive: false
      })
    );
  });

  it("lets --archive override disabled ralph archive config", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/.poe-code/config.json": JSON.stringify({
          ralph: { "auto-archive": false }
        }),
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await program.parseAsync([
      "node",
      "cli",
      "ralph",
      "run",
      "docs/loop.md",
      "--agent",
      "claude",
      "--iterations",
      "5",
      "--archive"
    ]);

    expect(vi.mocked(sdkRunRalph)).toHaveBeenCalledWith(
      expect.objectContaining({
        archive: true
      })
    );
  });

  it("passes worktree flags to the Ralph SDK run", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await program.parseAsync([
      "node",
      "cli",
      "ralph",
      "run",
      "docs/loop.md",
      "--agent",
      "claude",
      "--iterations",
      "3",
      "--worktree"
    ]);

    expect(runWithOptionalWorktree).toHaveBeenCalledWith(expect.objectContaining({ worktree: true }));
    expect(vi.mocked(sdkRunRalph)).toHaveBeenCalledWith(
      expect.objectContaining({
        worktree: false
      })
    );
  });

  it("does not execute Ralph loops during dry-run previews", async () => {
    const logs: string[] = [];
    const container = createCliContainer({
      fs: await createMemFs({ "/repo/docs/loop.md": "# Loop" }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: (message) => logs.push(message)
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await program.parseAsync(["node", "cli", "--dry-run", "--yes", "ralph", "run", "docs/loop.md"]);

    expect(vi.mocked(sdkRunRalph)).not.toHaveBeenCalled();
    expect(logs.join("\n")).toContain("Dry run: would run Ralph");
  });

  it("runs multiple positional Ralph docs sequentially", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/a.md": "# A",
        "/repo/docs/b.md": "# B"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await program.parseAsync([
      "node",
      "cli",
      "--yes",
      "ralph",
      "run",
      "docs/a.md",
      "docs/b.md",
      "--agent",
      "codex",
      "--iterations",
      "1"
    ]);

    expect(vi.mocked(sdkRunRalph)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(sdkRunRalph)).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ docPath: "docs/a.md" })
    );
    expect(vi.mocked(sdkRunRalph)).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ docPath: "docs/b.md" })
    );
  });

  it("does not recover invalid global config during dry-run previews", async () => {
    const fs = await createMemFs({
      "/home/test/.poe-code/config.json": "{invalid json",
      "/repo/docs/loop.md": "---\nagent: claude-code\niterations: 1\n---\n# Loop"
    });
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await expect(
      program.parseAsync(["node", "cli", "--dry-run", "--yes", "ralph", "run", "docs/loop.md"])
    ).rejects.toThrow(SyntaxError);
    await expect(readFuseFile(fs, "/home/test/.poe-code/config.json").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe(
      "{invalid json"
    );
    await expect(readFuseDirectory(fs, "/home/test/.poe-code").then(entries => entries.map(entry => new TextDecoder().decode(entry.name)))).resolves.toEqual(["config.json"]);
    expect(vi.mocked(sdkRunRalph)).not.toHaveBeenCalled();
  });

  it("rejects removed runtime flags before calling the Ralph SDK", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await expect(program.parseAsync([
      "node",
      "cli",
      "ralph",
      "run",
      "docs/loop.md",
      "--agent",
      "claude",
      "--iterations",
      "5",
      "--runtime",
      "host",
      "--runtime-image",
      "poe-code:test",
      "--detach",
      "--runner-sync",
      "upload"
    ])).rejects.toThrow("unknown option");
    expect(sdkRunRalph).not.toHaveBeenCalled();
  });

  it("reads agent and iterations from frontmatter and skips prompts", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": [
          "---",
          "agent:",
          "  - claude-code",
          "  - codex",
          "iterations: 4",
          "status:",
          "  state: open",
          "  iteration: 0",
          "---",
          "# A"
        ].join("\n")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await program.parseAsync(["node", "cli", "ralph", "run", "docs/loop.md"]);

    expect(selectMock).not.toHaveBeenCalled();
    expect(promptTextMock).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunRalph)).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: ["claude-code", "codex"],
        docPath: "docs/loop.md",
        maxIterations: 4
      })
    );
  });

  it("uses core.defaultAgent for ralph run with --yes when frontmatter omits agent", async () => {
    const fs = await createMemFs({
      "/repo/docs/loop.md": [
        "---",
        "iterations: 4",
        "status:",
        "  state: open",
        "  iteration: 0",
        "---",
        "# A"
      ].join("\n")
    });
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    await mkdirFusePath(fs, `${homeDir}/.poe-code`, { recursive: true });
    await writeFuseFile(fs, container.env.configPath, new TextEncoder().encode(`${JSON.stringify({ core: { defaultAgent: "claude-code" } }, null, 2)}\n`), {  });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await program.parseAsync(["node", "cli", "--yes", "ralph", "run", "docs/loop.md"]);

    expect(selectMock).not.toHaveBeenCalled();
    expect(promptTextMock).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunRalph)).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: "claude-code",
        docPath: "docs/loop.md",
        maxIterations: 4
      })
    );
  });

  it("prompts for the Ralph agent when core.defaultAgent exists without --yes", async () => {
    selectMock.mockResolvedValueOnce("codex");
    const fs = await createMemFs({
      "/repo/docs/loop.md": [
        "---",
        "iterations: 4",
        "status:",
        "  state: open",
        "  iteration: 0",
        "---",
        "# A"
      ].join("\n")
    });
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    await mkdirFusePath(fs, `${homeDir}/.poe-code`, { recursive: true });
    await writeFuseFile(fs, container.env.configPath, new TextEncoder().encode(`${JSON.stringify({ core: { defaultAgent: "claude-code" } }, null, 2)}\n`), {  });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await withMockedTerminal(
      () => program.parseAsync(["node", "cli", "ralph", "run", "docs/loop.md"]),
      { stdin: true }
    );

    expect(selectMock).toHaveBeenCalledWith({
      message: "Select agent to run Ralph with:",
      options: getExperimentAgentOptions()
    });
    expect(promptTextMock).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunRalph)).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: "codex",
        docPath: "docs/loop.md",
        maxIterations: 4
      })
    );
  });

  it("prefers frontmatter agent over core.defaultAgent for ralph run", async () => {
    const fs = await createMemFs({
      "/repo/docs/loop.md": [
        "---",
        "agent: codex",
        "iterations: 4",
        "status:",
        "  state: open",
        "  iteration: 0",
        "---",
        "# A"
      ].join("\n")
    });
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    await mkdirFusePath(fs, `${homeDir}/.poe-code`, { recursive: true });
    await writeFuseFile(fs, container.env.configPath, new TextEncoder().encode(`${JSON.stringify({ core: { defaultAgent: "claude-code" } }, null, 2)}\n`), {  });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await program.parseAsync(["node", "cli", "ralph", "run", "docs/loop.md"]);

    expect(selectMock).not.toHaveBeenCalled();
    expect(promptTextMock).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunRalph)).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: "codex",
        docPath: "docs/loop.md",
        maxIterations: 4
      })
    );
  });

  it("preserves the model from core.defaultAgent for ralph run with --yes", async () => {
    const fs = await createMemFs({
      "/repo/docs/loop.md": [
        "---",
        "iterations: 4",
        "status:",
        "  state: open",
        "  iteration: 0",
        "---",
        "# A"
      ].join("\n")
    });
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    await mkdirFusePath(fs, `${homeDir}/.poe-code`, { recursive: true });
    await writeFuseFile(fs, container.env.configPath, new TextEncoder().encode(`${JSON.stringify(
        { core: { defaultAgent: "claude-code:anthropic/claude-sonnet-4.6" } },
        null,
        2
      )}\n`), {  });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await program.parseAsync(["node", "cli", "--yes", "ralph", "run", "docs/loop.md"]);

    expect(selectMock).not.toHaveBeenCalled();
    expect(promptTextMock).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunRalph)).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: "claude-code:anthropic/claude-sonnet-4.6",
        docPath: "docs/loop.md",
        maxIterations: 4
      })
    );
  });

  it("prefers core.defaultAgent over --yes for ralph run", async () => {
    const fs = await createMemFs({
      "/repo/docs/loop.md": [
        "---",
        "iterations: 4",
        "status:",
        "  state: open",
        "  iteration: 0",
        "---",
        "# A"
      ].join("\n")
    });
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    await mkdirFusePath(fs, `${homeDir}/.poe-code`, { recursive: true });
    await writeFuseFile(fs, container.env.configPath, new TextEncoder().encode(`${JSON.stringify({ core: { defaultAgent: "codex" } }, null, 2)}\n`), {  });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await program.parseAsync(["node", "cli", "--yes", "ralph", "run", "docs/loop.md"]);

    expect(selectMock).not.toHaveBeenCalled();
    expect(promptTextMock).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunRalph)).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: "codex",
        docPath: "docs/loop.md",
        maxIterations: 4
      })
    );
  });

  it("prompts for missing agent, doc, and iterations when frontmatter does not provide them", async () => {
    selectMock.mockResolvedValueOnce("docs/plans/plan-a.md").mockResolvedValueOnce("codex");
    promptTextMock.mockResolvedValue("4");

    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/plans/plan-b.md": ralphPlanDoc("B"),
        "/repo/docs/plans/plan-a.md": ralphPlanDoc("A")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await withMockedTerminal(() => program.parseAsync(["node", "cli", "ralph", "run"]), {
      stdin: true
    });

    expect(selectMock).toHaveBeenCalledTimes(2);
    expect(selectMock).toHaveBeenNthCalledWith(1, {
      message: "Select the Ralph markdown doc to run:",
      options: [
        {
          label: "docs/plans/plan-a.md",
          value: "docs/plans/plan-a.md"
        },
        {
          label: "docs/plans/plan-b.md",
          value: "docs/plans/plan-b.md"
        }
      ]
    });
    expect(selectMock).toHaveBeenNthCalledWith(2, {
      message: "Select agent to run Ralph with:",
      options: getExperimentAgentOptions()
    });
    expect(promptTextMock).toHaveBeenCalledWith({
      message: "How many Ralph iterations should run?"
    });
    expect(vi.mocked(sdkRunRalph)).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: "codex",
        docPath: "docs/plans/plan-a.md",
        maxIterations: 4
      })
    );
  });

  it("rejects missing doc selection in non-interactive mode", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/plans/plan-a.md": ralphPlanDoc("A")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await expect(
      withMockedTerminal(() => program.parseAsync(["node", "cli", "ralph", "run"]), {
        stdin: false
      })
    ).rejects.toThrow(
      "Ralph doc selection requires a doc path or --yes when running without an interactive TTY."
    );

    expect(selectMock).not.toHaveBeenCalled();
    expect(promptTextMock).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunRalph)).not.toHaveBeenCalled();
  });

  it("rejects missing run agent selection in non-interactive mode", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": ["---", "iterations: 4", "---", "# Loop"].join("\n")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await expect(
      withMockedTerminal(
        () => program.parseAsync(["node", "cli", "ralph", "run", "docs/loop.md"]),
        { stdin: false }
      )
    ).rejects.toThrow(
      "Ralph agent selection requires --agent, frontmatter agent, or --yes when running without an interactive TTY."
    );

    expect(selectMock).not.toHaveBeenCalled();
    expect(promptTextMock).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunRalph)).not.toHaveBeenCalled();
  });

  it("rejects missing run iterations in non-interactive mode", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": ["---", "agent: codex", "---", "# Loop"].join("\n")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await expect(
      withMockedTerminal(
        () => program.parseAsync(["node", "cli", "ralph", "run", "docs/loop.md"]),
        { stdin: false }
      )
    ).rejects.toThrow(
      "Ralph iteration selection requires --iterations, frontmatter iterations, or --yes when running without an interactive TTY."
    );

    expect(selectMock).not.toHaveBeenCalled();
    expect(promptTextMock).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunRalph)).not.toHaveBeenCalled();
  });

  it("rejects run iterations with trailing suffixes", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": ["---", "agent: codex", "iterations: 4", "---", "# Loop"].join("\n")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await expect(
      program.parseAsync(["node", "cli", "ralph", "run", "docs/loop.md", "--iterations", "2abc"])
    ).rejects.toThrow('Invalid iterations "2abc". Expected a positive integer.');

    expect(vi.mocked(sdkRunRalph)).not.toHaveBeenCalled();
  });

  it("shows frontmatter hints in the doc selection prompt", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 0 });
    selectMock.mockResolvedValueOnce("docs/plans/plan-a.md");

    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/plans/plan-a.md": [
          "---",
          "kind: ralph",
          "name: A",
          "agent: codex",
          "iterations: 3",
          "status:",
          "  state: in_progress",
          "  iteration: 1",
          "---",
          "# A"
        ].join("\n"),
        "/repo/docs/plans/plan-b.md": ralphPlanDoc("B")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await withMockedTerminal(() => program.parseAsync(["node", "cli", "ralph", "run"]), {
      stdin: true
    });

    const call = selectMock.mock.calls[0]![0];
    expect(call.options[0].label).toContain("docs/plans/plan-a.md");
    expect(call.options[0].label).toContain("codex");
    expect(call.options[0].label).toContain("×3");
    expect(call.options[0].label).toContain("in_progress 1");
    expect(call.options[1].label).toBe("docs/plans/plan-b.md");
  });

  it("lets CLI flags override frontmatter values", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": [
          "---",
          "agent: codex",
          "iterations: 4",
          "status:",
          "  state: open",
          "  iteration: 0",
          "---",
          "# A"
        ].join("\n")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await program.parseAsync([
      "node",
      "cli",
      "ralph",
      "run",
      "docs/loop.md",
      "--agent",
      "claude",
      "--iterations",
      "6"
    ]);

    expect(vi.mocked(sdkRunRalph)).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: "claude-code",
        maxIterations: 6
      })
    );
  });

  it("lets an explicit CLI agent override frontmatter array fan-out", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": [
          "---",
          "agent:",
          "  - claude-code",
          "  - codex",
          "iterations: 4",
          "status:",
          "  state: open",
          "  iteration: 0",
          "---",
          "# A"
        ].join("\n")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await program.parseAsync(["node", "cli", "ralph", "run", "docs/loop.md", "--agent", "goose"]);

    expect(selectMock).not.toHaveBeenCalled();
    expect(promptTextMock).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunRalph)).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: "goose",
        docPath: "docs/loop.md",
        maxIterations: 4
      })
    );
  });

  it("fails before prompting for agent when no Ralph docs exist", async () => {
    const container = createCliContainer({
      fs: await createMemFs(),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await expect(program.parseAsync(["node", "cli", "ralph", "run"])).rejects.toBeInstanceOf(
      ValidationError
    );

    expect(selectMock).not.toHaveBeenCalled();
    expect(promptTextMock).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunRalph)).not.toHaveBeenCalled();
  });

  it("uses defaults with --yes when frontmatter does not provide values", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/plans/plan-b.md": ralphPlanDoc("B"),
        "/repo/docs/plans/plan-a.md": ralphPlanDoc("A")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await program.parseAsync(["node", "cli", "--yes", "ralph", "run"]);

    expect(selectMock).not.toHaveBeenCalled();
    expect(promptTextMock).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunRalph)).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: "claude-code",
        docPath: "docs/plans/plan-a.md",
        maxIterations: 3
      })
    );
  });

  it("fails fast on unknown agent names in frontmatter", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": [
          "---",
          "agent: mystery-agent",
          "iterations: 4",
          "status:",
          "  state: open",
          "  iteration: 0",
          "---",
          "# A"
        ].join("\n")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await expect(
      program.parseAsync(["node", "cli", "ralph", "run", "docs/loop.md"])
    ).rejects.toBeInstanceOf(ValidationError);

    expect(vi.mocked(sdkRunRalph)).not.toHaveBeenCalled();
  });

  it("rejects unknown CLI agent names with a validation error", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": [
          "---",
          "iterations: 4",
          "status:",
          "  state: open",
          "  iteration: 0",
          "---",
          "# A"
        ].join("\n")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await expect(
      program.parseAsync(["node", "cli", "ralph", "run", "docs/loop.md", "--agent", "mystery"])
    ).rejects.toBeInstanceOf(ValidationError);

    expect(vi.mocked(sdkRunRalph)).not.toHaveBeenCalled();
  });

  it("routes Ralph progress through the dashboard when --tui is enabled", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));

    const dashboardMock = createDashboardMock();
    vi.mocked(createDashboard).mockReturnValueOnce(dashboardMock.dashboard);

    vi.mocked(sdkRunRalph).mockImplementationOnce(async (options) => {
      options.onIterationStart?.(1, 5, "claude-code");
      options.onIterationComplete?.(1, 2_000, true);

      return {
        stopReason: "max_iterations",
        docPath: options.docPath,
        iterationsCompleted: 1,
        totalDurationMs: 2_000
      };
    });

    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await withMockedTerminal(() =>
      program.parseAsync([
        "node",
        "cli",
        "ralph",
        "run",
        "docs/loop.md",
        "--agent",
        "claude",
        "--iterations",
        "5",
        "--tui"
      ])
    );

    expect(vi.mocked(createDashboard)).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Ralph",
        appearance: "conversation",
        onSubmit: expect.any(Function)
      })
    );
    expect(dashboardMock.start).toHaveBeenCalledTimes(1);
    expect(dashboardMock.onCommand).toHaveBeenCalledTimes(1);
    expect(dashboardMock.updateStats).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "done",
        iterations: 1,
        tokensIn: 0,
        tokensOut: 0,
        currentAction: "Completed"
      })
    );
    expect(vi.mocked(sdkRunRalph)).toHaveBeenCalledWith(
      expect.objectContaining({
        signal: expect.any(AbortSignal)
      })
    );
    expect(dashboardMock.stop).toHaveBeenCalledTimes(1);
    expect(dashboardMock.destroy).toHaveBeenCalledTimes(1);
  });

  it("uses the ralph.tui config value when set", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));

    const dashboardMock = createDashboardMock();
    vi.mocked(createDashboard).mockReturnValueOnce(dashboardMock.dashboard);

    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/.poe-code/config.json": JSON.stringify({
          ralph: { tui: true }
        }),
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await withMockedTerminal(() =>
      program.parseAsync([
        "node",
        "cli",
        "ralph",
        "run",
        "docs/loop.md",
        "--agent",
        "claude",
        "--iterations",
        "5"
      ])
    );

    expect(vi.mocked(createDashboard)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sdkRunRalph)).toHaveBeenCalledWith(
      expect.objectContaining({
        signal: expect.any(AbortSignal)
      })
    );
  });

  it("lets --no-tui override the ralph.tui config value", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));

    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/.poe-code/config.json": JSON.stringify({
          ralph: { tui: true }
        }),
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await withMockedTerminal(() =>
      program.parseAsync([
        "node",
        "cli",
        "ralph",
        "run",
        "docs/loop.md",
        "--agent",
        "claude",
        "--iterations",
        "5",
        "--no-tui"
      ])
    );

    expect(vi.mocked(createDashboard)).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunRalph)).toHaveBeenCalledWith(
      expect.not.objectContaining({
        signal: expect.any(AbortSignal)
      })
    );
  });

  it("uses the POE_RALPH_TUI env value when set", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));

    const dashboardMock = createDashboardMock();
    vi.mocked(createDashboard).mockReturnValueOnce(dashboardMock.dashboard);

    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: {
        cwd,
        homeDir,
        variables: {
          POE_RALPH_TUI: "1"
        }
      },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await withMockedTerminal(() =>
      program.parseAsync([
        "node",
        "cli",
        "ralph",
        "run",
        "docs/loop.md",
        "--agent",
        "claude",
        "--iterations",
        "5"
      ])
    );

    expect(vi.mocked(createDashboard)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sdkRunRalph)).toHaveBeenCalledWith(
      expect.objectContaining({
        signal: expect.any(AbortSignal)
      })
    );
  });

  it("lets --no-tui override the POE_RALPH_TUI env value", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));

    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: {
        cwd,
        homeDir,
        variables: {
          POE_RALPH_TUI: "1"
        }
      },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await withMockedTerminal(() =>
      program.parseAsync([
        "node",
        "cli",
        "ralph",
        "run",
        "docs/loop.md",
        "--agent",
        "claude",
        "--iterations",
        "5",
        "--no-tui"
      ])
    );

    expect(vi.mocked(createDashboard)).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunRalph)).toHaveBeenCalledWith(
      expect.not.objectContaining({
        signal: expect.any(AbortSignal)
      })
    );
  });

  it("falls back to the logger path when --tui is used with non-terminal output", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await withOutputFormat("markdown", () =>
      withMockedTerminal(() =>
        program.parseAsync([
          "node",
          "cli",
          "ralph",
          "run",
          "docs/loop.md",
          "--agent",
          "claude",
          "--iterations",
          "5",
          "--tui"
        ])
      )
    );

    expect(vi.mocked(createDashboard)).not.toHaveBeenCalled();
    expect(vi.mocked(sdkRunRalph)).toHaveBeenCalledWith(
      expect.not.objectContaining({
        signal: expect.any(AbortSignal)
      })
    );
  });

  it("aborts Ralph when the dashboard quit command is used", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));

    const dashboardMock = createDashboardMock();
    vi.mocked(createDashboard).mockReturnValueOnce(dashboardMock.dashboard);

    vi.mocked(sdkRunRalph).mockImplementationOnce(async (options) => {
      dashboardMock.commandHandlers[0]?.("quit");

      expect(options.signal?.aborted).toBe(true);

      return {
        stopReason: "cancelled",
        docPath: options.docPath,
        iterationsCompleted: 0,
        totalDurationMs: 1_000
      };
    });

    const logs: string[] = [];
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: (message) => logs.push(message)
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await withMockedTerminal(() =>
      program.parseAsync([
        "node",
        "cli",
        "ralph",
        "run",
        "docs/loop.md",
        "--agent",
        "claude",
        "--iterations",
        "5",
        "--tui"
      ])
    );

    expect(dashboardMock.updateStats).toHaveBeenCalledWith(expect.objectContaining({ currentAction: "Cancelling" }));
    expect(process.exitCode).toBe(130);
    expect(logs.some((message) => message.includes("Ralph run cancelled."))).toBe(true);
  });

  it("cancels Ralph when SIGINT is received in dashboard mode", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));

    const dashboardMock = createDashboardMock();
    vi.mocked(createDashboard).mockReturnValueOnce(dashboardMock.dashboard);
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);

    try {
      vi.mocked(sdkRunRalph).mockImplementationOnce(async (options) => {
        process.emit("SIGINT");

        expect(options.signal?.aborted).toBe(true);

        return {
          stopReason: "cancelled",
          docPath: options.docPath,
          iterationsCompleted: 0,
          totalDurationMs: 1_000
        };
      });

      const logs: string[] = [];
      const container = createCliContainer({
        fs: await createMemFs({
          "/repo/docs/loop.md": "# Loop"
        }),
        prompts: vi.fn().mockResolvedValue({}),
        env: { cwd, homeDir },
        logger: (message) => logs.push(message)
      });
      const program = createBaseProgram();
      registerRalphCommand(program, container);

      await withMockedTerminal(() =>
        program.parseAsync([
          "node",
          "cli",
          "ralph",
          "run",
          "docs/loop.md",
          "--agent",
          "claude",
          "--iterations",
          "5",
          "--tui"
        ])
      );

      expect(exitSpy).not.toHaveBeenCalled();
      expect(dashboardMock.updateStats).toHaveBeenCalledWith(expect.objectContaining({ currentAction: "Cancelling" }));
      expect(process.exitCode).toBe(130);
      expect(logs.some((message) => message.includes("Ralph run cancelled."))).toBe(true);
    } finally {
      exitSpy.mockRestore();
    }
  });

  it("streams Ralph child-agent output into the dashboard as structured events and stderr", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));

    const dashboardMock = createDashboardMock();
    vi.mocked(createDashboard).mockReturnValueOnce(dashboardMock.dashboard);

    vi.mocked(sdkSpawn).mockImplementationOnce((_agent, input) => {
      input.tee?.stderr?.write("Tool warning\npartial stderr");
      return {
        events: (async function* () {
          yield { event: "agent_message", text: "Analyzing doc" };
          yield { event: "agent_message", text: "Drafting update" };
        })(),
        result: Promise.resolve({ stdout: "", stderr: "", exitCode: 0 })
      } as ReturnType<typeof sdkSpawn>;
    });

    vi.mocked(sdkRunRalph).mockImplementationOnce(async (options) => {
      options.onIterationStart?.(1, 5, "claude-code");
      await options.runAgent?.({
        agent: "claude-code",
        prompt: "Inspect the plan doc",
        cwd,
        hooks: { from: "claude" },
        signal: options.signal
      });
      options.onIterationComplete?.(1, 2_000, true);

      return {
        stopReason: "max_iterations",
        docPath: options.docPath,
        iterationsCompleted: 1,
        totalDurationMs: 2_000
      };
    });

    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await withMockedTerminal(() =>
      program.parseAsync([
        "node",
        "cli",
        "ralph",
        "run",
        "docs/loop.md",
        "--agent",
        "claude",
        "--iterations",
        "5",
        "--tui"
      ])
    );

    expect(vi.mocked(sdkRunRalph)).toHaveBeenCalledWith(
      expect.objectContaining({
        runAgent: expect.any(Function),
        signal: expect.any(AbortSignal)
      })
    );
    expect(vi.mocked(sdkSpawn)).toHaveBeenCalledWith(
      "claude-code",
      expect.objectContaining({
        prompt: "Inspect the plan doc",
        cwd,
        hooks: { from: "claude" },
        signal: expect.any(AbortSignal),
        tee: expect.objectContaining({
          stderr: expect.any(Object)
        })
      })
    );
    expect(vi.mocked(sdkSpawn).mock.calls[0]?.[1]).not.toHaveProperty("mode");

    const outputs = dashboardMock.appendOutput.mock.calls.map(([item]) => item);
    expect(
      outputs.some(
        (item) => item.role === "agent" && item.text.includes("Analyzing doc")
      )
    ).toBe(true);
    expect(
      outputs.some(
        (item) => item.role === "agent" && item.text.includes("Drafting update")
      )
    ).toBe(true);
    expect(
      outputs.some(
        (item) => item.kind === "error" && item.text.includes("Tool warning")
      )
    ).toBe(true);
    expect(
      outputs.some(
        (item) => item.kind === "error" && item.text.includes("partial stderr")
      )
    ).toBe(true);
  });
});

describe("ralph init command", () => {
  afterEach(async () => {
    vi.clearAllMocks();
    isCancelMock.mockReturnValue(false);
  });

  it("updates an existing doc preserving body and runtime status", async () => {
    const fs = await createMemFs({
      "/repo/docs/loop.md": [
        "---",
        "status:",
        "  state: in_progress",
        "  iteration: 2",
        "---",
        "# My Plan",
        "",
        "Body"
      ].join("\n")
    });
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await program.parseAsync([
      "node",
      "cli",
      "ralph",
      "init",
      "docs/loop.md",
      "--agent",
      "codex",
      "--iterations",
      "5"
    ]);

    const updated = await readFuseFile(fs, "/repo/docs/loop.md").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes));
    const parsed = parseFrontmatter(updated);
    expect(parsed.data).toEqual({
      agent: "codex",
      iterations: 5,
      status: {
        state: "in_progress",
        iteration: 2
      }
    });
    expect(parsed.body).toBe("# My Plan\n\nBody");
  });

  it("does not follow a doc symlink inserted before config publish", async () => {
    const docPath = "/repo/docs/loop.md";
    const outsidePath = "/outside/loop.md";
    const baseFs = await createMemFs({
      [docPath]: "# My Plan\n\nBody",
      [outsidePath]: "outside-state\n"
    });
    const fs: FuseFileSystem = {
      ...baseFs,
      async rename(parent, name, destination, target, options) {
        if (await entryPath(baseFs, destination, target) === docPath) {
          await replaceWithSymlink(baseFs, docPath, outsidePath);
        }
        return baseFs.rename!(parent, name, destination, target, options);
      }
    };
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await program.parseAsync([
      "node",
      "cli",
      "ralph",
      "init",
      "docs/loop.md",
      "--agent",
      "codex",
      "--iterations",
      "5"
    ]);

    expect(await readFuseFile(fs, outsidePath).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).toBe("outside-state\n");
    expect((await statFusePath(fs, docPath, { followFinal: false })).type === "symlink").toBe(false);
    const parsed = parseFrontmatter(await readFuseFile(fs, docPath).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)));
    expect(parsed.data).toMatchObject({
      agent: "codex",
      iterations: 5
    });
    expect(parsed.body).toBe("# My Plan\n\nBody");
  });

  it("publishes Ralph config into its retained parent when the directory moves", async () => {
    const fs = await createMemFs({ "/repo/docs/loop.md": "# My Plan\n\nBody" });
    const create = fs.create!.bind(fs);
    let moved = false;
    vi.spyOn(fs, "create").mockImplementation(async (parent, name, options) => {
      const target = await entryPath(fs, parent, name);
      const entry = await create(parent, name, options);
      if (!moved && target.startsWith("/repo/docs/loop.md.")) {
        moved = true;
        await renameFusePath(fs, "/repo/docs", "/repo/old-docs");
        await mkdirFusePath(fs, "/repo/docs");
        await writeFuseFile(fs, "/repo/docs/loop.md", new TextEncoder().encode("foreign"));
      }
      return entry;
    });
    const container = createCliContainer({ fs, prompts: vi.fn(), env: { cwd, homeDir }, logger: () => {} });
    const program = createBaseProgram();
    registerRalphCommand(program, container);
    await program.parseAsync(["node", "cli", "ralph", "init", "docs/loop.md", "--agent", "codex", "--iterations", "5"]);
    expect(moved).toBe(true);
    expect(new TextDecoder().decode(await readFuseFile(fs, "/repo/docs/loop.md"))).toBe("foreign");
    expect(parseFrontmatter(new TextDecoder().decode(await readFuseFile(fs, "/repo/old-docs/loop.md"))).data).toMatchObject({ agent: "codex", iterations: 5 });
  });

  it.each([false, true])("cleans only its partial doc temp file when config publish fails (replacement=%s)", async (replace) => {
    const docPath = "/repo/docs/loop.md";
    const initial = "# My Plan\n\nBody";
    const baseFs = await createMemFs({
      [docPath]: initial
    });
    let temporaryPath: string | undefined;
    let temporary: FuseInode | undefined;
    const fs: FuseFileSystem = {
      ...baseFs,
      async create(parent, name, options) {
        const target = await entryPath(baseFs, parent, name);
        const entry = await baseFs.create!(parent, name, options);
        if (temporaryPath === undefined && target.startsWith(`${docPath}.${process.pid}.`) && target.endsWith(".tmp")) {
          temporaryPath = target;
          temporary = entry.ino;
        }
        return entry;
      },
      async write(ino, handle, offset, bytes, options) {
        if (ino === temporary) {
          await baseFs.write!(ino, handle, offset, new TextEncoder().encode("partial doc config\n"), options);
          if (replace) {
            await renameFusePath(baseFs, temporaryPath!, `${temporaryPath}.moved`);
            await writeFuseFile(baseFs, temporaryPath!, new TextEncoder().encode("foreign"));
          }
          throw new Error("doc config write failed");
        }
        return baseFs.write!(ino, handle, offset, bytes, options);
      }
    };
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await withObjectPrototypeCode("EEXIST", async () => {
      await expect(
        program.parseAsync([
          "node",
          "cli",
          "ralph",
          "init",
          "docs/loop.md",
          "--agent",
          "codex",
          "--iterations",
          "5"
        ])
      ).rejects.toThrow("doc config write failed");
    });

    expect(temporaryPath).toBeDefined();
    await expect(readFuseFile(fs, docPath).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe(initial);
    if (replace) {
      expect(new TextDecoder().decode(await readFuseFile(fs, temporaryPath!))).toBe("foreign");
      expect(new TextDecoder().decode(await readFuseFile(fs, `${temporaryPath}.moved`))).toBe("partial doc config\n");
    } else {
      await expect(readFuseFile(fs, temporaryPath!)).rejects.toMatchObject({ code: "ENOENT" });
    }
  });

  it("errors when the doc does not exist", async () => {
    const container = createCliContainer({
      fs: await createMemFs(),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await expect(
      program.parseAsync(["node", "cli", "ralph", "init", "docs/missing.md"])
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("uses CLI prompts when agent and iterations are omitted", async () => {
    const fs = await createMemFs({
      "/repo/docs/plans/plan-a.md": ralphPlanDoc("A")
    });
    selectMock.mockResolvedValueOnce("docs/plans/plan-a.md").mockResolvedValueOnce("codex");
    promptTextMock.mockResolvedValue("4");

    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await withMockedTerminal(() => program.parseAsync(["node", "cli", "ralph", "init"]), {
      stdin: true
    });

    const updated = await readFuseFile(fs, "/repo/docs/plans/plan-a.md").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes));
    const parsed = parseFrontmatter(updated);
    expect(parsed.data).toEqual({
      agent: "codex",
      iterations: 4,
      status: {
        state: "open",
        iteration: 0
      }
    });
  });

  it("uses defaults with --yes", async () => {
    const fs = await createMemFs({
      "/repo/docs/loop.md": "# A"
    });
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await program.parseAsync(["node", "cli", "--yes", "ralph", "init", "docs/loop.md"]);

    const updated = await readFuseFile(fs, "/repo/docs/loop.md").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes));
    const parsed = parseFrontmatter(updated);
    expect(parsed.data).toEqual({
      agent: "claude-code",
      iterations: 3,
      status: {
        state: "open",
        iteration: 0
      }
    });
    expect(selectMock).not.toHaveBeenCalled();
    expect(promptTextMock).not.toHaveBeenCalled();
  });

  it("rejects missing init agent selection in non-interactive mode", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await expect(
      withMockedTerminal(
        () => program.parseAsync(["node", "cli", "ralph", "init", "docs/loop.md"]),
        { stdin: false }
      )
    ).rejects.toThrow(
      "Ralph agent selection requires --agent or --yes when running without an interactive TTY."
    );

    expect(selectMock).not.toHaveBeenCalled();
    expect(promptTextMock).not.toHaveBeenCalled();
  });

  it("rejects missing init iterations in non-interactive mode", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": "# Loop"
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await expect(
      withMockedTerminal(
        () =>
          program.parseAsync(["node", "cli", "ralph", "init", "docs/loop.md", "--agent", "codex"]),
        { stdin: false }
      )
    ).rejects.toThrow(
      "Ralph iteration selection requires --iterations or --yes when running without an interactive TTY."
    );

    expect(selectMock).not.toHaveBeenCalled();
    expect(promptTextMock).not.toHaveBeenCalled();
  });

  it.each(["file", "relative", "absolute"])("previews initialization without rewriting the document (%s)", async kind => {
    const symlink = kind !== "file";
    const original = "# A\n";
    const logs: string[] = [];
    const fs = await createMemFs({ "/repo/docs/loop.md": original });
    if (symlink) {
      await renameFusePath(fs, "/repo/docs/loop.md", "/repo/docs/target.md");
      await symlinkFusePath(fs, kind === "absolute" ? "/repo/docs/target.md" : "target.md", "/repo/docs/loop.md");
    }
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: (message) => logs.push(message)
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await program.parseAsync([
      "node",
      "cli",
      "--dry-run",
      "--yes",
      "ralph",
      "init",
      "docs/loop.md"
    ]);

    await expect(readFuseFile(fs, "/repo/docs/loop.md").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe(original);
    expect((await statFusePath(fs, "/repo/docs/loop.md", { followFinal: false })).type).toBe(symlink ? "symlink" : "file");
    expect(logs.join("\n")).toContain("Dry run: would save Ralph config.");
    expect(logs.join("\n")).not.toContain(".tmp");
    if (!symlink) expect(logs.join("\n")).not.toContain("--- /dev/null");
  });
});

describe("wrong frontmatter kind reporting", () => {
  afterEach(async () => {
    vi.clearAllMocks();
    isCancelMock.mockReturnValue(false);
  });

  const planDoc = ["---", "kind: plan", "version: 1", "---", "# Plan", "", "Body"].join("\n");

  async function createPlanContainer(): Promise<CliContainer> {
    return createCliContainer({
      fs: await createMemFs({ "/repo/docs/plans/32-agent-goal.md": planDoc }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
  }

  async function captureError(run: () => Promise<unknown>): Promise<Error> {
    try {
      await run();
    } catch (error) {
      return error as Error;
    }
    throw new Error("Expected the command to reject.");
  }

  it("reports a kind mismatch instead of not found for experiment validate", async () => {
    const program = createBaseProgram();
    registerExperimentCommand(program, await createPlanContainer());

    const error = await captureError(() =>
      program.parseAsync(["node", "cli", "experiment", "validate", "docs/plans/32-agent-goal.md"])
    );

    expect(error).toBeInstanceOf(ValidationError);
    expect(error.message).toContain("docs/plans/32-agent-goal.md");
    expect(error.message).toContain('kind is "plan"');
    expect(error.message).toContain('expected "experiment"');
    expect(error.message).not.toContain("not found");
  });

  it("reports a kind mismatch instead of not found for experiment journal", async () => {
    const program = createBaseProgram();
    registerExperimentCommand(program, await createPlanContainer());

    const error = await captureError(() =>
      program.parseAsync(["node", "cli", "experiment", "journal", "docs/plans/32-agent-goal.md"])
    );

    expect(error).toBeInstanceOf(ValidationError);
    expect(error.message).toContain('kind is "plan"');
    expect(error.message).toContain('expected "experiment"');
    expect(error.message).not.toContain("not found");
  });

  it("reports a kind mismatch instead of not found for ralph run", async () => {
    const program = createBaseProgram();
    registerRalphCommand(program, await createPlanContainer());

    const error = await captureError(() =>
      program.parseAsync([
        "node",
        "cli",
        "--yes",
        "ralph",
        "run",
        "docs/plans/32-agent-goal.md",
        "--agent",
        "codex"
      ])
    );

    expect(error).toBeInstanceOf(ValidationError);
    expect(error.message).toContain('kind is "plan"');
    expect(error.message).toContain('expected "ralph"');
    expect(error.message).not.toContain("not found");
    expect(vi.mocked(sdkRunRalph)).not.toHaveBeenCalled();
  });

  it("still reports missing docs as not found", async () => {
    const program = createBaseProgram();
    registerExperimentCommand(program, await createPlanContainer());

    const error = await captureError(() =>
      program.parseAsync(["node", "cli", "experiment", "validate", "docs/plans/absent.md"])
    );

    expect(error).toBeInstanceOf(ValidationError);
    expect(error.message).toContain("Experiment doc not found: docs/plans/absent.md");
  });

  it("names the required kind when no experiment doc is discovered", async () => {
    const program = createBaseProgram();
    registerExperimentCommand(program, await createPlanContainer());

    const error = await captureError(() =>
      program.parseAsync(["node", "cli", "experiment", "validate"])
    );

    expect(error).toBeInstanceOf(ValidationError);
    expect(error.message).toContain('kind: experiment');
    expect(error.message).toContain("poe-code experiment install");
  });

  it("names the required kind when no ralph doc is discovered", async () => {
    const program = createBaseProgram();
    registerRalphCommand(program, await createPlanContainer());

    const error = await captureError(() =>
      program.parseAsync(["node", "cli", "--yes", "ralph", "run", "--agent", "codex"])
    );

    expect(error).toBeInstanceOf(ValidationError);
    expect(error.message).toContain('kind: ralph');
    expect(error.message).toContain("poe-code ralph init");
  });

  it("scaffolds ralph frontmatter onto a plan-kind doc via ralph init", async () => {
    const fs = await createMemFs({ "/repo/docs/plans/32-agent-goal.md": planDoc });
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await program.parseAsync([
      "node",
      "cli",
      "ralph",
      "init",
      "docs/plans/32-agent-goal.md",
      "--agent",
      "codex",
      "--iterations",
      "3"
    ]);

    const updated = await readFuseFile(fs, "/repo/docs/plans/32-agent-goal.md").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes));
    const parsed = parseFrontmatter(updated);
    expect(parsed.data).toEqual({
      agent: "codex",
      iterations: 3,
      status: { state: "open", iteration: 0 }
    });
    expect(parsed.body).toBe("# Plan\n\nBody");
  });
});

describe("ralph validate command", () => {
  afterEach(async () => {
    vi.clearAllMocks();
    isCancelMock.mockReturnValue(false);
  });

  it("validates a valid Ralph doc and reports success", async () => {
    let loggerOutput = "";
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": [
          "---",
          "kind: ralph",
          "version: 1",
          "agent: claude-code",
          "iterations: 5",
          "status:",
          "  state: open",
          "  iteration: 0",
          "---",
          "# Loop"
        ].join("\n")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: (message) => {
        loggerOutput += `${message}\n`;
      }
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await program.parseAsync(["node", "cli", "ralph", "validate", "docs/loop.md"]);

    expect(loggerOutput).toContain("docs/loop.md");
    expect(loggerOutput).toContain("claude-code");
    expect(loggerOutput).toContain("5");
    expect(loggerOutput).toContain("valid");
  });

  it("reports multi-agent frontmatter and status progress", async () => {
    let loggerOutput = "";
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": [
          "---",
          "kind: ralph",
          "version: 1",
          "agent:",
          "  - claude-code",
          "  - codex",
          "iterations: 4",
          "status:",
          "  state: in_progress",
          "  iteration: 2",
          "---",
          "# Loop"
        ].join("\n")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: (message) => {
        loggerOutput += `${message}\n`;
      }
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await program.parseAsync(["node", "cli", "ralph", "validate", "docs/loop.md"]);

    expect(loggerOutput).toContain("claude-code, codex");
    expect(loggerOutput).toContain("in_progress");
    expect(loggerOutput).toContain("valid");
  });

  it("reports errors for missing required fields", async () => {
    let loggerOutput = "";
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/bad.md": ralphPlanDoc("Bad")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: (message) => {
        loggerOutput += `${message}\n`;
      }
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await expect(
      program.parseAsync(["node", "cli", "ralph", "validate", "docs/bad.md"])
    ).rejects.toBeInstanceOf(ValidationError);
    expect(loggerOutput).toContain("agent");
    expect(loggerOutput).toContain("iterations");
  });

  it("rejects unsupported frontmatter agents", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": [
          "---",
          "kind: ralph",
          "version: 1",
          "agent: not-a-real-agent",
          "iterations: 2",
          "status:",
          "  state: open",
          "  iteration: 0",
          "---",
          "# Loop"
        ].join("\n")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await expect(
      program.parseAsync(["node", "cli", "ralph", "validate", "docs/loop.md"])
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("rejects a doc whose kind is not ralph", async () => {
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/loop.md": experimentPlanDoc("Loop")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await expect(
      program.parseAsync(["node", "cli", "ralph", "validate", "docs/loop.md"])
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("discovers the first doc with --yes", async () => {
    let loggerOutput = "";
    const container = createCliContainer({
      fs: await createMemFs({
        "/repo/docs/plans/plan-b.md": [
          "---",
          "kind: ralph",
          "version: 1",
          "agent: codex",
          "iterations: 3",
          "status:",
          "  state: open",
          "  iteration: 0",
          "---",
          "# B"
        ].join("\n")
      }),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: (message) => {
        loggerOutput += `${message}\n`;
      }
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await program.parseAsync(["node", "cli", "--yes", "ralph", "validate"]);

    expect(loggerOutput).toContain("docs/plans/plan-b.md");
    expect(loggerOutput).toContain("codex");
    expect(loggerOutput).toContain("valid");
  });

  it("does not repair invalid project config while previewing validation", async () => {
    const fs = await createMemFs({
      "/repo/docs/loop.md": [
        "---",
        "kind: ralph",
        "version: 1",
        "agent: codex",
        "iterations: 2",
        "status:",
        "  state: open",
        "  iteration: 0",
        "---",
        "# Loop"
      ].join("\n"),
      "/repo/.poe-code/config.json": "{ invalid json\n"
    });
    const container = createCliContainer({
      fs,
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {}
    });
    const program = createBaseProgram();
    registerRalphCommand(program, container);

    await expect(
      program.parseAsync(["node", "cli", "--dry-run", "ralph", "validate", "docs/loop.md"])
    ).rejects.toThrow(SyntaxError);

    await expect(readFuseFile(fs, container.env.projectConfigPath).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).resolves.toBe(
      "{ invalid json\n"
    );
    await expect(readFuseDirectory(fs, "/repo/.poe-code").then(entries => entries.map(entry => new TextDecoder().decode(entry.name)))).resolves.toEqual(["config.json"]);
  });
});

vi.mock("@poe-code/safe-fs/node", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@poe-code/safe-fs/node")>()),
  openRealFuseFileSystem: async () => (await import("./testing/filesystem.js")).core
}));




vi.mock("@poe-code/safe-fs/fs/real", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@poe-code/safe-fs/fs/real")>()),
  openRealFuseFileSystem: async () => (await import("./testing/filesystem.js")).core
}));
