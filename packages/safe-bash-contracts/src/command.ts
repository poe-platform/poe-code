import { builtInDirectContextExecutors } from "./runtime-control.js";
import type { FuseStat, FuseFileSystem } from "./filesystem.js";
import type { BytePath } from "@poe-code/safe-fs/contracts";
import type { CommandFileSystemRequirement } from "./command-requirements.js";
import type { CommandFileDescriptor } from "./filesystem-descriptor.js";
import type { ByteSink, ByteSource } from "./io.js";
import type { ProcessSignals } from "./process.js";
import type { AdmittedHandles } from "./descriptor-lease.js";
export type { AdmittedHandles, DescriptorLease, DescriptorRight } from "./descriptor-lease.js";
export { createAdmittedFuseSource } from "./descriptor-lease.js";
import { concatShellValues, shellValueBytes, shellValueFromBytes, shellValueText, type ShellValue, type ValueAllocation, type ValueReservation } from "./value.js";

export interface CommandArguments {
  readonly args: readonly string[];
  readonly values: readonly ShellValue[];
  bytes(index: number): Uint8Array | undefined;
  slice(start?: number, end?: number): CommandArguments;
  select(indices: readonly number[]): CommandArguments;
  concat(...others: readonly CommandArguments[]): CommandArguments;
  withValues(values: readonly (ShellValue | Uint8Array)[]): CommandArguments;
  join(separator?: ShellValue): ShellValue;
}

const argumentCarriers = new WeakSet<CommandArguments>();
const frozenStringCarrierCache = new WeakMap<readonly string[], CommandArguments>();

export class CommandArgumentIdentityError extends TypeError {
  constructor() {
    super("Command argument identity does not match its carrier");
  }
}

class OwnedCommandArguments implements CommandArguments {
  readonly args: readonly string[];
  readonly values: readonly ShellValue[];
  readonly #allocation: ValueAllocation | undefined;

  constructor(args: readonly string[], values: readonly ShellValue[], allocation: ValueAllocation | undefined) {
    this.args = args;
    this.values = values;
    this.#allocation = allocation;
    Object.freeze(this);
  }

  bytes(index: number): Uint8Array | undefined {
    return Number.isInteger(index) && index >= 0 && index < this.values.length
      ? shellValueBytes(this.values[index]!, this.#allocation)
      : undefined;
  }

  slice(start = 0, end = this.values.length): CommandArguments {
    const length = this.values.length;
    const offset = (index: number): number => {
      const integral = Math.trunc(index) || 0;
      return integral < 0 ? Math.max(0, length + integral) : Math.min(length, integral);
    };
    const first = offset(start);
    return ownedCommandArguments(Math.max(0, offset(end) - first), index => this.values[first + index]!, this.#allocation);
  }

  select(indices: readonly number[]): CommandArguments {
    const length = this.values.length;
    return ownedCommandArguments(() => {
      if (!Array.isArray(indices)) throw new TypeError("Command argument selection must be an array");
      return indices.length;
    }, index => {
      const selected = indices[index]!;
      if (!Number.isInteger(selected) || selected < 0 || selected >= length) throw new RangeError("Command argument index is out of range");
      return this.values[selected]!;
    }, this.#allocation, () => indices.length);
  }

  concat(...others: readonly CommandArguments[]): CommandArguments {
    const length = this.values.length;
    let total = length;
    for (const other of others) {
      if (!argumentCarriers.has(other)) throw new TypeError("Expected owned command arguments");
      total += other.values.length;
    }
    return ownedCommandArguments(total, index => {
      if (index < length) return this.values[index]!;
      let offset = index - length;
      for (const other of others) {
        if (offset < other.values.length) return other.values[offset]!;
        offset -= other.values.length;
      }
      throw new RangeError("Command argument index is out of range");
    }, this.#allocation);
  }

  withValues(incoming: readonly (ShellValue | Uint8Array)[]): CommandArguments {
    return ownedCommandArguments(() => {
      if (!Array.isArray(incoming)) throw new TypeError("Command arguments must be an array");
      return incoming.length;
    }, index => incoming[index]!, this.#allocation, () => incoming.length);
  }

  join(separator: ShellValue = ""): ShellValue {
    const length = this.values.length;
    this.#allocation?.assertOpen();
    const count = Math.max(0, length * 2 - 1);
    const bytes = 128 + count * 16;
    if (!Number.isSafeInteger(bytes) || !Number.isSafeInteger(count + 1)) throw new RangeError("Command argument join allocation is too large");
    const transaction = argumentAllocation(this.#allocation);
    const scratch = transaction.allocation?.reserve(bytes, count + 1);
    try {
      const parts: ShellValue[] = [];
      for (let index = 0; index < length; index++) {
        if (index) parts.push(separator);
        parts.push(this.values[index]!);
      }
      Object.freeze(parts);
      scratch?.commit(parts);
      const result = concatShellValues(parts, transaction.allocation);
      scratch?.release();
      return result;
    } catch (error) {
      return transaction.rollback(error);
    }
  }
}

function argumentAllocation(allocation?: ValueAllocation) {
  const reservations: ValueReservation[] = [];
  const tracked: ValueAllocation | undefined = allocation && {
    assertOpen() { allocation.assertOpen(); },
    reserve(bytes, slots) {
      const reservation = allocation.reserve(bytes, slots);
      let released = false;
      const owned: ValueReservation = {
        commit(value) { reservation.commit(value); },
        release() {
          if (released) return;
          released = true;
          reservation.release();
        },
      };
      reservations.push(owned);
      return owned;
    },
  };
  return {
    allocation: tracked,
    rollback(error: unknown): never {
      const failures: unknown[] = [error];
      for (let index = reservations.length - 1; index >= 0; index--) {
        try { reservations[index]!.release(); }
        catch (cleanup) { failures.push(cleanup); }
      }
      if (failures.length > 1) throw new AggregateError(failures, "Command argument allocation and release failed");
      throw error;
    },
  };
}

function ownedCommandArguments(
  size: number | (() => number), valueAt: (index: number) => ShellValue | Uint8Array, allocation?: ValueAllocation,
  extent?: () => number,
): CommandArguments {
  allocation?.assertOpen();
  const length = typeof size === "number" ? size : size();
  const bytes = 128 + length * 40;
  const slots = length * 4 + 1;
  if (!Number.isSafeInteger(length) || length < 0 || !Number.isSafeInteger(bytes) || !Number.isSafeInteger(slots)) {
    throw new RangeError("Command argument allocation is too large");
  }
  const transaction = argumentAllocation(allocation);
  const reservation = transaction.allocation?.reserve(bytes, slots);
  try {
    if (extent && extent() !== length) throw new TypeError("Command argument extent changed during admission");
    const snapshot: (ShellValue | Uint8Array)[] = [];
    for (let index = 0; index < length; index++) snapshot.push(valueAt(index));
    if (extent && extent() !== length) throw new TypeError("Command argument extent changed during admission");
    let carrier: CommandArguments;
    if (snapshot.every((value): value is string => typeof value === "string")) {
      const frozen = Object.freeze(snapshot);
      carrier = new OwnedCommandArguments(frozen, frozen, allocation);
    } else {
      const values: ShellValue[] = [];
      const args: string[] = [];
      for (const incoming of snapshot) {
        const value = incoming instanceof Uint8Array ? shellValueFromBytes(incoming, transaction.allocation) : incoming;
        args.push(shellValueText(value));
        values.push(value);
      }
      Object.freeze(values);
      Object.freeze(args);
      carrier = new OwnedCommandArguments(args, values, allocation);
    }
    reservation?.commit(carrier);
    argumentCarriers.add(carrier);
    return carrier;
  } catch (error) {
    return transaction.rollback(error);
  }
}

export function createCommandArguments(values: readonly ShellValue[], allocation?: ValueAllocation): CommandArguments {
  if (allocation === undefined && Array.isArray(values)) {
    const cached = frozenStringCarrierCache.get(values as readonly string[]);
    if (cached) return cached;
    const length = values.length;
    const copy = new Array<string>(length);
    let allStr = true;
    for (let i = 0; i < length; i++) {
      const v = values[i];
      if (typeof v !== "string") { allStr = false; break; }
      copy[i] = v;
    }
    if (allStr && values.length === length) {
      const frozen = Object.freeze(copy);
      const carrier = new OwnedCommandArguments(frozen, frozen, undefined);
      argumentCarriers.add(carrier);
      frozenStringCarrierCache.set(frozen, carrier);
      return carrier;
    }
  }
  return ownedCommandArguments(() => {
    if (!Array.isArray(values)) throw new TypeError("Command arguments must be an array");
    return values.length;
  }, index => values[index]!, allocation, () => values.length);
}

export function getCommandArguments(context: Pick<CommandContext, "args" | "argumentValues">): CommandArguments {
  const carrier = context.argumentValues;
  if (carrier === undefined) return createCommandArguments(context.args);
  if (!argumentCarriers.has(carrier)) throw new TypeError("Expected owned command arguments");
  if (carrier.args !== context.args) throw new CommandArgumentIdentityError();
  return carrier;
}

export interface CommandInput {
  readonly stat?: FuseStat;
  readonly position: number;
  read(maxBytes: number, signal: AbortSignal): Promise<IteratorResult<Uint8Array>>;
  /** Read one available fragment, stopping after at most maxDelimiters (default 1) delimiter bytes. */
  readAvailable?(maxBytes: number, signal: AbortSignal, delimiter?: number, maxDelimiters?: number): Promise<IteratorResult<Uint8Array>>;
  seek?(absolutePosition: number, signal: AbortSignal): Promise<void>;
}

export interface CommandInvokeOptions {
  /** Zeroth argument identity; command remains the name used for lookup. */
  readonly argv0?: string | undefined;
  readonly admittedHandles?: AdmittedHandles | undefined;
  readonly processSignals?: ProcessSignals | undefined;
  readonly argumentValues?: CommandArguments;
  readonly signal?: AbortSignal | undefined;
  readonly stdin?: ByteSource;
  readonly stdinIsDefault?: boolean;
  readonly stdout?: ByteSink;
  readonly stderr?: ByteSink;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly replaceEnv?: boolean;
  /** Prefer registered external command variants and exclude unexported shell functions. */
  readonly externalInvocation?: boolean;
  /** Notify after executable lookup succeeds, before the command runs or consumes input. */
  readonly onLaunch?: () => void;
  /** Report a launch failure instead of writing the shell diagnostic; child stderr is unchanged. */
  readonly onLaunchFailure?: (reason: string) => void | Promise<void>;
}

export type CommandInvoker = (
  command: string,
  args: readonly string[],
  options?: CommandInvokeOptions,
) => Promise<CommandResult>;

export type InvocationCleanup = () => void | Promise<void>;

export type InternalErrorHandler = (error: unknown) => void | Promise<void>;

/** Borrowed host capabilities carried through dispatch. These cannot replace invocation-owned I/O. */
export interface InvocationCapabilities {
  readonly services?: object | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
  readonly [extension: string]: unknown;
}

export interface CommandContext {
  /** Virtual executables supplied by the shell, independent of filesystem entries. */
  readonly commandDiscovery?: {
    readonly defaultPath?: string | undefined;
    isExecutable(path: string): boolean;
  };

  /** Zeroth argument identity; command remains the name used for lookup. */
  readonly argv0?: string | undefined;
  /** Live caller state; omitted by hosts that cannot answer shell predicates. */
  readonly shellPredicates?: {
    variable(name: string): boolean;
    reference(name: string): boolean;
    option(name: string): boolean;
    terminal(descriptor: number): boolean;
    /** Metadata of an open virtual file descriptor; undefined when closed, ENOTSUP when unobservable. */
    descriptorStat?(descriptor: number): Promise<FuseStat | undefined>;
    /** Compare retained shell descriptors with each other or a live pathname. */
    sameFile?(left: string | BytePath, right: string | BytePath): Promise<boolean>;
  };
  readonly capabilities?: InvocationCapabilities | undefined;
  readonly admittedHandles?: AdmittedHandles | undefined;
  readonly processSignals?: ProcessSignals | undefined;
  readonly onInternalError?: InternalErrorHandler | undefined;
  readonly executionScope?: object;
  readonly command: string;
  readonly args: readonly string[];
  readonly argumentValues?: CommandArguments;
  readonly stdin: ByteSource;
  readonly stdinInput?: CommandInput;
  readonly stdinIsDefault?: boolean;
  readonly stdout: ByteSink;
  readonly stdoutFile?: {
    readonly path: string;
    readonly seekable?: boolean;
    readonly position?: bigint | undefined;
    /** Enable append for this open descriptor and all duplicates, without moving its cursor. */
    enableAppend?(): void;
    readonly getattr?: CommandFileDescriptor["getattr"];
    readonly setattr?: CommandFileDescriptor["setattr"];
    seek?(position: bigint, options?: import("@poe-code/safe-fs").FsOptions): Promise<void>;
    sync?(dataOnly: boolean, options?: import("@poe-code/safe-fs").FsOptions): Promise<void>;
  };
  readonly stderr: ByteSink;
  cwd: string;
  env: Record<string, string>;
  readonly fs: FuseFileSystem;
  readonly signal: AbortSignal;
  /** Synchronously checks the owning execution budget; propagate its thrown reason unchanged. */
  readonly checkBudget?: () => void;
  readonly inputBudget?: { readonly maxBytes: number; check(totalBytes: number): void };
  /** Shared live working-memory admission. Reserve before allocation; call the
   * returned release when storage retires, including failure and cancellation.
   * Nested commands retain the same owning invocation's budget. */
  readonly memoryBudget?: { reserve(bytes: number): () => void };
  readonly invoke?: CommandInvoker;
  readonly registerCleanup?: (cleanup: InvocationCleanup) => void;
  /** Settle already-started work and release owned files after cancellation.
   * Acquire this callback before starting cancellable work.
   * Retains filesystem authority, creation mask, pathname and operation limits.
   * The filesystem and signal expire when the callback settles. The invocation
   * drains admitted callbacks and rejects new finalization after it closes.
   * Pass the current context filesystem so forwarded narrower views cannot
   * recover the original authority. Replaced filesystems are rejected. */
  readonly finalizeFileSystem?: <T>(fs: FuseFileSystem, operation: (fs: FuseFileSystem, signal: AbortSignal) => Promise<T>) => Promise<T>;
}

export interface CommandResult {
  readonly exitCode: number;
  /** The command could not be launched, rather than running and exiting. */
  readonly launchFailure?: boolean;
}

export type CommandHandler = (
  context: CommandContext,
) => CommandResult | Promise<CommandResult>;

export type AsyncCommandHandler = (context: CommandContext) => Promise<CommandResult>;

export const commandRuntimeIdentity: object = Object.freeze({});

export { builtInDirectContextExecutors };

export interface CommandDefinition {
  readonly name: string;
  readonly runtimeIdentity?: object;
  /** A suite-provided default that yields to a dedicated command definition. */
  readonly fallback?: boolean;
  readonly description?: string;
  readonly filesystemRequirements?: readonly CommandFileSystemRequirement[];
  readonly execute: CommandHandler;
}

export function isDefaultCommandOptions(options?: unknown): boolean {
  if (!options || typeof options !== "object") return true;
  for (const [k, v] of Object.entries(options as Record<string, unknown>)) {
    if (k !== "replace" && v !== undefined) return false;
  }
  return true;
}

export function registerDefaultExecutor<T extends CommandDefinition>(def: T, options?: unknown): T {
  if (isDefaultCommandOptions(options)) builtInDirectContextExecutors.add(def.execute);
  return def;
}

export function registerDefaultExecutors<T extends readonly CommandDefinition[]>(defs: T, options?: unknown): T {
  if (isDefaultCommandOptions(options)) {
    for (let i = 0; i < defs.length; i++) builtInDirectContextExecutors.add(defs[i]!.execute);
  }
  return defs;
}

export interface RegisterCommandOptions {
  readonly replace?: boolean;
}

export class CommandRegistry {
  readonly #commands = new Map<string, CommandDefinition>();

  constructor(commands: Iterable<CommandDefinition> = []) {
    for (const command of commands) this.register(command);
  }

  register(command: CommandDefinition, options: RegisterCommandOptions = {}): this {
    const { name, execute, runtimeIdentity, ...metadata } = command;
    if (typeof name !== "string" || !name || /[\s/\0]/u.test(name)) {
      throw new TypeError("Command names must be nonempty and contain no whitespace, slash, or NUL");
    }
    if (typeof execute !== "function") {
      throw new TypeError("Command execute must be a function");
    }
    if (runtimeIdentity !== undefined && runtimeIdentity !== commandRuntimeIdentity) {
      throw new TypeError("Command requires its matching shell runtime; do not mix source and compiled runtime modules");
    }
    const existing = this.#commands.get(name);
    if (existing && !options.replace) {
      if (command.fallback && !existing.fallback) return this;
      if (command.fallback || !existing.fallback) throw new Error(`Command already registered: ${name}`);
    }
    this.#commands.set(name, Object.freeze({ ...metadata, name, execute, ...(runtimeIdentity === undefined ? {} : { runtimeIdentity }) }));
    return this;
  }

  get(name: string): CommandDefinition | undefined {
    return this.#commands.get(name);
  }

  has(name: string): boolean {
    return this.#commands.has(name);
  }

  unregister(name: string): boolean {
    return this.#commands.delete(name);
  }

  list(): readonly CommandDefinition[] {
    return Array.from(this.#commands.values());
  }
}

export function validateExitCode(exitCode: number): number {
  if (!Number.isInteger(exitCode) || exitCode < 0 || exitCode > 255) {
    throw new RangeError("Exit status must be an integer between 0 and 255");
  }
  return exitCode;
}
