import { inputBytes } from "./input-size.js";
import { emit, CommandOutputLimitError, type CommandOutput } from "./output.js";
export { emit } from "./output.js";
import { snapshotRemoteMcpSchemaOptions } from "./schema-options.js";
import { interruptible } from "safe-bash-contracts/runtime-control";
import {
  readBytes, commandRuntimeIdentity, createOutputOperation, getCommandArguments,
  type CommandContext, type CommandDefinition, type OutputOperation, type VirtualShellPlugin
} from "safe-bash-contracts";
import { OAuthAuthorizationError, OAuthError } from "mcp-oauth";
import { HttpTransportError, McpError, OAuthMetadataError, type Tool, type CallToolResult } from "tiny-mcp-client";
import { compileJsonSchema, formatIssues, type CompiledJsonSchema, type CompileJsonSchemaOptions } from "toolcraft-schema";
import { compileToolArguments, type ToolArgumentParseOptions, type ToolArgumentParser } from "./arguments.js";
import { callCommandTool, type RemoteMcpToolLifecycleOptions } from "./command-lifecycle.js";
import { preflightRemoteMcpServers, resolveRemoteMcpSchemas, snapshotRemoteMcpServer, type RemoteMcpServer, type SchemaFetchOptions } from "./schema.js";

export interface RemoteMcpCommandOptions extends SchemaFetchOptions, ToolArgumentParseOptions, RemoteMcpToolLifecycleOptions {
  readonly maxOutputBytes?: number | undefined;
  readonly schemaValidation?: CompileJsonSchemaOptions;
  /** Replace the parsed result before stdout serialization, e.g. save binary blocks as host files. */
  readonly transformToolResult?: ((result: RemoteMcpToolResult, context: RemoteMcpToolResultContext) => RemoteMcpToolResult | Promise<RemoteMcpToolResult>) | undefined;
}

export type RemoteMcpToolResult = CallToolResult;

export interface RemoteMcpToolResultContext {
  readonly serverName: string;
  readonly toolName: string;
  readonly signal: AbortSignal;
}

export function commandLimit(value: number, name: string): number {
  if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) throw new Error(`${name} must be a positive safe integer`);
  return value;
}

/** Shell policies may tighten a configured host budget, never raise it. */
export function callerLimit(caller: number | undefined, host: number | undefined, name: string): number | undefined {
  if (host === undefined) return caller;
  commandLimit(host, name);
  return Math.min(host, caller ?? host);
}

export function positiveArgument(value: string | undefined, flag: string, maximum = Number.MAX_SAFE_INTEGER): number {
  if (value === "Infinity") return Infinity;
  if (value === undefined || value.length === 0 || [...value].some(char => char < "0" || char > "9"))
    throw new Error(`${flag} requires a positive integer no greater than ${maximum}`);
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 1 || result > maximum)
    throw new Error(`${flag} requires a positive integer no greater than ${maximum}`);
  return result;
}

const executionFlags = {
  "--timeout-ms": "requestTimeoutMs", "--max-response-bytes": "maxResponseBytes",
  "--max-input-bytes": "maxInputBytes", "--max-output-bytes": "maxOutputBytes"
} as const;
type ExecutionPolicy = Partial<Record<typeof executionFlags[keyof typeof executionFlags], number>>;

const executionHelp = ["Execution options (before the tool name):",
  "  --timeout-ms <milliseconds>  Override the request deadline.",
  "  --max-response-bytes <bytes> Override the HTTP response limit.",
  "  --max-input-bytes <bytes>    Limit input within the host ceiling.",
  "  --max-output-bytes <bytes>   Limit output within the host ceiling.",
  "Use -- before a literal tool name beginning with a dash.", ""];

function executionArguments(args: readonly string[], checkBudget: () => void): { index: number; policy: ExecutionPolicy } {
  const policy: ExecutionPolicy = {};
  let index = 0;
  for (; index < args.length; index++) {
    checkBudget();
    const arg = args[index]!, flag = arg.split("=", 1)[0]!;
    if (!Object.hasOwn(executionFlags, flag)) break;
    const key = executionFlags[flag as keyof typeof executionFlags];
    if (policy[key] !== undefined) throw new Error(`${flag} can only be supplied once`);
    policy[key] = positiveArgument(arg === flag ? args[++index] : arg.slice(flag.length + 1), flag,
      key === "requestTimeoutMs" ? 2_147_483_647 : Number.MAX_SAFE_INTEGER);
  }
  return { index, policy };
}

export function validateCommandName(name: string): void {
  if (typeof name !== "string" || name.length === 0 || [...name].some(char => char === "/" || char === "\0" || char.trim() === ""))
    throw new Error("Remote MCP command name must be nonempty and contain no whitespace, slash or NUL");
}

export function textLine(text: string): string {
  let line = "";
  for (const char of text) {
    if (char === "\n" || char === "\r") break;
    const code = char.codePointAt(0)!;
    line += code < 32 || (code >= 127 && code <= 159) ? `\\u${code.toString(16).padStart(4, "0")}` : char;
  }
  return line;
}

export function shellWord(word: string): string {
  return [...word].every(char => "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-".includes(char)) && word.length > 0
    ? word : `'${word.split("'").join("'\\''")}'`;
}

function instructionLines(instructions?: string): string[] {
  return instructions === undefined || instructions === "" ? []
    : ["Instructions:", ...instructions.split("\r\n").join("\n").split("\r").join("\n").split("\n").map(textLine), ""];
}

function toolHelp(name: string, parser: ToolArgumentParser, description?: string, instructions?: string): string {
  const prefix = `${shellWord(name)} [execution options] ${parser.toolName.startsWith("-") ? "-- " : ""}${shellWord(parser.toolName)}`;
  const lines = [`Usage: ${textLine(prefix)} [arguments]`, "", ...(description ? [textLine(description), ""] : []), ...instructionLines(instructions), ...executionHelp, "Arguments:"];
  for (const parameter of parser.parameters)
    lines.push(`  ${parameter.flag} <value>${parameter.required ? " (required)" : ""}${parameter.description ? `  ${textLine(parameter.description)}` : ""}`);
  lines.push("", "  --raw <json>  Provide a complete JSON object; use - to read stdin.",
    "  --yes         Accept schema defaults.", "  --help        Show tool help.", "  --schema      Print complete tool metadata as JSON without calling it.",
    "", "Arrays accept JSON arrays, repeated flags or JSON item sequences.");
  return `${lines.join("\n")}\n`;
}

interface PreparedTool {
  readonly tool: Tool;
  readonly parser: ToolArgumentParser;
  readonly output?: CompiledJsonSchema | undefined;
}

function toolInspection(args: readonly string[], checkBudget: () => void): "help" | "schema" | undefined {
  let inspection: "schema" | undefined;
  for (let index = 0; index < args.length; index++) {
    checkBudget();
    if (args[index] === "--raw") { index++; continue; }
    if (args[index] === "--help") return "help";
    if (args[index] === "--schema") inspection = "schema";
  }
  return inspection;
}

const publicOAuthErrorCodes = new Set([
  "invalid_request", "invalid_client", "invalid_grant", "unauthorized_client", "unsupported_grant_type", "invalid_scope",
  "invalid_token", "insufficient_scope", "access_denied", "unsupported_response_type", "server_error", "temporarily_unavailable",
  "interaction_required", "login_required", "consent_required", "account_selection_required", "invalid_redirect_uri",
  "invalid_client_metadata", "invalid_software_statement", "unapproved_software_statement", "invalid_target", "invalid_response"
]);

export function errorDetails(error: unknown, seen = new Set<unknown>(), depth = 0): Record<string, unknown> {
  if (depth > 8 || seen.has(error)) return { message: "Nested error details omitted" };
  seen.add(error);
  if (OAuthMetadataError.is(error)) {
    const phase = error.phase === "protected-resource" || error.phase === "authorization-server" ? error.phase : undefined;
    const status = typeof error.status === "number" && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : undefined;
    const message = phase === "protected-resource" ? "OAuth protected resource metadata failed"
      : phase === "authorization-server" ? "OAuth authorization server metadata failed" : "OAuth metadata failed";
    return { name: "OAuthMetadataError", message: status === undefined ? message : `${message} (HTTP ${status})`,
      ...(phase === undefined ? {} : { phase }), ...(status === undefined ? {} : { status }) };
  }
  if (OAuthAuthorizationError.is(error)) {
    const code = publicOAuthErrorCodes.has(error.error) ? error.error : undefined;
    return { name: "OAuthAuthorizationError", message: code === undefined ? "OAuth authorization failed" : `OAuth ${code}`,
      ...(code === undefined ? {} : { oauthError: code }) };
  }
  if (OAuthError.is(error)) {
    const code = publicOAuthErrorCodes.has(error.error) ? error.error : undefined;
    return { name: "OAuthError", message: code === undefined ? `OAuth request failed (HTTP ${error.status})` : `OAuth ${code} (HTTP ${error.status})`,
      status: error.status, ...(code === undefined ? {} : { oauthError: code }),
      retryable: error.retryable, terminal: error.terminal, outcomeKnown: error.outcomeKnown };
  }
  const details: Record<string, unknown> = {
    name: error instanceof Error ? error.name : "Error",
    message: error instanceof Error ? error.message : typeof error === "string" ? error : "Remote MCP operation failed"
  };
  if (error instanceof McpError) {
    details.code = error.code;
    if (Object.hasOwn(error, "data")) details.data = error.data;
  }
  if (error instanceof HttpTransportError) {
    details.status = error.status; details.method = error.method;
    if (error.rpcMethod !== undefined) details.rpcMethod = error.rpcMethod;
  }
  if (error instanceof Error && error.cause !== undefined) details.cause = errorDetails(error.cause, seen, depth + 1);
  if (error instanceof AggregateError) details.errors = error.errors.map(value => errorDetails(value, new Set(seen), depth + 1));
  return details;
}

export async function outputLimitFailure(error: unknown, operation: OutputOperation, maxBytes: number,
  memoryBudget?: CommandContext["memoryBudget"], checkBudget?: () => void): Promise<{ exitCode: number }> {
  operation.signal.throwIfAborted();
  if (!(error instanceof CommandOutputLimitError)) throw error;
  try { await emit(operation, { json: { error: errorDetails(error) } }, maxBytes, memoryBudget, checkBudget); }
  catch (diagnosticError) { if (!(diagnosticError instanceof CommandOutputLimitError)) throw diagnosticError; }
  return { exitCode: 1 };
}

export function argumentText(context: CommandContext, maxBytes: number, checkBudget = context.checkBudget): string[] {
  checkBudget?.();
  const carrier = getCommandArguments(context);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let bytes = 0;
  return carrier.args.map((_arg, index) => {
    checkBudget?.();
    const source = carrier.values[index]!;
    if (typeof source === "string" && inputBytes(source, maxBytes - bytes, checkBudget) > maxBytes - bytes)
      throw new Error("MCP argument byte limit exceeded");
    const value = carrier.bytes(index)!;
    bytes += value.byteLength;
    if (bytes > maxBytes) throw new Error("MCP argument byte limit exceeded");
    try { return decoder.decode(value); }
    catch (cause) { throw new Error("MCP arguments must be valid UTF-8", { cause }); }
  });
}

async function stdinArguments(
  context: CommandContext, args: readonly string[], signal: AbortSignal,
  parser: ToolArgumentParser, options: ToolArgumentParseOptions,
  reserve: (bytes: number) => (() => void) | undefined,
  retainArguments: (bytes: number) => void,
  checkBudget: () => void
): Promise<Record<string, unknown>> {
  const meaningful = args.filter(arg => { checkBudget(); return arg !== "--yes"; });
  const inline = meaningful.length === 1 && meaningful[0] === "--raw=-";
  const separated = meaningful.length === 2 && meaningful[0] === "--raw" && meaningful[1] === "-";
  if (!inline && !separated) return parser.parse(args, options, checkBudget);
  const maxBytes = options.maxInputBytes ?? Infinity;
  let buffer: Uint8Array | undefined;
  let size = 0, pulls = 0, pendingBytes = 0;
  let releaseInput: (() => void) | undefined;
  let releaseBuffer: (() => void) | undefined;
  let releaseText: (() => void) | undefined;
  try {
    for await (const chunk of readBytes(context.stdin, signal)) {
      checkBudget();
      releaseInput?.();
      releaseInput = undefined;
      const nextSize = size + chunk.byteLength;
      context.inputBudget?.check(nextSize);
      if (nextSize > maxBytes) throw new Error("MCP JSON stdin byte limit exceeded");
      // A short view still retains its whole backing buffer while the source waits.
      releaseInput = reserve(chunk.buffer.byteLength);
      if (nextSize > (buffer?.byteLength ?? 0)) {
        const capacity = Math.min(maxBytes, Math.max(nextSize, (buffer?.byteLength ?? 0) * 2));
        // Both generations coexist during the copy. Admit before allocating.
        const releaseReplacement = reserve(capacity);
        try {
          const replacement = new Uint8Array(capacity);
          if (buffer !== undefined) replacement.set(buffer.subarray(0, size));
          buffer = replacement;
        } catch (error) { releaseReplacement?.(); throw error; }
        releaseBuffer?.();
        releaseBuffer = releaseReplacement;
      }
      buffer?.set(chunk, size);
      size = nextSize;
      pendingBytes += chunk.byteLength;
      if (++pulls >= 64 || pendingBytes >= 65536) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        signal.throwIfAborted();
        pulls = pendingBytes = 0;
      }
    }
    releaseInput?.();
    releaseInput = undefined;
    signal.throwIfAborted();
    checkBudget();
    // UTF-16 text, the inline --raw copy/slice and the parser's UTF-8 size check.
    releaseText = reserve(size * 7 + 128);
    let json: string;
    try { json = new TextDecoder("utf-8", { fatal: true }).decode(buffer?.subarray(0, size)); }
    catch (cause) { throw new Error("MCP JSON stdin must be valid UTF-8", { cause }); }
    buffer = undefined;
    releaseBuffer?.();
    releaseBuffer = undefined;
    // Conservative pre-parse storage for JSON nodes, properties, decoded strings,
    // the copied root and validation traversal. Even dense [{}] arrays are covered.
    retainArguments(json.length * 64 + 128);
    signal.throwIfAborted();
    const normalized = [...args];
    const index = normalized.indexOf(inline ? "--raw=-" : "--raw");
    normalized[inline ? index : index + 1] = inline ? `--raw=${json}` : json;
    return parser.parse(normalized, options, checkBudget);
  } finally {
    releaseInput?.();
    releaseBuffer?.();
    releaseText?.();
  }
}

/** Generate a safe-bash command for each server, discovering only absent schemas. */
export async function createRemoteMcpCommands(
  servers: readonly RemoteMcpServer[],
  options: RemoteMcpCommandOptions = {}
): Promise<CommandDefinition[]> {
  const maxInputBytes = commandLimit(options.maxInputBytes ?? Infinity, "maxInputBytes");
  const maxOutputBytes = commandLimit(options.maxOutputBytes ?? Infinity, "maxOutputBytes");
  for (const server of servers) validateCommandName(server.name);
  preflightRemoteMcpServers(servers, options);
  const settings = {
    ...snapshotRemoteMcpSchemaOptions(options),
    onToolStart: options.onToolStart,
    onToolProgress: options.onToolProgress,
    transformToolResult: options.transformToolResult,
    maxProgressEvents: commandLimit(options.maxProgressEvents ?? Infinity, "maxProgressEvents"),
    maxProgressMessageBytes: commandLimit(options.maxProgressMessageBytes ?? Infinity, "maxProgressMessageBytes"),
    yes: options.yes,
    schemaValidation: {
      ...options.schemaValidation,
      ...(options.schemaValidation?.registry === undefined ? {} : { registry: structuredClone(options.schemaValidation.registry) }),
      ...(options.schemaValidation?.formats === undefined ? {} : { formats: { ...options.schemaValidation.formats } })
    }
  };
  const snapshots = servers.map(snapshotRemoteMcpServer);
  const schemas = await resolveRemoteMcpSchemas(snapshots, settings);
  return schemas.map((schema, index) => {
    const server: RemoteMcpServer = { ...snapshots[index]!, tools: schema.tools };
    const tools = new Map<string, PreparedTool>(schema.tools.map(tool => [tool.name, {
      tool, parser: compileToolArguments(tool, settings.schemaValidation),
      output: tool.outputSchema === undefined ? undefined : compileJsonSchema(structuredClone(tool.outputSchema), settings.schemaValidation)
    }]));
    const summary = [`Usage: ${textLine(shellWord(server.name))} [execution options] <tool> [arguments]`, "", ...instructionLines(schema.instructions), ...executionHelp, "Tools:",
      ...[...tools.values()].map(({ tool }) => `  ${textLine(shellWord(tool.name))}${tool.description ? `  ${textLine(tool.description)}` : ""}`),
      ...(tools.size === 0 ? ["  No tools advertised."] : []), "", `Run ${textLine(shellWord(server.name))} <tool> --help for arguments or --schema for JSON metadata.`].join("\n") + "\n";
    return {
      name: server.name,
      description: `Remote MCP tools for ${server.name}`,
      runtimeIdentity: commandRuntimeIdentity,
      async execute(context) {
        context.checkBudget?.();
        const budget = new AbortController();
        let budgetFailed = false, budgetFailure: unknown;
        const checkBudget = () => {
          if (budgetFailed) throw budgetFailure;
          try { context.checkBudget?.(); }
          catch (error) { budgetFailed = true; budgetFailure = error; budget.abort(error); throw error; }
        };
        const signal = AbortSignal.any([context.signal, budget.signal, ...(settings.signal === undefined ? [] : [settings.signal])]);
        const operation = createOutputOperation({ signal, ...(context.registerCleanup === undefined ? {} : { registerCleanup: context.registerCleanup }) }, context.stdout);
        const errors = operation.child(context.stderr);
        let outputLimit = maxOutputBytes;
        let releaseArguments: (() => void) | undefined;
        let memoryRefused = false;
        let memoryError: unknown;
        const reserve = (bytes: number) => {
          try { return context.memoryBudget?.reserve(bytes); }
          catch (error) { memoryRefused = true; memoryError = error; throw error; }
        };
        try {
          operation.signal.throwIfAborted();
          let entry: PreparedTool | undefined;
          let argumentsValue: Record<string, unknown> | undefined;
          let help: CommandOutput | undefined;
          let policy: ExecutionPolicy = {};
          let inputLimit = maxInputBytes;
          try {
            const args = argumentText(context, maxInputBytes, checkBudget);
            const execution = executionArguments(args, checkBudget);
            policy = execution.policy;
            inputLimit = Math.min(maxInputBytes, policy.maxInputBytes ?? maxInputBytes);
            outputLimit = Math.min(maxOutputBytes, policy.maxOutputBytes ?? maxOutputBytes);
            let argumentBytes = 0;
            for (const arg of args) {
              checkBudget();
              argumentBytes += inputBytes(arg, inputLimit - argumentBytes, checkBudget);
              if (argumentBytes > inputLimit) throw new Error("MCP argument byte limit exceeded");
            }
            if (execution.index === args.length || args[execution.index] === "--help") {
              help = summary;
            } else {
              const literal = args[execution.index] === "--";
              const name = args[execution.index + (literal ? 1 : 0)];
              const selected = tools.get(name!);
              if (!selected) throw new Error(`Unknown MCP tool '${name ?? ""}'`);
              entry = selected;
              const inputs = args.slice(execution.index + (literal ? 2 : 1));
              const inspection = toolInspection(inputs, checkBudget);
              if (inspection !== undefined) {
                help = inspection === "help" ? toolHelp(server.name, entry.parser, entry.tool.description, schema.instructions)
                  : { json: entry.tool };
              } else argumentsValue = await stdinArguments(context, inputs, operation.signal, entry.parser, {
                yes: settings.yes, maxInputBytes: inputLimit
              }, reserve, bytes => { releaseArguments = reserve(bytes); }, checkBudget);
            }
          } catch (error) {
            releaseArguments?.();
            releaseArguments = undefined;
            if (memoryRefused) throw memoryError;
            operation.signal.throwIfAborted();
            if (typeof error === "object" && error !== null &&
              (("code" in error && error.code === "ERR_BUDGET_EXCEEDED") ||
                ("name" in error && error.name === "BudgetExceededError"))) throw error;
            await emit(errors, { json: { error: errorDetails(error) } }, outputLimit, context.memoryBudget, checkBudget);
            return { exitCode: 2 };
          }
          if (help !== undefined) {
            await emit(operation, help, outputLimit, context.memoryBudget, checkBudget);
            return { exitCode: 0 };
          }
          checkBudget();
          const selected = entry!;
          let result: CallToolResult;
          try {
            result = await callCommandTool(server, { name: selected.tool.name, ...(argumentsValue === undefined ? {} : { arguments: argumentsValue }) }, { ...settings,
              requestTimeoutMs: callerLimit(policy.requestTimeoutMs, settings.requestTimeoutMs, "requestTimeoutMs"),
              maxResponseBytes: callerLimit(policy.maxResponseBytes, settings.maxResponseBytes, "maxResponseBytes"),
              signal: operation.signal }, checkBudget);
          } catch (error) {
            operation.signal.throwIfAborted();
            await emit(errors, { json: { error: errorDetails(error) } }, outputLimit, context.memoryBudget, checkBudget);
            return { exitCode: 1 };
          } finally {
            argumentsValue = undefined;
            releaseArguments?.();
            releaseArguments = undefined;
          }
          checkBudget();
          // Capture the provider outcome before a trusted host can transform or mutate the result.
          const failed = Boolean(result.isError);
          const validation = failed ? undefined : selected.output?.validate(result.structuredContent);
          const invalidOutput = validation !== undefined && !validation.ok ? formatIssues(validation.issues) : undefined;
          checkBudget();
          if (settings.transformToolResult !== undefined) {
            operation.signal.throwIfAborted();
            try {
              result = await interruptible(Promise.resolve(settings.transformToolResult(result, Object.freeze({
                serverName: server.name, toolName: selected.tool.name, signal: operation.signal
              }))), operation.signal);
            } catch {
              operation.signal.throwIfAborted();
              await emit(errors, { json: { error: { message: "MCP tool result callback failed" } } }, outputLimit, context.memoryBudget, checkBudget);
              return { exitCode: 1 };
            }
            operation.signal.throwIfAborted();
          }
          await emit(operation, { json: result }, outputLimit, context.memoryBudget, checkBudget);
          if (invalidOutput !== undefined) {
            await emit(errors, { json: { error: { message: `Invalid tool output: ${invalidOutput}` } } }, outputLimit, context.memoryBudget, checkBudget);
            return { exitCode: 1 };
          }
          return { exitCode: failed ? 1 : 0 };
        } catch (error) {
          if (budgetFailed) throw budgetFailure;
          return await outputLimitFailure(error, errors, outputLimit, context.memoryBudget, checkBudget);
        } finally {
          releaseArguments?.();
          await operation.close();
        }
      }
    };
  });
}

/** Register generated commands after checking all conflicts, avoiding partial setup. */
export async function remoteMcpCommands(servers: readonly RemoteMcpServer[], options: RemoteMcpCommandOptions = {}): Promise<VirtualShellPlugin> {
  const definitions = await createRemoteMcpCommands(servers, options);
  return {
    name: "remote-mcp-commands",
    setup(host) {
      for (const definition of definitions) if (host.commands.has(definition.name)) throw new Error(`Command already registered: ${definition.name}`);
      for (const definition of definitions) host.commands.register(definition);
    }
  };
}
