import { utf8ByteLength } from "safe-bash-byte-engine";
import { publicDiagnosticMessage } from "safe-bash-contracts/diagnostics";
import { writeDiagnostic } from "safe-bash-contracts/escaping";
import { FsError, getCommandArguments, isFsError, shellValueByteLength, writeBytes, type CommandContext, type CommandDefinition } from "safe-bash-contracts";

export interface SleepScheduler {
  now(): number;
  setTimeout(callback: () => void, milliseconds: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const defaultSleepScheduler: SleepScheduler = {
  now: () => performance.now(),
  setTimeout: (callback, milliseconds) => setTimeout(callback, milliseconds),
  clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface TimeEnvLimits {
  readonly maxArguments: number;
  readonly maxArgumentBytes: number;
  readonly maxOutputBytes: number;
  readonly maxEnvironmentEntries: number;
  readonly maxFormatWidth: number;
}

export interface TimeEnvCommandsOptions {
  readonly replace?: boolean;
  readonly clock?: () => number;
  readonly clockResolutionNanoseconds?: number;
  readonly defaultTimeZone?: string;
  readonly scheduler?: SleepScheduler;
  readonly maxTimerMilliseconds?: number;
  readonly limits?: Partial<TimeEnvLimits>;
}

export interface Settings {
  readonly clock: () => number;
  readonly clockResolutionNanoseconds: number;
  readonly defaultTimeZone: string;
  readonly scheduler: SleepScheduler;
  readonly maxTimerMilliseconds: number;
  readonly limits: TimeEnvLimits;
}

export function settings(options: TimeEnvCommandsOptions): Settings {
  const limits: TimeEnvLimits = { maxArguments: Infinity, maxArgumentBytes: Infinity, maxOutputBytes: Infinity,
    maxEnvironmentEntries: Infinity, maxFormatWidth: Infinity, ...options.limits };
  for (const [name, value] of Object.entries(limits)) {
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) throw new RangeError(`Invalid time-env limit: ${name}`);
  }
  const maxTimerMilliseconds = options.maxTimerMilliseconds ?? 2147483647;
  if (maxTimerMilliseconds !== Infinity && (!Number.isInteger(maxTimerMilliseconds) || maxTimerMilliseconds < 1 || maxTimerMilliseconds > 2147483647)) {
    throw new RangeError("maxTimerMilliseconds must be between 1 and 2147483647 or Infinity");
  }
  const scheduler = options.scheduler ?? defaultSleepScheduler;
  if (typeof scheduler.now !== "function" || typeof scheduler.setTimeout !== "function" || typeof scheduler.clearTimeout !== "function") {
    throw new TypeError("Invalid sleep scheduler");
  }
  if (options.clock !== undefined && typeof options.clock !== "function") throw new TypeError("Invalid date clock");
  const clockResolutionNanoseconds = options.clockResolutionNanoseconds ?? 1_000_000;
  if (!Number.isInteger(clockResolutionNanoseconds) || clockResolutionNanoseconds < 1 || clockResolutionNanoseconds > 1_000_000_000) {
    throw new RangeError("clockResolutionNanoseconds must be an integer between 1 and 1000000000");
  }
  return { clock: options.clock ?? Date.now, clockResolutionNanoseconds, defaultTimeZone: options.defaultTimeZone ?? "UTC",
    scheduler, maxTimerMilliseconds, limits };
}

export class CommandFailure extends Error {
  constructor(message: string, readonly exitCode = 1) { super(message); }
}

export function checkSize(size: number, maximum: number, label: string): void {
  if (size > maximum) throw new FsError("EFBIG", { message: `time-env ${label} limit exceeded` });
}

export async function emit(context: CommandContext, value: string | Uint8Array, limits: TimeEnvLimits,
  outputFailureExitCode?: number): Promise<void> {
  context.signal.throwIfAborted();
  context.checkBudget?.();
  const size = typeof value === "string" ? utf8ByteLength(value) : value.length;
  checkSize(size, limits.maxOutputBytes, "output");
  const releaseBytes = typeof value === "string" ? context.memoryBudget?.reserve(size) : undefined;
  try {
    const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
    for (let offset = 0; offset < bytes.length; offset += 16384) {
      context.signal.throwIfAborted();
      context.checkBudget?.();
      const end = Math.min(offset + 16384, bytes.length);
      let releaseChunk = context.memoryBudget?.reserve(end - offset);
      try {
        const chunk = bytes.slice(offset, end);
        await writeBytes({ async write(chunk) {
          // The sink owns this copy until its write settles, even if emit aborts first.
          const release = releaseChunk;
          releaseChunk = undefined;
          try { await context.stdout.write(chunk); }
          finally { release?.(); }
        } }, chunk, context.signal);
      } catch (error) {
        context.signal.throwIfAborted();
        if (outputFailureExitCode === undefined || (isFsError(error) && error.code === "EFBIG")) throw error;
        throw new CommandFailure(`write error: ${publicDiagnosticMessage(error, context.onInternalError)}`, outputFailureExitCode);
      } finally {
        releaseChunk?.();
      }
    }
  } finally {
    releaseBytes?.();
  }
}

export const timeEnvExecutorSettings = new WeakMap<CommandDefinition["execute"], Settings>();

export function command(name: string, configuration: Settings,
  execute: (context: CommandContext) => Promise<number>): CommandDefinition {
  const def: CommandDefinition = { name, async execute(context) {
    context.signal.throwIfAborted();
    context.checkBudget?.();
    // Retain a denying hook's exact reason, even if a handler catches it as a
    // CommandFailure or the hook would accept a later call.
    let budgetFailure: { reason: unknown } | undefined;
    if (context.checkBudget) {
      const owner = context;
      context = { ...context, checkBudget() {
        if (budgetFailure) throw budgetFailure.reason;
        try { owner.checkBudget!(); }
        catch (reason) { budgetFailure = { reason }; throw reason; }
      } };
    }
    checkSize(context.args.length, configuration.limits.maxArguments, "argument count");
    let size = 0;
    for (const argument of getCommandArguments(context).values) {
      context.checkBudget?.();
      size += shellValueByteLength(argument);
      checkSize(size, configuration.limits.maxArgumentBytes, "argument");
    }
    try {
      const exitCode = await execute(context);
      if (budgetFailure) throw budgetFailure.reason;
      return { exitCode };
    }
    catch (error) {
      if (budgetFailure) throw budgetFailure.reason;
      context.signal.throwIfAborted();
      if (!(error instanceof CommandFailure)) throw error;
      await writeDiagnostic(context.stderr, `${name}: ${error.message}\n`, context.signal);
      return { exitCode: error.exitCode };
    }
  } };
  timeEnvExecutorSettings.set(def.execute, configuration);
  return def;
}

export function ownEnvironment(context: CommandContext, name: string): string | undefined {
  return Object.hasOwn(context.env, name) ? context.env[name] : undefined;
}
