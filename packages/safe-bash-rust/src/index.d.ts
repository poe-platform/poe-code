import type { CommandContext, CommandDefinition, CommandResult, RegisterCommandOptions } from "safe-bash-contracts/command";
import type { VirtualShellPlugin } from "safe-bash-contracts/plugin";
import type { ShellSessionState, ShellSessionHooks, ShellExecOptions } from "@poe-platform/safe-bash";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";

export interface RustWasmFileInit {
  readonly content: string | Uint8Array;
  readonly mode?: number;
  readonly mtime?: Date;
}

export interface RustWasmBashOptions {
  readonly fs?: FuseFileSystem;
  readonly hooks?: ShellSessionHooks;
  readonly onInternalError?: ShellExecOptions["onInternalError"];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly directories?: readonly string[];
  readonly files?: Readonly<Record<string, string | Uint8Array | RustWasmFileInit>>;
  readonly symlinks?: Readonly<Record<string, string>>;
  /** Native execution rejects finite maxCpuMs; omit it or use Infinity for unrestricted CPU. */
  readonly limits?: Readonly<Record<string, number | undefined>> | object;
  readonly memoryFsOptions?: Readonly<{
    maxBytes?: number;
    maxFileBytes?: number;
    maxRetainedBytes?: number;
    maxMetadataUnits?: number;
  }>;
  readonly forceNative?: boolean;
  readonly deviceView?: "default" | "provided";
  readonly companionFactory?: () => { shell: unknown; fs: FuseFileSystem };
  readonly companionSeed?: (fs: FuseFileSystem) => Promise<void>;
  readonly profile?: "warm-memory-fastpath" | "overlay-cow-fs" | "strict-budgets-mount-dev";
  readonly ShellLimitError?: unknown;
}

/** Native execution rejects finite limits.maxCpuMs before running the script. */
export type RustWasmExecOptions = Omit<ShellExecOptions, "fs"> & { readonly fs?: FuseFileSystem };

export interface RustWasmExecResult {
  readonly state?: ShellSessionState;
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutBytes: Uint8Array;
  readonly stderrBytes: Uint8Array;
  readonly exitCode: number;
  readonly cwd: string;
  readonly env: Record<string, string>;
}

type StreamCommandContext = Pick<CommandContext, "command" | "argv0" | "args" | "argumentValues" | "cwd" | "env" | "stdin" | "stdinIsDefault" | "stdout" | "stderr" | "signal" | "capabilities" | "onInternalError"> & {readonly registerCleanup: NonNullable<CommandContext["registerCleanup"]>; readonly invoke: NonNullable<CommandContext["invoke"]>; readonly fs: FuseFileSystem};
type StreamMiddleware = (context: StreamCommandContext, next: () => Promise<CommandResult>) => CommandResult | Promise<CommandResult>;
type StreamCommand = Omit<CommandDefinition, "execute"> & {
  readonly execute: (context: StreamCommandContext) => CommandResult | Promise<CommandResult>;
};

interface StreamCommandRegistry {
  register(command: StreamCommand, options?: RegisterCommandOptions): this;
  get(name: string): StreamCommand | undefined;
  has(name: string): boolean;
  unregister(name: string): boolean;
  list(): readonly StreamCommand[];
}

export class ShellLimitError extends Error {
  readonly limit: string;
  constructor(limit: string);
}

export class RustWasmBash {
  readonly shell: this;
  readonly fs: FuseFileSystem;
  readonly forceNative: boolean;
  readonly state: {
    cwd: string;
    env: Record<string, string>;
    vars: Record<string, string>;
    functions: Record<string, string>;
  };

  constructor(options?: RustWasmBashOptions);
  register(command: StreamCommand, options?: RegisterCommandOptions): this;
  use(plugin: StreamMiddleware | {
    readonly name?: string;
    setup(host: {commands: StreamCommandRegistry; use(middleware: StreamMiddleware): void; provideCapabilities(defaults: NonNullable<CommandContext["capabilities"]>): void; registerFileSystem: RustWasmBash["registerFileSystem"]}): void | Promise<void>;
    dispose?(): void | Promise<void>;
  }): this;
  use(plugin: VirtualShellPlugin): this;
  mountDevices(): void;
  setLimits(limits: Readonly<Record<string, number | undefined>> | object): void;
  setEnv(key: string, value: string): void;
  execSync(script: string, stdin?: string | Uint8Array): RustWasmExecResult;
  exec(script: string, options?: RustWasmExecOptions): Promise<RustWasmExecResult>;
  registerFileSystem(scheme: string, factory: (options: Readonly<Record<string, unknown>>) => FuseFileSystem | Promise<FuseFileSystem>): void;
  createFileSystem(scheme: string, options?: Readonly<Record<string, unknown>>): Promise<FuseFileSystem>;
  createSession(initialState?: ShellSessionState): {
    state: ShellSessionState | undefined;
    exec(script: string, options?: RustWasmExecOptions): Promise<RustWasmExecResult>;
    dispose(): Promise<void>;
  };
  dispose(): void | Promise<void>;
}

export function createRustWasmBash(options?: RustWasmBashOptions): RustWasmBash;
