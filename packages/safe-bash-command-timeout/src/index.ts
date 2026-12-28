import { builtInDirectContextExecutors, syncCommandEvaluators } from "safe-bash-io-engine/internal";
import { gnuInformationSync } from "safe-bash-io-engine/gnu-information";
import { FsError, getCommandArguments, writeBytes, type CommandContext, type CommandDefinition, type CommandInvoker, type VirtualShellPlugin } from "safe-bash-contracts";
import { shellValueByteLength } from "safe-bash-contracts/value";
import { parseDuration } from "./duration.js";
import { parseSignal } from "./signal.js";
import { createDeadline, defaultSchedulerBinding, type SchedulerBinding } from "./scheduler.js";

export interface TimeoutScheduler {
  now(): number;
  setTimeout(callback: () => void, milliseconds: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface TimeoutLimits {
  readonly maxArguments: number;
  readonly maxArgumentBytes: number;
  /** Bytes emitted by timeout itself; child output uses the child's budgets. */
  readonly maxOutputBytes: number;
}

export interface TimeoutCommandOptions {
  readonly limits?: Partial<TimeoutLimits> | undefined;
  /** Trusted host binding responsible for signalling, hard escalation and child cleanup. */
  readonly killAfterPolicy?: KillAfterPolicy | undefined;
  readonly invoke?: CommandInvoker | undefined;
  readonly scheduler?: TimeoutScheduler | undefined;
  readonly maxTimerMilliseconds?: number | undefined;
}

export type KillAfterPolicy = (
  context: CommandContext,
  command: string,
  args: readonly string[],
  options: NonNullable<Parameters<CommandInvoker>[2]>,
  policy: Readonly<{ durationMilliseconds: number; killAfterMilliseconds: number; signalNumber: number; preserveStatus: boolean; foreground?: true; verbose?: true }>,
) => Promise<{ readonly exitCode: number }>;

export interface TimeoutCommandsOptions extends TimeoutCommandOptions {
  readonly replace?: boolean | undefined;
}

interface Settings {
  readonly defaultExecutor: boolean;
  readonly limits: TimeoutLimits;
  readonly killAfterPolicy: KillAfterPolicy | undefined;
  readonly invoke: CommandInvoker | undefined;
  readonly scheduler: SchedulerBinding;
  readonly maxTimerMilliseconds: number;
  readonly replace: boolean;
}

const encoder = new TextEncoder();
const help = `Usage: timeout [OPTION] DURATION COMMAND [ARG]...
Run a virtual-bash command with a cooperative time limit.

  -p, --preserve-status   retain the exit status of COMMAND after timeout
  -f, --foreground        use foreground targeting (requires a trusted host policy)
  -k, --kill-after=DURATION
                         request KILL after this additional interval
                         (requires a trusted host policy when nonzero)
  -s, --signal=SIGNAL     select a signal by name or number (default: TERM)
                         explicit nonzero signals require a trusted host policy
  -v, --verbose          report the signal and command to stderr at expiry
      --help             display this help and exit
      --version          output version information and exit

DURATION accepts a floating point number with an optional suffix:
's' for seconds (default), 'm' for minutes, 'h' for hours or 'd' for days.
A duration of 0 or an infinite duration disables the associated timeout.
Long options accept unambiguous prefixes. Use -- to end timeout options.

Portable expiry requests cancellation through AbortSignal; it does not send
process signals or forcibly terminate the child. The command waits for child
cleanup. Selecting signal 0 records expiry without requesting cancellation.
A trusted host policy owns signal delivery, foreground control and escalation.

Exit status:
  124  if COMMAND times out without --preserve-status
  125  if timeout fails or a required host capability is unavailable
  126  if COMMAND is found but cannot be invoked
  127  if COMMAND cannot be found
  137  if a trusted host policy terminates COMMAND with KILL (128+9)
  143  with --preserve-status when COMMAND throws the deadline cancellation
  -    the exit status of COMMAND otherwise
`;
const longOptions = ["--preserve-status", "--foreground", "--kill-after", "--signal", "--verbose", "--help", "--version"];
const records = Object.freeze({
  invokeUnavailable: encoder.encode("timeout: command invocation is unavailable\n"),
  signalsUnavailable: encoder.encode("timeout: signal delivery and foreground control are unavailable on this host\n"),
  escalationUnavailable: encoder.encode("timeout: hard escalation is unavailable on this host\n"),
  timerSetupFailed: encoder.encode("timeout: timer setup failed\n"),
  help: encoder.encode(help),
  version: encoder.encode("timeout (virtual-bash cooperative profile)\n"),
});

function argumentError(configuration: Settings, context: CommandContext, message: string): Promise<{ exitCode: number }> {
  return status(configuration, context, encoder.encode(`timeout: ${message}\nTry 'timeout --help' for more information.\n`), 125);
}

function durationOperand(bytes: Uint8Array): string {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let result = "";
  for (let index = 0; index < bytes.length;) {
    const byte = bytes[index]!;
    const size = byte >= 0xc2 && byte <= 0xdf ? 2
      : byte >= 0xe0 && byte <= 0xef ? 3
      : byte >= 0xf0 && byte <= 0xf4 ? 4 : 1;
    try {
      result += decoder.decode(bytes.subarray(index, index + size));
      index += size;
    } catch {
      // Escape each malformed byte without conflating it with a real U+FFFD.
      result += `\\${byte.toString(8).padStart(3, "0")}`;
      index++;
    }
  }
  return result;
}

function optionsObject(value: unknown): Record<PropertyKey, unknown> | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new TypeError("Timeout options must be an object");
  return value as Record<PropertyKey, unknown>;
}

function settings(value: unknown, includeReplace: boolean): Settings {
  const options = optionsObject(value);
  const configuredLimits = optionsObject(options?.limits);
  const limits: TimeoutLimits = {
    maxArguments: Infinity, maxArgumentBytes: Infinity, maxOutputBytes: Infinity, ...configuredLimits,
  };
  for (const [name, limit] of Object.entries(limits)) {
    if (limit !== Infinity && (!Number.isSafeInteger(limit) || limit < 1)) throw new RangeError(`Invalid timeout limit: ${name}`);
  }
  const killAfterPolicy = options?.killAfterPolicy;
  if (killAfterPolicy !== undefined && typeof killAfterPolicy !== "function") throw new TypeError("Timeout killAfterPolicy must be a function");
  const invokeValue = options?.invoke;
  if (invokeValue !== undefined && typeof invokeValue !== "function") throw new TypeError("Timeout invoke must be a function");
  const invoke = invokeValue as CommandInvoker | undefined;
  const scheduler = options?.scheduler;
  let binding = defaultSchedulerBinding;
  if (scheduler !== undefined) {
    if (scheduler === null || typeof scheduler !== "object" || Array.isArray(scheduler)) throw new TypeError("Timeout scheduler must be an object");
    const provider = scheduler as Record<PropertyKey, unknown>;
    const now = provider.now;
    const setTimeout = provider.setTimeout;
    const clearTimeout = provider.clearTimeout;
    if (typeof now !== "function" || typeof setTimeout !== "function" || typeof clearTimeout !== "function") {
      throw new TypeError("Timeout scheduler methods must be functions");
    }
    binding = {
      receiver: scheduler,
      now: now as TimeoutScheduler["now"],
      setTimeout: setTimeout as TimeoutScheduler["setTimeout"],
      clearTimeout: clearTimeout as TimeoutScheduler["clearTimeout"],
    };
  }
  const maximum = options?.maxTimerMilliseconds;
  if (maximum !== undefined && typeof maximum !== "number") throw new TypeError("Timeout maxTimerMilliseconds must be a number");
  if (maximum !== undefined && maximum !== Infinity && (!Number.isInteger(maximum) || maximum < 1 || maximum > 2147483647)) {
    throw new RangeError("Timeout maxTimerMilliseconds must be an integer from 1 through 2147483647 or Infinity");
  }
  let replace = false;
  if (includeReplace) {
    const configured = options?.replace;
    if (configured !== undefined && typeof configured !== "boolean") throw new TypeError("Timeout replace must be a boolean");
    replace = configured ?? false;
  }
  const defaultExecutor = configuredLimits === undefined && killAfterPolicy === undefined && invoke === undefined && scheduler === undefined && maximum === undefined;
  return { defaultExecutor, limits, invoke, killAfterPolicy: killAfterPolicy as KillAfterPolicy | undefined, scheduler: binding, maxTimerMilliseconds: maximum ?? 2147483647, replace };
}

async function status(configuration: Settings, context: CommandContext, bytes: Uint8Array, exitCode: number, stdout = false): Promise<{ exitCode: number }> {
  if (bytes.length > configuration.limits.maxOutputBytes) throw new FsError("EFBIG", { message: "timeout output limit exceeded" });
  await writeBytes(stdout ? context.stdout : context.stderr, bytes, context.signal);
  return { exitCode };
}

function childInvoker(context: CommandContext, fallback: CommandInvoker | undefined): { readonly invoke: CommandInvoker; readonly receiver: unknown } | undefined {
  if ("invoke" in context) {
    const invoke = context.invoke;
    return typeof invoke === "function" ? { invoke, receiver: context } : undefined;
  }
  return fallback === undefined ? undefined : { invoke: fallback, receiver: undefined };
}

function expandLongOption(token: string): string {
  if (!token.startsWith("--") || token === "--") return token;
  const equals = token.indexOf("=");
  const prefix = equals === -1 ? token : token.slice(0, equals);
  let match: string | undefined;
  for (const option of longOptions) {
    if (option === prefix) return token;
    if (!option.startsWith(prefix)) continue;
    if (match !== undefined) return token;
    match = option;
  }
  return match === undefined ? token : match + (equals === -1 ? "" : token.slice(equals));
}

function definition(configuration: Settings): CommandDefinition {
  return Object.freeze({
    name: "timeout",
    description: "Run a virtual command with a cooperative time limit",
    async execute(context: CommandContext) {
      context.signal.throwIfAborted();
      const originalArgs = context.args;
      const locale = context.env.LC_ALL || context.env.LC_NUMERIC || context.env.LANG || "C";
      if (originalArgs.length > configuration.limits.maxArguments) throw new FsError("EFBIG", { message: "timeout argument count limit exceeded" });
      const suppliedValues = "argumentValues" in context ? context.argumentValues : undefined;
      const ownedArguments = suppliedValues === undefined ? undefined : getCommandArguments(context);
      let argumentBytes = 0;
      for (const argument of ownedArguments?.values ?? originalArgs) {
        argumentBytes += shellValueByteLength(argument);
        if (argumentBytes > configuration.limits.maxArgumentBytes) throw new FsError("EFBIG", { message: "timeout argument limit exceeded" });
      }
      let offset = 0;
      let preserveStatus = false;
      let verbose = false;
      let foreground = false;
      let signalNumber = 15;
      let explicitSignal = false;
      let killAfterMilliseconds: number | undefined;
      while (offset < originalArgs.length) {
        const originalToken = originalArgs[offset]!;
        const token = expandLongOption(originalToken);
        if (token === "--") {
          offset++;
          break;
        }
        if (token === "--help") return status(configuration, context, records.help, 0, true);
        if (token === "--version") return status(configuration, context, records.version, 0, true);
        if (token === "-" || !token.startsWith("-")) break;
        if (token === "--verbose") { verbose = true; offset++; continue; }
        if (token === "--foreground") { foreground = true; offset++; continue; }
        if (token === "--preserve-status") { preserveStatus = true; offset++; continue; }
        if (token === "--kill-after" || token.startsWith("--kill-after=")) {
          const duration = token === "--kill-after" ? originalArgs[++offset] : token.slice(13);
          if (duration === undefined) return argumentError(configuration, context, `option '${originalToken}' requires an argument`);
          const killAfter = parseDuration(duration, locale);
          if (killAfter.kind === "invalid") return argumentError(configuration, context,
            `invalid time interval ‘${durationOperand(ownedArguments?.bytes(offset)?.subarray(originalToken.indexOf("=") + 1) ?? encoder.encode(duration))}’`);
          if (killAfter.kind === "overflow") return argumentError(configuration, context, `duration ‘${duration}’ exceeds supported range`);
          killAfterMilliseconds = killAfter.milliseconds;
          offset++;
          continue;
        }
        if (token === "--signal" || token.startsWith("--signal=")) {
          const signalToken = token === "--signal" ? originalArgs[++offset] : token.slice(9);
          if (signalToken === undefined) return argumentError(configuration, context, `option '${originalToken}' requires an argument`);
          const parsedSignal = parseSignal(signalToken);
          if (parsedSignal === undefined) return argumentError(configuration, context, `‘${signalToken}’: invalid signal`);
          signalNumber = parsedSignal;
          explicitSignal = true;
          offset++;
          continue;
        }
        if (!token.startsWith("--")) {
          let position = 1;
          while (position < token.length) {
            const flag = token[position]!;
            if (flag === "v") { verbose = true; position++; continue; }
            if (flag === "f") { foreground = true; position++; continue; }
            if (flag === "p") { preserveStatus = true; position++; continue; }
            if (flag === "k") {
              const duration = token.slice(position + 1) || originalArgs[++offset];
              if (duration === undefined) return argumentError(configuration, context, `option requires an argument -- '${flag}'`);
              const killAfter = parseDuration(duration, locale);
              if (killAfter.kind === "invalid") return argumentError(configuration, context,
                `invalid time interval ‘${durationOperand(ownedArguments?.bytes(offset)?.subarray(token.length > position + 1 ? position + 1 : 0) ?? encoder.encode(duration))}’`);
              if (killAfter.kind === "overflow") return argumentError(configuration, context, `duration ‘${duration}’ exceeds supported range`);
              killAfterMilliseconds = killAfter.milliseconds;
              break;
            }
            if (flag === "s") {
              const signalToken = token.slice(position + 1) || originalArgs[++offset];
              if (signalToken === undefined) return argumentError(configuration, context, `option requires an argument -- '${flag}'`);
              const parsedSignal = parseSignal(signalToken);
              if (parsedSignal === undefined) return argumentError(configuration, context, `‘${signalToken}’: invalid signal`);
              signalNumber = parsedSignal;
              explicitSignal = true;
              break;
            }
            return argumentError(configuration, context, `invalid option -- '${flag}'`);
          }
          offset++;
          continue;
        }
        const optionName = token.split("=", 1)[0]!;
        if (longOptions.includes(optionName)) return argumentError(configuration, context, `option '${optionName}' doesn't allow an argument`);
        const matches = longOptions.filter(option => option.startsWith(optionName));
        if (matches.length > 1) return argumentError(configuration, context, `option '${originalToken}' is ambiguous; possibilities: ${matches.map(option => `'${option}'`).join(" ")}`);
        return argumentError(configuration, context, `unrecognized option '${originalToken}'`);
      }
      const durationToken = originalArgs[offset];
      if (durationToken === undefined) return argumentError(configuration, context, "missing operand");
      const parsed = parseDuration(durationToken, locale);
      if (parsed.kind === "invalid") return argumentError(configuration, context,
        `invalid time interval ‘${durationOperand(ownedArguments?.bytes(offset) ?? encoder.encode(durationToken))}’`);
      if (parsed.kind === "overflow") return argumentError(configuration, context, `duration ‘${durationToken}’ exceeds supported range`);
      const command = originalArgs[offset + 1];
      if (command === undefined) return argumentError(configuration, context, `missing operand after ‘${durationToken}’`);
      const argumentValues = ownedArguments?.slice(offset + 2);
      const args = argumentValues?.args ?? Object.freeze(originalArgs.slice(offset + 2));
      const streams = {
        externalInvocation: true,
        ...(argumentValues === undefined ? {} : { argumentValues }),
        stdin: context.stdin,
        ...(context.stdinIsDefault === undefined ? {} : { stdinIsDefault: context.stdinIsDefault }),
        stdout: context.stdout,
        stderr: context.stderr,
      };
      const killAfterPolicy = configuration.killAfterPolicy ?? context.capabilities?.timeoutKillAfterPolicy as KillAfterPolicy | undefined;
      if ((typeof killAfterPolicy === "function" || killAfterMilliseconds !== undefined && killAfterMilliseconds !== 0) && parsed.milliseconds !== 0 && parsed.milliseconds !== Infinity) {
        context.signal.throwIfAborted();
        if (typeof killAfterPolicy !== "function") return status(configuration, context, records.escalationUnavailable, 125);
        let result: { readonly exitCode: number };
        try {
          result = await killAfterPolicy(context, command, args, { signal: context.signal, ...streams }, Object.freeze({
            durationMilliseconds: parsed.milliseconds, killAfterMilliseconds: killAfterMilliseconds === undefined || killAfterMilliseconds === 0 ? Infinity : killAfterMilliseconds, signalNumber, preserveStatus,
            ...(foreground ? { foreground: true as const } : {}),
            ...(verbose ? { verbose: true as const } : {}),
          }));
        } catch (error) {
          context.signal.throwIfAborted();
          throw error;
        }
        context.signal.throwIfAborted();
        return result;
      }
      const selected = childInvoker(context, configuration.invoke);
      if (parsed.milliseconds === 0 || parsed.milliseconds === Infinity) {
        if (selected === undefined) return status(configuration, context, records.invokeUnavailable, 125);
        context.signal.throwIfAborted();
        let result: { readonly exitCode: number };
        try {
          result = await Reflect.apply(selected.invoke, selected.receiver, [command, args, { signal: context.signal, ...streams }]);
        } catch (error) {
          context.signal.throwIfAborted();
          throw error;
        }
        context.signal.throwIfAborted();
        return result;
      }

      // Cancellation cannot implement signal dispositions or process-group
      // targeting. Only the trusted policy above can admit those requests.
      if (foreground || explicitSignal && signalNumber !== 0) return status(configuration, context, records.signalsUnavailable, 125);
      if (selected === undefined) return status(configuration, context, records.invokeUnavailable, 125);

      context.signal.throwIfAborted();
      let diagnostic: Promise<unknown> | undefined;
      let diagnosticFailed = false;
      let diagnosticFailure: unknown;
      const deadline = createDeadline(configuration.scheduler, parsed.milliseconds, configuration.maxTimerMilliseconds, signalNumber !== 0, verbose ? () => {
        diagnostic = status(configuration, context, encoder.encode(`timeout: cooperative deadline expired (signal ${signalNumber === 0 ? "0" : "TERM"}) for command ‘${command}’\n`), 0)
          .catch(error => { diagnosticFailed = true; diagnosticFailure = error; });
      } : undefined);
      context.registerCleanup?.(deadline.retire);
      try { deadline.start(); }
      catch {
        let retirementFailed = false;
        let retirementFailure: unknown;
        try { await deadline.retire(); }
        catch (error) {
          retirementFailed = true;
          retirementFailure = error;
        }
        context.signal.throwIfAborted();
        if (retirementFailed) throw retirementFailure;
        return status(configuration, context, records.timerSetupFailed, 125);
      }

      let returned = false;
      let result: { readonly exitCode: number } | undefined;
      let invocationFailure: unknown;
      try {
        result = await Reflect.apply(selected.invoke, selected.receiver, [command, args, { signal: AbortSignal.any([context.signal, deadline.signal]), ...streams }]);
        returned = true;
      } catch (error) {
        invocationFailure = error;
      }
      let retirementFailed = false;
      let retirementFailure: unknown;
      try { await deadline.retire(); }
      catch (error) {
        retirementFailed = true;
        retirementFailure = error;
      }
      await diagnostic;
      context.signal.throwIfAborted();
      if (!returned && invocationFailure !== deadline.deadlineReason && invocationFailure !== deadline.timerFailureReason) throw invocationFailure;
      if (retirementFailed) throw retirementFailure;
      if (diagnosticFailed) throw diagnosticFailure;
      if (!returned && invocationFailure === deadline.deadlineReason) return { exitCode: preserveStatus ? 143 : 124 };
      if (deadline.signal.aborted && deadline.signal.reason === deadline.timerFailureReason) return status(configuration, context, records.timerSetupFailed, 125);
      if (deadline.expired && !preserveStatus) return { exitCode: 124 };
      return result!;
    },
  });
}

export function createTimeoutCommand(options?: TimeoutCommandOptions): CommandDefinition {
  const configuration = settings(options, false);
  const def = definition(configuration);
  if (configuration.defaultExecutor) builtInDirectContextExecutors.add(def.execute);
  return def;
}

export function createTimeoutCommands(options?: TimeoutCommandsOptions): readonly CommandDefinition[] {
  const configuration = settings(options, true);
  const def = definition(configuration);
  if (configuration.defaultExecutor) builtInDirectContextExecutors.add(def.execute);
  return Object.freeze([def]);
}

export function evalSyncTimeout(args: readonly string[]): string | undefined {
  if (args.length === 1) {
    if (expandLongOption(args[0]!) === "--version") return "timeout (virtual-bash cooperative profile)\n";
    if (expandLongOption(args[0]!) === "--help") return help;
  }
  let i = 0;
  let killAfterMs: number | undefined;
  while (i < args.length) {
    const a = expandLongOption(args[i]!);
    if (a === "--") { i++; break; }
    if (a === "-" || !a.startsWith("-")) break;
    if (a === "--preserve-status" || a === "-v" || a === "--verbose") { i++; continue; }
    if (a === "--kill-after" || a.startsWith("--kill-after=")) {
      const kaTok = a === "--kill-after" ? args[++i] : a.slice(13);
      if (kaTok === undefined) return undefined;
      const ka = parseDuration(kaTok);
      if (ka.kind !== "value") return undefined;
      killAfterMs = ka.milliseconds;
      i++;
      continue;
    }
    if (!a.startsWith("--")) {
      let pos = 1;
      let ok = true;
      while (pos < a.length) {
        const ch = a[pos]!;
        if (ch === "v" || ch === "p") { pos++; continue; }
        if (ch === "k") {
          const kaTok = a.slice(pos + 1) || args[++i];
          if (kaTok === undefined) { ok = false; break; }
          const ka = parseDuration(kaTok);
          if (ka.kind !== "value") { ok = false; break; }
          killAfterMs = ka.milliseconds;
          break;
        }
        ok = false;
        break;
      }
      if (!ok) return undefined;
      i++;
      continue;
    }
    return undefined;
  }
  if (i >= args.length) return undefined;
  const durStr = args[i]!;
  const parsed = parseDuration(durStr);
  if (parsed.kind !== "value" || parsed.milliseconds <= 0) return undefined;
  if (killAfterMs !== undefined && killAfterMs !== 0 && parsed.milliseconds !== 0 && parsed.milliseconds !== Infinity) {
    return undefined;
  }
  i++;
  if (i >= args.length) return undefined;
  const subCmd = args[i]!;
  const subArgs = args.slice(i + 1);
  if (subCmd === "echo") {
    let noNewline = false;
    let start = 0;
    if (subArgs[0] === "-n") {
      if (subArgs[1]?.startsWith("-")) return undefined;
      noNewline = true; start = 1;
    }
    else if (subArgs[0]?.startsWith("-")) return undefined;
    return subArgs.slice(start).join(" ") + (noNewline ? "" : "\n");
  }
  if (subCmd === "true") return gnuInformationSync(subCmd, subArgs, true) ?? "";
  if (subCmd === "dirname" && subArgs.length >= 1 && subArgs.every(x => !x.startsWith("-"))) {
    return subArgs.map(p => {
      if (!p) return ".";
      const s = p.replace(/\/+$/, "");
      if (!s) return "/";
      const sl = s.lastIndexOf("/");
      if (sl < 0) return ".";
      return s.slice(0, sl).replace(/\/+$/, "") || "/";
    }).join("\n") + "\n";
  }
  if (subCmd === "basename" && subArgs.length >= 1 && subArgs.length <= 2 && subArgs.every(x => !x.startsWith("-"))) {
    if (!subArgs[0]) return "\n";
    const clean = subArgs[0]!.replace(/\/+$/, "");
    if (!clean) return "/\n";
    let base = clean.slice(clean.lastIndexOf("/") + 1);
    const suf = subArgs[1];
    if (suf && base.length > suf.length && base.endsWith(suf)) base = base.slice(0, -suf.length);
    return base + "\n";
  }
  if (subCmd === "printf" && subArgs.length >= 1) {
    const fmt = subArgs[0]!;
    const vals = subArgs.slice(1);
    let vIdx = 0;
    let res = "";
    const applyOnce = (): boolean => {
      for (let k = 0; k < fmt.length; k++) {
        if (fmt[k] === "\\") {
          const nxt = fmt[++k];
          if (nxt === "n") res += "\n";
          else if (nxt === "t") res += "\t";
          else if (nxt === "\\") res += "\\";
          else return false;
        } else if (fmt[k] === "%") {
          const nxt = fmt[++k];
          if (nxt === "%") res += "%";
          else if (nxt === "s") res += vals[vIdx++] ?? "";
          else if (nxt === "d") {
            const raw = vals[vIdx++] ?? "0";
            const digits = raw.startsWith("-") ? raw.slice(1) : raw;
            // Leave alternate bases and overflow diagnostics to the full command.
            if (digits.length === 0 || digits.length > 19 || (digits.length > 1 && digits[0] === "0")) return false;
            for (const digit of digits) if (digit < "0" || digit > "9") return false;
            const value = BigInt(raw);
            if (value < -9223372036854775808n || value > 9223372036854775807n) return false;
            res += String(value);
          } else return false;
        } else {
          res += fmt[k]!;
        }
      }
      return true;
    };
    if (vals.length === 0) {
      if (!applyOnce()) return undefined;
    } else {
      while (vIdx < vals.length) {
        const before = vIdx;
        if (!applyOnce()) return undefined;
        if (vIdx === before) break;
      }
    }
    return res;
  }
  return undefined;
}

export function timeoutCommands(options?: TimeoutCommandsOptions): VirtualShellPlugin {
  const configuration = settings(options, true);
  const commands = Object.freeze([definition(configuration)]);
  return {
    name: "timeout-commands",
    setup(host) {
      if (!configuration.replace) for (const command of commands) {
        if (host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`);
      }
      for (const command of commands) host.commands.register(command, { replace: configuration.replace });
    },
  };
}

syncCommandEvaluators.evalSyncTimeout = evalSyncTimeout;
export { signalName } from "./signal.js";
