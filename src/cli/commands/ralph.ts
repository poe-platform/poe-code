import { openFuseFile, readFuseFile, renameFusePath, resolveFuseParent } from "@poe-code/safe-fs/runtime-core";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { Command } from "commander";
import {
  cancel,
  isCancel,
  promptText,
  select,
  text as designText
} from "toolcraft-design";
import {
  resolveAgentId,
  parseAgentSpecifier,
  formatAgentSpecifier,
  allAgents
} from "@poe-code/agent-defs";
import { createHarnessDashboard, createRunQueue, formatRunQueueSummary, mapSourcePathIntoWorktree, resolveLoopAgent, resolveWorkflowPath } from "@poe-code/agent-harness-tools";
import { createDashboardAgentRunner } from "@poe-code/agent-spawn";
import {
  discoverDocs,
  createRalphDashboardCallbacks,
  parseFrontmatter,
  writeFrontmatter,
  type RalphFrontmatter
} from "@poe-code/ralph";
import { isFrontmatterKindError } from "@poe-code/frontmatter";
import {
  readMergedDocument,
  readMergedDocumentReadonly,
  resolveScope
} from "@poe-code/poe-code-config/core";
import type { CliContainer } from "../container.js";
import { ralphConfigScope, planConfigScope } from "../../services/config.js";
import { ValidationError } from "../errors.js";
import {
  createExecutionResources,
  requireInteractiveStdin,
  resolveCommandFlags,
  resolveDefaultAgent
} from "./shared.js";
import { dashboardTuiDescription } from "./help-guidance.js";
import { isDecimalIntegerLiteral } from "./decimal-integer.js";
import {
  runRalph as sdkRunRalph,
  runRalphSequence as sdkRunRalphSequence,
  type RalphRunOptions,
  type RalphSequenceOptions,
  type RalphSequenceResult
} from "../../sdk/ralph.js";
import { spawn as sdkSpawn } from "../../sdk/spawn.js";
import {
  formatDashboardDuration,
  registerDashboardQuitCommands,
  shouldUseInteractiveDashboard
} from "./dashboard-loop-shared.js";
import {
  addRuntimeOptions,
  pickRuntimeOptions,
  type RuntimeCliOptions
} from "./runtime-options.js";
import { BytePath, type FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { addWorktreeOptions, pickWorktreeOptions } from "./worktree-options.js";

const DEFAULT_RALPH_AGENT = "claude-code";
const DEFAULT_RALPH_ITERATIONS = 3;

type RalphDashboardRunOptions = {
  agent: string | string[];
  cwd: string;
  container: CliContainer;
  runOptions: RalphSequenceOptions;
  runtimeOptions: RuntimeCliOptions;
};

function formatRalphAgentSummary(agent: string | string[]): string {
  return Array.isArray(agent) ? agent.join(", ") : agent;
}

function formatRalphConfigSummary(options: {
  agent: string | string[];
  docPath: string;
  cwd: string;
  maxIterations: number;
}): string {
  return [
    `Agent: ${formatRalphAgentSummary(options.agent)}`,
    `Iterations: ${options.maxIterations}`,
    `Cwd: ${options.cwd}`,
    `Doc: ${options.docPath}`
  ].join(" · ");
}

async function runRalphWithDashboard(options: RalphDashboardRunOptions): Promise<RalphSequenceResult> {
  const queue = createRunQueue({ plans: options.runOptions.docs ?? [], afterEachPlan: options.runOptions.afterEachPlan, cwd: options.cwd });
  let activeCwd = options.cwd;
  const view = createHarnessDashboard({
    title: "Ralph", agent: formatRalphAgentSummary(options.agent), cwd: activeCwd, queue,
    async validatePlan(input) {
      const plan = mapSourcePathIntoWorktree(options.cwd, input, activeCwd);
      const absolute = resolveWorkflowPath(plan, activeCwd, options.container.env.homeDir);
      const content = await readFuseFile(options.container.fs, absolute).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes));
      parseFrontmatter(content);
      return plan;
    }
  });
  const abortController = new AbortController();
  let finishCleanup!: () => void;
  const cleanupComplete = new Promise<void>((resolve) => { finishCleanup = resolve; });
  const requestCancellation = () => {
    abortController.abort();
    view.updateRun({ phase: "Cancelling", activity: undefined });
  };
  registerDashboardQuitCommands({ dashboard: view.dashboard, abortController, requestCancellation, cleanupComplete });
  const runAgent = createDashboardAgentRunner({
    spawn: sdkSpawn, onOutput: view.dashboard.appendOutput,
    onActivity: (activity) => view.updateRun({ activity }), onUsage: view.addUsage,
    maxTimeoutRetries: 3
  });
  view.start();
  process.on("SIGINT", requestCancellation);
  process.on("SIGTERM", requestCancellation);
  try {
    return await sdkRunRalphSequence({
      ...options.runOptions, docs: undefined, afterEachPlan: undefined, queue,
      signal: abortController.signal,
      ...createRalphDashboardCallbacks(view),
      runAgent: (input) => {
        activeCwd = input.cwd;
        view.updateRun({ cwd: activeCwd, agent: input.agent, model: input.model });
        return runAgent({ ...input, ...options.runtimeOptions });
      }
    });
  } finally {
    process.off("SIGINT", requestCancellation);
    process.off("SIGTERM", requestCancellation);
    view.dispose();
    finishCleanup();
  }
}

function resolveRalphAgent(value: string | undefined, sourceLabel = "agent"): string {
  if (!value || value.trim().length === 0) {
    return DEFAULT_RALPH_AGENT;
  }

  const specifier = parseAgentSpecifier(value.trim());
  const resolved = resolveAgentId(specifier.agent);
  if (!resolved) {
    const supported = allAgents.map((a) => a.id).join(", ");
    throw new ValidationError(
      `Unsupported ${sourceLabel}: ${specifier.agent}. Supported agents: ${supported}`
    );
  }

  return formatAgentSpecifier({ agent: resolved, model: specifier.model });
}

function parsePositiveInt(value: string | undefined, fieldName: string): number | undefined {
  if (value == null) {
    return undefined;
  }

  const normalized = value.trim();
  const parsed = Number.parseInt(normalized, 10);
  if (!isDecimalIntegerLiteral(normalized) || !Number.isFinite(parsed) || parsed < 1) {
    throw new ValidationError(`Invalid ${fieldName} "${value}". Expected a positive integer.`);
  }

  return parsed;
}

function normalizeConfiguredIterations(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : undefined;
}

function resolveAbsoluteDocPath(container: CliContainer, docPath: string): string {
  if (docPath.startsWith("~/")) {
    return path.join(container.env.homeDir, docPath.slice(2));
  }

  return path.isAbsolute(docPath) ? docPath : path.resolve(container.env.cwd, docPath);
}

async function resolveRalphCommandConfig(
  container: CliContainer,
  options: { readOnly?: boolean } = {}
): Promise<{
  archive: boolean;
  planDirectory: string;
  tui: boolean;
}> {
  const readConfig = options.readOnly ? readMergedDocumentReadonly : readMergedDocument;
  const configDoc = await readConfig(
    container.fs,
    container.env.configPath,
    container.env.projectConfigPath
  );
  const ralphConfig = resolveScope(
    ralphConfigScope.schema,
    configDoc[ralphConfigScope.scope],
    container.env.variables
  );
  const planConfig = resolveScope(
    planConfigScope.schema,
    configDoc[planConfigScope.scope],
    container.env.variables
  );
  return {
    archive: ralphConfig["auto-archive"] === true,
    planDirectory: planConfig.plan_directory,
    tui: ralphConfig.tui === true
  };
}

function formatDocHint(frontmatter: RalphFrontmatter): string | undefined {
  const parts: string[] = [];

  if (frontmatter.agent !== undefined) {
    const agents = Array.isArray(frontmatter.agent) ? frontmatter.agent : [frontmatter.agent];
    if (agents.length > 0) {
      parts.push(agents.join(", "));
    }
  }

  if (frontmatter.iterations !== undefined) {
    parts.push(`×${frontmatter.iterations}`);
  }

  if (frontmatter.status.state !== "open" || frontmatter.status.iteration > 0) {
    parts.push(`${frontmatter.status.state} ${frontmatter.status.iteration}`);
  }

  return parts.length > 0 ? parts.join(" · ") : undefined;
}

async function readDocHint(container: CliContainer, docPath: string): Promise<string | undefined> {
  const absolutePath = resolveAbsoluteDocPath(container, docPath);
  try {
    const content = await readFuseFile(container.fs, absolutePath).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes));
    const { data } = parseFrontmatter(content);
    return formatDocHint(data);
  } catch {
    return undefined;
  }
}

async function writeTextFileAtomically(
  fs: FuseFileSystem,
  filePath: string,
  content: string
): Promise<void> {
  const parent = await resolveFuseParent(fs, filePath);
  const target = new BytePath(parent.name);
  const staged = new BytePath(new TextEncoder().encode(`${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`));
  let failed = false;
  try {
    const file = await openFuseFile(fs, staged, {
      flag: "wx", root: parent.ino, writeOperation: "write", ownCleanup: (await fs.getattr(parent.ino)).treeCleanup === true
    });
    try {
      const bytes = new TextEncoder().encode(content);
      for (let offset = 0; offset < bytes.length;) {
        const chunk = bytes.subarray(offset, offset + 65536);
        const count = await fs.write!(file.ino, file.fh, BigInt(offset), chunk);
        if (!Number.isSafeInteger(count) || count <= 0 || count > chunk.length) throw new Error("Invalid scaffold write count.");
        offset += count;
      }
      await fs.flush?.(file.ino, file.fh);
      await file.release();
      await renameFusePath(fs, staged, target, { root: parent.ino });
    } catch (error) {
      failed = true;
      await file.cleanup?.remove().catch(() => undefined);
      throw error;
    } finally {
      await Promise.allSettled([file.cleanup?.close(), file.release()]).then(results => {
        if (!failed) {
          const failure = results.find(result => result.status === "rejected");
          if (failure?.status === "rejected") throw failure.reason;
        }
      });
    }
  } catch (error) { failed = true; throw error; }
  finally { await parent.forget().catch(error => { if (!failed) throw error; }); }
}

async function resolveDocPath(options: {
  container: CliContainer;
  program: Command;
  providedDoc?: string;
  planDirectory: string;
}): Promise<string | null> {
  if (options.providedDoc && options.providedDoc.trim().length > 0) {
    return options.providedDoc.trim();
  }

  const docs = await discoverDocs({
    cwd: options.container.env.cwd,
    homeDir: options.container.env.homeDir,
    planDirectory: options.planDirectory
  });
  if (docs.length === 0) {
    throw new ValidationError(
      `No Ralph doc (kind: ralph) found under ${options.planDirectory}. Pass a doc path, or turn an existing markdown doc into one with \`poe-code ralph init <doc>\`.`
    );
  }

  const flags = resolveCommandFlags(options.program);
  if (flags.assumeYes) {
    return docs[0]!.path;
  }

  requireInteractiveStdin(
    "Ralph doc selection requires a doc path or --yes when running without an interactive TTY."
  );

  const hints = await Promise.all(docs.map((doc) => readDocHint(options.container, doc.path)));

  const selected = await select({
    message: "Select the Ralph markdown doc to run:",
    options: docs.map((doc, index) => ({
      label: designText.selectLabel(doc.displayPath, hints[index]),
      value: doc.path
    }))
  });
  if (isCancel(selected)) {
    cancel("Ralph run cancelled.");
    return null;
  }

  return typeof selected === "string" ? selected : null;
}

async function readRalphDoc(
  container: CliContainer,
  docPath: string,
  options: { adoptForeignKind?: boolean } = {}
): Promise<{
  absolutePath: string;
  body: string;
  data: RalphFrontmatter;
}> {
  const absolutePath = resolveAbsoluteDocPath(container, docPath);

  let content: string;
  try {
    content = await readFuseFile(container.fs, absolutePath).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes));
  } catch {
    throw new ValidationError(`Ralph doc not found: ${docPath}`);
  }

  try {
    const parsed = parseFrontmatter(content, options);
    return {
      absolutePath,
      body: parsed.body,
      data: parsed.data
    };
  } catch (error) {
    if (isFrontmatterKindError(error)) {
      throw new ValidationError(
        `Found ${docPath} but kind is "${error.foundKind}", expected "${error.expectedKind}". Run \`poe-code ralph init ${docPath}\` to write Ralph frontmatter into it.`
      );
    }

    throw new ValidationError(
      `Invalid Ralph doc ${docPath}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

function resolveConfiguredAgents(value: RalphFrontmatter["agent"]): string | string[] | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value === "string") {
    return resolveRalphAgent(value, "frontmatter agent");
  }

  if (value.length === 0) {
    throw new ValidationError("Frontmatter agent array must not be empty.");
  }

  return value.map((entry) => resolveRalphAgent(entry, "frontmatter agent"));
}

async function promptForAgent(container: CliContainer, program: Command): Promise<string | null> {
  const flags = resolveCommandFlags(program);
  if (!flags.assumeYes) {
    requireInteractiveStdin(
      "Ralph agent selection requires --agent or --yes when running without an interactive TTY."
    );
  }

  const selectedAgent = await resolveLoopAgent({
    configuredDefaultAgent: await resolveDefaultAgent(container, { readOnly: flags.dryRun }),
    assumeYes: flags.assumeYes,
    fallbackAgent: DEFAULT_RALPH_AGENT,
    message: "Select agent to run Ralph with:",
    select,
    isCancel
  });
  if ("cancelled" in selectedAgent) {
    cancel("Ralph run cancelled.");
    return null;
  }

  return resolveRalphAgent(selectedAgent.agent);
}

async function resolveRunAgent(options: {
  container: CliContainer;
  program: Command;
  providedAgent?: string;
  frontmatterAgent?: RalphFrontmatter["agent"];
}): Promise<string | string[] | null> {
  const configured = resolveConfiguredAgents(options.frontmatterAgent);
  if (Array.isArray(configured)) {
    if (options.providedAgent?.trim()) {
      return resolveRalphAgent(options.providedAgent);
    }
    return configured;
  }

  const flags = resolveCommandFlags(options.program);
  if (!flags.assumeYes && options.providedAgent === undefined && configured === undefined) {
    requireInteractiveStdin(
      "Ralph agent selection requires --agent, frontmatter agent, or --yes when running without an interactive TTY."
    );
  }

  try {
    const selectedAgent = await resolveLoopAgent({
      providedAgent: options.providedAgent,
      frontmatterAgent: configured,
      configuredDefaultAgent: await resolveDefaultAgent(options.container, {
        readOnly: flags.dryRun
      }),
      assumeYes: flags.assumeYes,
      fallbackAgent: DEFAULT_RALPH_AGENT,
      message: "Select agent to run Ralph with:",
      select,
      isCancel
    });
    if ("cancelled" in selectedAgent) {
      cancel("Ralph run cancelled.");
      return null;
    }

    return resolveRalphAgent(selectedAgent.agent);
  } catch (error) {
    if (options.providedAgent) {
      return resolveRalphAgent(options.providedAgent);
    }

    if (typeof configured === "string") {
      return resolveRalphAgent(configured, "frontmatter agent");
    }

    throw error;
  }
}

async function resolveRunIterations(options: {
  program: Command;
  providedIterations?: string;
  frontmatterIterations?: number;
}): Promise<number | null> {
  const explicitIterations = parsePositiveInt(options.providedIterations, "iterations");
  if (explicitIterations != null) {
    return explicitIterations;
  }

  const configuredIterations = normalizeConfiguredIterations(options.frontmatterIterations);
  if (configuredIterations != null) {
    return configuredIterations;
  }

  const flags = resolveCommandFlags(options.program);
  if (flags.assumeYes) {
    return DEFAULT_RALPH_ITERATIONS;
  }

  requireInteractiveStdin(
    "Ralph iteration selection requires --iterations, frontmatter iterations, or --yes when running without an interactive TTY."
  );

  const entered = await promptText({
    message: "How many Ralph iterations should run?"
  });
  if (isCancel(entered)) {
    cancel("Ralph run cancelled.");
    return null;
  }

  return (
    parsePositiveInt(typeof entered === "string" ? entered.trim() : undefined, "iterations") ?? null
  );
}

async function resolveInitAgent(options: {
  container: CliContainer;
  program: Command;
  providedAgent?: string;
}): Promise<string | null> {
  if (options.providedAgent) {
    return resolveRalphAgent(options.providedAgent);
  }

  return promptForAgent(options.container, options.program);
}

async function resolveInitIterations(options: {
  program: Command;
  providedIterations?: string;
}): Promise<number | null> {
  const explicitIterations = parsePositiveInt(options.providedIterations, "iterations");
  if (explicitIterations != null) {
    return explicitIterations;
  }

  const flags = resolveCommandFlags(options.program);
  if (flags.assumeYes) {
    return DEFAULT_RALPH_ITERATIONS;
  }

  requireInteractiveStdin(
    "Ralph iteration selection requires --iterations or --yes when running without an interactive TTY."
  );

  const entered = await promptText({
    message: "How many Ralph iterations should run?"
  });
  if (isCancel(entered)) {
    cancel("Ralph init cancelled.");
    return null;
  }

  return (
    parsePositiveInt(typeof entered === "string" ? entered.trim() : undefined, "iterations") ?? null
  );
}

function formatCurrentConfig(frontmatter: RalphFrontmatter): string | null {
  if (frontmatter.agent === undefined && frontmatter.iterations === undefined) {
    return null;
  }

  const items: string[] = [];
  if (frontmatter.iterations !== undefined) {
    items.push(String(frontmatter.iterations));
  }

  const agentList = expandAgentList(frontmatter.agent, frontmatter.iterations);
  if (agentList.length > 0) {
    items.push(...agentList);
  }

  return items.length > 0 ? `Current: ${items.join(", ")}` : null;
}

function validateRalphDoc(frontmatter: RalphFrontmatter): string[] {
  const errors: string[] = [];

  if (frontmatter.agent === undefined) {
    errors.push("Missing required field: agent");
  }

  if (frontmatter.iterations === undefined) {
    errors.push("Missing required field: iterations");
  }

  return errors;
}

function expandAgentList(
  agent: RalphFrontmatter["agent"],
  iterations: number | undefined
): string[] {
  if (agent === undefined) {
    return [];
  }

  if (typeof agent === "string") {
    const count = normalizeConfiguredIterations(iterations) ?? 1;
    return Array.from({ length: count }, () => agent);
  }

  if (agent.length === 0) {
    return [];
  }

  const count = normalizeConfiguredIterations(iterations) ?? agent.length;
  return Array.from({ length: count }, (_, index) => agent[index % agent.length]!);
}

export function registerRalphCommand(program: Command, container: CliContainer): void {
  const ralph = program
    .command("ralph")
    .description("Run a simple iterative markdown loop.")
    .addHelpCommand(false);

  ralph
    .command("init")
    .description("Write Ralph config into an existing markdown doc frontmatter.")
    .argument("[doc]", "Markdown doc path")
    .option("--agent <name>", "Agent to write into frontmatter")
    .option("--iterations <n>", "Number of iterations to write into frontmatter")
    .action(async function (this: Command, docArg?: string) {
      const flags = resolveCommandFlags(program);
      const resources = createExecutionResources(container, flags, "ralph:init");
      const options = this.opts<{
        agent?: string;
        iterations?: string;
      }>();

      resources.logger.intro("ralph init");

      try {
        const commandConfig = await resolveRalphCommandConfig(container, {
          readOnly: flags.dryRun
        });
        const docPath = await resolveDocPath({
          container,
          program,
          providedDoc: docArg,
          planDirectory: commandConfig.planDirectory
        });
        if (!docPath) {
          return;
        }

        const doc = await readRalphDoc(container, docPath, { adoptForeignKind: true });
        const currentConfig = formatCurrentConfig(doc.data);
        if (!options.agent && !options.iterations && !flags.assumeYes && currentConfig) {
          resources.logger.info(currentConfig);
        }

        const agent = await resolveInitAgent({
          container,
          program,
          providedAgent: options.agent
        });
        if (!agent) {
          return;
        }

        const iterations = await resolveInitIterations({
          program,
          providedIterations: options.iterations
        });
        if (iterations == null) {
          return;
        }

        const updated = writeFrontmatter(
          {
            agent,
            iterations,
            status: {
              state: doc.data.status.state,
              iteration: doc.data.status.iteration
            }
          },
          doc.body
        );
        await writeTextFileAtomically(resources.context.fs, doc.absolutePath, updated);

        resources.logger.resolved(
          "Initialized Ralph config",
          `Doc: ${docPath}\n   Agent: ${agent}\n   Iterations: ${iterations}`
        );
        resources.context.complete({
          success: "Ralph config saved.",
          dry: "Dry run: would save Ralph config."
        });
      } finally {
        resources.context.finalize();
      }
    });

  ralph
    .command("validate")
    .description("Validate a Ralph doc without running it.")
    .argument("[doc]", "Markdown doc path")
    .action(async function (this: Command, docArg?: string) {
      const flags = resolveCommandFlags(program);
      const resources = createExecutionResources(container, flags, "ralph:validate");

      try {
        resources.logger.intro("ralph validate");

        const commandConfig = await resolveRalphCommandConfig(container, {
          readOnly: flags.dryRun
        });
        const docPath = await resolveDocPath({
          container,
          program,
          providedDoc: docArg,
          planDirectory: commandConfig.planDirectory
        });
        if (!docPath) {
          return;
        }

        const doc = await readRalphDoc(container, docPath);
        const errors = validateRalphDoc(doc.data);

        if (errors.length > 0) {
          for (const error of errors) {
            resources.logger.error(error);
          }
          throw new ValidationError(
            `Ralph doc has ${errors.length} validation error${errors.length === 1 ? "" : "s"}.`
          );
        }

        const agent = resolveConfiguredAgents(doc.data.agent)!;

        resources.logger.resolved("Doc", docPath);
        resources.logger.resolved("Agent", formatRalphAgentSummary(agent));
        resources.logger.resolved("Iterations", String(doc.data.iterations));
        resources.logger.resolved(
          "Status",
          `${doc.data.status.state} (iteration ${doc.data.status.iteration})`
        );
        resources.logger.success("Ralph doc is valid.");
      } finally {
        resources.context.finalize();
      }
    });

  const run = ralph
    .command("run")
    .description("Run the selected markdown doc through repeated agent iterations.")
    .argument("[docs...]", "Markdown doc paths to run sequentially")
    .option("--agent <name>", "Override the agent from frontmatter")
    .option("--iterations <n>", "Override iterations from frontmatter")
    .option("-C, --cwd <path>", "Working directory for the Ralph agent loop")
    .option("--archive", "Archive the doc after successful completion")
    .option("--no-archive", "Leave the completed doc in place")
    .option("--after-plan <message>", "Queue a message after every plan (repeatable)", (value: string, previous: string[]) => [...previous, value], [])
    .option("--tui", dashboardTuiDescription("Ralph"))
    .option("--no-tui", "Disable the live dashboard for this Ralph run");

  addRuntimeOptions(addWorktreeOptions(run)).action(async function (
    this: Command,
    docArgs: string[]
  ) {
    const flags = resolveCommandFlags(program);
    const resources = createExecutionResources(container, flags, "ralph:run");
    const options = this.opts<
      {
        agent?: string;
        iterations?: string;
        afterPlan?: string[];
        cwd?: string;
        archive?: boolean;
        tui?: boolean;
        worktree?: boolean;
      } & RuntimeCliOptions
    >();
    const runtimeOptions = pickRuntimeOptions(options);

    resources.logger.intro("ralph run");

    try {
      const commandConfig = await resolveRalphCommandConfig(container, { readOnly: flags.dryRun });
      const providedDocs: Array<string | undefined> = docArgs.length > 0 ? docArgs : [undefined];
      const prepared: RalphRunOptions[] = [];
      for (const docArg of providedDocs) {
        const docPath = await resolveDocPath({
          container,
          program,
          providedDoc: docArg,
          planDirectory: commandConfig.planDirectory
        });
        if (!docPath) {
          return;
        }

        const doc = await readRalphDoc(container, docPath);
        const agent = await resolveRunAgent({
          container,
          program,
          providedAgent: options.agent,
          frontmatterAgent: doc.data.agent
        });
        if (!agent) {
          return;
        }

        const maxIterations = await resolveRunIterations({
          program,
          providedIterations: options.iterations,
          frontmatterIterations: doc.data.iterations
        });
        if (maxIterations == null) {
          return;
        }

        const runCwd = options.cwd
          ? path.resolve(container.env.cwd, options.cwd)
          : container.env.cwd;

        const runOptions: RalphRunOptions = {
          agent,
          cwd: runCwd,
          homeDir: container.env.homeDir,
          docPath,
          maxIterations,
          archive: options.archive ?? commandConfig.archive,
          runtimeConfigCwd: container.env.cwd,
          worktree: pickWorktreeOptions(options as Record<string, unknown>),
          ...runtimeOptions
        };
        if (flags.dryRun) {
          resources.logger.dryRun(
            `Dry run: would run Ralph with ${formatRalphConfigSummary({ agent, docPath, cwd: runCwd, maxIterations })}.`
          );
          continue;
        }
        prepared.push(runOptions);
      }
      if (flags.dryRun || prepared.length === 0) {
        if (options.afterPlan?.length) resources.logger.dryRun(`After every plan: ${options.afterPlan.join(" → ")}`);
        return;
      }
      const first = prepared[0]!;
      const sequenceOptions: RalphSequenceOptions = {
        ...first,
        docs: prepared.map((entry) => entry.docPath),
        afterEachPlan: options.afterPlan,
        runPlan(input) {
          const configured = prepared.find((entry) => mapSourcePathIntoWorktree(first.cwd, entry.docPath, input.cwd) === input.docPath);
          return sdkRunRalph({
            ...input,
            ...(configured ? { agent: configured.agent, maxIterations: configured.maxIterations } : {}),
            worktree: false
          });
        },
        onIterationStart(iteration, total, currentAgent) {
          resources.logger.info(`Iteration ${iteration}/${total} (${currentAgent})`);
        },
        onIterationComplete(iteration, durationMs, success) {
          resources.logger.info(`Iteration ${iteration} ${success ? "done" : "failed"} in ${formatDashboardDuration(durationMs)}`);
        }
      };
      const result = shouldUseInteractiveDashboard(options.tui ?? commandConfig.tui)
        ? await runRalphWithDashboard({
            agent: first.agent!, cwd: first.cwd, container,
            runOptions: sequenceOptions, runtimeOptions
          })
        : await sdkRunRalphSequence(sequenceOptions);
      for (const plan of result.plans) {
        resources.logger.info(`${plan.docPath} · ${plan.iterationsCompleted} iteration${plan.iterationsCompleted === 1 ? "" : "s"} · ${formatDashboardDuration(plan.totalDurationMs)}`);
      }
      if (result.queue.items.length > 1) resources.logger.resolved("Queue", formatRunQueueSummary(result.queue));
      if (result.status === "cancelled") {
        process.exitCode = 130;
        resources.logger.warn("Ralph run cancelled.");
      } else if (result.status === "failed") {
        process.exitCode = 1;
        resources.logger.error("Agent run failed.");
      } else {
        resources.logger.success("Ralph run finished.");
      }
    } finally {
      resources.context.finalize();
    }
  });
}
