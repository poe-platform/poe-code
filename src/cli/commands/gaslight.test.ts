import { createNativeFs } from "../../../packages/plan-browser/testing/filesystem.js";
import { readTree } from "../../../tests/helpers/config-filesystem.js";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { mkdirFusePath, writeFuseFile, readFuseFile, symlinkFusePath, resolveFusePath } from "@poe-code/safe-fs/runtime-core";
import type { MockInstance } from "vitest";
import type { RunQueueItem } from "@poe-code/agent-harness-tools";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { Command } from "commander";


import { createCliContainer } from "../container.js";
import { OperationCancelledError } from "../errors.js";

const {
  ingestGaslightMock,
  loadGaslightConfigMock,
  introMock,
  multiselectMock,
  outroMock,
  runGaslightDaemonMock,
  runGaslightMock,
  selectMock,
  spawnPrettyMock,
  spawnStreamMock,
  createDashboardMock
} = vi.hoisted(() => ({
  ingestGaslightMock: vi.fn(),
  loadGaslightConfigMock: vi.fn(),
  introMock: vi.fn(),
  multiselectMock: vi.fn(),
  outroMock: vi.fn(),
  runGaslightDaemonMock: vi.fn(),
  runGaslightMock: vi.fn(),
  selectMock: vi.fn(),
  spawnPrettyMock: vi.fn(),
  spawnStreamMock: vi.fn(),
  createDashboardMock: vi.fn()
}));

vi.mock("@poe-code/agent-harness-tools", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/agent-harness-tools")>();
  return { ...actual, createHarnessDashboard: (options: Parameters<typeof actual.createHarnessDashboard>[0]) =>
    actual.createHarnessDashboard({ ...options, dashboardFactory: createDashboardMock }) };
});

vi.mock("../../sdk/gaslight.js", () => ({
  GASLIGHT_CONFIG_EXAMPLE: "prompt: Implement\nfollowups:\n  - Check it",
  ingestGaslight: ingestGaslightMock,
  loadGaslightConfig: loadGaslightConfigMock,
  runGaslightDaemon: runGaslightDaemonMock,
  runGaslight: runGaslightMock
}));

vi.mock("../../sdk/spawn.js", () => ({
  spawn: Object.assign(spawnStreamMock, { pretty: spawnPrettyMock })
}));

vi.mock("toolcraft-design", async (importOriginal) => {
  const actual = await importOriginal<typeof import("toolcraft-design")>();
  return {
    ...actual,
    createDashboard: createDashboardMock,
    intro: introMock,
    multiselect: multiselectMock,
    outro: outroMock,
    select: selectMock,
    withSpinner: vi.fn(async ({ fn }: { fn: () => Promise<unknown> }) => await fn())
  };
});

const { registerGaslightCommand } = await import("./gaslight.js");
const { SPAWN_MODES } = await import("@poe-code/agent-spawn");

function createProgram(): Command {
  return new Command()
    .exitOverride()
    .name("poe-code")
    .option("-y, --yes")
    .option("--dry-run")
    .option("--verbose");
}

async function createContainer(
  prompts = vi.fn().mockResolvedValue({}),
  logger = vi.fn(),
  files: Record<string, string> = {
    "/repo/docs/plans/a.md": "# A",
    "/repo/docs/plans/b.md": "# B"
  }
) {
  const fs = await createNativeFs(files);
  return createCliContainer({
    fs,
    prompts,
    env: { cwd: "/repo", homeDir: "/home/test" },
    logger
  });
}

function withInteractiveStdin<T>(run: () => Promise<T>): Promise<T> {
  const stdinDescriptor = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });

  return run().finally(() => {
    if (stdinDescriptor) {
      Object.defineProperty(process.stdin, "isTTY", stdinDescriptor);
    } else {
      Reflect.deleteProperty(process.stdin, "isTTY");
    }
  });
}

describe("gaslight command", () => {
  it("previews every follow-up after every selected plan without starting a run", async () => {
    const logger = vi.fn();
    const program = createProgram();
    registerGaslightCommand(program, await createContainer(vi.fn(), logger));
    await program.parseAsync(["node", "cli", "--yes", "--dry-run", "gaslight", "docs/plans/a.md", "docs/plans/b.md", "--agent", "codex", "--after-plan", "Review", "--after-plan", "Verify"]);
    expect(logger.mock.calls.map(([message]) => message).join("\n")).toContain([
      "- docs/plans/a.md", "  Then message: Review", "  Then message: Verify",
      "- docs/plans/b.md", "  Then message: Review", "  Then message: Verify"
    ].join("\n"));
    expect(runGaslightMock).not.toHaveBeenCalled();
  });

  it("passes repeatable after-plan messages without a TUI and reports completed queued work", async () => {
    runGaslightMock.mockResolvedValueOnce({ rounds: [], plans: [{ planPath: "docs/plans/a.md", rounds: [] }, { planPath: "docs/plans/b.md", rounds: [] }], messages: [{ prompt: "Review", summary: "Done", planPath: "docs/plans/a.md", threadId: "latest-thread" }], durationMs: 0 });
    const program = createProgram();
    registerGaslightCommand(program, await createContainer());
    await program.parseAsync(["node", "cli", "--yes", "gaslight", "docs/plans/a.md", "--agent", "codex", "--after-plan", "Review", "--after-plan", "Verify"]);
    expect(runGaslightMock).toHaveBeenCalledWith(expect.objectContaining({ afterEachPlan: ["Review", "Verify"] }));
    expect(outroMock.mock.calls.at(-1)?.[0]).toContain("2 plans");
    expect(outroMock.mock.calls.at(-1)?.[0]).toContain("1 queued message finished");
    expect(outroMock.mock.calls.at(-1)?.[0]).toContain("latest-thread");
  });

  it("accepts follow-ups and more plans in the shared TUI using the same spawn settings", async () => {
    const dashboard = { start: vi.fn(), stop: vi.fn(), destroy: vi.fn(), appendOutput: vi.fn(), updateStats: vi.fn(), onCommand: vi.fn() };
    createDashboardMock.mockReturnValueOnce(dashboard);
    spawnStreamMock.mockReturnValueOnce({ events: (async function* () {})(), result: Promise.resolve({ stdout: "Done", stderr: "", exitCode: 0, threadId: "thread" }) });
    const originalTty = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
    onTestFinished(() => { if (originalTty) Object.defineProperty(process.stdout, "isTTY", originalTty); else Reflect.deleteProperty(process.stdout, "isTTY"); });
    runGaslightMock.mockImplementationOnce(async (options) => {
      const submit = createDashboardMock.mock.calls[0]![0].onSubmit;
      await submit({ kind: "message", text: "Review the result" });
      await submit({ kind: "plan", text: "docs/plans/b.md" });
      expect(options.queue.getSnapshot().items.map((item: RunQueueItem) => item.kind === "plan" ? item.path : item.text)).toEqual(["docs/plans/a.md", "Review the result", "docs/plans/b.md"]);
      await options.spawn("codex", { prompt: "Review the result", cwd: "/repo", model: "chosen", mode: "read", signal: options.signal, resumeThreadId: "previous" });
      return { rounds: [], plans: [], durationMs: 0 };
    });
    const program = createProgram();
    registerGaslightCommand(program, await createContainer());
    await withInteractiveStdin(() => program.parseAsync(["node", "cli", "--yes", "gaslight", "docs/plans/a.md", "--agent", "codex", "--model", "chosen", "--mode", "read", "--tui"]));
    expect(spawnStreamMock).toHaveBeenCalledWith("codex", expect.objectContaining({ model: "chosen", mode: "read", resumeThreadId: "previous", signal: expect.any(AbortSignal) }));
    expect(dashboard.start).toHaveBeenCalledTimes(1);
    expect(dashboard.destroy).toHaveBeenCalledTimes(1);
  });

  it("resumes the last executed plan after earlier queued messages finish", async () => {
    runGaslightMock.mockResolvedValueOnce({ rounds: [{ threadId: "last-plan-thread" }], plans: [], messages: [{ threadId: "earlier-message-thread" }], durationMs: 0,
      queue: { status: "completed", items: [{ kind: "message", id: "m", afterPlanId: "p1", text: "Review", status: "completed" }, { kind: "plan", id: "p2", path: "b.md", status: "completed" }] } });
    const program = createProgram();
    registerGaslightCommand(program, await createContainer());
    await program.parseAsync(["node", "cli", "--yes", "gaslight", "docs/plans/a.md", "--agent", "codex"]);
    expect(outroMock.mock.calls.at(-1)?.[0]).toContain("last-plan-thread");
    expect(outroMock.mock.calls.at(-1)?.[0]).not.toContain("earlier-message-thread");
  });

  it("reports pending work when a live queue is cancelled", async () => {
    const originalExitCode = process.exitCode;
    onTestFinished(() => { process.exitCode = originalExitCode; });
    runGaslightMock.mockResolvedValueOnce({ rounds: [], plans: [], messages: [], durationMs: 0,
      queue: { status: "cancelled", items: [
        { kind: "plan", id: "p1", path: "a.md", status: "cancelled" },
        { kind: "message", id: "m1", afterPlanId: "p1", text: "Review", status: "pending" },
        { kind: "plan", id: "p2", path: "b.md", status: "pending" }
      ] }
    });
    const program = createProgram();
    registerGaslightCommand(program, await createContainer());
    await program.parseAsync(["node", "cli", "--yes", "gaslight", "docs/plans/a.md", "--agent", "codex"]);
    expect(process.exitCode).toBe(130);
    expect(outroMock.mock.calls.at(-1)?.[0]).toContain("Gaslight run cancelled.");
    expect(outroMock.mock.calls.at(-1)?.[0]).toContain("0/2 plans · 0/1 messages · 2 pending");
  });

  beforeEach(async () => {
    ingestGaslightMock.mockReset().mockResolvedValue({
      outputPath: ".poe-code/codex-gaslight.yaml",
      dataPath: "/tmp/prompts.md",
      promptCount: 3,
      traceCount: 2
    });
    loadGaslightConfigMock.mockReset().mockResolvedValue({
      prompt: "Implement",
      followups: ["Check it"],
      path: "/repo/.poe-code/gaslight.yaml"
    });
    introMock.mockClear();
    outroMock.mockClear();
    runGaslightMock.mockReset().mockResolvedValue({
      rounds: [{ prompt: "x", summary: "done" }],
      plans: [{ planPath: "docs/plans/a.md", rounds: [] }]
    });
    runGaslightDaemonMock.mockReset().mockResolvedValue({ completedPlans: 2 });
    multiselectMock.mockReset();
    selectMock.mockReset();
    spawnPrettyMock.mockReset();
  });

  describe("dry-run previews", () => {
    let fs: FuseFileSystem;
    let initialFiles: Record<string, string>;
    let container: ReturnType<typeof createCliContainer>;
    let program: Command;
    let logger: ReturnType<typeof vi.fn<(message: string) => void>>;
    let prompts: ReturnType<typeof vi.fn<() => Promise<Record<string, unknown>> >>;
    let signalRegistration: MockInstance<typeof process.once>;
    const executionMocks = [
      runGaslightMock,
      runGaslightDaemonMock,
      ingestGaslightMock,
      spawnPrettyMock
    ];

    beforeEach(async () => {
      for (const mock of executionMocks) {
        mock.mockImplementation(() => {
          throw new Error("Unexpected Gaslight execution during preview");
        });
      }
      fs = await createNativeFs({
        "/repo/docs/plans/a.md": "# A",
        "/repo/docs/plans/b.md": "# B"
      });
      initialFiles = await readTree(fs);
      logger = vi.fn();
      prompts = vi.fn(() => {
        throw new Error("Unexpected Gaslight prompt");
      });
      container = createCliContainer({
        fs,
        prompts,
        logger,
        env: { cwd: "/repo", homeDir: "/home/test" }
      });
      program = createProgram();
      registerGaslightCommand(program, container);
      signalRegistration = vi.spyOn(process, "once");
    });

    afterEach(async () => {
      try {
        expect(await readTree(fs)).toEqual(initialFiles);
        for (const mock of executionMocks) {
          expect(mock).not.toHaveBeenCalled();
        }
        expect(prompts).not.toHaveBeenCalled();
        expect(multiselectMock).not.toHaveBeenCalled();
        expect(selectMock).not.toHaveBeenCalled();
        expect(outroMock).not.toHaveBeenCalled();
        expect(
          signalRegistration.mock.calls.filter(
            ([event]) => event === "SIGINT" || event === "SIGTERM"
          )
        ).toEqual([]);
      } finally {
        vi.restoreAllMocks();
      }
    });

    describe.each(["run", "daemon"])("%s", (command) => {
      it.each(["before", "between", "after"])(
        "previews with --dry-run %s command arguments",
        async (position) => {
          loadGaslightConfigMock.mockResolvedValue({
            prompt: "Implement",
            followups: ["Check it"],
            agent: "codex:yaml-model",
            archive: false,
            path: "/repo/custom.yaml"
          });
          await mkdirFusePath(fs, "/repo/.poe-code");
          await writeFuseFile(fs,
            "/repo/.poe-code/config.json",
            new TextEncoder().encode(JSON.stringify({ plan: { plan_directory: "project/plans" } }))
          );
          initialFiles = await readTree(fs);
          const selected = await Promise.all(["a", "b"].map(name => resolveFusePath(fs, `/repo/docs/plans/${name}.md`)));
          const read = vi.spyOn(container.fs, "read");
          const args = [
            "gaslight",
            ...(command === "daemon" ? ["daemon"] : ["docs/plans/b.md", "docs/plans/a.md"]),
            "--config",
            "custom.yaml",
            "--mode",
            "read",
            "--worktree",
            "--no-archive",
            ...(position === "between" ? [] : ["--agent", "codex", "--model", "gpt-5"]),
            ...(command === "daemon" && position !== "between" ? ["--poll-interval-ms", "250"] : [])
          ];
          args.splice(
            position === "before" ? 0 : position === "between" ? 1 : args.length,
            0,
            "--dry-run"
          );

          await program.parseAsync(["node", "cli", "--yes", ...args]);

          const preview = logger.mock.calls.map(([message]) => message).join("\n");
          expect(preview).toContain(
            command === "daemon"
              ? "Dry run: would watch project/plans for ready regular plans."
              : "Dry run: would run Gaslight.\nPlans:\n- docs/plans/b.md\n- docs/plans/a.md"
          );
          expect(preview).toContain("Agent: codex");
          expect(preview).toContain(`Model: ${position === "between" ? "yaml-model" : "gpt-5"}`);
          expect(preview).toContain("Config: /repo/custom.yaml");
          expect(preview).toContain("Mode: read");
          expect(preview).toContain("Worktree: enabled");
          expect(preview).toContain(`Archive on success: ${command === "daemon"}`);
          if (command === "daemon") {
            expect(preview).toContain(`Poll interval: ${position === "between" ? 5000 : 250} ms`);
          }
          expect(loadGaslightConfigMock).toHaveBeenCalledWith(
            "/repo",
            "/home/test",
            undefined,
            "custom.yaml"
          );
          for (const entry of selected) {
            expect(read.mock.calls.map(([ino]) => ino)).not.toContain(entry.ino);
            await entry.forget();
          }
        }
      );

      it("preserves configuration errors without previewing", async () => {
        const error = new Error("Invalid Gaslight configuration");
        loadGaslightConfigMock.mockRejectedValue(error);

        await expect(
          program.parseAsync([
            "node",
            "cli",
            "--yes",
            "--dry-run",
            "gaslight",
            command === "daemon" ? "daemon" : "docs/plans/a.md",
            "--agent",
            "codex"
          ])
        ).rejects.toBe(error);

        expect(logger).not.toHaveBeenCalled();
      });
    });

    it.each([
      {
        label: "CLI archive and model override command and YAML configuration",
        args: ["--no-archive", "--agent", "claude-code", "--model", "cli-model"],
        commandArchive: true,
        yamlArchive: true,
        yamlAgent: "codex:yaml-model",
        coreAgent: "codex:core-model",
        agent: "claude-code",
        model: "cli-model",
        archive: false
      },
      {
        label: "CLI archive overrides command false and retains matching core model",
        args: ["--archive", "--agent", "codex"],
        commandArchive: false,
        yamlArchive: false,
        yamlAgent: "claude-code:yaml-model",
        coreAgent: "codex:core-model",
        agent: "codex",
        model: "core-model",
        archive: true
      },
      {
        label: "command archive overrides YAML and YAML agent/model overrides core",
        args: [],
        commandArchive: false,
        yamlArchive: true,
        yamlAgent: "codex:yaml-model",
        coreAgent: "claude-code:core-model",
        agent: "codex",
        model: "yaml-model",
        archive: false
      },
      {
        label: "YAML archive and configured core agent/model are retained",
        args: [],
        commandArchive: undefined,
        yamlArchive: true,
        yamlAgent: undefined,
        coreAgent: "codex:core-model",
        agent: "codex",
        model: "core-model",
        archive: true
      },
      {
        label: "archive defaults false and unrelated model and unknown config path are omitted",
        args: ["--agent", "codex"],
        commandArchive: undefined,
        yamlArchive: undefined,
        yamlAgent: undefined,
        coreAgent: "claude-code:core-model",
        agent: "codex",
        model: undefined,
        archive: false
      }
    ])(
      "$label",
      async ({
        args,
        commandArchive,
        yamlArchive,
        yamlAgent,
        coreAgent,
        agent,
        model,
        archive
      }) => {
        await mkdirFusePath(fs, "/repo/.poe-code");
        await writeFuseFile(fs,
          "/repo/.poe-code/config.json",
          new TextEncoder().encode(JSON.stringify({
            core: { defaultAgent: coreAgent },
            gaslight: { "auto-archive": commandArchive }
          }))
        );
        initialFiles = await readTree(fs);
        loadGaslightConfigMock.mockResolvedValue({
          prompt: "Implement",
          followups: ["Check it"],
          archive: yamlArchive,
          agent: yamlAgent
        });

        await program.parseAsync([
          "node",
          "cli",
          "--yes",
          "--dry-run",
          "gaslight",
          "docs/plans/a.md",
          ...args
        ]);

        const preview = logger.mock.calls.map(([message]) => message).join("\n");
        expect(preview).toContain(`Agent: ${agent}`);
        expect(preview).toContain(`Archive on success: ${archive}`);
        expect(preview).toContain("Worktree: disabled");
        expect(preview).not.toContain("Mode:");
        expect(preview).not.toContain("Config:");
        if (model) {
          expect(preview).toContain(`Model: ${model}`);
        } else {
          expect(preview).not.toContain("Model:");
        }
      }
    );

    it.each([false, true])(
      "rejects invalid daemon polling before signal registration (dryRun: %s)",
      async (dryRun) => {
        await expect(
          program.parseAsync([
            "node",
            "cli",
            "--yes",
            ...(dryRun ? ["--dry-run"] : []),
            "gaslight",
            "daemon",
            "--agent",
            "codex",
            "--poll-interval-ms",
            "0"
          ])
        ).rejects.toThrow("--poll-interval-ms must be a positive integer.");

        expect(logger).not.toHaveBeenCalled();
      }
    );
  });

  it("runs the daemon for ready regular plans with the configured poll interval", async () => {
    const program = createProgram();
    registerGaslightCommand(program, await createContainer());

    await program.parseAsync([
      "node",
      "cli",
      "gaslight",
      "daemon",
      "--agent",
      "codex",
      "--poll-interval-ms",
      "250"
    ]);

    expect(runGaslightDaemonMock).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: "codex",
        planDirectory: "docs/plans",
        pollIntervalMs: 250
      })
    );
  });

  it("documents the archive default and what the plan argument actually does", async () => {
    const program = createProgram();
    registerGaslightCommand(program, await createContainer());

    const help = (
      program.commands.find((command) => command.name() === "gaslight")?.helpInformation() ?? ""
    ).replace(/\s+/g, " ");

    expect(help).toContain("--no-archive");
    expect(help).toContain("Leave plans in place after gaslight rounds succeed (default)");
    expect(help).not.toContain("Markdown plans to implement sequentially");
    expect(help).toContain("configured prompt (default: Implement)");
  });

  it("does not prompt when plan, agent, and model are provided", async () => {
    const prompts = vi.fn();
    const program = createProgram();
    registerGaslightCommand(program, await createContainer(prompts));

    await program.parseAsync([
      "node",
      "cli",
      "gaslight",
      "docs/plans/a.md",
      "--agent",
      "codex",
      "--model",
      "gpt-5"
    ]);

    expect(prompts).not.toHaveBeenCalled();
    expect(multiselectMock).not.toHaveBeenCalled();
    expect(selectMock).not.toHaveBeenCalled();
    expect(runGaslightMock).toHaveBeenCalledWith(
      expect.objectContaining({ planPaths: ["docs/plans/a.md"], agent: "codex", model: "gpt-5" })
    );
  });

  it("forwards an explicit gaslight config path to the runner", async () => {
    const program = createProgram();
    registerGaslightCommand(program, await createContainer());

    await program.parseAsync([
      "node",
      "cli",
      "gaslight",
      "docs/plans/a.md",
      "--agent",
      "codex",
      "--model",
      "gpt-5",
      "--config",
      ".poe-code/codex-gaslight.yaml"
    ]);

    expect(runGaslightMock).toHaveBeenCalledWith(
      expect.objectContaining({
        planPaths: ["docs/plans/a.md"],
        agent: "codex",
        model: "gpt-5",
        configPath: ".poe-code/codex-gaslight.yaml"
      })
    );
  });

  it("forwards archive from the gaslight config scope", async () => {
    const program = createProgram();
    registerGaslightCommand(
      program,
      await createContainer(vi.fn(), vi.fn(), {
        "/repo/docs/plans/a.md": "# A",
        "/repo/.poe-code/config.json": `${JSON.stringify({ gaslight: { "auto-archive": true } }, null, 2)}\n`
      })
    );

    await program.parseAsync([
      "node",
      "cli",
      "gaslight",
      "docs/plans/a.md",
      "--agent",
      "codex",
      "--model",
      "gpt-5"
    ]);

    expect(runGaslightMock).toHaveBeenCalledWith(expect.objectContaining({ archive: true }));
  });

  it("does not pass the gaslight archive default over gaslight.yaml options", async () => {
    const program = createProgram();
    registerGaslightCommand(program, await createContainer());

    await program.parseAsync([
      "node",
      "cli",
      "gaslight",
      "docs/plans/a.md",
      "--agent",
      "codex",
      "--model",
      "gpt-5"
    ]);

    expect(runGaslightMock).toHaveBeenCalledWith(
      expect.not.objectContaining({ archive: expect.any(Boolean) })
    );
  });

  it("lets --no-archive override gaslight archive config", async () => {
    const program = createProgram();
    registerGaslightCommand(
      program,
      await createContainer(vi.fn(), vi.fn(), {
        "/repo/docs/plans/a.md": "# A",
        "/repo/.poe-code/config.json": `${JSON.stringify({ gaslight: { "auto-archive": true } }, null, 2)}\n`
      })
    );

    await program.parseAsync([
      "node",
      "cli",
      "gaslight",
      "docs/plans/a.md",
      "--agent",
      "codex",
      "--model",
      "gpt-5",
      "--no-archive"
    ]);

    expect(runGaslightMock).toHaveBeenCalledWith(expect.objectContaining({ archive: false }));
  });

  it("passes worktree flags through to the SDK runner", async () => {
    const program = createProgram();
    registerGaslightCommand(program, await createContainer());

    await program.parseAsync([
      "node",
      "cli",
      "gaslight",
      "docs/plans/a.md",
      "--agent",
      "codex",
      "--model",
      "gpt-5",
      "--worktree"
    ]);

    expect(runGaslightMock).toHaveBeenCalledWith(
      expect.objectContaining({
        worktree: true
      })
    );
  });

  it("bounds each gaslight round spawn with --activity-timeout-ms", async () => {
    const program = createProgram();
    registerGaslightCommand(program, await createContainer());

    await program.parseAsync([
      "node",
      "cli",
      "gaslight",
      "docs/plans/a.md",
      "--agent",
      "codex",
      "--activity-timeout-ms",
      "1500"
    ]);

    const options = runGaslightMock.mock.calls[0]?.[0];
    await options.spawn("codex", { prompt: "Implement docs/plans/a.md" });

    expect(spawnPrettyMock).toHaveBeenCalledWith("codex", {
      prompt: "Implement docs/plans/a.md",
      activityTimeoutMs: 1500
    });
  });

  it("rejects a non-positive --activity-timeout-ms", async () => {
    const program = createProgram();
    registerGaslightCommand(program, await createContainer());

    await expect(
      program.parseAsync([
        "node",
        "cli",
        "gaslight",
        "docs/plans/a.md",
        "--agent",
        "codex",
        "--activity-timeout-ms",
        "0"
      ])
    ).rejects.toThrow('Invalid --activity-timeout-ms "0". Expected a positive integer.');
  });

  it("bridges --skill and --skills into each gaslight round spawn", async () => {
    const program = createProgram();
    registerGaslightCommand(program, await createContainer());

    await program.parseAsync([
      "node",
      "cli",
      "gaslight",
      "docs/plans/a.md",
      "--agent",
      "codex",
      "--skill",
      "foo",
      "--skills",
      "bar,claude/baz"
    ]);

    const options = runGaslightMock.mock.calls[0]?.[0];
    await options.spawn("codex", { prompt: "Implement docs/plans/a.md" });

    expect(spawnPrettyMock).toHaveBeenCalledWith("codex", {
      prompt: "Implement docs/plans/a.md",
      skills: ["foo", "bar", "claude/baz"]
    });
  });

  it("forwards an explicit gaslight mode to the runner", async () => {
    const program = createProgram();
    registerGaslightCommand(program, await createContainer());

    await program.parseAsync([
      "node",
      "cli",
      "gaslight",
      "docs/plans/a.md",
      "--agent",
      "codex",
      "--model",
      "gpt-5",
      "--mode",
      "read"
    ]);

    expect(runGaslightMock).toHaveBeenCalledWith(
      expect.objectContaining({
        planPaths: ["docs/plans/a.md"],
        agent: "codex",
        model: "gpt-5",
        mode: "read"
      })
    );
  });

  it("offers exactly the shared spawn permission modes so the sets cannot drift", async () => {
    const program = createProgram();
    registerGaslightCommand(program, await createContainer());

    const gaslight = program.commands.find((command) => command.name() === "gaslight");
    const modeOption = gaslight?.options.find((option) => option.long === "--mode");

    expect(modeOption?.argChoices).toEqual([...SPAWN_MODES]);
  });

  it("forwards multiple gaslight plans to the runner in order", async () => {
    const program = createProgram();
    registerGaslightCommand(program, await createContainer());

    await program.parseAsync([
      "node",
      "cli",
      "gaslight",
      "docs/plans/a.md",
      "docs/plans/b.md",
      "--agent",
      "codex",
      "--model",
      "gpt-5"
    ]);

    expect(runGaslightMock).toHaveBeenCalledWith(
      expect.objectContaining({
        planPaths: ["docs/plans/a.md", "docs/plans/b.md"],
        agent: "codex",
        model: "gpt-5"
      })
    );
  });

  it("uses the pretty spawn renderer for gaslight rounds", async () => {
    const program = createProgram();
    registerGaslightCommand(program, await createContainer());

    await program.parseAsync([
      "node",
      "cli",
      "gaslight",
      "docs/plans/a.md",
      "--agent",
      "codex",
      "--model",
      "gpt-5"
    ]);

    const options = runGaslightMock.mock.calls[0]?.[0];
    expect(options?.spawn).toBeTypeOf("function");
    await options.spawn("codex", { prompt: "Implement docs/plans/a.md" });
    expect(spawnPrettyMock).toHaveBeenCalledWith("codex", {
      prompt: "Implement docs/plans/a.md"
    });
  });

  it("prints the last gaslight thread resume command", async () => {
    runGaslightMock.mockResolvedValue({
      rounds: [{ prompt: "Implement docs/plans/a.md", summary: "done", threadId: "thread_abc123" }],
      plans: [{ planPath: "docs/plans/a.md", rounds: [] }]
    });
    const program = createProgram();
    registerGaslightCommand(program, await createContainer());

    await program.parseAsync([
      "node",
      "cli",
      "gaslight",
      "docs/plans/a.md",
      "--agent",
      "codex",
      "--model",
      "gpt-5"
    ]);

    expect(outroMock).toHaveBeenCalledWith(
      "1 rounds finished\nCompleted plans:\n- a.md\nUsage unavailable\nResume: codex resume -C /repo thread_abc123"
    );
  });

  it("prints the completed plans at the end of the session", async () => {
    runGaslightMock.mockResolvedValue({
      rounds: [
        { prompt: "Implement docs/plans/a.md", summary: "done" },
        { prompt: "Implement docs/plans/b.md", summary: "done" }
      ],
      plans: [
        { planPath: "docs/plans/a.md", rounds: [], durationMs: 62_000 },
        {
          planPath: "docs/plans/b.md",
          archivedPath: "docs/plans/archive/b.md",
          rounds: [],
          durationMs: 123_000
        }
      ],
      durationMs: 185_000
    });
    const program = createProgram();
    registerGaslightCommand(program, await createContainer());

    await program.parseAsync([
      "node",
      "cli",
      "gaslight",
      "docs/plans/a.md",
      "docs/plans/b.md",
      "--agent",
      "codex",
      "--model",
      "gpt-5"
    ]);

    expect(outroMock).toHaveBeenCalledWith(
      [
        "2 plans · 2 rounds finished · 3m 5s total",
        "Completed plans:",
        "- a.md · 1m 2s",
        "- b.md · 2m 3s",
        "Usage unavailable"
      ].join("\n")
    );
  });

  it("prints each gaslight round prompt before spawning", async () => {
    const logger = vi.fn();
    const program = createProgram();
    registerGaslightCommand(program, await createContainer(vi.fn(), logger));

    await program.parseAsync([
      "node",
      "cli",
      "gaslight",
      "docs/plans/a.md",
      "--agent",
      "codex",
      "--model",
      "gpt-5"
    ]);

    const options = runGaslightMock.mock.calls[0]?.[0];
    options.onEvent({
      type: "round.started",
      round: 1,
      total: 2,
      prompt: "Implement docs/plans/a.md",
      planPath: "docs/plans/a.md",
      planIndex: 1,
      totalPlans: 1
    });
    options.onEvent({
      type: "round.started",
      round: 2,
      total: 2,
      prompt: "Check it",
      planPath: "docs/plans/a.md",
      planIndex: 1,
      totalPlans: 1
    });

    expect(logger).toHaveBeenCalledWith("Prompt: Implement docs/plans/a.md");
    expect(logger).toHaveBeenCalledWith("Prompt: Check it");
  });

  it("rejects mixing positional plan with --plans", async () => {
    const program = createProgram();
    registerGaslightCommand(program, await createContainer());

    await expect(
      program.parseAsync([
        "node",
        "cli",
        "gaslight",
        "docs/plans/a.md",
        "--plans",
        "docs/plans/b.md",
        "--agent",
        "codex",
        "--model",
        "gpt-5"
      ])
    ).rejects.toThrow("Use only one plan source");
    expect(runGaslightMock).not.toHaveBeenCalled();
  });

  it("prompts for plan and agent but never model when omitted", async () => {
    multiselectMock.mockResolvedValue(["docs/plans/b.md"]);
    const prompts = vi.fn().mockResolvedValueOnce({ serviceSelection: "codex" });
    const program = createProgram();
    registerGaslightCommand(program, await createContainer(prompts));

    const stdinDescriptor = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    try {
      await program.parseAsync(["node", "cli", "gaslight"]);
    } finally {
      if (stdinDescriptor) Object.defineProperty(process.stdin, "isTTY", stdinDescriptor);
    }

    expect(multiselectMock).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Select Gaslight plans to run:",
        required: true
      })
    );
    expect(prompts).toHaveBeenCalledTimes(1);
    expect(runGaslightMock).toHaveBeenCalledWith(
      expect.objectContaining({ planPaths: ["docs/plans/b.md"], agent: "codex" })
    );
    expect(runGaslightMock.mock.calls[0]?.[0]).not.toHaveProperty("model");
  });

  it.each([false, true])(
    "silently cancels plan selection without side effects (dryRun: %s)",
    async (dryRun) => {
      const fs = await createNativeFs({ "/repo/docs/plans/a.md": "# A" });
      const before = await readTree(fs);
      const prompts = vi.fn();
      const logger = vi.fn();
      const commandRunner = vi.fn();
      const container = createCliContainer({
        fs,
        prompts,
        logger,
        commandRunner,
        env: { cwd: "/repo", homeDir: "/home/test" }
      });
      const program = createProgram();
      registerGaslightCommand(program, container);
      multiselectMock.mockResolvedValue(Symbol.for("poe.cancel"));

      const result = withInteractiveStdin(() =>
        program.parseAsync(["node", "cli", "gaslight", ...(dryRun ? ["--dry-run"] : [])])
      );

      await expect(result).rejects.toBeInstanceOf(OperationCancelledError);
      await expect(result).rejects.toThrow("Gaslight cancelled.");
      expect(multiselectMock).toHaveBeenCalledTimes(1);
      expect(await readTree(fs)).toEqual(before);
      expect(loadGaslightConfigMock).not.toHaveBeenCalled();
      expect(runGaslightMock).not.toHaveBeenCalled();
      expect(spawnPrettyMock).not.toHaveBeenCalled();
      expect(commandRunner).not.toHaveBeenCalled();
      expect(prompts).not.toHaveBeenCalled();
      expect(selectMock).not.toHaveBeenCalled();
      expect(logger).not.toHaveBeenCalled();
      expect(introMock).not.toHaveBeenCalled();
      expect(outroMock).not.toHaveBeenCalled();
    }
  );

  it("passes the configured default agent model through without prompting with --yes", async () => {
    const prompts = vi.fn();
    const program = createProgram();
    registerGaslightCommand(
      program,
      await createContainer(prompts, vi.fn(), {
        "/repo/docs/plans/a.md": "# A",
        "/repo/.poe-code/config.json": `${JSON.stringify(
          { core: { defaultAgent: "codex:openai/gpt-5.4" } },
          null,
          2
        )}\n`
      })
    );

    await program.parseAsync(["node", "cli", "--yes", "gaslight", "docs/plans/a.md"]);

    expect(prompts).not.toHaveBeenCalled();
    expect(runGaslightMock).toHaveBeenCalledWith(
      expect.objectContaining({ agent: "codex", model: "openai/gpt-5.4" })
    );
  });

  it("uses the gaslight config agent without prompting", async () => {
    loadGaslightConfigMock.mockResolvedValue({
      agent: "codex",
      prompt: "Implement",
      followups: ["Check it"],
      path: "/repo/.poe-code/gaslight.yaml"
    });
    const prompts = vi.fn();
    const program = createProgram();
    registerGaslightCommand(program, await createContainer(prompts));

    await program.parseAsync(["node", "cli", "gaslight", "docs/plans/a.md"]);

    expect(prompts).not.toHaveBeenCalled();
    expect(runGaslightMock).toHaveBeenCalledWith(expect.objectContaining({ agent: "codex" }));
  });

  it("lets --agent override the gaslight config agent", async () => {
    loadGaslightConfigMock.mockResolvedValue({
      agent: "codex",
      prompt: "Implement",
      followups: ["Check it"],
      path: "/repo/.poe-code/gaslight.yaml"
    });
    const program = createProgram();
    registerGaslightCommand(program, await createContainer());

    await program.parseAsync([
      "node",
      "cli",
      "gaslight",
      "docs/plans/a.md",
      "--agent",
      "claude-code"
    ]);

    expect(runGaslightMock).toHaveBeenCalledWith(expect.objectContaining({ agent: "claude-code" }));
  });

  it("uses multiselect-selected plans in order when omitted interactively", async () => {
    multiselectMock.mockResolvedValue(["docs/plans/a.md", "docs/plans/b.md"]);
    const prompts = vi.fn().mockResolvedValueOnce({ serviceSelection: "codex" });
    const program = createProgram();
    registerGaslightCommand(program, await createContainer(prompts));

    const stdinDescriptor = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    try {
      await program.parseAsync(["node", "cli", "gaslight"]);
    } finally {
      if (stdinDescriptor) Object.defineProperty(process.stdin, "isTTY", stdinDescriptor);
    }

    expect(runGaslightMock).toHaveBeenCalledWith(
      expect.objectContaining({
        planPaths: ["docs/plans/a.md", "docs/plans/b.md"],
        agent: "codex"
      })
    );
  });

  it("shows stored readiness like the plan viewer and sorts ready plans first", async () => {
    const program = createProgram();
    registerGaslightCommand(
      program,
      await createContainer(vi.fn(), vi.fn(), {
        "/repo/docs/plans/ready.md": "---\nkind: plan\nreadiness: ready\n---\n# Ready\n",
        "/repo/docs/plans/draft.md": "---\nkind: plan\nreadiness: draft\n---\n# Draft\n"
      })
    );
    multiselectMock.mockResolvedValue(["docs/plans/ready.md"]);

    await withInteractiveStdin(() =>
      program.parseAsync(["node", "cli", "gaslight", "--agent", "codex"])
    );

    expect(multiselectMock).toHaveBeenCalledWith({
      message: "Select Gaslight plans to run:",
      options: [
        { label: "docs/plans/ready.md ✓", value: "docs/plans/ready.md" },
        { label: "docs/plans/draft.md", value: "docs/plans/draft.md" }
      ],
      required: true
    });
  });

  it("defers the mode default to agent-spawn without prompts with --yes", async () => {
    const prompts = vi.fn();
    const program = createProgram();
    registerGaslightCommand(program, await createContainer(prompts));

    await program.parseAsync(["node", "cli", "--yes", "gaslight", "docs/plans/a.md"]);

    expect(prompts).not.toHaveBeenCalled();
    expect(multiselectMock).not.toHaveBeenCalled();
    expect(selectMock).not.toHaveBeenCalled();
    expect(runGaslightMock).toHaveBeenCalledWith(
      expect.objectContaining({
        planPaths: ["docs/plans/a.md"],
        agent: "claude-code"
      })
    );
    expect(runGaslightMock.mock.calls[0]?.[0]).not.toHaveProperty("model");
    expect(runGaslightMock.mock.calls[0]?.[0]).not.toHaveProperty("mode");
  });

  it("refuses to autopick a plan with --yes and lists the discovered plans", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 0 });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const program = createProgram();
    registerGaslightCommand(program, await createContainer());

    await expect(program.parseAsync(["node", "cli", "--yes", "gaslight"])).rejects.toThrow(
      /docs\/plans\/a\.md[\s\S]*docs\/plans\/b\.md/
    );

    expect(multiselectMock).not.toHaveBeenCalled();
    expect(runGaslightMock).not.toHaveBeenCalled();
  });

  it("reports configured and resolved plan directories when the default directory is missing", async () => {
    const prompts = vi.fn();
    const program = createProgram();
    registerGaslightCommand(program, await createContainer(prompts, vi.fn(), {}));

    await expect(program.parseAsync(["node", "cli", "--yes", "gaslight"])).rejects.toThrow(
      [
        "Gaslight couldn't find the plan directory.",
        "",
        "Configured directory: docs/plans",
        "Resolved path: /repo/docs/plans",
        "",
        "To use a different plan directory:",
        "- Project config: poe-code utils config edit --project",
        "  /repo/.poe-code/config.json",
        "- Global config: poe-code utils config edit --global",
        "  /home/test/.poe-code/config.json",
        '- Set JSON: { "plan": { "plan_directory": "~/.poe-code/docs/plans" } }',
        "- One-off: POE_PLAN_DIRECTORY=~/.poe-code/docs/plans poe-code gaslight"
      ].join("\n")
    );
    expect(runGaslightMock).not.toHaveBeenCalled();
  });

  it("reports configured and resolved plan directories when no markdown plans are found", async () => {
    const prompts = vi.fn();
    const program = createProgram();
    registerGaslightCommand(
      program,
      await createContainer(prompts, vi.fn(), {
        "/repo/docs/plans/readme.txt": "not a plan"
      })
    );

    await expect(program.parseAsync(["node", "cli", "--yes", "gaslight"])).rejects.toThrow(
      [
        "Gaslight found the plan directory, but it has no .md plans.",
        "",
        "Configured directory: docs/plans",
        "Resolved path: /repo/docs/plans",
        "",
        "To use a different plan directory:",
        "- Project config: poe-code utils config edit --project",
        "  /repo/.poe-code/config.json",
        "- Global config: poe-code utils config edit --global",
        "  /home/test/.poe-code/config.json",
        '- Set JSON: { "plan": { "plan_directory": "~/.poe-code/docs/plans" } }',
        "- One-off: POE_PLAN_DIRECTORY=~/.poe-code/docs/plans poe-code gaslight"
      ].join("\n")
    );
    expect(runGaslightMock).not.toHaveBeenCalled();
  });

  it("selects plans from a configured home-relative plan directory", async () => {
    const prompts = vi.fn();
    const program = createProgram();
    registerGaslightCommand(
      program,
      await createContainer(prompts, vi.fn(), {
        "/repo/.poe-code/config.json": `${JSON.stringify(
          {
            plan: { plan_directory: "~/.poe-code/docs/plans" }
          },
          null,
          2
        )}\n`,
        "/home/test/.poe-code/docs/plans/global.md": "# Global"
      })
    );

    multiselectMock.mockResolvedValue(["~/.poe-code/docs/plans/global.md"]);
    await withInteractiveStdin(() =>
      program.parseAsync(["node", "cli", "gaslight", "--agent", "claude-code"])
    );

    expect(multiselectMock).toHaveBeenCalledWith(
      expect.objectContaining({
        options: [
          { label: "~/.poe-code/docs/plans/global.md", value: "~/.poe-code/docs/plans/global.md" }
        ]
      })
    );
    expect(runGaslightMock).toHaveBeenCalledWith(
      expect.objectContaining({
        planPaths: ["~/.poe-code/docs/plans/global.md"],
        agent: "claude-code"
      })
    );
  });

  it("uses project plan directory over global plan directory", async () => {
    const prompts = vi.fn();
    const program = createProgram();
    registerGaslightCommand(
      program,
      await createContainer(prompts, vi.fn(), {
        "/home/test/.poe-code/config.json": `${JSON.stringify(
          {
            plan: { plan_directory: "~/.poe-code/docs/plans" }
          },
          null,
          2
        )}\n`,
        "/repo/.poe-code/config.json": `${JSON.stringify(
          {
            plan: { plan_directory: "project/plans" }
          },
          null,
          2
        )}\n`,
        "/home/test/.poe-code/docs/plans/global.md": "# Global",
        "/repo/project/plans/project.md": "# Project"
      })
    );

    multiselectMock.mockResolvedValue(["project/plans/project.md"]);
    await withInteractiveStdin(() =>
      program.parseAsync(["node", "cli", "gaslight", "--agent", "claude-code"])
    );

    expect(multiselectMock).toHaveBeenCalledWith(
      expect.objectContaining({
        options: [{ label: "project/plans/project.md", value: "project/plans/project.md" }]
      })
    );
    expect(runGaslightMock).toHaveBeenCalledWith(
      expect.objectContaining({
        planPaths: ["project/plans/project.md"],
        agent: "claude-code"
      })
    );
  });

  it("routes install as a subcommand instead of a plan path", async () => {
    const container = await createContainer();
    const program = createProgram();
    registerGaslightCommand(program, container);

    await program.parseAsync(["node", "cli", "--yes", "gaslight", "install", "--local"]);

    expect(runGaslightMock).not.toHaveBeenCalled();
    await expect(readFuseFile(container.fs, "/repo/.poe-code/gaslight.yaml").then(bytes => new TextDecoder().decode(bytes))).resolves.toContain(
      "prompt: Implement"
    );
  });

  it("scaffolds global config when installing globally", async () => {
    const container = await createContainer();
    const program = createProgram();
    registerGaslightCommand(program, container);

    await program.parseAsync(["node", "cli", "--yes", "gaslight", "install", "--global"]);

    await expect(
      readFuseFile(container.fs, "/home/test/.poe-code/gaslight.yaml").then(bytes => new TextDecoder().decode(bytes))
    ).resolves.toContain("followups:");
  });

  it("does not replace an existing config without --force", async () => {
    const container = await createContainer();
    await mkdirFusePath(container.fs, "/repo/.poe-code", { recursive: true });
    await writeFuseFile(container.fs, "/repo/.poe-code/gaslight.yaml", new TextEncoder().encode("prompt: Keep me\n"));
    const program = createProgram();
    registerGaslightCommand(program, container);

    await program.parseAsync(["node", "cli", "--yes", "gaslight", "install", "--local"]);

    await expect(readFuseFile(container.fs, "/repo/.poe-code/gaslight.yaml").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe(
      "prompt: Keep me\n"
    );
  });

  it("replaces an existing config with --force", async () => {
    const container = await createContainer();
    await mkdirFusePath(container.fs, "/repo/.poe-code", { recursive: true });
    await writeFuseFile(container.fs, "/repo/.poe-code/gaslight.yaml", new TextEncoder().encode("prompt: Replace me\n"));
    const program = createProgram();
    registerGaslightCommand(program, container);

    await program.parseAsync(["node", "cli", "--yes", "gaslight", "install", "--local", "--force"]);

    await expect(readFuseFile(container.fs, "/repo/.poe-code/gaslight.yaml").then(bytes => new TextDecoder().decode(bytes))).resolves.toContain(
      "prompt: Implement"
    );
  });

  it("reports a forced overwrite of an existing config and shows the diff", async () => {
    const logger = vi.fn();
    const container = await createContainer(vi.fn().mockResolvedValue({}), logger, {
      "/repo/.poe-code/gaslight.yaml": "prompt: Replace me\n"
    });
    const program = createProgram();
    registerGaslightCommand(program, container);

    await program.parseAsync(["node", "cli", "--yes", "gaslight", "install", "--local", "--force"]);

    const logs = logger.mock.calls.map(([message]) => String(message));
    expect(
      logs.some((message) => message.includes("Overwrite: /repo/.poe-code/gaslight.yaml"))
    ).toBe(true);
    expect(logs.some((message) => message.includes("prompt: Replace me"))).toBe(true);
    expect(logs.some((message) => message.includes("Create: /repo/.poe-code/gaslight.yaml"))).toBe(
      false
    );
  });

  it("previews a forced overwrite as an overwrite and leaves the config untouched", async () => {
    const logger = vi.fn();
    const container = await createContainer(vi.fn().mockResolvedValue({}), logger, {
      "/repo/.poe-code/gaslight.yaml": "prompt: Replace me\n"
    });
    const program = createProgram();
    registerGaslightCommand(program, container);

    await program.parseAsync([
      "node",
      "cli",
      "--yes",
      "--dry-run",
      "gaslight",
      "install",
      "--local",
      "--force"
    ]);

    await expect(readFuseFile(container.fs, "/repo/.poe-code/gaslight.yaml").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe(
      "prompt: Replace me\n"
    );
    const logs = logger.mock.calls.map(([message]) => String(message));
    expect(
      logs.some((message) => message.includes("Would overwrite: /repo/.poe-code/gaslight.yaml"))
    ).toBe(true);
    expect(logs.some((message) => message.includes("Would create"))).toBe(false);
  });

  it("rejects a symlinked local config directory when installing locally", async () => {
    const container = await createContainer();
    await mkdirFusePath(container.fs, "/outside", { recursive: true });
    await symlinkFusePath(container.fs, "/outside", "/repo/.poe-code");
    const program = createProgram();
    registerGaslightCommand(program, container);

    await expect(
      program.parseAsync(["node", "cli", "--yes", "gaslight", "install", "--local"])
    ).rejects.toThrow("Gaslight config directory cannot be a symbolic link: /repo/.poe-code");

    await expect(readFuseFile(container.fs, "/outside/gaslight.yaml").then(bytes => new TextDecoder().decode(bytes))).rejects.toMatchObject({
      code: "ENOENT"
    });
  });

  it("runs ingest without prompting when agent is provided", async () => {
    const prompts = vi.fn();
    const program = createProgram();
    registerGaslightCommand(program, await createContainer(prompts));

    await program.parseAsync([
      "node",
      "cli",
      "gaslight",
      "ingest",
      "--agent",
      "codex",
      "--model",
      "gpt-5",
      "--sources",
      "claude,codex",
      "--since",
      "7d",
      "--limit",
      "25",
      "--output",
      ".poe-code/test-gaslight.yaml",
      "--keep-data",
      ".poe-code/prompts.md",
      "--all-workspaces"
    ]);

    expect(prompts).not.toHaveBeenCalled();
    expect(ingestGaslightMock).toHaveBeenCalledWith(
      expect.objectContaining({
        analysisAgent: "codex",
        model: "gpt-5",
        sources: ["claude", "codex"],
        since: "7d",
        limit: 25,
        outputPath: ".poe-code/test-gaslight.yaml",
        keepDataPath: ".poe-code/prompts.md",
        allWorkspaces: true,
        cwd: "/repo",
        homeDir: "/home/test"
      })
    );
  });

  it("previews ingest counts without prompting or writing when --dry-run is passed", async () => {
    const prompts = vi.fn();
    const program = createProgram();
    registerGaslightCommand(program, await createContainer(prompts));

    await program.parseAsync(["node", "cli", "gaslight", "ingest", "--dry-run", "--limit", "25"]);

    expect(prompts).not.toHaveBeenCalled();
    expect(selectMock).not.toHaveBeenCalled();
    expect(ingestGaslightMock).toHaveBeenCalledWith(
      expect.objectContaining({
        analysisAgent: "claude-code",
        dryRun: true,
        limit: 25
      })
    );
  });

  it("reports what ingest would analyse and write on a single dry-run closing line", async () => {
    const logger = vi.fn();
    const program = createProgram();
    registerGaslightCommand(program, await createContainer(vi.fn(), logger));

    await program.parseAsync([
      "node",
      "cli",
      "gaslight",
      "ingest",
      "--agent",
      "codex",
      "--dry-run"
    ]);

    expect(outroMock).toHaveBeenCalledWith(
      "Would analyze 3 prompts from 2 traces with codex and write .poe-code/codex-gaslight.yaml"
    );
    expect(outroMock.mock.calls[0]?.[0]).not.toContain("\n");
  });

  it("honours the global --dry-run flag passed before the ingest command", async () => {
    const program = createProgram();
    registerGaslightCommand(program, await createContainer());

    await program.parseAsync([
      "node",
      "cli",
      "--dry-run",
      "gaslight",
      "ingest",
      "--agent",
      "codex"
    ]);

    expect(ingestGaslightMock).toHaveBeenCalledWith(expect.objectContaining({ dryRun: true }));
  });

  it("keeps gaslight ingest completion as a single closing line", async () => {
    const logger = vi.fn();
    const program = createProgram();
    registerGaslightCommand(program, await createContainer(vi.fn(), logger));

    await program.parseAsync([
      "node",
      "cli",
      "gaslight",
      "ingest",
      "--agent",
      "codex",
      "--model",
      "gpt-5"
    ]);

    expect(outroMock).toHaveBeenCalledWith("Wrote .poe-code/codex-gaslight.yaml");
    expect(outroMock.mock.calls[0]?.[0]).not.toContain("\n");
    expect(logger).not.toHaveBeenCalledWith(expect.stringContaining("Extracted"));
    expect(logger).not.toHaveBeenCalledWith(expect.stringContaining("Analysis input"));
  });

  it("reports kept gaslight ingest data before the closing line", async () => {
    const logger = vi.fn();
    const program = createProgram();
    registerGaslightCommand(program, await createContainer(vi.fn(), logger));

    await program.parseAsync([
      "node",
      "cli",
      "gaslight",
      "ingest",
      "--agent",
      "codex",
      "--model",
      "gpt-5",
      "--keep-data",
      ".poe-code/prompts.md"
    ]);

    expect(logger).toHaveBeenCalledWith("Analysis input: /tmp/prompts.md");
    expect(outroMock).toHaveBeenCalledWith("Wrote .poe-code/codex-gaslight.yaml");
  });
  it("retains the admitted config directory if its pathname is replaced during install", async () => {
    const container = await createContainer(vi.fn(), vi.fn(), {
      "/repo/.poe-code/gaslight.yaml": "prompt: old\n",
      "/outside/gaslight.yaml": "private"
    });
    const fs = container.fs, lookup = fs.lookup.bind(fs);
    let swapped = false;
    vi.spyOn(fs, "lookup").mockImplementation(async (parent, name, options) => {
      const entry = await lookup(parent, name, options);
      if (!swapped && new TextDecoder().decode(name) === ".poe-code") {
        swapped = true;
        await fs.rename!(parent, name, parent, new TextEncoder().encode("retained"));
        await fs.symlink!(parent, name, new TextEncoder().encode("/outside"));
      }
      return entry;
    });
    const program = createProgram();
    registerGaslightCommand(program, container);
    await program.parseAsync(["node", "cli", "--yes", "gaslight", "install", "--local", "--force"]);
    expect(swapped).toBe(true);
    expect(new TextDecoder().decode(await readFuseFile(fs, "/repo/retained/gaslight.yaml"))).toContain("prompt: Implement");
    expect(new TextDecoder().decode(await readFuseFile(fs, "/outside/gaslight.yaml"))).toBe("private");
  });

});
