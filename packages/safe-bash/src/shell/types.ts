import type { ByteSink, ByteSource, CommandContext, CommandRegistry, CommandResult, FuseFileSystem } from "../contracts/index.js";
import type { ShellExtension } from "./extensions.js";
import type { GetoptsState } from "./getopts.js";
import type { InternalErrorHandler, CommandArguments, InvocationCapabilities } from "../contracts/command.js";
import type { BoundedRegexProvider } from "../commands/regex-execution/provider.js";
import type { RegexExecutionOptions } from "../commands/regex-execution/protocol.js";
import type { PredicateIdentity } from "../commands/file-predicates.js";
import type { CommandFamilyLimits } from "../commands/limits.js";

export type { CommandFamilyLimits } from "../commands/limits.js";

export interface ShellCapabilities extends InvocationCapabilities {
  /** Explicit caller identity for conditional ownership predicates; never inferred from the host. */
  readonly predicateIdentity?: PredicateIdentity | undefined;
  readonly regex?: {
    readonly executor: BoundedRegexProvider;
    readonly limits: Readonly<RegexExecutionOptions>;
  } | undefined;
}

export interface ShellInvokeOptions {
  /** Zeroth argument identity; command remains the name used for lookup. */
  readonly argv0?: string | undefined;
  readonly admittedHandles?: CommandContext["admittedHandles"];
  readonly processSignals?: CommandContext["processSignals"];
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

export interface ShellCommandContext extends CommandContext {
  readonly invoke: (command: string, args: readonly string[], options?: ShellInvokeOptions) => Promise<CommandResult>;
}

/** Resource quotas are unlimited when omitted; each supplied quota is independent. */
export interface ShellLimits {
  /** Per-invocation command-family ceilings, also applied to nested commands. */
  readonly commandLimits?: CommandFamilyLimits;
  readonly maxSyntaxDepth?: number;
  readonly maxAdmittedHandles?: number;
  readonly maxDescriptorOperations?: number;
  readonly maxDescriptorReadBytes?: number;
  readonly maxParseUnits?: number;
  readonly maxInputBytes?: number;
  /** Shared live working bytes reserved by cooperating commands. Omitted means
   * unlimited; zero rejects positive reservations. This is not a process RSS cap. */
  readonly maxMemoryBytes?: number;
  readonly maxOutputBytes?: number;
  readonly maxCommands?: number;
  /** Maximum concurrent background jobs per execution, including nested scopes and cleanup.
   * Completed jobs retain wait statuses without occupying slots. Zero rejects all launches. */
  readonly maxBackgroundJobs?: number;
  readonly maxFileSystemOperations?: number;
  /** Maximum PATH search directories consulted per lookup; direct paths do not consume this quota. */
  readonly maxPathComponents?: number;
  /** Maximum nonempty components in each filesystem pathname, also bounded by the filesystem ceiling. */
  readonly maxPathnameComponents?: number;
  /** Maximum redirects per executed command, including implicit |&; unlimited when omitted.
   * Zero permits only redirect-free commands. Not a global byte or filesystem-call budget. */
  readonly maxRedirects?: number;
  readonly maxPipelineStages?: number;
  /** Cumulative bytes written between pipeline stages per invocation, including nested pipelines. */
  readonly maxPipelineBytes?: number;
  readonly maxLoopIterations?: number;
  readonly maxSubstitutionDepth?: number;
  /** Maximum simultaneously active shell functions; zero rejects function calls. Unlimited when omitted. */
  readonly maxFunctionDepth?: number;
  readonly maxSourceBytes?: number;
  readonly maxExpansionFields?: number;
  readonly maxExpansionBytes?: number;
  readonly maxWallClockMs?: number;
  readonly maxCpuMs?: number;
  readonly maxEnvSplitBytes?: number;
  readonly maxEnvSplitArguments?: number;
  readonly maxEnvSplitExpansions?: number;
  readonly maxEnvSplitWork?: number;
  readonly maxCdWork?: number;
  readonly maxCdPathBytes?: number;
  readonly maxCdProbes?: number;
  readonly maxGlobstarStates?: number;
  readonly maxGlobstarDepth?: number;
  readonly maxGlobstarEntries?: number;
  readonly maxCdPathComponents?: number;
  readonly maxDirectoryStackBytes?: number;
  readonly maxDirectoryDiagnosticBytes?: number;
  readonly maxDirectoryStackEntries?: number;
  readonly maxDirectoryStackOutputBytes?: number;
  readonly pipeHighWaterMark?: number;
}

export interface ShellParseOptions {
  readonly extglob?: boolean;
  readonly byteLocale?: boolean;
  readonly maxSyntaxDepth?: number;
  readonly maxParseUnits?: number;
}

/** Text stays a string; byte-backed values use JSON-safe byte arrays. */
export type ShellSessionValue = string | readonly number[];

export interface ShellSessionArraySnapshot {
  readonly kind: "indexed" | "associative";
  /** Null retains an array slot whose value was cleared by getopts. */
  readonly elements: Readonly<Record<string, ShellSessionValue | null>>;
  /** Associative element keys and keyOrder encode raw bytes as hex; absent in older text-only snapshots. */
  readonly keyEncoding?: "hex" | undefined;
  /** Associative traversal order; older snapshots use elements property order. */
  readonly keyOrder?: readonly string[] | undefined;
  readonly assigned?: boolean | undefined;
}

export interface ShellSessionOptionsSnapshot {
  readonly cdable_vars?: boolean | undefined;
  readonly checkhash?: boolean | undefined;
  readonly shift_verbose?: boolean | undefined;
  readonly dotglob?: boolean | undefined;
  readonly globskipdots?: boolean | undefined;
  readonly sourcepath?: boolean | undefined;
  readonly globstar?: boolean | undefined;
  readonly nullglob?: boolean | undefined;
  readonly failglob?: boolean | undefined;
  readonly lastpipe?: boolean | undefined;
  readonly localvar_inherit?: boolean | undefined;
  readonly localvar_unset?: boolean | undefined;
  readonly inherit_errexit?: boolean | undefined;
  readonly expand_aliases?: boolean | undefined;
  readonly nocaseglob?: boolean | undefined;
  readonly nocasematch?: boolean | undefined;
  readonly patsub_replacement?: boolean | undefined;
  readonly xpg_echo?: boolean | undefined;
  readonly varredir_close?: boolean | undefined;
  readonly extglob?: boolean | undefined;
  readonly extdebug?: boolean | undefined;
  readonly braceexpand?: boolean | undefined;
  readonly hashall?: boolean | undefined;
  readonly noglob?: boolean | undefined;
  readonly noclobber?: boolean | undefined;
  readonly allexport?: boolean | undefined;
  readonly noexec?: boolean | undefined;
  readonly physical?: boolean | undefined;
  readonly pipefail?: boolean | undefined;
  readonly errexit?: boolean | undefined;
  readonly errtrace?: boolean | undefined;
  readonly functrace?: boolean | undefined;
  readonly nounset?: boolean | undefined;
  readonly emacs?: boolean | undefined;
  readonly histexpand?: boolean | undefined;
  readonly history?: boolean | undefined;
  readonly ignoreeof?: boolean | undefined;
  readonly "interactive-comments"?: boolean | undefined;
  readonly keyword?: boolean | undefined;
  readonly monitor?: boolean | undefined;
  readonly nolog?: boolean | undefined;
  readonly notify?: boolean | undefined;
  readonly onecmd?: boolean | undefined;
  readonly posix?: boolean | undefined;
  readonly privileged?: boolean | undefined;
  readonly verbose?: boolean | undefined;
  readonly vi?: boolean | undefined;
}

export interface ShellSessionState {
  readonly hashedCommands?: Readonly<Record<string, { readonly path: string; readonly hits: number; readonly checkDot?: boolean }>> | undefined;
  /** Argument index and intra-argument cursor for the next getopts call. */
  readonly getopts?: GetoptsState | undefined;
  readonly disabledBuiltins?: readonly string[] | undefined;
  readonly positionalParams?: readonly ShellSessionValue[] | undefined;
  readonly arg0?: string | undefined;
  readonly bashArgv0Disabled?: boolean | undefined;
  /** Generator state for the next RANDOM expansion, without drawing a sample. */
  readonly randomSeed?: number | undefined;
  readonly randomDisabled?: boolean | undefined;
  /** Wall-clock origin in milliseconds, including any SECONDS assignment. */
  readonly secondsOrigin?: number | undefined;
  readonly secondsDisabled?: boolean | undefined;
  readonly epochSecondsDisabled?: boolean | undefined;
  readonly epochRealtimeDisabled?: boolean | undefined;
  readonly srandomDisabled?: boolean | undefined;
  readonly aliases?: Readonly<Record<string, string>> | undefined;
  readonly cwd: string;
  /** Resolved directory when cwd retains a logical symlink spelling. */
  readonly physicalCwd?: string | undefined;
  readonly umask?: number | undefined;
  /** Captured variables and exports replace defaults; omitted for partial input. */
  readonly variablesComplete?: boolean | undefined;
  readonly variables?: Readonly<Record<string, ShellSessionValue>> | undefined;
  readonly exported?: readonly string[] | undefined;
  readonly readonlyVariables?: readonly string[] | undefined;
  readonly variableAttributes?: Readonly<Record<string, string>> | undefined;
  readonly arrays?: Readonly<Record<string, ShellSessionArraySnapshot>> | undefined;
  readonly functions?: Readonly<Record<string, string>> | undefined;
  /** Defining script names and parse locale retained through JSON persistence. */
  readonly functionSources?: Readonly<Record<string, {
    readonly sourceName?: string | undefined;
    readonly sourceFile?: string | undefined;
    readonly byteLocale?: boolean | undefined;
  }>> | undefined;
  readonly exportedFunctions?: readonly string[] | undefined;
  readonly readonlyFunctions?: readonly string[] | undefined;
  readonly tracedFunctions?: readonly string[] | undefined;
  readonly directoryStack?: readonly string[] | undefined;
  readonly dirstackDisabled?: boolean | undefined;
  /** Whether GLOBIGNORE was activated by assignment in this interpreter. */
  readonly globIgnoreActive?: boolean | undefined;
  readonly options?: ShellSessionOptionsSnapshot | undefined;
  readonly status?: number | undefined;
}

export interface ShellSessionHooks {
  readonly beforeExec?: ((context: {
    readonly source: string;
    readonly options: ShellExecOptions;
  }) => ShellSessionState | undefined | Promise<ShellSessionState | undefined>) | undefined;
  readonly afterExec?: ((state: ShellSessionState, result: ShellResult) => void | Promise<void>) | undefined;
}

export interface ShellSession {
  state: ShellSessionState | undefined;
  exec(source: string, options?: ShellExecOptions): Promise<ShellResult>;
  dispose(): Promise<void>;
}

export interface ShellOptions {
  readonly capabilities?: ShellCapabilities;
  readonly onInternalError?: InternalErrorHandler;
  readonly fs: FuseFileSystem;
  /** Default adds a synthetic null device; provided uses the supplied filesystem's device paths. */
  readonly deviceView?: "default" | "provided";
  readonly commands?: CommandRegistry;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly limits?: ShellLimits;
  readonly extensions?: readonly ShellExtension[];
  readonly backgroundJobs?: boolean;
  readonly hooks?: ShellSessionHooks | undefined;
}

export interface ShellExecOptions {
  /** False forwards output only to supplied sinks (or discards it when omitted).
   * Result and hook output fields are empty; shell values/substitutions still retain bytes. */
  readonly captureOutput?: boolean;
  readonly capabilities?: ShellCapabilities;
  readonly admittedHandles?: CommandContext["admittedHandles"];
  readonly processSignals?: CommandContext["processSignals"];
  readonly onInternalError?: InternalErrorHandler;
  readonly fs?: FuseFileSystem;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly stdin?: string | Uint8Array | ByteSource;
  readonly stdout?: ByteSink;
  readonly stderr?: ByteSink;
  readonly signal?: AbortSignal;
  readonly limits?: ShellLimits;
  readonly state?: ShellSessionState | undefined;
  readonly onState?: ((state: ShellSessionState, result: ShellResult) => void | Promise<void>) | undefined;
  readonly hooks?: ShellSessionHooks | undefined;
}

export interface ShellResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutBytes: Uint8Array;
  readonly stderrBytes: Uint8Array;
  readonly exitCode: number;
  readonly state?: ShellSessionState | undefined;
}

export class ShellSyntaxError extends SyntaxError {
  constructor(readonly reason: string, readonly offset: number, readonly exitCode = 2, readonly incompleteCommand?: { name: string; line: number }, readonly unclosedQuote?: { quote: string; line: number }) {
    super(`${reason} at offset ${offset}`);
    this.name = "ShellSyntaxError";
  }
}

export class ShellLimitError extends Error {
  constructor(readonly limit: keyof ShellLimits) {
    super(`Shell limit exceeded: ${limit}`);
    this.name = "ShellLimitError";
  }
}
