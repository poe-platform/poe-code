import { createConfigTransaction } from "@poe-code/config-mutations";
import type { Command } from "commander";
import { setHelpGuidance } from "./help-guidance.js";
import type { AgentDefinition } from "@poe-code/agent-defs";
import type { CliContainer } from "../container.js";
import { resolveApiShape, type ApiShapeId, type AuthProvider } from "@poe-code/providers";
import {
  buildProviderContext,
  createExecutionResources,
  createSecretPrompter,
  formatServiceList,
  listServiceNames,
  resolveAssumedDefaultAgent,
  resolveCommandFlags,
  resolveAgentDefinition,
  resolveServiceAdapter,
  applyIsolatedConfiguration,
  type CommandFlags
} from "./shared.js";
import { loadConfiguredServices, saveConfiguredService } from "../../services/config.js";
import { OperationCancelledError, ValidationError } from "../errors.js";
import { requireNonEmpty } from "../options.js";
import {
  combineMutationObservers,
  createMutationReporter
} from "../../services/mutation-events.js";
import type { MutationObservers } from "@poe-code/config-mutations";
import type { CommandContext } from "../context.js";
import { createConfigurePayload } from "./configure-payload.js";

const serviceSelectionPrompt = (action: string) => `Pick a tool to ${action}:`;
const apiShapeLabels: Record<ApiShapeId, string> = {
  "openai-chat-completions": "chat-completions",
  "openai-responses": "responses",
  "anthropic-messages": "messages",
  "google-generations": "generations"
};

export interface ConfigureCommandOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  reasoningEffort?: string;
  provider?: string;
  shapeBaseUrl?: string[];
  skipIfConfigured?: boolean;
}

export function registerConfigureCommand(program: Command, container: CliContainer): Command {
  const serviceNames = listServiceNames(
    container.registry.list().filter((service) => service.supportsConfigure !== false)
  );
  const serviceDescription = `Tool to configure${formatServiceList(serviceNames)}`;
  const configureCommand = program
    .command("configure")
    .alias("c")
    .description("Configure developer tooling for Poe API.")
    .argument("[agent]", serviceDescription)
    .option("-y, --yes", "Accept defaults, skip prompts")
    .option("--api-key <key>", "Poe API key")
    .option("--base-url <url>", "Base URL for the resolved provider API shape")
    .option("--reasoning-effort <level>", "Reasoning effort level")
    .option("--provider <id>", "Provider to use for this agent")
    .option(
      "--shape-base-url <shape-id>=<url>",
      "Override --base-url for a single provider API shape, e.g. --shape-base-url anthropic-messages=https://gateway.example/anthropic. Repeatable; passing an unknown shape id lists the shapes the provider exposes.",
      collectRepeatedOption
    )
    .option("--skip-if-configured", "Exit without writes when current config already matches")
    .action(
      async (service: string | undefined, options: ConfigureCommandOptions, command: Command) => {
        const resolved = await resolveServiceArgument(command, container, service, {
          action: "configure"
        });
        await executeConfigure(command, container, resolved, options);
      }
    );

  setHelpGuidance(configureCommand, {
    examples: [
      "poe-code configure",
      "poe-code configure codex --reasoning-effort medium --yes",
      "poe-code configure claude --dry-run",
      "poe-code configure claude --skip-if-configured --yes"
    ],
    notes: [
      "Omit the agent to pick an agent interactively; --yes accepts configuration defaults.",
      "--dry-run reports the planned config changes without writing them."
    ]
  });

  return configureCommand;
}

function collectRepeatedOption(value: string, previous: string[] | undefined): string[] {
  return [...(previous ?? []), value];
}

export async function executeConfigure(
  program: Command,
  container: CliContainer,
  service: string,
  options: ConfigureCommandOptions
): Promise<void> {
  const adapter = resolveServiceAdapter(container, service);
  if (adapter.supportsConfigure === false) {
    throw new Error(`${adapter.label} is spawn-only and does not support configure.`);
  }
  const canonicalService = adapter.name;
  const flags = resolveCommandFlags(program);
  const resources = createExecutionResources(container, flags, `configure:${canonicalService}`);

  resources.logger.intro(`configure ${canonicalService}`);

  if (options.apiKey !== undefined) {
    requireNonEmpty(options.apiKey, "--api-key");
  }
  if (options.model !== undefined) {
    requireNonEmpty(options.model, "--model");
  }

  if (options.skipIfConfigured === true) {
    const configured = await loadConfiguredServices({
      fs: container.fs,
      filePath: container.env.configPath,
      projectFilePath: container.env.projectConfigPath,
      readOnly: flags.dryRun
    });
    if (Object.prototype.hasOwnProperty.call(configured, canonicalService)) {
      resources.context.complete({
        success: `${adapter.label} is already configured.`,
        dry: `Dry run: ${adapter.label} is already configured.`
      });
      resources.context.finalize();
      return;
    }
  }

  const providerId =
    adapter.requiresProvider === false
      ? undefined
      : await resolveProvider(
          resolveAgentDefinition(canonicalService) ?? { id: canonicalService },
          options,
          container,
          flags
        );

  const providerContext = buildProviderContext(container, adapter, resources);

  const payload = await createConfigurePayload({
    container,
    flags,
    options,
    context: providerContext,
    adapter,
    logger: resources.logger,
    providerId
  });

  await container.registry.invoke(canonicalService, "configure", async (entry) => {
    if (!entry.configure) {
      throw new Error(`Agent "${canonicalService}" does not support configure.`);
    }

    const tracker = createMutationTracker();
    const mutationLogger = createMutationReporter(resources.logger);
    const observers = combineMutationObservers(tracker.observers, mutationLogger);
    const isolated = adapter.isolatedEnv;
    const transaction =
      !flags.dryRun && providerContext.command.fs.publish && isolated && isolated.requiresConfig !== false
        ? createConfigTransaction(providerContext.command.fs)
        : undefined;
    let transactionFailed = false;
    try {
      const executionCommand = transaction
        ? createSilentDryRunCommand(providerContext.command, transaction.fs)
        : providerContext.command;
      const executionProviderContext = transaction
        ? { ...providerContext, command: executionCommand }
        : providerContext;
      let stagedCredentialFallback:
        | { providerId: string; credential: string; previousCredential?: string }
        | undefined;

      await entry.configure(
        {
          fs: executionCommand.fs,
          env: providerContext.env,
          command: executionCommand,
          options: payload
        },
        observers
          ? {
              observers
            }
          : undefined
      );

      if (!flags.dryRun) {
        const configuredPayload = payload as {
          model?: unknown;
          reasoningEffort?: unknown;
          provider?: { credential?: unknown };
        };
        await saveConfiguredService({
          fs: executionCommand.fs,
          filePath: providerContext.env.configPath,
          projectFilePath: providerContext.env.projectConfigPath,
          service: canonicalService,
          metadata: {
            files: tracker.files(),
            provider: providerId ?? "none",
            model:
              typeof configuredPayload.model === "string" ? configuredPayload.model : undefined,
            reasoningEffort:
              typeof configuredPayload.reasoningEffort === "string"
                ? configuredPayload.reasoningEffort
                : undefined,
            baseUrl: options.baseUrl,
            shapeBaseUrl: options.shapeBaseUrl
          }
        });

        if (transaction && providerId && options.apiKey !== undefined) {
          const store = container.createPreviewProviderStore(providerId, transaction.fs);
          const credential = configuredPayload.provider?.credential;
          if (store && typeof credential === "string") {
            await store.set(credential);
          } else if (typeof credential === "string") {
            stagedCredentialFallback = {
              providerId,
              credential,
              previousCredential: await container.providerRegistry
                .resolveCredential(providerId, {}, { envVars: {} })
                .catch(() => undefined)
            };
          }
        }
      }

      if (isolated && isolated.requiresConfig !== false) {
        const isolatedTracker = createMutationTracker();
        const isolatedLogger = createMutationReporter(resources.logger);
        const isolatedObservers = combineMutationObservers(
          isolatedTracker.observers,
          isolatedLogger
        );
        await applyIsolatedConfiguration({
          adapter: entry,
          providerContext: executionProviderContext,
          payload,
          isolated,
          providerName: adapter.name,
          observers: isolatedObservers
        });
      }

      if (stagedCredentialFallback) {
        await container.providerRegistry.login(stagedCredentialFallback.providerId, {
          apiKey: stagedCredentialFallback.credential
        });
      }
      try {
        await transaction?.commit();
      } catch (error) {
        if (stagedCredentialFallback) {
          if (stagedCredentialFallback.previousCredential === undefined) {
            await container.providerRegistry.logout(stagedCredentialFallback.providerId);
          } else {
            await container.providerRegistry.login(stagedCredentialFallback.providerId, {
              apiKey: stagedCredentialFallback.previousCredential
            });
          }
        }
        throw error;
      }
    } catch (error) {
      transactionFailed = true;
      throw error;
    } finally {
      if (transactionFailed) await transaction?.destroy().catch(() => undefined);
      else await transaction?.destroy();
    }
  });

  resources.context.complete({
    success: `Configured ${adapter.label}.`,
    dry: `Dry run: would configure ${adapter.label}.`
  });

  // Post-configure notes explain what configuring the agent actually means, so a
  // preview needs them too - especially for agents whose configure writes no files.
  resources.logger.nextSteps(adapter.postConfigureMessages ?? []);

  resources.context.finalize();
}

function createSilentDryRunCommand(base: CommandContext, fs: CommandContext["fs"]): CommandContext {
  return {
    dryRun: base.dryRun,
    fs,
    runCommand: base.runCommand,
    runCommandWithEnv: base.runCommandWithEnv,
    flushDryRun() {},
    complete() {},
    finalize() {}
  };
}

async function resolveProvider(
  agent: Pick<AgentDefinition, "id" | "apiShapes">,
  options: Pick<ConfigureCommandOptions, "provider" | "apiKey">,
  container: CliContainer,
  flags: CommandFlags
): Promise<string> {
  const explicit = options.provider ?? container.env.getVariable("POE_CODE_PROVIDER") ?? undefined;

  const candidates = container.providerRegistry.forAgent(agent);
  if (explicit) {
    const provider = container.providerRegistry.get(explicit);
    if (!provider) {
      throw new ValidationError(
        `Unknown provider "${explicit}". Expected: ${container.providerRegistry
          .list()
          .map((candidate) => candidate.id)
          .join(", ")}.`
      );
    }
    if (!resolveApiShape(provider, agent)) {
      throw new Error(formatIncompatibleProviderError(agent, provider));
    }
  }

  if (candidates.length === 0) {
    throw new Error(`No providers support agent "${agent.id}".`);
  }

  if (flags.dryRun) {
    return explicit ?? candidates[0]!.id;
  }

  if (explicit) {
    if (options.apiKey === undefined) {
      const loggedIn = await container.providerRegistry.isLoggedIn(explicit);
      if (!loggedIn) {
        await triggerProviderLogin(container, explicit, options.apiKey, flags);
      }
    }
    return explicit;
  }

  const loggedIn: AuthProvider[] = [];
  for (const candidate of candidates) {
    if (
      (await container.providerRegistry.isLoggedIn(candidate.id)) ||
      hasProviderEnvCredential(candidate, container)
    ) {
      loggedIn.push(candidate);
    }
  }

  if (loggedIn.length === 1) {
    return loggedIn[0]!.id;
  }

  if (loggedIn.length > 1) {
    if (flags.assumeYes) {
      throw new Error(formatAmbiguousProvidersError(agent.id, loggedIn));
    }
    return await promptForProviderChoice(agent.id, loggedIn, container);
  }

  if (flags.assumeYes) {
    throw new Error(
      `No logged-in providers support agent "${agent.id}". Use --provider and --api-key to authenticate non-interactively.`
    );
  }

  const chosen =
    candidates.length === 1
      ? candidates[0]!.id
      : await promptForProviderChoice(agent.id, candidates, container);

  await triggerProviderLogin(container, chosen, options.apiKey, flags);
  return chosen;
}

function formatIncompatibleProviderError(
  agent: Pick<AgentDefinition, "id" | "apiShapes">,
  provider: AuthProvider
): string {
  return [
    `Provider "${provider.id}" cannot configure ${agent.id}.`,
    `${agent.id} requires one of: ${formatApiShapeLabels(agent.apiShapes ?? [])}.`,
    `${provider.id} provides: ${formatApiShapeLabels(provider.apiShapes?.map((shape) => shape.id) ?? [])}.`
  ].join("\n");
}

function formatAmbiguousProvidersError(
  agentId: string,
  providers: readonly AuthProvider[]
): string {
  return [
    `${agentId} can be configured with multiple providers.`,
    "Pass --provider.",
    "",
    "Compatible providers:",
    ...providers.map((provider) => `  ${provider.id}`)
  ].join("\n");
}

function formatApiShapeLabels(shapeIds: readonly ApiShapeId[]): string {
  return shapeIds.length > 0
    ? shapeIds.map((shapeId) => apiShapeLabels[shapeId]).join(", ")
    : "none";
}

function hasProviderEnvCredential(provider: AuthProvider, container: CliContainer): boolean {
  if (provider.auth.kind !== "api-key") {
    return false;
  }
  const value = container.env.getVariable(provider.auth.envVar);
  return typeof value === "string" && value.trim().length > 0;
}

async function promptForProviderChoice(
  agentId: string,
  providers: readonly AuthProvider[],
  container: CliContainer
): Promise<string> {
  const choices = providers.map((p) => ({ title: p.label, value: p.id }));
  const descriptor = container.promptLibrary.serviceSelection({
    message: `Which provider powers ${agentId}?`,
    choices
  });
  const response = await container.prompts(descriptor);
  const selected = response[descriptor.name];
  if (typeof selected !== "string") {
    throw new OperationCancelledError();
  }
  return selected;
}

async function triggerProviderLogin(
  container: CliContainer,
  providerId: string,
  apiKey: string | undefined,
  flags: CommandFlags
): Promise<void> {
  await container.providerRegistry.login(
    providerId,
    { apiKey },
    {
      envVars: container.env.variables,
      promptForSecret: createSecretPrompter(container),
      resolvePreferredLogin: async (input) =>
        container.options.resolveApiKey({
          value: input.apiKey,
          envValue: input.envValue,
          dryRun: flags.dryRun,
          assumeYes: flags.assumeYes,
          allowStored: false
        })
    }
  );
}

function createMutationTracker(): {
  observers: MutationObservers;
  files(): string[];
} {
  const targets = new Set<string>();
  const observers: MutationObservers = {
    onComplete(details, outcome) {
      if (!outcome.changed || !details.targetPath) {
        return;
      }
      if (outcome.effect !== "write" && outcome.effect !== "delete") {
        return;
      }
      targets.add(details.targetPath);
    }
  };

  return {
    observers,
    files() {
      return Array.from(targets).sort();
    }
  };
}

export async function resolveServiceArgument(
  program: Command,
  container: CliContainer,
  provided?: string,
  selectionContext?: { action: string }
): Promise<string> {
  if (provided) {
    return provided;
  }
  const flags = resolveCommandFlags(program);
  const action = selectionContext?.action ?? "configure";
  const services = container.registry.list().filter((service) => {
    if (action === "configure") return service.supportsConfigure !== false;
    if (action === "install") return typeof service.install === "function";
    if (action === "test") return typeof service.test === "function";
    return true;
  });
  if (services.length === 0) {
    throw new Error(`No agents available to ${action}.`);
  }
  const selectionLogger = container.loggerFactory.create({
    dryRun: flags.dryRun,
    verbose: flags.verbose,
    scope: action
  });
  if (flags.assumeYes) {
    return await resolveAssumedDefaultAgent({
      container,
      logger: selectionLogger,
      readOnly: flags.dryRun
    });
  }
  selectionLogger.intro(action);
  const choices = services.map((service) => ({
    title: service.label,
    value: service.name
  }));
  const descriptor = container.promptLibrary.serviceSelection({
    message: serviceSelectionPrompt(action),
    choices
  });
  const response = await container.prompts(descriptor);
  const selectionValue = response[descriptor.name];
  if (typeof selectionValue !== "string") {
    throw new OperationCancelledError();
  }
  const resolved = services.find((service) => service.name === selectionValue);
  if (!resolved) {
    throw new Error("Invalid agent selection.");
  }
  return resolved.name;
}
