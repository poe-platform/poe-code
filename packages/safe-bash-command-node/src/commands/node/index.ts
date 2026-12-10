import { byteLength } from "safe-bash-io-engine/byte-encoding";
import { posixPath as posix } from "safe-bash-contracts/path";
import type { CommandContext, CommandDefinition, CommandResult } from "safe-bash-contracts/command";
import type { VirtualShellPlugin } from "safe-bash-contracts/plugin";
import { admitSource } from "./admission.js";
import { invocation } from "./cli.js";
import { NodeHost } from "./host.js";
import { NodeOwner } from "./lifecycle.js";
import { buildNodeProgram } from "./program.js";
import { createSafeJsNodeCommand } from "./safejs.js";
import { defaultNodeCommand } from "./default-runtime.js";
import { createNodeCommand as createEmbeddedNodeCommand, type NodeCommandsOptions as EmbeddedNodeOptions } from "../../index.js";
import type { NodeSafeJsCommandOptions } from "./types.js";
import { NODE_PROFILE, NodeProfileError, NodeUsageError, nodeLimits, resolveNodeLimits, type NodeCommandOptions, type NodeCompletion, type NodeHostServices, type NodeReason, type NodeRuntimeProvider, type NodeSourceRequest } from "./types.js";
import { environment, grants, record, text } from "./values.js";

export { NODE_PROFILE, NodeProfileError, NodeUsageError, nodeLimits } from "./types.js";
export type { NodeLimits, NodeLimitOptions, NodeCommandOptions, NodeProviderCommandOptions, NodeSafeJsCommandOptions, NodeCompletion, NodeGrants, NodeGuestError, NodeHostRequest, NodeHostResponse, NodeHostServices, NodeObservation, NodeReason, NodeRetirement, NodeRuntimeProvider, NodeSelector, NodeSession, NodeSourceRequest } from "./types.js";
export { NODE_ENGINE_ABI } from "./worker-types.js";
export type { NodeBridge, NodeEngineAdapter, NodeEngineInput, NodeEngineResult, NodeWorkerEvent, NodeWorkerProviderOptions } from "./worker-types.js";

export type { NodeLibrary } from "../../index.js";
export type NodeCommandsOptions<Budget = unknown> = (NodeCommandOptions<Budget> | EmbeddedNodeOptions) & {
  readonly replace?: boolean;
}

function commandConfiguration<Budget>(options?: NodeCommandsOptions<Budget>): { readonly definitions: readonly CommandDefinition[]; readonly replace: boolean } {
  if (options === undefined) return { definitions: Object.freeze([defaultNodeCommand]), replace: false };
  const settings = record(options, [], ["provider", "grants", "runtime", "limits", "libraries", "replace"]);
  if (Object.hasOwn(settings, "replace") && typeof settings.replace !== "boolean") throw new TypeError("node replace must be boolean");
  const { replace, ...commandOptions } = settings;
  const definition = createNodeCommand(commandOptions as unknown as NodeCommandOptions<Budget>);
  return { definitions: Object.freeze([definition]), replace: replace === true };
}

export function createNodeCommands<Budget = unknown>(options?: NodeCommandsOptions<Budget>): readonly CommandDefinition[] {
  return commandConfiguration(options).definitions;
}

export function nodeCommands<Budget = unknown>(options?: NodeCommandsOptions<Budget>): VirtualShellPlugin {
  const { definitions, replace } = commandConfiguration(options);
  return {
    name: "node-commands",
    setup(host) {
      if (!replace && host.commands.has("node")) throw new Error("Command already registered: node");
      for (const definition of definitions) host.commands.register(definition, { replace });
    },
  };
}

function local(error: unknown): error is NodeProfileError | NodeUsageError { return error instanceof NodeProfileError || error instanceof NodeUsageError; }
function providerValue(value: unknown): NodeRuntimeProvider {
  const provider = record(value, ["profile", "identity", "prepare"]);
  if (provider.profile !== NODE_PROFILE || typeof provider.prepare !== "function" || text(provider.identity, nodeLimits.metadataBytes, "provider identity").length === 0) throw new TypeError("node requires an explicit qualifying provider");
  return Object.freeze(provider) as unknown as NodeRuntimeProvider;
}
export function createNodeCommand<Budget = unknown>(options?: NodeCommandOptions<Budget> | EmbeddedNodeOptions): CommandDefinition {
  if (options === undefined) return defaultNodeCommand;
  const selected = record(options, [], ["provider", "grants", "runtime", "limits", "libraries"]);
  if (Object.hasOwn(selected, "runtime")) {
    const settings = record(selected, ["runtime"], ["limits"]);
    if (settings.runtime === undefined || settings.runtime === null) throw new TypeError("node requires an injected SafeJS runtime");
    return createSafeJsNodeCommand(settings as unknown as NodeSafeJsCommandOptions<Budget>);
  }
  if (!Object.hasOwn(selected, "provider")) {
    const settings = record(selected, [], ["limits", "libraries"]);
    return createEmbeddedNodeCommand(settings as EmbeddedNodeOptions);
  }
  const settings = record(options, ["provider"], ["grants", "limits"]);
  const limits = resolveNodeLimits(settings.limits as import("./types.js").NodeLimitOptions | undefined);
  const configuredLimits = Object.freeze({ ...settings.limits as import("./types.js").NodeLimitOptions | undefined });
  const provider = providerValue(settings.provider);
  const allowed = grants(Object.hasOwn(settings, "grants") ? settings.grants : {});
  return Object.freeze({
    name: "node",
    description: "Explicit-provider restricted synchronous virtual Node profile",
    execute: async (context: CommandContext): Promise<CommandResult> => {
      const owner = new NodeOwner(context, limits);
      let hold: (() => void) | undefined;
      let programHold: (() => void) | undefined;
      let request: NodeSourceRequest | undefined;
      let source: string | undefined;
      let host: NodeHost | undefined;
      let result: NodeCompletion | undefined;
      let escaping: NodeReason | undefined;
      let cleanup: NodeReason | undefined;
      context.registerCleanup?.(owner.close);
      const diagnose = async (message: string): Promise<void> => {
        if (!allowed.stderrWrite || owner.retiring || owner.signal.aborted || context.signal.aborted) return;
        const bounded = text(message, limits.errorBytes, "diagnostic");
        const output = "node: " + bounded + "\n";
        if (host) await host.diagnostic(output);
        else {
          const diagnosticHost = new NodeHost(owner, allowed, "/", "/");
          await diagnosticHost.diagnostic(output);
        }
      };
      try {
        owner.open();
        hold = owner.ledger.reserve("source-context-diagnostics", byteLength(JSON.stringify({ args: context.args, env: context.env, cwd: context.cwd })) * 4);
        const selected = invocation(context.args, context.cwd, limits);
        const env = environment(context.env, limits);
        const argv = Object.freeze(selected.argv);
        let contextBytes = byteLength(context.cwd) + byteLength(selected.filename);
        for (const argument of argv) { if (argument.includes("\0")) throw new NodeUsageError("NUL in argument"); contextBytes += byteLength(argument); }
        for (const [name, value] of Object.entries(env)) contextBytes += byteLength(name) + byteLength(value);
        if (contextBytes > limits.contextBytes) throw new NodeProfileError("context bytes/entries");
        const cwd = text(context.cwd, limits.pathBytes, "cwd");
        host = new NodeHost(owner, allowed, cwd, selected.selector === "file" ? posix.dirname(selected.filename) : cwd);
        owner.attachHost(host);
        if (selected.source === null) source = await host.source(selected.selector === "file" ? selected.filename : null);
        else {
          source = new TextDecoder("utf-8", { ignoreBOM: true }).decode(new TextEncoder().encode(selected.source));
          if (source.startsWith("\ufeff")) source = source.slice(1);
        }
        text(source, limits.sourceBytes, "source bytes");
        const parseRelease = owner.ledger.reserve("source-admission", source.length * 32);
        try { admitSource(source, selected.selector === "print", limits); } finally { parseRelease(); }
        owner.check();
        const program = buildNodeProgram(source, selected.selector, limits);
        programHold = owner.ledger.reserve("source-program", 2 * (byteLength(source) + byteLength(program)));
        request = Object.freeze({ profile: NODE_PROFILE, selector: selected.selector, source, program, filename: selected.filename, cwd, argv, env, grants: allowed, limits: configuredLimits });
        const sessionHost = (): NodeHost => {
          if (!owner.started || !host) { const error = new NodeProfileError("inactive provider session"); owner.failure(error, "profile"); throw error; }
          return host;
        };
        const services: NodeHostServices = Object.freeze<NodeHostServices>({
          signal: owner.signal,
          request: async value => {
            const activeHost = sessionHost();
            return owner.job(() => activeHost.request(value));
          },
          delivered: sequence => sessionHost().delivered(sequence),
          reserve: (label, bytes) => {
            sessionHost();
            try { owner.check(); return owner.ledger.reserve("provider:" + text(label, Infinity, "provider reservation name"), bytes); }
            catch (error) { owner.failure(error, "profile"); throw error; }
          },
          cutoff: () => { sessionHost(); owner.cutoff(); },
          job: owner.job,
          stopProfile: reason => {
            sessionHost();
            const failure = record(reason, ["present", "value"]);
            if (failure.present !== true) throw new TypeError("provider profile failure presence");
            owner.failure(failure.value, "profile");
          },
          fail: reason => {
            sessionHost();
            const failure = record(reason, ["present", "value"]);
            if (failure.present !== true) throw new TypeError("provider execution failure presence");
            owner.failure(failure.value, "execution");
          },
        });
        const prepare = provider.prepare;
        let prepared: unknown;
        try { prepared = prepare(request, services); }
        catch (error) { owner.capture(error, "execution"); throw error; }
        owner.attachSession(prepared);
        result = await owner.start();
        if (result.kind !== "entryReturned") await diagnose(result.observation.state === "captured" ? result.observation.message ?? result.observation.name ?? "guest failed" : "guest failure; diagnostic unavailable");
        owner.cutoff();
      } catch (error) {
        escaping = { present: true, value: error };
        if (local(error) && (!owner.primary || owner.primaryIsProfile)) {
          try { await diagnose(error.message); }
          catch (diagnosticFailure) { escaping = { present: true, value: diagnosticFailure }; }
        }
        owner.capture(escaping.value, "profile");
      } finally {
        try { await owner.close(); } catch (error) { cleanup = { present: true, value: error }; }
        source = undefined; request = undefined; host = undefined; hold?.(); hold = undefined; programHold?.(); programHold = undefined;
      }
      context.signal.throwIfAborted();
      const primary = owner.primary ?? escaping;
      if (primary && !owner.primaryIsProfile) throw primary.value;
      if (cleanup) throw cleanup.value;
      if (primary) return { exitCode: 2 };
      if (!result) throw new NodeProfileError("missing completion");
      return { exitCode: result.kind === "entryReturned" ? 0 : result.kind === "guestFailure" ? 1 : 2 };
    },
  });
}
