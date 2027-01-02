import { directoryStackEntries, directoryStackEntry, type DirectoryStack } from "./directory-stack.js";
import { VariableAttributes } from "./variable-attributes.js";
import { creationUmask } from "../fs/creation-mask.js";
import { BytePath, toFsError } from "@poe-code/safe-fs";
import { budgetedFileOutput } from "../contracts/filesystem-output-budget.js";
import { readDirectory } from "safe-bash-io-engine/commands/directory-admission";
import { pwdBuiltinHelp } from "./pwd-help.js";
import { formatTime } from "./time-format.js";
import { descriptorFileSystem, descriptorFileSystems, descriptorPath, sameDescriptorFile } from "./descriptor-filesystem.js";
import { isShellIdentifier, protectedReadArrays, variableTarget } from "./variable-target.js";
export { isShellIdentifier } from "./variable-target.js";
import { defaultPredicateExecutors } from "../commands/predicates.js";
import { syncCommandEvaluators } from "../commands/internal.js";
const executionCommands = (...args: any[]) => syncCommandEvaluators.executionCommands!(...args);
import { latin1Bytes, latin1Text } from "../byte-encoding.js";

import type { InternalErrorHandler } from "../contracts/command.js";
import { PublicDiagnostic, publicDiagnosticMessage } from "../diagnostics.js";
import { workerRuntimeContexts, shellDescriptorAdmissions } from "../worker/runtime-context.js";
import { captureErrorExtensions, captureIgnoredTrapSignals, isIdlePortableTrapInstance, portableTrapEvents, trapReturnStatuses } from "./trap.js";
import { writeDiagnostic } from "../escaping.js";
import { cancelTurn, hasYieldCheckpoint, inheritYieldCheckpoint, monotonicNow, registerInternalYieldCheckpoint, runInternalYieldCheckpoint, runYieldCheckpoint, scheduleTurn, yieldTurn, type TurnHandle } from "../contracts/yield.js";
import {
  ACCESS_MODES, FsError, composeMiddleware, createBytePipe, dirname, normalizePath, pipeBytes, resolvePath, toByteSource, validateExitCode, writeBytes, writeText, } from "../contracts/index.js";
import type {
  ByteSink, ByteSource, CommandContext, CommandInvoker, CommandRegistry, CommandResult, FuseFileSystem, Middleware, } from "../contracts/index.js";
import { concatShellValues, getEnvironmentValue, setEnvironmentValue, shellValueByteLength, shellValueBytes, shellValueFromBytes, shellValueRetainedBytes, shellValueText } from "../contracts/value.js";
import type { ShellValue, ValueReservation } from "../contracts/value.js";
import { createCommandArguments, getCommandArguments } from "../contracts/command.js";
import type { CommandArguments } from "../contracts/command.js";
import { ValueArena, ValueScope } from "./value-state.js";
import { cloneScalarVariables, createScalarVariables, ExportedVariables } from "./scalar-variables.js";
import type { HeldValue, ValueStore } from "./value-state.js";
import type { AndOr, Command, HereDocument, Pipeline, Redirect, Script, ShellInputProgress, Word, WordPart } from "./parser.js";
import { parseArithmeticExpansion, parseArraySubscript, parseIndexedDeclaration, compoundEntryWords, refreshSubstitutionAliases, substitutionSource, HereDocumentSyntaxError, functionReprintedLines, hereDocumentWords, parseCompoundArrayValue, parseShellInputUnit, parseShellUnit } from "./parser.js";
import { ShellLimitError, ShellSyntaxError } from "./types.js";
import type { ShellCommandContext, ShellInvokeOptions, ShellLimits } from "./types.js";
import { resolveCommandLimits } from "../commands/limits.js";
import { forkExtensions } from "./extensions.js";
import type { PreparedShellChild, ShellBindingReference, ShellBindingResult, ShellChildPreparation, ShellExecutionCheckpoint, ShellExtensionBindings, ShellExtensionContext, ShellExtensionEvent, ShellExtensionInput, ShellExtensionSession, ShellExtensionState, ShellIndexedWriter } from "./extensions.js";
import { prepareBytesInput, prepareFileInput, ShellInput } from "./input.js";
import { DescriptorTable } from "./descriptor-table.js";
import { observeDescriptor, ownPipeDescriptor, PipeDescriptorFrame, pipeObservation, type PipeDescriptorReference } from "./descriptors.js";
import { SourceLineIndex } from "./source-line-index.js";
import { scopeFuseFileSystem, resolveFusePath, statFusePath, realpathFusePath, accessFusePath, mkdirFusePath, type FsOptions, type ResolvedFusePath, type FuseRevision } from "@poe-code/safe-fs/runtime-core";
import { ArithmeticDiagnostic, evaluateArithmeticReferences, prepareArithmetic, type ArithmeticProgram, type ArithmeticReferences } from "./arithmetic.js";
import { ParseBudget } from "./parse-budget.js";
import { BraceExpansionFailure, expandBraces, parseNumericBraceRange, tryFastExpandBraceRange, type CachedBraceRange, type CachedBraceProduct } from "./brace-expansion.js";
import { createAliasCommand } from "safe-bash-command-alias";
import { createEnableCommand } from "safe-bash-command-enable";
import { createCallerCommand, type CallerFrame } from "safe-bash-command-caller";
import { createUnaliasCommand } from "safe-bash-command-unalias";
import { expandTildes, resolveTildePrefix } from "./tilde-expansion.js";
import { evaluatePositionalArithmetic } from "./arithmetic-parameters.js";
import { compilePattern, compilePatternBoundaries, hasGlobPattern, matchesPattern, patternText } from "./pattern.js";
import { nextCodePointOffset, previousCodePointOffset, scanString, sliceScalarString, stringCheckpoint } from "./string-operations.js";
import { selectMenu } from "./select-menu.js";
import type { StringWork } from "./string-operations.js";
import { byteLocale } from "./locale.js";
import { diagnosticCommandName } from "./diagnostic-name.js";
import { isWellFormedString, projectParameterBytes, prepareParameterTrim } from "./parameter-trim.js";
import { ownedShellSource, type OwnedShellSource } from "./source-value.js";
import { commandText, exportedFunctionText, functionDisplay, scriptText } from "./display.js";
import { ConditionalUnsupported, evaluateConditional, isCwdIndependentConditional, type ConditionalCollationCache } from "./conditional.js";
import { invocationScope, throwCleanupFailures, InvocationScope } from "./cleanup.js";
import { bindFileOutputBudget, openFileOutput } from "../contracts/filesystem-output.js";
import type { CommandFileDescriptor } from "../contracts/filesystem-descriptor.js";
import { collectBytes, createBufferedOutput, outputFailure } from "../contracts/io.js";
import { defaultEchoExecutors } from "../commands/basic.js";
import { formatPrintf, printfCommandLimits, type PrintfLimits } from "../commands/printf/index.js";
export const customRegisteredCommands = new WeakSet<object>();
export const customRegisteredRegistries = new WeakSet<CommandRegistry>();
export const replacedBuiltinCommands = new WeakSet<object>();
import { pathOf, UsageError } from "../commands/internal.js";
import { borrowGetoptsInput, cloneGetoptsState, createGetoptsInput, createGetoptsState, GetoptsError, getoptsInputAllocationSize, scanGetopts, withGetoptsIndex } from "./getopts.js";
import type { GetoptsState } from "./getopts.js";
import {
  activateChildCancellation, admitCancellationSubscriptionCapacity, prepareChildCancellation, selectRuntimeCancellationOutcome, subscribeCancellationOwner, unsubscribeCancellationOwner, } from "./cancellation.js";
import type {
  CancellationAdmissionSnapshot, CancellationBoundary, CancellationControlOriginInput, CancellationOrigin, CancellationOwnerSubscriber, CancellationReport, CancellationSelection, CapturedCancellationOutcome, PreparedChildCancellation, } from "./cancellation.js";
import { variablePresence } from "../commands/variable-presence.js";
import { getArrayAssignment, getArraySelector, copyArraySelector, numericIndex, arrayIndexValue, maximumArrayIndex, type ArrayIndex, type LiteralIndex, literalIndex, stringIndex, isQuoteMarker, prefixNameQuoteGroups, setArraySelector } from "./arrays/syntax.js";
import type { ArrayAssignment } from "./arrays/syntax.js";
import { ArrayFailure, ArrayOwner, exactSum } from "./arrays/ledger.js";
import { controlNames, IndexedBinding, textToken, valueToken } from "./arrays/bindings.js";
import { activeDynamicVariableNames, dynamicVariableNames, readDynamicVariable, writeDynamicVariable, type DynamicVariableState } from "./dynamic-variables.js";
import { setOptionFlags, shellOptionEnabled, shellOptionFlags, shellOptions } from "./options.js";
import { collectMapfile, mapfileOptions, MapfileUsageError } from "./mapfile.js";
import { mapfileHelp } from "./mapfile-help.js";
import { arrayStore, ensureStateMonitor, guestArrays, monitorSymbol, requireArrays, snapshotState, stateMonitor, trackState, trySnapshotStateSync } from "./arrays/state.js";
import { publishPipelineStatus } from "./pipestatus.js";
import type { Restoration } from "./arrays/state.js";
import type { Admission } from "./arrays/ledger.js";
import { OwnedText, tryTextTokenSync, type BindingWatch, type PreparedBinding } from "./arrays/bindings.js";
import { EreProfileLimitError, EreSyntaxError, EreUnsupportedError } from "../commands/regex-execution/ere/errors.js";
import { EreLedger } from "../commands/regex-execution/ere/limits.js";
import { compileEre } from "../commands/regex-execution/ere/syntax.js";
import { matchEre } from "../commands/regex-execution/ere/matcher.js";
import type { EreFragment } from "../commands/regex-execution/ere/types.js";
import { PathLookup, PathLookupBatch, pathTargets } from "./path-lookup.js";
import { transformParameter } from "./parameter-transforms.js";
import { umaskBuiltin } from "./umask.js";
import { compgenBuiltin } from "./compgen.js";
export function hasActiveExtensions(state: State): state is State & { extensions: ShellExtensionState } {
  const ext = state.extensions;
  if (!ext) return false;
  return !ext.isIdleTrapState;
}
const memberPatternOperators = ["#", "##", "%", "%%", "/", "//", "/#", "/%", "^", "^^", ",", ",,"];
const indirectArrayTarget = Symbol("indirectArrayTarget");
const writtenArrayParameter = Symbol("writtenArrayParameter");
const scalarAssignmentIndices = new WeakMap<WordPart, LiteralIndex>();
const indexedAssignmentIndices = new WeakMap<WordPart, LiteralIndex>();
const scalarNamerefTransform = Symbol("scalarNamerefTransform");
const elementNameref = Symbol("elementNameref");
export const defaultParameterOperators = ["-", "+", "=", "?", ":-", ":+", ":=", ":?"];
async function signedLong(argument: string, budget: Budget, signal: AbortSignal): Promise<bigint | "overflow" | undefined> {
  const checkpoint = async (): Promise<void> => {
    budget.cpuCheckpoint();
    signal.throwIfAborted();
    await yieldTurn(signal);};
  let start = 0, end = argument.length;
  while (start < end && " \t\n\r\v\f".includes(argument[start]!)) {
    if (start % 1024 === 0) await checkpoint();
    start++;
  }
  while (end > start && " \t\n\r\v\f".includes(argument[end - 1]!)) {
    if (end % 1024 === 0) await checkpoint();
    end--;
  }
  const negative = argument[start] === "-";
  if (negative || argument[start] === "+") start++;
  if (start === end) return undefined;
  let value = 0n;
  let overflow = false;
  for (let index = start; index < end; index++) {
    if (index % 1024 === 0) await checkpoint();
    const digit = argument.charCodeAt(index) - 48;
    if (digit < 0 || digit > 9) return undefined;
    if (overflow) continue;
    value = value * 10n + BigInt(digit);
    overflow = value > (negative ? 9223372036854775808n : 9223372036854775807n);
  }
  if (overflow) return "overflow";
  return negative ? -value : value;
}
type ResolvedShellLimits = Required<Omit<ShellLimits, "commandLimits">> & Pick<ShellLimits, "commandLimits">;
export const defaultLimits: ResolvedShellLimits = {
  maxParseUnits: Infinity, maxSyntaxDepth: Infinity, maxAdmittedHandles: Infinity, maxDescriptorOperations: Infinity, maxDescriptorReadBytes: Infinity,
  maxInputBytes: Infinity,
  maxMemoryBytes: Infinity,
  maxOutputBytes: Infinity,
  maxCommands: Infinity,
  maxBackgroundJobs: Infinity,
  maxFileSystemOperations: Infinity,
  maxPathComponents: Infinity,
  maxPathnameComponents: Infinity,
  maxRedirects: Infinity,
  maxPipelineStages: Infinity,
  maxPipelineBytes: Infinity,
  maxLoopIterations: Infinity,
  maxSubstitutionDepth: Infinity,
  maxFunctionDepth: Infinity,
  maxSourceBytes: Infinity,
  maxExpansionFields: Infinity,
  maxExpansionBytes: Infinity,
  maxWallClockMs: Infinity,
  maxCpuMs: Infinity,
  maxEnvSplitBytes: Infinity, maxEnvSplitArguments: Infinity, maxEnvSplitExpansions: Infinity, maxEnvSplitWork: Infinity,
  maxCdWork: Infinity, maxCdPathBytes: Infinity, maxCdProbes: Infinity, maxGlobstarStates: Infinity, maxGlobstarDepth: Infinity,
  maxGlobstarEntries: Infinity, maxCdPathComponents: Infinity, maxDirectoryStackBytes: Infinity, maxDirectoryDiagnosticBytes: Infinity, maxDirectoryStackEntries: Infinity, maxDirectoryStackOutputBytes: Infinity,
  pipeHighWaterMark: 64 * 1024,
};

export const shellBuiltinNames = new Set([
  "compgen",
  ":", "true", "false", "pwd", "cd", "set", "shift", "export", "local", "unset", "read", "declare", "typeset", "mapfile", "readarray", "umask", "exit", "return", "break", "continue", "command", "builtin", "type", "readonly", "echo", "printf", "test", "[", ".", "source", "eval", "exec", "getopts", "let", "pushd", "dirs", "popd", "shopt", "hash", "enable", "alias", "unalias", "caller", "print", "functions", "setopt", "unsetopt", ]);
export const implementedBuiltins = new Set([...shellBuiltinNames].filter(name => !["echo", "printf", "test", "["].includes(name)));
const extensionExitFailures = new WeakMap<ShellExtensionState, { reason: unknown }>();
const localRestorations = new WeakMap<Map<string, SavedVariable>, () => Promise<void>>();
export const specialBuiltinNames = new Set([":", ".", "break", "continue", "eval", "exec", "exit", "export", "readonly", "return", "set", "shift", "source", "unset"]);
export const defaultCommandPath = "/bin:/usr/bin";
const zeroPositionKey = "-1";
const compatibilitySetOptionNames = new Set([
  "emacs", "errtrace", "functrace", "histexpand", "history", "ignoreeof", "interactive-comments", "keyword", "monitor", "nolog", "notify", "onecmd", "posix", "privileged", "verbose", "vi", ]);
export const shellKeywords = new Set(["if", "then", "else", "elif", "fi", "case", "esac", "for", "select", "while", "until", "do", "done", "in", "function", "time", "{", "}", "!", "[[", "]]", "coproc"]);
type Discovery = { kind: "alias" | "keyword" | "function" | "builtin" | "command" | "interpreter" | "file"; name: string };
const subshellCommandTexts = new WeakMap<Command, string>();
// Display text follows immutable syntax without retaining retired lists or job state.
const backgroundListTexts = new WeakMap<AndOr, string>();
const commandSpellingSymbol = Symbol("safe-bash.commandSpelling");
export function commandSpelling(command: Extract<Command, { kind: "simple" | "arithmetic" | "conditional" }>): string {
  const cached = (command as unknown as Record<symbol, string | undefined>)[commandSpellingSymbol];
  if (cached !== undefined) return cached;
  let computed: string;
  if (command.kind === "arithmetic") computed = `((${command.source}))`;
  else if (command.kind === "conditional") computed = `[[${command.source}]]`;
  else if (command.redirects.length === 0) {
    if (command.words.length === 1) {
      const w0 = command.words[0]!;
      computed = w0.spelling ?? w0.plain ?? "";
    } else {
      computed = command.words.map(word => word.spelling ?? word.plain ?? "").join(" ");
    }
  } else {
    const redirects = command.redirects.map(redirect => {
      const target = redirect.target.spelling ?? redirect.target.plain ?? "";
      const descriptor = typeof redirect.descriptor === "string" ? `{${redirect.descriptor}}` : redirect.descriptor;
      if (redirect.operator === ">&" || redirect.operator === "<&") return `${descriptor}${redirect.operator}${target}`;
      const implicit = redirect.operator.startsWith("<") ? 0 : 1;
      return `${descriptor === implicit ? "" : descriptor}${redirect.operator} ${target}`;});
    computed = [...command.words.map(word => word.spelling ?? word.plain ?? ""), ...redirects].join(" ");
  }
  if (Object.isExtensible(command)) {
    (command as unknown as Record<symbol, string>)[commandSpellingSymbol] = computed;
  }
  return computed;
}
export function publishCommandSpelling(state: State, description: string): void {
  const monitor = stateMonitor(state);
  monitor?.values.invalidate("BASH_COMMAND");
  (monitor?.raw ?? state).variables.BASH_COMMAND = description;
}
export function resolveLimits(...limits: (ShellLimits | undefined)[]): ResolvedShellLimits {
  const definedLimits = limits.map(layer => Object.fromEntries(Object.entries(layer ?? {}).filter(([, value]) => value !== undefined)));
  const result = Object.assign({}, defaultLimits, ...definedLimits) as ResolvedShellLimits;
  const commandLimits = resolveCommandLimits(...limits.map(value => value?.commandLimits));
  for (const [key, value] of Object.entries(Object.assign({}, ...definedLimits) as ShellLimits)) {
    if (key === "commandLimits") continue;
    if ((value !== Infinity || key === "pipeHighWaterMark") && (!Number.isSafeInteger(value) || value < (key === "pipeHighWaterMark" ? 1 : 0))) {
      throw new RangeError(`${key} must be a ${key === "pipeHighWaterMark" ? "positive" : "nonnegative"} safe integer`);
    }
  }
  return { ...result, ...(commandLimits === undefined ? {} : { commandLimits }) };
}
const budgetedSinkSymbol = Symbol("safe-bash.budgetedSink");
const syncSinkSymbol = Symbol("safe-bash.syncSink");
type BudgetedSinkEntry = { self: ByteSink; budget: Budget; write: ByteSink["write"]; file?: NonNullable<CommandContext["stdoutFile"]> };
type SyncSinkEntry = { self: ByteSink; fn: (chunk: Uint8Array) => void };
const fallbackBudgetedSinks = new WeakMap<ByteSink, { budget: Budget; write: ByteSink["write"]; file?: NonNullable<CommandContext["stdoutFile"]> }>();
const fallbackSyncSinks = new WeakMap<ByteSink, (chunk: Uint8Array) => void>();
export const budgetedSinks = {
  get(sink: ByteSink) {
    if ( (sink instanceof BudgetedSyncSink && sink.write === BudgetedSyncSink.prototype.write) || (sink instanceof Capture && sink.budget !== undefined && sink.write === Capture.prototype.write) || (sink instanceof BudgetedPipeStageSink && sink.write === BudgetedPipeStageSink.prototype.write)) {
      return sink as { budget: Budget; write: ByteSink["write"]; file?: NonNullable<CommandContext["stdoutFile"]> };
    }
    const entry = (sink as unknown as Record<symbol, BudgetedSinkEntry | undefined>)[budgetedSinkSymbol];
    return entry?.self === sink ? entry : fallbackBudgetedSinks.get(sink);
  }, set(sink: ByteSink, value: { budget: Budget; write: ByteSink["write"]; file?: NonNullable<CommandContext["stdoutFile"]> }) {
    if (Object.isExtensible(sink)) (sink as unknown as Record<symbol, BudgetedSinkEntry>)[budgetedSinkSymbol] = { ...value, self: sink };
    else fallbackBudgetedSinks.set(sink, value);
  }, };
export const syncSinks = {
  get(sink: ByteSink) {
    if (sink instanceof BudgetedSyncSink && sink.write === BudgetedSyncSink.prototype.write) return (chunk: Uint8Array) => sink.writeSync(chunk);
    if (sink instanceof Capture && sink.write === Capture.prototype.write) return (chunk: Uint8Array) => sink.writeSync(chunk);
    const entry = (sink as unknown as Record<symbol, SyncSinkEntry | undefined>)[syncSinkSymbol];
    return entry?.self === sink ? entry.fn : fallbackSyncSinks.get(sink);
  }, set(sink: ByteSink, fn: (chunk: Uint8Array) => void) {
    if (Object.isExtensible(sink)) (sink as unknown as Record<symbol, SyncSinkEntry>)[syncSinkSymbol] = { self: sink, fn };
    else fallbackSyncSinks.set(sink, fn);
  }, };
const syncResolved = Symbol.for("safe-bash.syncResolved");
const resolvedVoid: Promise<void> = Object.defineProperty(Promise.resolve(), syncResolved, { value: true });
export const devNullSyncSink: ByteSink = { write: () => resolvedVoid };
syncSinks.set(devNullSyncSink, () => {});
export async function sortExpansionStrings(values: string[], work: StringWork, utf8 = false, sizes?: ReadonlyMap<string, bigint>): Promise<void> {
  if (values.length <= 1) return;
  // Prove the shared prefix once, keeping UTF-8 comparisons at code point boundaries.
  const reference = values[0]!;
  let commonLength = reference.length;
  for (let index = 1; index < values.length && commonLength; index++) {
    const value = values[index]!;
    let offset = 0;
    while (offset < commonLength && offset < value.length) {
      const pending = stringCheckpoint(work);
      if (pending) await pending;
      const a = utf8 ? reference.codePointAt(offset)! : reference.charCodeAt(offset);
      const b = utf8 ? value.codePointAt(offset)! : value.charCodeAt(offset);
      if (a !== b) break;
      offset += utf8 && a > 0xffff ? 2 : 1;
    }
    commonLength = offset;
  }
  const compareSyncOrAsync = (left: string, right: string): number | Promise<number> => {
    const sizeDifference = !sizes || sizes.get(left) === sizes.get(right) ? 0 : sizes.get(left)! < sizes.get(right)! ? -1 : 1;
    if (sizeDifference) {
      const pending = stringCheckpoint(work);
      return pending ? pending.then(() => sizeDifference) : sizeDifference;
    }
    let first = commonLength, second = commonLength;
    while (first < left.length && second < right.length) {
      const pending = stringCheckpoint(work);
      if (pending) {
        return (async () => {
          await pending;
          while (first < left.length && second < right.length) {
            const a = utf8 ? left.codePointAt(first)! : left.charCodeAt(first);
            const b = utf8 ? right.codePointAt(second)! : right.charCodeAt(second);
            const difference = (utf8 && a >= 0xd800 && a <= 0xdfff ? 0xfffd : a)
              - (utf8 && b >= 0xd800 && b <= 0xdfff ? 0xfffd : b);
            if (difference) return difference;
            first += utf8 && a > 0xffff ? 2 : 1;
            second += utf8 && b > 0xffff ? 2 : 1;
            const p = stringCheckpoint(work);
            if (p) await p;
          }
          return (left.length - first) - (right.length - second);
        })();
      }
      const a = utf8 ? left.codePointAt(first)! : left.charCodeAt(first);
      const b = utf8 ? right.codePointAt(second)! : right.charCodeAt(second);
      const difference = (utf8 && a >= 0xd800 && a <= 0xdfff ? 0xfffd : a)
        - (utf8 && b >= 0xd800 && b <= 0xdfff ? 0xfffd : b);
      if (difference) return difference;
      first += utf8 && a > 0xffff ? 2 : 1;
      second += utf8 && b > 0xffff ? 2 : 1;
    }
    return (left.length - first) - (right.length - second);};
  const sift = async (root: number, end: number): Promise<void> => {
    while (root * 2 + 1 < end) {
      let child = root * 2 + 1;
      if (child + 1 < end) {
        const c = compareSyncOrAsync(values[child]!, values[child + 1]!);
        if ((typeof c === "number" ? c : await c) < 0) child++;
      }
      const r = compareSyncOrAsync(values[root]!, values[child]!);
      if ((typeof r === "number" ? r : await r) >= 0) return;
      const saved = values[root]!;
      values[root] = values[child]!;
      values[child] = saved;
      root = child;
    }};
  for (let index = Math.floor(values.length / 2) - 1; index >= 0; index--) await sift(index, values.length);
  for (let end = values.length - 1; end > 0; end--) {
    const saved = values[0]!;
    values[0] = values[end]!;
    values[end] = saved;
    await sift(0, end);
  }
}
class ExecutionCleanup {
  private _controller: AbortController | undefined;
  readonly failures: unknown[] = [];
  private readonly _pending = new Set<{ readonly cleanup: () => void | Promise<void>; readonly allocation: ValueScope }>();
  private readonly _finalizers = new Set<{ readonly cleanup: () => void | Promise<void>; readonly allocation: ValueScope }>();
  private _closed = false;
  private _drain: Promise<void> | undefined;
  private _failure: { reason: unknown } | undefined;
  constructor(private readonly budget: Budget) {}
  get controller(): AbortController {
    return (this._controller ??= new AbortController());
  }
  register(cleanup: () => void | Promise<void>, afterResources = false): () => void {
    this.budget.signal.throwIfAborted();
    if (this._failure) throw this._failure.reason;
    if (this._closed) throw new TypeError("Execution cleanup enrollment is closed");
    if (typeof cleanup !== "function") throw new TypeError("Execution cleanup must be callable");
    this.budget.cpuCheckpoint();
    const allocation = this.budget.values.scope();
    try {
      if (!afterResources) allocation.reserve(96, 1);
      const entries = afterResources ? this._finalizers : this._pending;
      const entry = { cleanup, allocation };
      entries.add(entry);
      return () => { if (entries.delete(entry)) allocation.close(); };
    } catch (reason) { allocation.close(); throw reason; }
  }
  abort(reason: unknown): void {
    this._failure ??= { reason };
    if (this._pending.size || this._finalizers.size || this._drain) this.controller.abort(reason);
  }
  drain(): Promise<void> {
    if (!this._drain && this._pending.size === 0 && this._finalizers.size === 0) {
      this._closed = true;
      this._drain = resolvedVoid;
      return resolvedVoid;
    }
    return this._drain ??= Promise.resolve().then(async () => {
      const retained: ValueScope[] = [];
      try {
        while (this._pending.size || this._finalizers.size) {
          // Descriptor owners release their handles before the FUSE scopes
          // that contain those handles retire their remaining acquisitions.
          const entries = this._pending.size ? this._pending : this._finalizers;
          const pending = [...entries];
          entries.clear();
          const results = await Promise.allSettled(pending.map(async entry => {
            let failed = false;
            try { await entry.cleanup(); }
            catch (reason) { failed = true; retained.push(entry.allocation); throw reason; }
            finally { if (!failed) entry.allocation.close(); }
          }));
          for (const result of results) if (result.status === "rejected") this.failures.push(result.reason);
        }
      } finally {
        this._closed = true;
        for (const allocation of retained) allocation.close();
      }});
  }
}
const defaultSetTimeout = setTimeout;
const defaultDateNow = Date.now;
const sharedWallClockBudgets: { primary: Budget | undefined; extra: Budget[] } = { primary: undefined, extra: [] };
let sharedWallClockTimer: ReturnType<typeof setTimeout> | undefined;
let sharedWallClockTimerDeadline = 0;
function tickSharedWallClockBudgets(): void {
  sharedWallClockTimer = undefined;
  sharedWallClockTimerDeadline = 0;
  const now = defaultDateNow();
  let minDeadline = Infinity;
  while (sharedWallClockBudgets.primary !== undefined) {
    const d = sharedWallClockBudgets.primary._checkSharedWallClock(now);
    if (d <= 0) sharedWallClockBudgets.primary = sharedWallClockBudgets.extra.pop(); else {
      minDeadline = d;
      break;
    }
  }
  for (let i = sharedWallClockBudgets.extra.length - 1; i >= 0; i--) {
    const b = sharedWallClockBudgets.extra[i]!;
    const d = b._checkSharedWallClock(now);
    if (d <= 0) sharedWallClockBudgets.extra.splice(i, 1); else if (d < minDeadline) minDeadline = d;
  }
  if (sharedWallClockBudgets.primary === undefined && sharedWallClockBudgets.extra.length > 0) sharedWallClockBudgets.primary = sharedWallClockBudgets.extra.pop();
  if (minDeadline !== Infinity) {
    const delay = Math.min(Math.max(1, minDeadline - now), 2_147_483_647);
    sharedWallClockTimerDeadline = now + delay;
    sharedWallClockTimer = defaultSetTimeout(tickSharedWallClockBudgets, delay);
    (sharedWallClockTimer as ReturnType<typeof setTimeout> & { unref?: () => void }).unref?.();
  }
}
export class Budget {
  declare session: ShellExtensionSession | undefined;
  declare readonly limits: ResolvedShellLimits;
  declare readonly onInternalError: InternalErrorHandler | undefined;
  declare _arraySession: unknown;
  declare private _executionScope: object | undefined;
  declare braceRanges: WeakMap<Word, CachedBraceRange | null> | undefined;
  declare braceProducts: Map<Word, CachedBraceProduct> | undefined;
  declare private _pathLookup: PathLookup | undefined;
  private pathLookupFileSystems: WeakMap<FuseFileSystem, FuseFileSystem> | undefined;
  declare private _pathLookupSuspensions: number;
  declare readonly parsing: ParseBudget;
  declare private _values: ValueArena | undefined;
  declare private _executionCleanup: ExecutionCleanup | undefined;
  declare commands: number;
  declare iterations: number;
  directoryStackPendingSteps = 0;
  getoptsPendingSteps = 0;
  declare bytes: number;
  declare sourceBytes: number;
  declare sourceContent: { revision: FuseRevision; chunks: Uint8Array[]; byteLength: number } | undefined;
  declare globstarEntries: number;
  declare globstarStates: number;
  declare readonly controller: ManagedControlController;
  declare readonly signal: AbortSignal;
  declare private _yieldCheckpoint: (() => void) | undefined;
  declare private _chargeFs: (() => void) | undefined;
  declare private _cleanupChargeFs: (() => void) | undefined;
  declare private _wallClockTimer: ReturnType<typeof setTimeout> | true | undefined;
  declare private _wallClockDeadline: number;
  declare private _pipelineStages: number;
  private pipelineBytes = 0;
  private backgroundJobs = 0;
  private memoryBytes = 0;
  readonly memoryBudget = { reserve: (bytes: number): (() => void) => {
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw new RangeError("Invalid working-memory reservation");
    if (bytes > Math.min(this.limits.maxMemoryBytes, Number.MAX_SAFE_INTEGER) - this.memoryBytes) this.fail("maxMemoryBytes");
    this.memoryBytes += bytes;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.memoryBytes -= bytes;
    };
  } };
  declare _fileSystemOperations: number;
  get fileSystemOperations(): number {
    return this._fileSystemOperations;
  }
  declare resetCountersForWarmReuse: () => void;
  declare canFileSystemOperation: () => boolean;
  declare enterPipelineStages: (count: number) => void;
  declare leavePipelineStages: (count: number) => void;
  declare private readonly _cpuStarted: number;
  declare _aborted: boolean;
  declare readonly _hasExternalSignal: boolean;
  declare readonly hasCpuLimit: boolean;
  declare readonly maxCommandsSmi: number;
  declare readonly maxPipelineStagesSmi: number;
  declare readonly canSyncPurePipe: boolean;
  declare readonly maxLoopIterationsSmi: number;
  declare readonly maxFileSystemOperationsSmi: number;
  declare readonly maxSubstitutionDepthSmi: number;
  declare readonly maxExpansionFieldsSmi: number;
  declare readonly maxExpansionBytesSmi: number;
  declare readonly maxOutputBytesSmi: number;
  declare readonly hasInfiniteFsOps: boolean;
  declare readonly canRedirect1: boolean;
  declare readonly maxSourceBytesSmi: number;
  constructor(limits: ResolvedShellLimits, signal?: AbortSignal, onInternalError?: InternalErrorHandler) {
    this.limits = limits;
    this._arraySession = undefined;
    this._values = undefined;
    this._wallClockTimer = undefined;
    this._pathLookup = undefined;
    this._pathLookupSuspensions = 0;
    this.commands = 0;
    this.iterations = 0;
    this.bytes = 0;
    this.sourceBytes = 0;
    this.controller = createManagedControlController();
    this._chargeFs = undefined;
    this._wallClockDeadline = Date.now() + limits.maxWallClockMs;
    this._pipelineStages = 0;
    this._fileSystemOperations = 0;
    this.hasCpuLimit = limits.maxCpuMs !== Infinity;
    if (onInternalError !== undefined) this.onInternalError = onInternalError;
    if (this.hasCpuLimit) this._cpuStarted = monotonicNow();
    if (signal !== undefined) this._hasExternalSignal = true;
    this.maxCommandsSmi = limits.maxCommands <= 0x3fffffff ? (limits.maxCommands | 0) : 0x3fffffff;
    this.maxLoopIterationsSmi = limits.maxLoopIterations <= 0x3fffffff ? (limits.maxLoopIterations | 0) : 0x3fffffff;
    this.maxFileSystemOperationsSmi = limits.maxFileSystemOperations <= 0x3fffffff ? (limits.maxFileSystemOperations | 0) : 0x3fffffff;
    this.maxSubstitutionDepthSmi = limits.maxSubstitutionDepth <= 0x3fffffff ? (limits.maxSubstitutionDepth | 0) : 0x3fffffff;
    this.maxExpansionFieldsSmi = limits.maxExpansionFields <= 0x3fffffff ? (limits.maxExpansionFields | 0) : 0x3fffffff;
    this.maxExpansionBytesSmi = limits.maxExpansionBytes <= 0x3fffffff ? (limits.maxExpansionBytes | 0) : 0x3fffffff;
    this.maxOutputBytesSmi = limits.maxOutputBytes <= 0x3fffffff ? (limits.maxOutputBytes | 0) : 0x3fffffff;
    if (limits.maxFileSystemOperations !== Infinity) (this as { hasInfiniteFsOps: boolean }).hasInfiniteFsOps = false;
    if (limits.maxRedirects < 1) (this as { canRedirect1: boolean }).canRedirect1 = false;
    if (limits.maxSourceBytes < 0x3fffffff) (this as { maxSourceBytesSmi: number }).maxSourceBytesSmi = limits.maxSourceBytes | 0;
    if (limits.maxPipelineStages < 0x3fffffff) (this as { maxPipelineStagesSmi: number }).maxPipelineStagesSmi = limits.maxPipelineStages | 0;
    if (limits.pipeHighWaterMark < 65536 || limits.maxPipelineBytes !== Infinity) (this as { canSyncPurePipe: boolean }).canSyncPurePipe = false;
    this.signal = signal ? combineManagedSignals(signal, this.controller.signal) : this.controller.signal;
    if (signal) {
      inheritYieldCheckpoint(signal, this.signal);
      this._yieldCheckpoint = () => { runInternalYieldCheckpoint(signal); this.cpuCheckpoint(); };
    }
    this.parsing = new ParseBudget(limits.maxParseUnits === Infinity ? undefined : limits.maxParseUnits, this.signal, this, limits.maxSyntaxDepth);
    if (limits.maxWallClockMs !== Infinity) this._armWallClock();
  }
  get yieldCheckpoint(): () => void {
    return this._yieldCheckpoint ??= () => { this.cpuCheckpoint(); };
  }
  get values(): ValueArena {
    return this._values ??= new ValueArena(this.limits.maxExpansionBytes, this.limits.maxExpansionFields, this);
  }
  get hasValues(): boolean {
    return this._values !== undefined;
  }
  get chargeFs(): () => void {
    return this._chargeFs ??= () => { this.fileSystemOperation(); };
  }
  get cleanupChargeFs(): () => void {
    return this._cleanupChargeFs ??= () => { this.fileSystemCleanupOperation(); };
  }
  get executionScope(): object {
    return this._executionScope ??= Object.freeze({});
  }
  get hasExecutionCleanup(): boolean {
    return this._executionCleanup !== undefined;
  }
  get executionCleanup(): ExecutionCleanup {
    return this._executionCleanup ??= new ExecutionCleanup(this);
  }
  get pathLookup(): PathLookup {
    if (!this._pathLookup) {
      this._pathLookup = new PathLookup();
      for (let i = 0; i < this._pathLookupSuspensions; i++) this._pathLookup.beginSuspension();
    }
    return this._pathLookup;
  }
  pathLookupFileSystem(source: FuseFileSystem): FuseFileSystem {
    const fileSystems = this.pathLookupFileSystems ??= new WeakMap<FuseFileSystem, FuseFileSystem>();
    let fs = fileSystems.get(source);
    if (!fs) {
      // Concurrent pipeline stages share metadata walks, but each stage still
      // cancels its own wait. Own these references for the whole execution.
      fs = scopeFuseFileSystem(source, this.chargeFs, toNativeAbortSignal(this.signal),
        { maxPathComponents: this.limits.maxPathnameComponents });
      const scoped = fs;
      this.executionCleanup.register(() => scoped.destroy(), true);
      fileSystems.set(source, fs);
    }
    return fs;
  }
  beginPathLookupSuspension(): void {
    this._pathLookupSuspensions++;
    this._pathLookup?.beginSuspension();
  }
  endPathLookupSuspension(): void {
    this._pathLookupSuspensions--;
    this._pathLookup?.endSuspension();
  }
  abort(reason: unknown): void {
    this._aborted = true;
    abortManagedController(this.controller, reason);
  }
  private _armWallClock(): void {
    if ( this._wallClockTimer === undefined && setTimeout === defaultSetTimeout && Date.now === defaultDateNow && this.limits.maxWallClockMs >= 100) {
      const deadline = this._wallClockDeadline;
      const now = defaultDateNow();
      if (deadline <= now) {
        this.abort(new ShellLimitError("maxWallClockMs"));
        return;
      }
      this._wallClockTimer = true;
      if (sharedWallClockBudgets.primary === undefined) sharedWallClockBudgets.primary = this;
      else sharedWallClockBudgets.extra.push(this);
      if (sharedWallClockTimer === undefined || deadline < sharedWallClockTimerDeadline) {
        if (sharedWallClockTimer !== undefined) clearTimeout(sharedWallClockTimer);
        const delay = Math.min(deadline - now, 2_147_483_647);
        sharedWallClockTimerDeadline = now + delay;
        sharedWallClockTimer = defaultSetTimeout(tickSharedWallClockBudgets, delay);
        (sharedWallClockTimer as ReturnType<typeof setTimeout> & { unref?: () => void }).unref?.();
      }
      return;
    }
    const remaining = this._wallClockDeadline - Date.now();
    if (remaining <= 0) {
      this.abort(new ShellLimitError("maxWallClockMs"));
      return;
    }
    this._wallClockTimer = setTimeout(() => this._armWallClock(), Math.min(remaining, 2_147_483_647));
    const timer = this._wallClockTimer as ReturnType<typeof setTimeout> & { unref?: () => void };
    timer.unref?.();
  }
  _checkSharedWallClock(now: number): number {
    if (this._wallClockDeadline <= now) {
      this._wallClockTimer = undefined;
      this.abort(new ShellLimitError("maxWallClockMs"));
      return 0;
    }
    return this._wallClockDeadline;
  }
  close(): void {
    this.braceRanges = undefined;
    this.braceProducts = undefined;
    this.sourceContent = undefined;
    if (this._hasExternalSignal) releaseCombinedSignal(this.signal);
    const timer = this._wallClockTimer;
    if (timer === undefined) return;
    if (timer === true) {
      if (sharedWallClockBudgets.primary === this) sharedWallClockBudgets.primary = sharedWallClockBudgets.extra.pop(); else {
        const idx = sharedWallClockBudgets.extra.indexOf(this);
        if (idx >= 0) {
          const last = sharedWallClockBudgets.extra.pop()!;
          if (idx < sharedWallClockBudgets.extra.length) sharedWallClockBudgets.extra[idx] = last;
        }
      }
    } else clearTimeout(timer);
    this._wallClockTimer = undefined;
  }
  fail(limit: keyof ShellLimits): never {
    const error = new ShellLimitError(limit);
    this.abort(error);
    throw error;
  }
  cpuCheckpoint(): void {
    if (this._aborted || (this._hasExternalSignal && this.signal.aborted)) this.signal.throwIfAborted();
    if (this._wallClockDeadline !== Infinity && Date.now() >= this._wallClockDeadline) this.fail("maxWallClockMs");
    if (this.hasCpuLimit && monotonicNow() - this._cpuStarted > this.limits.maxCpuMs) this.fail("maxCpuMs");
  }
  tick(): void {
    this.cpuCheckpoint();
    const next = (this.commands + 1) | 0;
    this.commands = next;
    if (next > this.maxCommandsSmi && next > this.limits.maxCommands) this.fail("maxCommands");
  }
  fileSystemOperation(): void {
    this.cpuCheckpoint();
    this.fileSystemCleanupOperation();
  }
  fileSystemMutation(): void {
    // Synchronous memory writes have no output scope to invalidate PATH metadata.
    this._pathLookup?.invalidateSync();
    this.fileSystemOperation();
  }
  fileSystemCleanupOperation(): void {
    if (this._fileSystemOperations >= this.maxFileSystemOperationsSmi && this._fileSystemOperations >= this.limits.maxFileSystemOperations) this.fail("maxFileSystemOperations");
    this._fileSystemOperations++;
  }
  get fsOperations(): number {
    return this._fileSystemOperations;
  }
  set fsOperations(value: number) {
    this._fileSystemOperations = value;
  }
  readonly pipelineInput = (bytes: number): void => {
    if (this.limits.maxPipelineBytes === Infinity) return;
    this.assertPipelineInput(bytes);
    this.pipelineBytes += bytes;
  };
  assertPipelineInput(bytes: number): void {
    if (bytes > this.limits.maxPipelineBytes - this.pipelineBytes) this.fail("maxPipelineBytes");
  }
  reservePipelineStages(count: number): () => void {
    this.signal.throwIfAborted();
    if (count > this.limits.maxPipelineStages - this._pipelineStages) this.fail("maxPipelineStages");
    this._pipelineStages += count;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this._pipelineStages -= count;};
  }
  reserveBackgroundJob(): () => void {
    this.signal.throwIfAborted();
    if (this.backgroundJobs >= this.limits.maxBackgroundJobs) this.fail("maxBackgroundJobs");
    this.backgroundJobs++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.backgroundJobs--;
    };
  }
  loop(): void {
    if (this._aborted || (this._hasExternalSignal && this.signal.aborted)) this.signal.throwIfAborted();
    const next = (this.iterations + 1) | 0;
    this.iterations = next;
    if (next > this.maxLoopIterationsSmi && next > this.limits.maxLoopIterations) this.fail("maxLoopIterations");
  }
  source(bytes: number): void {
    this.signal.throwIfAborted();
    const next = (this.sourceBytes + (bytes | 0)) | 0;
    if ((bytes | 0) === bytes && bytes >= 0 && next >= this.sourceBytes && next <= this.maxSourceBytesSmi) {
      this.sourceBytes = next;
      return;
    }
    if (bytes > this.limits.maxSourceBytes - this.sourceBytes) this.fail("maxSourceBytes");
    this.sourceBytes += bytes;
  }
  async writeCounted(chunk: Uint8Array, write: () => Promise<number>, signal = this.signal, preserveReceipt = false): Promise<number> {
    signal.throwIfAborted();
    if (!(chunk instanceof Uint8Array)) throw new TypeError("Shell output must be Uint8Array");
    const reserved = chunk.byteLength;
    if (reserved > this.limits.maxOutputBytes - this.bytes) this.fail("maxOutputBytes");
    this.bytes += reserved;
    try {
      const count = await write();
      if (!Number.isSafeInteger(count) || count < 0 || count > reserved) throw new FsError("EIO", { syscall: "write", message: "invalid byte count" });
      this.bytes -= reserved - count;
      if (!preserveReceipt) signal.throwIfAborted();
      return count;
    } catch (error) {
      signal.throwIfAborted();
      throw error;
    }
  }
  sink(sink: ByteSink, signal = this.signal): ByteSink {
    if (sink instanceof Capture && sink.write === Capture.prototype.write) {
      if (sink.budget === undefined) {
        sink.budget = this;
        sink.signal = signal;
        return sink;
      }
      if (sink.budget === this && sink.signal === signal) return sink;
      return new BudgetedSyncSink(this, sink, signal);
    }
    if (sink instanceof BudgetedSyncSink && sink.budget === this && sink.write === BudgetedSyncSink.prototype.write) return sink.signal === signal ? sink : new BudgetedSyncSink(this, sink.target, signal, sink.file);
    const ownership = budgetedSinks.get(sink);
    if (ownership?.budget === this && ownership.write === sink.write) return signalSink(sink, signal);
    return this.createBudgetedSink(sink, signal, ownership);
  }
  private createBudgetedSink( sink: ByteSink, signal: AbortSignal, ownership: ReturnType<typeof budgetedSinks.get>, ): ByteSink {
    const syncWrite = syncSinks.get(sink);
    const countedSyncWrite = syncWrite
      ? (chunk: Uint8Array): void => {
          signal.throwIfAborted();
          if (!(chunk instanceof Uint8Array)) throw new TypeError("Shell output must be Uint8Array");
          if (chunk.byteLength > this.limits.maxOutputBytes - this.bytes) this.fail("maxOutputBytes");
          this.bytes += chunk.byteLength;
          syncWrite(chunk);
        }
      : undefined;
    const output: ByteSink = {
      ...(sink[outputFailure] ? { [outputFailure]: sink[outputFailure] } : {}), ...(sink.ownedOutput ? { ownedOutput: {
        get consumerClosed() { return sink.ownedOutput!.consumerClosed; }, write: (chunk: Uint8Array): Promise<void> => {
          try {
            signal.throwIfAborted();
            if (!(chunk instanceof Uint8Array)) throw new TypeError("Shell output must be Uint8Array");
            if (chunk.byteLength > this.limits.maxOutputBytes - this.bytes) this.fail("maxOutputBytes");
            const capability = sink.ownedOutput!;
            const write = capability.write;
            signal.throwIfAborted();
            if (chunk.byteLength > this.limits.maxOutputBytes - this.bytes) this.fail("maxOutputBytes");
            this.bytes += chunk.byteLength;
            const res = Reflect.apply(write, capability, [chunk]);
            if (isSyncResolved(res)) return resolvedVoid;
            return Promise.resolve(res).then( () => undefined, (error: unknown) => { signal.throwIfAborted(); throw error; }, );
          } catch (error) {
            return Promise.reject(signal.aborted ? signal.reason : error);
          }
        }, } } : {}), write: countedSyncWrite
        ? (chunk) => {
            try {
              countedSyncWrite(chunk);
              return resolvedVoid;
            } catch (error) {
              return Promise.reject(error);
            }
          }
        : (chunk) => {
            try {
              signal.throwIfAborted();
              if (!(chunk instanceof Uint8Array)) throw new TypeError("Shell output must be Uint8Array");
              if (chunk.byteLength > this.limits.maxOutputBytes - this.bytes) this.fail("maxOutputBytes");
              this.bytes += chunk.byteLength;
              const pending = sink.write(chunk);
              if (isSyncResolved(pending)) {
                signal.throwIfAborted();
                return resolvedVoid;
              }
              return interruptible(pending, signal);
            } catch (error) {
              return Promise.reject(error);
            }
          }, };
    budgetedSinks.set(output, { budget: this, write: output.write, ...(ownership?.write === sink.write && ownership.file ? { file: ownership.file } : {}) });
    if (countedSyncWrite) syncSinks.set(output, countedSyncWrite);
    return output;
  }
}
Object.assign(Budget.prototype, {
  onInternalError: undefined, _yieldCheckpoint: undefined, _values: undefined, _executionScope: undefined, _pathLookup: undefined, _pathLookupSuspensions: 0, _executionCleanup: undefined, globstarEntries: 0, globstarStates: 0, _cleanupChargeFs: undefined, _wallClockTimer: undefined, _aborted: false, _cpuStarted: 0, _hasExternalSignal: false, });
export const EMPTY_CAPTURE_BYTES = new Uint8Array(0);
export class Capture implements ByteSink {
  declare takeUtf8Output: () => string | Uint8Array;
  declare private _chunks: Uint8Array[] | undefined;
  declare private _first: Uint8Array | undefined;
  declare private _scratch4k: Uint8Array | undefined;
  declare private _scratchLen: number;
  declare length: number;
  declare private _tail: Uint8Array | undefined;
  declare private _tailLength: number;
  declare budget: Budget | undefined;
  declare signal: AbortSignal | undefined;
  declare file?: NonNullable<CommandContext["stdoutFile"]> | undefined;
  constructor(budget?: Budget, signal?: AbortSignal) {
    this._chunks = undefined;
    this._first = undefined;
    this._scratch4k = undefined;
    this._scratchLen = 0;
    this.length = 0;
    this._tail = undefined;
    this._tailLength = 0;
    this.budget = budget;
    this.signal = signal;
    this.file = undefined;
  }
  declare private _scratchEnabled?: boolean;
  enableScratchBuffer(): void {
    this._scratchEnabled = true;
  }
  get self(): ByteSink {
    return this;
  }
  get chunks(): Uint8Array[] {
    if (this._scratchLen > 0 && this._scratch4k) {
      this._first = this._scratch4k.slice(0, this._scratchLen);
      this._scratchLen = 0;
    }
    if (!this._chunks) {
      this._chunks = this._first ? [this._first] : [];
      this._first = undefined;
    }
    return this._chunks;
  }
  writeSync(chunk: Uint8Array): boolean {
    if (this.budget !== undefined) {
      this.signal!.throwIfAborted();
      if (!(chunk instanceof Uint8Array)) throw new TypeError("Shell output must be Uint8Array");
      const budget = this.budget;
      if (budget.bytes + chunk.byteLength > budget.maxOutputBytesSmi && chunk.byteLength > budget.limits.maxOutputBytes - budget.bytes) budget.fail("maxOutputBytes");
      budget.bytes += chunk.byteLength;
    }
    return this.writeRawSync(chunk);
  }
  writeRangeSync(src: Uint8Array, len: number): boolean {
    if (this.budget !== undefined) {
      this.signal!.throwIfAborted();
      const budget = this.budget;
      if (budget.bytes + len > budget.maxOutputBytesSmi && len > budget.limits.maxOutputBytes - budget.bytes) budget.fail("maxOutputBytes");
      budget.bytes += len;
    }
    if (len === 0) return true;
    if ((this._scratch4k || (this._scratchEnabled && !this._chunks && !this._first && len <= 4096 && (this._scratch4k = new Uint8Array(4096)))) && !this._chunks && !this._first && this._scratchLen + len <= this._scratch4k.byteLength) {
      const dst = this._scratch4k;
      const base = this._scratchLen;
      for (let i = 0; i < len; i++) dst[base + i] = src[i]!;
      this._scratchLen = base + len;
      this.length = base + len;
      return true;
    }
    return this.writeRawSync(src.subarray(0, len));
  }
  writeRawSync(chunk: Uint8Array): boolean {
    if (!chunk.byteLength) return true;
    if ((this._scratch4k || (this._scratchEnabled && !this._chunks && !this._first && chunk.byteLength <= 4096 && (this._scratch4k = new Uint8Array(4096)))) && !this._chunks && !this._first) {
      if (this._scratchLen + chunk.byteLength <= this._scratch4k.byteLength) {
        this._scratch4k.set(chunk, this._scratchLen);
        this._scratchLen += chunk.byteLength;
        this.length = this._scratchLen;
        return true;
      }
      if (this._scratchLen > 0) {
        this._first = this._scratch4k.slice(0, this._scratchLen);
        this._scratchLen = 0;
      }
    }
    if (!this._chunks && !this._first) {
      this._first = new Uint8Array(chunk);
      this.length = chunk.byteLength;
      return true;
    }
    const chunks = this.chunks;
    if (!this._tail && chunks.length === 1 && chunks[0]!.byteLength < 4096) {
      const first = chunks[0]!;
      this._tail = new Uint8Array(4096);
      this._tail.set(first);
      this._tailLength = first.byteLength;
      chunks[0] = this._tail.subarray(0, this._tailLength);
    }
    let offset = 0;
    while (offset < chunk.byteLength) {
      if (!this._tail || this._tailLength === this._tail.byteLength) {
        const remaining = chunk.byteLength - offset;
        const nextCap = chunks.length === 0
          ? Math.max(4096, Math.min(256 * 1024, remaining))
          : remaining >= 16384 ? Math.max(128 * 1024, Math.min(256 * 1024, remaining * 4)) : Math.max(4096, Math.min(64 * 1024, remaining));
        this._tail = new Uint8Array(nextCap);
        this._tailLength = 0;
        chunks.push(this._tail.subarray(0, 0));
      }
      const size = Math.min(chunk.byteLength - offset, this._tail.byteLength - this._tailLength);
      this._tail.set(chunk.subarray(offset, offset + size), this._tailLength);
      this._tailLength += size;
      offset += size;
      chunks[chunks.length - 1] = this._tail.subarray(0, this._tailLength);
    }
    this.length += chunk.byteLength;
    return true;
  }
  write(chunk: Uint8Array): Promise<void> {
    try {
      this.writeSync(chunk);
      return resolvedVoid;
    } catch (error) {
      return Promise.reject(error);
    }
  }
  bytes(): Uint8Array {
    if (this.length === 0) return EMPTY_CAPTURE_BYTES;
    if (this._scratchLen > 0 && this._scratch4k && !this._chunks && !this._first) return this._scratch4k.slice(0, this._scratchLen);
    if (this._first && !this._chunks) return new Uint8Array(this._first);
    const bytes = new Uint8Array(this.length);
    let offset = 0;
    if (this._chunks) {
      for (const chunk of this._chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
    }
    return bytes;
  }
  takeBytes(): Uint8Array {
    if (this.length === 0) return EMPTY_CAPTURE_BYTES;
    if (this._scratchLen > 0 && this._scratch4k && !this._chunks && !this._first) {
      const bytes = this._scratch4k.slice(0, this._scratchLen);
      this._scratchLen = 0;
      this.length = 0;
      return bytes;
    }
    if (this._first && !this._chunks) {
      const first = this._first;
      this._first = undefined;
      this.length = 0;
      return first;
    }
    const chunk = this.chunks.length === 1 ? this.chunks[0] : undefined;
    const bytes = chunk && chunk.buffer.byteLength <= chunk.byteLength * 2 && chunk.buffer.byteLength - chunk.byteLength <= 65536
      ? chunk
      : this.bytes();
    this.chunks.length = 0;
    this.length = 0;
    this._tail = undefined;
    this._tailLength = 0;
    return bytes;
  }
}
Object.assign(Capture.prototype, {
  _chunks: undefined, _first: undefined, _scratch4k: undefined, _scratchLen: 0, length: 0, _tail: undefined, _tailLength: 0, budget: undefined, signal: undefined, file: undefined, });
class SubstitutionCapture extends Capture {
  private pendingNewlines = 0;
  ignoredNull = false;

  override writeRawSync(chunk: Uint8Array): boolean {
    let start = 0;
    while (start < chunk.byteLength) {
      const nul = chunk.indexOf(0, start);
      const end = nul === -1 ? chunk.byteLength : nul;
      let contentEnd = end;
      while (contentEnd > start && chunk[contentEnd - 1] === 10) contentEnd--;
      if (contentEnd > start) {
        if (this.pendingNewlines) {
          const newlines = new Uint8Array(Math.min(this.pendingNewlines, 4096)).fill(10);
          while (this.pendingNewlines) {
            const count = Math.min(this.pendingNewlines, newlines.byteLength);
            super.writeRawSync(newlines.subarray(0, count));
            this.pendingNewlines -= count;
          }
        }
        super.writeRawSync(chunk.subarray(start, contentEnd));
      }
      // NULs do not end a trailing newline run; only later content does.
      this.pendingNewlines += end - contentEnd;
      if (nul !== -1) this.ignoredNull = true;
      start = end + 1;
    }
    return true;
  }
}
interface GetoptsBinding {
  cursor: GetoptsState;
}
export interface SavedVariable {
  attributes?: string | undefined;
  value: string | undefined;
  heldValue?: HeldValue;
  exported: boolean;
  readOnly?: boolean;
  getopts?: GetoptsBinding;
  dirstackDisabled?: boolean;
  superseded?: boolean;
  functionPrefix?: boolean;
  evalLocalDepth?: number;
  builtinAssignmentDepth?: number;
}

export function builtinAssignmentFrame(state: State, name: string): Map<string, SavedVariable> | undefined {
  for (const frame of stateMonitor(state)?.overlayFrames() ?? []) {
    const saved = frame.get(name);
    if (saved) return saved.builtinAssignmentDepth === state.depth ? frame : undefined;
  }
  return undefined;
}
// Saved local exports remain visible to children when an inner binding is unexported.
// Index them as locals change so child launches never walk unrelated bindings.
export class LocalVariables extends Map<string, SavedVariable> {
  // Saved binding edits invalidate indexes even when the active frame is unchanged.
  static revision = 0;
  declare private exportedValues: Map<string, SavedVariable> | undefined;
  // Names with an unset outer binding need no mutable restoration record until
  // accessed. Forks share their insertion order and detach it on structural edits.
  declare private names: Set<string> | undefined;
  declare private sharedNames: boolean | undefined;

  setUnset(name: string): void {
    this.names ??= new Set(super.keys());
    if (this.sharedNames) {
      this.names = new Set(this.names);
      this.sharedNames = false;
    }
    this.names.add(name);
    super.delete(name);
    this.exportedValues?.delete(name);
    LocalVariables.revision++;
  }

  override get size(): number { return this.names?.size ?? super.size; }
  override has(name: string): boolean { return this.names?.has(name) ?? super.has(name); }

  override get(name: string): SavedVariable | undefined {
    let saved = super.get(name);
    if (!saved && this.names?.has(name)) {
      saved = { value: undefined, exported: false };
      super.set(name, saved);
    }
    return saved;
  }

  override keys(): MapIterator<string> { return this.names?.keys() ?? super.keys(); }
  override *entries(): MapIterator<[string, SavedVariable]> {
    for (const name of this.keys()) yield [name, this.get(name)!];
  }
  override *values(): MapIterator<SavedVariable> {
    for (const name of this.keys()) yield this.get(name)!;
  }
  override [Symbol.iterator](): MapIterator<[string, SavedVariable]> { return this.entries(); }
  override forEach(callback: (value: SavedVariable, key: string, map: Map<string, SavedVariable>) => void, thisArg?: unknown): void {
    for (const [name, saved] of this) callback.call(thisArg, saved, name, this);
  }

  get materialized(): MapIterator<[string, SavedVariable]> { return super.entries(); }

  clone(): LocalVariables {
    const copied = new LocalVariables();
    for (const [name, saved] of super.entries()) {
      copied.set(name, { ...saved, ...(saved.getopts ? { getopts: { cursor: cloneGetoptsState(saved.getopts.cursor) } } : {}) });
    }
    if (this.names) {
      copied.names = this.names;
      copied.sharedNames = this.sharedNames = true;
    }
    return copied;
  }

  get exported(): ReadonlyMap<string, SavedVariable> {
    return this.exportedValues ?? emptySavedVariables;
  }

  override set(name: string, saved: SavedVariable): this {
    if (this.names && !this.names.has(name)) {
      if (this.sharedNames) {
        this.names = new Set(this.names);
        this.sharedNames = false;
      }
      this.names.add(name);
    }
    super.set(name, saved);
    LocalVariables.revision++;
    if (saved.exported) (this.exportedValues ??= new Map()).set(name, saved);
    else this.exportedValues?.delete(name);
    return this;
  }

  override delete(name: string): boolean {
    this.exportedValues?.delete(name);
    const removed = this.has(name);
    if (removed && this.names) {
      if (this.sharedNames) {
        this.names = new Set(this.names);
        this.sharedNames = false;
      }
      this.names.delete(name);
    }
    super.delete(name);
    if (removed) LocalVariables.revision++;
    return removed;
  }

  override clear(): void {
    this.exportedValues?.clear();
    if (this.size) LocalVariables.revision++;
    this.names = undefined;
    this.sharedNames = false;
    super.clear();
  }
}

// Only prefixed calls participate in local inheritance; empty callers add no lookups.
const functionPrefixFrames = new WeakMap<State["locals"], State["locals"]>();

const savedLocalBindings = new WeakMap<State["locals"], {
  revision: number;
  top: Map<string, SavedVariable> | undefined;
  depth: number;
  names: Map<string, SavedVariable[]>;
}>();

export function localVariableBindings(state: State): ReadonlyMap<string, readonly SavedVariable[]> {
  const frames = (stateMonitor(state)?.raw ?? state).locals;
  const top = frames.at(-1);
  let indexed = savedLocalBindings.get(frames);
  if (!indexed || indexed.revision !== LocalVariables.revision || indexed.top !== top || indexed.depth !== frames.length) {
    const names = new Map<string, SavedVariable[]>();
    for (const frame of frames) for (const [key, saved] of frame) {
      const bindings = names.get(key);
      if (bindings) bindings.push(saved);
      else names.set(key, [saved]);
    }
    indexed = { revision: LocalVariables.revision, top, depth: frames.length, names };
    savedLocalBindings.set(frames, indexed);
  }
  return indexed.names;
}

interface TypedSavedVariable {
  readonly owner: ArrayOwner;
  readonly binding: IndexedBinding | undefined;
  readonly tickets: Admission;
  readonly prepared: { readonly name: OwnedText; readonly admission: Admission; readonly identity?: number | undefined };
  readonly watch: BindingWatch;
  overlayVersion?: number;
  readonly scalarLegacy: boolean;
}
export const typedSavedVariables = new WeakMap<SavedVariable, TypedSavedVariable>();
export const syncLocalArrayVariables = new WeakSet<SavedVariable>();
export const valueScope = Symbol("shell value allocation scope");
const arrayExpansionOwners = Symbol("array expansion owners");
export const invokedValues = new WeakMap<WordPart, ShellValue>();
export const functionDiagnostics = new WeakMap<Command, Readonly<{ offset: number; lines?: ReadonlyMap<Command, number> }>>();
const childIdentities = new WeakMap<object, number>();
const synchronizedDirectoryStacks = new WeakMap<IndexedBinding, {
  cwd: string;
  stack: State["directoryStack"];
  version: number;
}>();
export interface State extends DynamicVariableState {
  disabledBuiltins?: Set<string>;
  subshellEnvironment?: boolean;
  variableAttributes?: VariableAttributes;
  namerefVariables?: Set<string> | undefined;
  umask?: number;
  extensions?: ShellExtensionState | undefined;
  /** Directory used for filesystem operations, resolved when cd succeeds. */
  cwd: string;
  /** Logical spelling retained independently of PWD assignments. */
  logicalCwd?: string | undefined;
  variables: Record<string, string>;
  exported: Set<string>;
  functions: Map<string, Command>;
  exportedFunctions?: Set<string>;
  tracedFunctions?: Set<string>;
  positional: string[];
  /** Consumed prefix; compacted after at least half the backing array is shifted. */
  positionalOffset?: number;
  positionalSetVersion?: number;
  sourceDepth?: number;
  evalDepth?: number;
  arg0?: string;
  profile?: "bash" | "sh" | "zsh";
  externalInvocation?: boolean;
  execReplacement?: boolean;
  readonlyVariables?: Set<string>;
  readonlyFunctions?: Set<string>;
  pathUnset?: boolean;
  status: number;
  substitutionStatus: number;
  depth: number;
  loopDepth: number;
  functionDepth: number;
  locals: Map<string, SavedVariable>[];
  localSetOptions?: ReadonlyMap<string, boolean> | undefined;
  getopts?: GetoptsBinding | undefined;
  directoryStack?: DirectoryStack | undefined;
  directoryStackCwdPublication?: symbol;
  dirstackDisabled?: boolean;
  cdable_vars?: boolean;
  checkhash?: boolean;
  shift_verbose?: boolean;
  dotglob?: boolean;
  /** Set by assignment in this interpreter, never by environment import. */
  globIgnoreActive?: boolean;
  globskipdots?: boolean;
  sourcepath?: boolean;
  extglob?: boolean;
  globstar?: boolean;
  nullglob?: boolean;
  failglob?: boolean;
  lastpipe?: boolean;
  localvar_inherit?: boolean;
  localvar_unset?: boolean;
  inherit_errexit?: boolean;
  expand_aliases?: boolean;
  aliases?: Map<string, string>;
  nocaseglob?: boolean;
  nocasematch?: boolean;
  patsub_replacement?: boolean;
  xpg_echo?: boolean;
  varredir_close?: boolean;
  braceexpand?: boolean;
  hashall?: boolean;
  noglob?: boolean;
  noclobber?: boolean;
  allexport?: boolean;
  noexec?: boolean;
  physical?: boolean;
  emacs?: boolean;
  histexpand?: boolean;
  history?: boolean;
  ignoreeof?: boolean;
  "interactive-comments"?: boolean;
  keyword?: boolean;
  monitor?: boolean;
  nolog?: boolean;
  notify?: boolean;
  onecmd?: boolean;
  posix?: boolean;
  privileged?: boolean;
  verbose?: boolean;
  vi?: boolean;
  pipefail: boolean;
  xtrace?: boolean;
  xtraceDepth?: number;
  errexit?: boolean;
  nounset?: boolean;
  commandString?: boolean;
  isolated?: boolean;
  _readOnlyStage?: boolean | undefined;
  lastArgument?: string;
  functionNames?: string[];
  sourceNames?: string[];
  callerFrames?: (CallerFrame & { readonly routine: string })[];
  callerTopLevel?: boolean;
  shellStartedAt?: number;
  hashedCommands?: Map<string, { readonly path: string; readonly hits: number; readonly checkDot?: boolean }>;
}
export const declarationArrays = Symbol("declarationArrays");
export function captureCallerFrame(state: State, io: IO, routine: string, line = io.diagnosticLine ?? 1): CallerFrame & { readonly routine: string } {
  const name = state.callerFrames?.[0]?.routine ?? (state.callerTopLevel ? "main" : undefined);
  return { line, name, file: name === undefined ? "NULL" : io.scriptName ?? "shell", routine };
}
interface SavedExecDescriptor {
  descriptor: Descriptor;
  revision: number | undefined;
  release: (() => Promise<void>) | undefined;
}
interface ExecDescriptorFrame {
  descriptors: DescriptorTable;
  releases: Map<number, () => Promise<void>>;
}
const execDescriptorFrames = new WeakMap<State, ExecDescriptorFrame>();
const coprocesses = new WeakMap<State, Set<{
  name: string; processId: number; done: boolean;
  descriptors: Map<number, Descriptor>; binding: IndexedBinding | undefined;
}>>();
const launchFailures = new WeakSet<State>();
const launchFailureHandlers = new WeakMap<State, NonNullable<ShellInvokeOptions["onLaunchFailure"]>>();
const launchHandlers = new WeakMap<State, NonNullable<ShellInvokeOptions["onLaunch"]>>();
function reportLaunch(state: State): void {
  const report = launchHandlers.get(state);
  if (report) {
    launchHandlers.delete(state);
    report();
  }
}
async function closeExecDescriptors(state: State): Promise<void> {
  const raw = stateMonitor(state)?.raw ?? state;
  const frame = execDescriptorFrames.get(raw);
  if (!frame) return;
  execDescriptorFrames.delete(raw);
  const results = await Promise.allSettled([...frame.releases.values()].map(release => release()));
  frame.releases.clear();
  throwCleanupFailures(results.filter(result => result.status === "rejected").map(result => result.reason));
}
type ProcessSubstitutionFinalizer = () => Promise<void>;
export interface IO {
  readonly completionWordList?: boolean;
  readonly completionDirectory?: boolean;
  readonly execVersion?: number;
  readonly execFrame?: ExecDescriptorFrame;
  readonly savedExecDescriptors?: Map<number, SavedExecDescriptor> | undefined;
  /** Zeroth argument identity; command remains the name used for lookup. */
  readonly argv0?: string | undefined;
  readonly [declarationArrays]?: ReadonlyMap<number, ArrayAssignment> | undefined;
  readonly capabilities?: import("./types.js").ShellCapabilities | undefined;
  readonly admittedHandles?: CommandContext["admittedHandles"];
  readonly processSignals?: CommandContext["processSignals"];
  readonly nameExpansionContext?: "document" | "conditional" | "case" | undefined;
  readonly documentExpansion?: { hasAt: boolean; emptySlice: boolean };
  readonly [invocationScope]: InvocationScope;
  readonly [valueScope]?: ValueScope;
  readonly [arrayExpansionOwners]?: ArrayOwner[];
  readonly parameterDepth?: number;
  readonly errorExtensions?: ReturnType<typeof captureErrorExtensions>;
  readonly execution?: { readonly ignoreErrexit: boolean | "pipeline"; arithmeticDiagnostic?: boolean };
  readonly stdin: ByteSource;
  readonly stdinIsDefault?: boolean;
  readonly asyncDefaultInput?: ByteSource | undefined;
  readonly compoundInputRedirected?: boolean;
  readonly functionErrexitIO?: IO | undefined;
  readonly functionBodyFlow?: {
    readonly target: Command;
    readonly run: (error: Flow, io: IO) => Promise<never>;
  } | undefined;
  readonly stdout: ByteSink;
  readonly stderr: ByteSink;
  readonly diagnosticLine?: number;
  readonly diagnosticOffset?: number;
  assignmentDiagnosticContext?: { name: string | undefined } | undefined;
  readonly functionCommandLines?: ReadonlyMap<Command, number> | undefined;
  readonly diagnosticCommandLines?: ReadonlyMap<Command, number> | undefined;
  readonly substitutionDiagnosticLine?: number;
  readonly processSubstitutions?: ProcessSubstitutionFinalizer[] | undefined;
  readonly substitutionDiagnosticLineForCommand?: ((command: Command) => number | undefined) | undefined;
  readonly scriptName?: string;
  readonly pipelineCommand?: { readonly command: Command; readonly skip: boolean };
  readonly terminal?: {
    readonly target: Command | Pipeline;
    readonly frame: PreparedDescriptorFrame;
    io?: IO;
    publicationNegate?: boolean | undefined;
    deferErrexit?: boolean;
    published?: number;
    completed?: boolean;
    processStatus?: number;
  } | undefined;
  descriptors?: ReadonlyMap<number, Descriptor> | undefined;
}
export interface Descriptor {
  closed?: boolean;
  coprocess?: boolean;
  readonly input?: ByteSource;
  readonly stdinIsDefault?: boolean;
  readonly output?: ByteSink;
  readonly file?: CommandFileDescriptor;
  readonly pipe?: PipeDescriptorReference;
  readonly lifetime?: DescriptorLifetime;
}
class DescriptorLifetime {
  private _references = 1;
  private _ownerReleased = false;
  private _closing: Promise<void> | undefined;
  private _settled: Promise<void> | undefined;
  private _resolveSettled: (() => void) | undefined;
  constructor(private readonly finalize?: () => void | Promise<void>) {}
  releaseSyncIfIdle(): boolean {
    if (this._references === 1 && !this._ownerReleased && !this.finalize) {
      this._ownerReleased = true;
      this._references = 0;
      return true;
    }
    return false;
  }
  settled(): Promise<void> | undefined {
    if (this._references === 0) return this._closing;
    return this._settled ??= new Promise<void>(resolve => {
      this._resolveSettled = resolve;});
  }
  acquire(): () => Promise<void> {
    if (!this._references) throw new FsError("EBADF");
    this._references++;
    let released = false;
    return () => {
      if (released) return this._closing ?? resolvedVoid;
      released = true;
      return this._release();};
  }
  release(): Promise<void> {
    if (this._ownerReleased) return this._closing ?? resolvedVoid;
    this._ownerReleased = true;
    return this._release();
  }
  private _release(): Promise<void> {
    if (--this._references) return resolvedVoid;
    if (!this.finalize) {
      this._resolveSettled?.();
      return resolvedVoid;
    }
    return this._closing ??= resolvedVoid.then(this.finalize).finally(() => {
      this._resolveSettled?.();});
  }
}
class PreparedDescriptorFrame {
  private _bindings: Map<DescriptorLifetime, { allocations: ValueScope[]; release(): Promise<void> }> | undefined;
  private _work: Promise<void> = resolvedVoid;
  private _closing: Promise<void> | undefined;
  private readonly _retireCleanup: () => void;
  constructor(private readonly references: PipeDescriptorFrame, private readonly budget: Budget) {
    this._retireCleanup = references.scope.register(() => this.close());
  }
  closeSyncIfIdle(): boolean {
    if (this._closing) return false;
    if ((!this._bindings || this._bindings.size === 0) && this._work === resolvedVoid) {
      this._closing = resolvedVoid;
      this._retireCleanup();
      return true;
    }
    return false;
  }
  acquire(descriptors: ReadonlyMap<number, Descriptor>): void {
    if (this._closing) throw new FsError("EBADF");
    for (const descriptor of descriptors.values()) {
      if (descriptor.closed || !descriptor.lifetime) continue;
      const allocation = this.budget.values.scope();
      try {
        allocation.reserve(64, 1);
        const binding = this._bindings?.get(descriptor.lifetime);
        if (binding) {
          // Keep each descriptor's accounting, but retain its lifetime once per frame.
          binding.allocations.push(allocation);
          continue;
        }
        const release = descriptor.lifetime.acquire();
        const allocations = [allocation];
        (this._bindings ??= new Map()).set(descriptor.lifetime, { allocations, async release() {
          try { await release(); } finally { for (const allocation of allocations) allocation.close(); }
        } });
      } catch (reason) { allocation.close(); throw reason; }
    }
  }
  reconcile(descriptors: ReadonlyMap<number, Descriptor>): Promise<void> {
    if (this._closing) return Promise.reject(new FsError("EBADF"));
    if ((!this._bindings || this._bindings.size === 0) && this._work === resolvedVoid) {
      let allActive = true;
      for (const reference of this.references.references) {
        let found = false;
        for (const descriptor of descriptors.values()) {
          if (!descriptor.closed && descriptor.pipe === reference) {
            found = true;
            break;
          }
        }
        if (!found) {
          allActive = false;
          break;
        }
      }
      if (allActive) return resolvedVoid;
    }
    const previous = this._bindings;
    this._bindings = undefined;
    const failures: unknown[] = [];
    const surviving = new Map([...descriptors].filter(([, descriptor]) => descriptor.lifetime && previous?.has(descriptor.lifetime)));
    try { this.acquire(surviving); } catch (reason) { failures.push(reason); }
    const activePipes = new Set([...descriptors.values()].filter(descriptor => !descriptor.closed).map(descriptor => descriptor.pipe));
    this._work = this._work.then(async () => {
      const retired = await Promise.allSettled([
        ...(previous ? [...previous.values()].map(binding => binding.release()) : []), ...[...this.references.references].filter(reference => !activePipes.has(reference)).map(reference => reference.close()), ]);
      failures.push(...retired.filter(result => result.status === "rejected").map(result => result.reason));
      throwCleanupFailures(failures);});
    return this._work;
  }
  close(): Promise<void> {
    if (this.closeSyncIfIdle()) return resolvedVoid;
    return this._closing ??= Promise.resolve().then(async () => {
      const failures: unknown[] = [];
      try { await this._work; } catch (reason) { failures.push(reason); }
      const retired = this._bindings ? await Promise.allSettled([...this._bindings.values()].map(binding => binding.release())) : [];
      this._bindings?.clear();
      failures.push(...retired.filter(result => result.status === "rejected").map(result => result.reason));
      throwCleanupFailures(failures);
      this._retireCleanup();});
  }
}
function isolateIO(io: IO, references: PipeDescriptorFrame): IO {
  const descriptors = new Map<number, Descriptor>();
  for (const [number, descriptor] of io.descriptors ?? []) {
    if (descriptor.coprocess) continue;
    if (number === 0 && descriptor.input !== io.stdin || number === 1 && descriptor.output !== io.stdout || number === 2 && descriptor.output !== io.stderr) continue;
    if (descriptor.closed || !descriptor.pipe) descriptors.set(number, { ...descriptor });
    else {
      const pipe = references.acquire(descriptor.pipe);
      descriptors.set(number, { ...descriptor, pipe });
    }
  }
  if (!descriptors.has(0)) descriptors.set(0, { input: io.stdin, ...(io.stdinIsDefault === undefined ? {} : { stdinIsDefault: io.stdinIsDefault }) });
  if (!descriptors.has(1)) descriptors.set(1, { output: io.stdout });
  if (!descriptors.has(2)) descriptors.set(2, { output: io.stderr });
  return { ...io, nameExpansionContext: undefined, descriptors, ...(io.assignmentDiagnosticContext === undefined ? {} : { assignmentDiagnosticContext: { ...io.assignmentDiagnosticContext } }) };
}
function activeIO(io: IO): IO {
  const input = io.descriptors?.get(0);
  const output = io.descriptors?.get(1);
  const error = io.descriptors?.get(2);
  if (!(input?.closed && input.input === io.stdin) && !(output?.closed && output.output === io.stdout) && !(error?.closed && error.output === io.stderr)) return io;
  return {
    ...io, ...(input?.closed && input.input === io.stdin ? { stdin: closedSource, stdinIsDefault: false } : {}), ...(output?.closed && output.output === io.stdout ? { stdout: closedSink } : {}), ...(error?.closed && error.output === io.stderr ? { stderr: closedSink } : {}), };
}
interface OutputFile {
  data: Uint8Array | undefined;
  references: number;
}
type OutputCompletion = { reason: unknown } | { status: number };
interface OutputFinalizer {
  (completion: OutputCompletion): void | Promise<void>;
  readonly descriptor?: CommandFileDescriptor;
}
const acknowledgedOutputFailures = new WeakSet<AbortSignal>();
function acknowledgeOutputFailure(io: IO, reason: unknown): void {
  for (const descriptor of io.descriptors?.values() ?? []) {
    const signal = descriptor.output?.ownedOutput?.consumerClosed;
    if (signal?.aborted && Object.is(signal.reason, reason)) acknowledgedOutputFailures.add(signal);
  }
}
function acknowledgeOutputStatus(io: IO, status: number): void {
  if (status === 0) return;
  for (const output of [io.stdout, io.stderr]) {
    const signal = output.ownedOutput?.consumerClosed;
    if (signal?.aborted) acknowledgedOutputFailures.add(signal);
  }
}
interface OutputFailureTracker {
  list?: { descriptor: CommandFileDescriptor; reason: unknown }[];
  outputStatus?: number;
}
export class Flow {
  readonly name = "Flow";
  readonly message: string;
  constructor(readonly kind: "exit" | "return" | "break" | "continue" | "discard", readonly status: number, public levels = 1, readonly previousStatus?: number, readonly expansionFailure = false) {
    this.message = kind;
  }
}
const completedFlows = new WeakSet<Flow>();
export function completedExit(status: number, kind: Flow["kind"] = "exit", levels = 1, previousStatus?: number, expansionFailure = false): Flow {
  const flow = new Flow(kind, status, levels, previousStatus, expansionFailure);
  completedFlows.add(flow);
  return flow;
}
class ExecutionFailure extends Error {
  constructor(readonly original: unknown, readonly io: IO, readonly diagnostic?: ShellValue) { super(message(original)); }
}
export class ExpansionFailure extends Error {
  constructor(message: string, readonly line?: number, readonly diagnostic?: ShellValue) { super(message); }
}
class FailglobFailure extends ExpansionFailure {}
export class ArithmeticExpansionFailure extends ExpansionFailure {}
export class CommandFailure extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
class CommandLaunchFailure extends CommandFailure {
  constructor(target: string, reason: string, status: number, readonly execReason = reason) { super(`${target}: ${reason}`, status); }
}
class FatalCommandFailure extends CommandFailure {}
class DiscardCommandFailure extends CommandFailure {
  constructor(readonly variableName: string, status: number, readonly origin: "assignment" | "declaration") { super(`${variableName}: readonly variable`, status); }
}
class ParameterExpansionFailure extends ExpansionFailure {}
class NegativeArrayIndexFailure extends ArrayFailure {}
export class NounsetFailure extends ExpansionFailure {
  constructor(message: string, line?: number, readonly status = 1) { super(message, line); }
}
export class NounsetDiagnosticFailure extends Flow {
  constructor(readonly reason: unknown) { super("exit", 1); }
}
export class ExtensionCheckpointFailure extends NounsetDiagnosticFailure {}
class PipelineClosed extends Error {
  readonly code = "EPIPE";
  constructor() { super("Pipeline consumer exited"); }
}
const SHARED_PIPELINE_CLOSED = new PipelineClosed();
export class BudgetedSyncSink implements ByteSink {
  declare readonly self: ByteSink;
  declare readonly budget: Budget;
  declare readonly target: Capture;
  declare readonly signal: AbortSignal;
  declare file?: NonNullable<CommandContext["stdoutFile"]>;
  constructor(budget: Budget, target: Capture, signal: AbortSignal, file?: NonNullable<CommandContext["stdoutFile"]>) {
    this.self = this;
    this.budget = budget;
    this.target = target;
    this.signal = signal;
    if (file !== undefined) this.file = file;
  }
  writeSync(chunk: Uint8Array): boolean {
    this.signal.throwIfAborted();
    if (!(chunk instanceof Uint8Array)) throw new TypeError("Shell output must be Uint8Array");
    if (this.target.budget === this.budget) return this.target.writeSync(chunk);
    const budget = this.budget;
    if (budget.bytes + chunk.byteLength > budget.maxOutputBytesSmi && chunk.byteLength > budget.limits.maxOutputBytes - budget.bytes) budget.fail("maxOutputBytes");
    budget.bytes += chunk.byteLength;
    this.target.writeRawSync(chunk);
    return true;
  }
  writeRangeSync(src: Uint8Array, len: number): boolean {
    this.signal.throwIfAborted();
    if (this.target.budget === this.budget) return this.target.writeRangeSync(src, len);
    const budget = this.budget;
    if (budget.bytes + len > budget.maxOutputBytesSmi && len > budget.limits.maxOutputBytes - budget.bytes) budget.fail("maxOutputBytes");
    budget.bytes += len;
    return this.target.writeRangeSync(src, len);
  }
  write(chunk: Uint8Array): Promise<void> {
    try {
      this.writeSync(chunk);
      return resolvedVoid;
    } catch (error) {
      return Promise.reject(error);
    }
  }
}
class BudgetedPipeStageOwnedSink {
  declare readonly parent: BudgetedPipeStageSink;
  constructor(parent: BudgetedPipeStageSink) {
    this.parent = parent;
  }
  get consumerClosed(): AbortSignal {
    return this.parent.writable.ownedOutput!.consumerClosed;
  }
  write(chunk: Uint8Array): Promise<void> {
    return this.parent.writeOwned(chunk);
  }
}
export class BudgetedPipeStageSink implements ByteSink {
  declare canWriteSync: (byteLength?: number) => boolean;
  readonly isPipeStage = true;
  declare readonly self: ByteSink;
  declare readonly budget: Budget;
  declare readonly writable: ByteSink;
  declare readonly signal: AbortSignal;
  declare readonly written: Set<number> | undefined;
  declare readonly index: number;
  declare readonly controller: { readonly signal: AbortSignal; abort(reason?: unknown): void };
  declare private _ownedOutput: NonNullable<ByteSink["ownedOutput"]> | undefined;
  declare file?: NonNullable<CommandContext["stdoutFile"]>;
  constructor( budget: Budget, writable: ByteSink, signal: AbortSignal, written: Set<number> | undefined, index: number, controller: { readonly signal: AbortSignal; abort(reason?: unknown): void }, ) {
    this.self = this;
    this.budget = budget;
    this.writable = writable;
    this.signal = signal;
    this.written = written;
    this.index = index;
    this.controller = controller;
    this._ownedOutput = undefined;
  }
  get ownedOutput(): NonNullable<ByteSink["ownedOutput"]> {
    return (this.writable.ownedOutput ? (this._ownedOutput ??= new BudgetedPipeStageOwnedSink(this)) : undefined) as NonNullable<ByteSink["ownedOutput"]>;
  }
  [outputFailure](reason: unknown): Promise<void> {
    const fn = this.writable[outputFailure];
    return fn ? fn.call(this.writable, reason) : resolvedVoid;
  }
  writeOwned(chunk: Uint8Array): Promise<void> {
    try {
      const signal = this.signal;
      signal.throwIfAborted();
      if (!(chunk instanceof Uint8Array)) throw new TypeError("Shell output must be Uint8Array");
      const budget = this.budget;
      if (chunk.byteLength > budget.limits.maxOutputBytes - budget.bytes) budget.fail("maxOutputBytes");
      const capability = this.writable.ownedOutput!;
      const write = capability.write;
      signal.throwIfAborted();
      if (chunk.byteLength > budget.limits.maxOutputBytes - budget.bytes) budget.fail("maxOutputBytes");
      budget.bytes += chunk.byteLength;
      const res = Reflect.apply(write, capability, [chunk]);
      if (isSyncResolved(res)) return resolvedVoid;
      return Promise.resolve(res).then( () => undefined, (error: unknown) => { signal.throwIfAborted(); throw error; }, );
    } catch (error) {
      return Promise.reject(this.signal.aborted ? this.signal.reason : error);
    }
  }
  writeSync(chunk: Uint8Array): boolean {
    if (!this.canWriteSync(chunk.byteLength)) return false;
    this.signal.throwIfAborted();
    if (!(chunk instanceof Uint8Array)) throw new TypeError("Shell output must be Uint8Array");
    const budget = this.budget;
    if (chunk.byteLength > budget.limits.maxOutputBytes - budget.bytes) budget.fail("maxOutputBytes");
    budget.assertPipelineInput(chunk.byteLength);
    budget.bytes += chunk.byteLength;
    this.writable.write(chunk);
    if (chunk.byteLength && this.written) this.written.add(this.index);
    return true;
  }
  write(chunk: Uint8Array): Promise<void> {
    try {
      const signal = this.signal;
      signal.throwIfAborted();
      if (!(chunk instanceof Uint8Array)) throw new TypeError("Shell output must be Uint8Array");
      const budget = this.budget;
      if (chunk.byteLength > budget.limits.maxOutputBytes - budget.bytes) budget.fail("maxOutputBytes");
      budget.bytes += chunk.byteLength;
      let res: Promise<void>;
      try {
        res = this.writable.write(chunk);
      } catch (error) {
        if (errorCode(error) === "EPIPE") {
          const closed = SHARED_PIPELINE_CLOSED;
          abortManagedController(this.controller, closed);
          return Promise.reject(closed);
        }
        return Promise.reject(error);
      }
      if (isSyncResolved(res)) {
        if (chunk.byteLength && this.written) this.written.add(this.index);
        signal.throwIfAborted();
        return resolvedVoid;
      }
      const handled = res.then( () => { if (chunk.byteLength && this.written) this.written.add(this.index); }, (error) => {
          if (errorCode(error) === "EPIPE") {
            const closed = SHARED_PIPELINE_CLOSED;
            abortManagedController(this.controller, closed);
            throw closed;
          }
          throw error;
        }, );
      return interruptible(handled, signal);
    } catch (error) {
      return Promise.reject(error);
    }
  }
}
function pollIncomingPipe(this: { incoming: { _readiness?: () => "ready" | "eof" | "blocked" | "unknown"; readiness(): "ready" | "eof" | "blocked" | "unknown" } }): "ready" | "eof" | "blocked" | "unknown" {
  return this.incoming._readiness ? this.incoming._readiness() : this.incoming.readiness();
}
export function signalSink(sink: ByteSink, signal: AbortSignal): ByteSink {
  if (sink instanceof BudgetedSyncSink && sink.write === BudgetedSyncSink.prototype.write) return sink.signal === signal ? sink : new BudgetedSyncSink(sink.budget, sink.target, signal, sink.file);
  if (sink instanceof Capture && sink.budget !== undefined && sink.write === Capture.prototype.write) return sink.signal === signal ? sink : new BudgetedSyncSink(sink.budget, sink, signal);
  const ownership = budgetedSinks.get(sink);
  const owned = ownership?.write === sink.write ? ownership : undefined;
  const write = owned ? owned.write.bind(sink) : (chunk: Uint8Array) => sink.write(chunk);
  const syncWrite = syncSinks.get(sink);
  const signaledSyncWrite = syncWrite
    ? (chunk: Uint8Array): void => {
        signal.throwIfAborted();
        syncWrite(chunk);
      }
    : undefined;
  const output: ByteSink = {
    ...((sink as ByteSink & { isPipeStage?: boolean }).isPipeStage === true ? { isPipeStage: true } : {}),
    ...(sink[outputFailure] ? { [outputFailure]: sink[outputFailure] } : {}), ...(sink.ownedOutput ? { ownedOutput: {
      get consumerClosed() { return sink.ownedOutput!.consumerClosed; }, write(chunk: Uint8Array): Promise<void> {
        try {
          signal.throwIfAborted();
          const capability = sink.ownedOutput!;
          const write = capability.write;
          signal.throwIfAborted();
          const res = Reflect.apply(write, capability, [chunk]);
          if (isSyncResolved(res)) return resolvedVoid;
          return Promise.resolve(res).then( () => undefined, (error: unknown) => { signal.throwIfAborted(); throw error; }, );
        } catch (error) {
          return Promise.reject(signal.aborted ? signal.reason : error);
        }
      }, } } : {}), write: signaledSyncWrite
      ? (chunk) => {
          try {
            signaledSyncWrite(chunk);
            return resolvedVoid;
          } catch (error) {
            return Promise.reject(error);
          }
        }
      : (chunk) => {
          try {
            signal.throwIfAborted();
            const pending = write(chunk);
            if (isSyncResolved(pending)) {
              signal.throwIfAborted();
              return resolvedVoid;
            }
            return interruptible(pending, signal);
          } catch (error) {
            return Promise.reject(error);
          }
        }, };
  if (owned) budgetedSinks.set(output, { ...owned, write: output.write });
  if (signaledSyncWrite) syncSinks.set(output, signaledSyncWrite);
  return output;
}
const admissionGetterSymbol = Symbol("safe-bash.descriptorAdmissionGetter");
const descriptorByteLength = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), "byteLength")!.get!;
export function bindCommandIO(context: CommandContext, io?: IO, limits: ShellLimits = {}): void {
  const existingHandlesDesc = Object.getOwnPropertyDescriptor(context, "admittedHandles");
  if (io?.descriptors && (!existingHandlesDesc || (existingHandlesDesc.get ? Boolean((existingHandlesDesc.get as unknown as Record<symbol, unknown>)[admissionGetterSymbol]) : (!existingHandlesDesc.value || shellDescriptorAdmissions.has(existingHandlesDesc.value))))) {
    let handleManager: CommandContext["admittedHandles"];
    let closed = false;
    let finalizerRegistered = false;
    const getAdmittedHandles = (): CommandContext["admittedHandles"] => {
      if (!finalizerRegistered) {
        finalizerRegistered = true;
        io[invocationScope].registerFinalizer(() => {
          closed = true;});
      }
      if (!handleManager) {
        let leases: Set<() => Promise<void>> | undefined;
        let closing: Promise<void> | undefined;
        let cleanupRegistered = false;
        handleManager = {
          async acquire(fd: number, requestedRights: readonly import("../contracts/command.js").DescriptorRight[], signal: AbortSignal) {
            signal.throwIfAborted(); context.signal.throwIfAborted();
            if (closed || !Number.isSafeInteger(fd) || fd < 0) throw new FsError("EBADF");
            io[invocationScope].assertOpen();
            if ((leases?.size ?? 0) >= (limits.maxAdmittedHandles ?? Infinity)) throw new FsError("EMFILE");
            if (!Array.isArray(requestedRights) || !requestedRights.length || requestedRights.length > 4) throw new FsError("EINVAL");
            const rights = Array.from({ length: requestedRights.length }, (_, index) => requestedRights[index]!);
            if (new Set(rights).size !== rights.length || rights.some(right => !["read", "write", "seek", "stat"].includes(right))) throw new FsError("EINVAL");
            signal.throwIfAborted(); context.signal.throwIfAborted();
            if (closed) throw new FsError("EBADF");
            io[invocationScope].assertOpen();
            if ((leases?.size ?? 0) >= (limits.maxAdmittedHandles ?? Infinity)) throw new FsError("EMFILE");
            const descriptor = io.descriptors!.get(fd);
            if (!descriptor || descriptor.closed) throw new FsError("EBADF");
            const input = descriptor.input instanceof ShellInput ? descriptor.input : undefined;
            const file = descriptor.file ?? input?.descriptor;
            if (rights.includes("read") && !input || rights.includes("write") && !descriptor.output) throw new FsError("EBADF");
            if (rights.includes("seek") && !input?.seek) throw new FsError(input && input.stat?.type !== "file" ? "ESPIPE" : "ENOTSUP");
            if (rights.includes("stat") && !file) throw new FsError("ENOTSUP");
            const lifetime = new AbortController();
            let ended = false;
            let completion: Promise<void> | undefined;
            const pending = new Set<Promise<unknown>>();
            leases ??= new Set();
            if (!cleanupRegistered) {
              cleanupRegistered = true;
              context.registerCleanup?.(() => {
                closed = true;
                closing ??= Promise.allSettled([...leases!].map(close => close())).then(results => {
                  const failures = results.filter(result => result.status === "rejected");
                  if (failures.length) throw new AggregateError(failures.map(result => result.reason), "Descriptor lease cleanup failed");});
                return closing;});
            }
            const close = () => {
              ended = true;
              lifetime.abort(new FsError("EBADF"));
              completion ??= Promise.allSettled([...pending]).then(() => { leases!.delete(close); });
              return completion;};
            leases.add(close);
            async function work<T>(callerSignal: AbortSignal, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
              callerSignal.throwIfAborted(); context.signal.throwIfAborted();
              if (closed || ended) throw new FsError("EBADF");
              if (pending.size >= (limits.maxDescriptorOperations ?? Infinity)) throw new FsError("EAGAIN");
              const combined = combineManagedSignals(callerSignal, context.signal, lifetime.signal);
              const task = Promise.resolve().then(() => operation(combined));
              pending.add(task);
              void task.finally(() => pending.delete(task)).catch(() => {});
              return task;
            }
            const lease = {
              identity: input?.identity ?? file ?? descriptor.output!, ...(rights.includes("write") && descriptor.output?.ownedOutput ? { consumerClosed: descriptor.output.ownedOutput.consumerClosed } : {}), ...(rights.includes("read") ? { read: (count: number, caller: AbortSignal) => work(caller, async combined => {
                if (!Number.isSafeInteger(count) || count < 0 || count > (limits.maxDescriptorReadBytes ?? Infinity)) throw new FsError("EINVAL");
                return input!.readAvailable(count, combined);
              }) } : {}), ...(rights.includes("write") ? { write: async (bytes: Uint8Array, caller: AbortSignal) => {
                if (!(bytes instanceof Uint8Array) || descriptorByteLength.call(bytes) > 65536) throw new FsError("EINVAL");
                const owned = new Uint8Array(bytes);
                return work(caller, async combined => {
                  const output = descriptor.output!;
                  if (output.ownedOutput) {
                    combined.throwIfAborted();
                    output.ownedOutput.consumerClosed.throwIfAborted();
                    await output.ownedOutput.write(owned);
                  } else await writeBytes(output, owned, combined);
                  return owned.byteLength;});
              } } : {}), ...(rights.includes("seek") ? { seek: (position: number, caller: AbortSignal) => work(caller, combined => input!.seek!(position, combined)) } : {}), ...(rights.includes("stat") ? {
                stat: (caller: AbortSignal, expected?: FuseRevision) => work(caller, combined => file!.getattr({ signal: combined, ...(expected === undefined ? {} : { expected }) })),
                fileInfo: (caller: AbortSignal) => work(caller, combined => file!.fileInfo({ signal: combined })),
                seekEnd: (caller: AbortSignal) => work(caller, combined => file!.seekEnd({ signal: combined })),
                ...(file!.probeRead ? { probeRead: (caller: AbortSignal) => work(caller, combined => file!.probeRead!({ signal: combined })) } : {}),
              } : {}), close, };
            if (input) Object.defineProperty(lease, "position", { enumerable: true, get: () => input.position });
            return lease;
          }, };
      }
      shellDescriptorAdmissions.set(handleManager, [...io.descriptors!.entries()].every(([fd, descriptor]) => (fd >= 0 && fd <= 2) || descriptor.closed === true));
      return handleManager;};
    (getAdmittedHandles as unknown as Record<symbol, boolean>)[admissionGetterSymbol] = true;
    Object.defineProperty(context, "admittedHandles", {
      configurable: true, enumerable: true, get: getAdmittedHandles, set(v: CommandContext["admittedHandles"]) { handleManager = v; }, });
  }
  Object.defineProperties(context, {
    stdinInput: { enumerable: true, get: () => context.stdin instanceof ShellInput ? context.stdin : undefined }, stdoutFile: { enumerable: true, get: () => {
      const ownership = budgetedSinks.get(context.stdout);
      return ownership?.write === context.stdout.write ? ownership.file : undefined;
    } }, });
}
// Both parent and children must detach before writing a shared table. Entries
// are immutable so detaching only copies the Map, not every command record.
export const sharedCommandHashes = new WeakSet<NonNullable<State["hashedCommands"]>>();
export const sharedAliases = new WeakSet<NonNullable<State["aliases"]>>();
export const sharedVariableAttributes = new WeakSet<VariableAttributes>();
export function writableVariableAttributes(state: State): VariableAttributes {
  const table = (stateMonitor(state)?.raw ?? state).variableAttributes;
  if (!table || sharedVariableAttributes.has(table)) state.variableAttributes = new VariableAttributes(table);
  return state.variableAttributes!;
}
function writableCommandHash(state: State): NonNullable<State["hashedCommands"]> {
  const table = (stateMonitor(state)?.raw ?? state).hashedCommands;
  if (!table || sharedCommandHashes.has(table)) state.hashedCommands = new Map(table);
  return state.hashedCommands!;
}
const sharedDirectoryStackEntries = new WeakSet<string[]>();
const sharedFunctions = new WeakSet<State["functions"]>();
export function writableFunctions(state: State): State["functions"] {
  const table = (stateMonitor(state)?.raw ?? state).functions;
  if (sharedFunctions.has(table)) state.functions = new Map(table);
  return state.functions;
}
function cloneRawState(raw: State, hasLocals: boolean): State {
  const variables = cloneScalarVariables(raw.variables);
  const exported = raw.exported.size ? new Set(raw.exported) : new Set<string>();
  const hasFunctions = raw instanceof RootShellState ? Boolean(raw._functions?.size) : raw.functions.size > 0;
  const cloned: State = Object.assign( new RootShellState(raw.cwd, variables, exported, raw.extensions), raw, );
  (cloned as unknown as Record<symbol, unknown>)[monitorSymbol] = undefined;
  Object.assign( cloned, {
      variables, exported, _functions: hasFunctions ? raw.functions : undefined, positional: [...raw.positional], directoryStack: raw.directoryStack
        ? {
            entries: raw.directoryStack.entries, head: raw.directoryStack.head, bytes: raw.directoryStack.bytes, }
        : undefined, locals: hasLocals
        ? raw.locals.map((scope) => (scope instanceof LocalVariables ? scope : new LocalVariables(scope)).clone())
        : [], }, );
  const prefixes = hasLocals ? functionPrefixFrames.get(raw.locals) : undefined;
  if (prefixes?.length) {
    functionPrefixFrames.set(cloned.locals, prefixes.map(frame => cloned.locals[raw.locals.indexOf(frame)]!));
  }
  if (raw.exportedFunctions) cloned.exportedFunctions = new Set(raw.exportedFunctions);
  if (raw.tracedFunctions) cloned.tracedFunctions = new Set(raw.tracedFunctions);
  if (raw.readonlyVariables) cloned.readonlyVariables = new Set(raw.readonlyVariables);
  if (raw.readonlyFunctions) cloned.readonlyFunctions = new Set(raw.readonlyFunctions);
  if (raw.variableAttributes) sharedVariableAttributes.add(raw.variableAttributes);
  if (raw.getopts) cloned.getopts = cloneGetoptsBinding(raw);
  if (raw.functionNames) cloned.functionNames = [...raw.functionNames];
  if (raw.sourceNames) cloned.sourceNames = [...raw.sourceNames];
  if (raw.callerFrames) cloned.callerFrames = [...raw.callerFrames];
  if (raw.directoryStack) sharedDirectoryStackEntries.add(raw.directoryStack.entries);
  if (raw.aliases) sharedAliases.add(raw.aliases);
  if (raw.disabledBuiltins) cloned.disabledBuiltins = new Set(raw.disabledBuiltins);
  if (hasFunctions) sharedFunctions.add(raw.functions);
  if (raw.hashedCommands) sharedCommandHashes.add(raw.hashedCommands);
  if (raw.loopDepth > 0 || (raw as { _subshellInLoop?: boolean })._subshellInLoop) {
    (cloned as { _subshellInLoop?: boolean })._subshellInLoop = true;
  }
  cloned.loopDepth = 0;
  return cloned;
}
function tryCloneStateSync(state: State, scope?: InvocationScope, inheritLocals = true): State | undefined {
  const raw = stateMonitor(state)?.raw ?? state;
  if (scope || inheritLocals && raw.locals.length > 0) return undefined;
  return trySnapshotStateSync(state, () => cloneRawState(raw, false));
}
async function cloneState(state: State, signal: AbortSignal, scope?: InvocationScope, inheritLocals = true): Promise<State> {
  const syncClone = tryCloneStateSync(state, scope, inheritLocals);
  if (syncClone) return syncClone;
  const raw = stateMonitor(state)?.raw ?? state;
  const hasLocals = inheritLocals && raw.locals.length > 0;
  const destination = await snapshotState(state, () => cloneRawState(raw, hasLocals), signal, hasLocals ? async (destination, owner) => {
    const store = arrayStore(destination) ?? requireArrays(destination);
    for (let index = 0; index < destination.locals.length; index++) {
      const sourceFrame = state.locals[index]!;
      const copiedFrame = destination.locals[index]!;
      for (const [name, saved] of sourceFrame instanceof LocalVariables ? sourceFrame.materialized : sourceFrame) {
        const typed = typedSavedVariables.get(saved);
        if (typed) {
          const copied = copiedFrame.get(name);
          if (!copied) throw new ArrayFailure("stale state snapshot");
          const savedOwner = ArrayOwner.create(owner.ledger, owner);
          let binding: IndexedBinding | undefined;
          let releaseBinding: Promise<void> | undefined;
          try {
            scope?.register(async () => { await savedOwner.completion; await releaseBinding; });
            const watch = await store.watch(name, savedOwner, signal);
            const tickets = savedOwner.reserve({ generation: true, version: true, epoch: true, slots: 1, metadata: 64, work: 14 });
            const token = await textToken(savedOwner, name, signal);
            const admission = savedOwner.reserve({ slots: 1, metadata: 32, work: 5 });
            binding = typed.binding?.retain();
            typedSavedVariables.set(copied, { owner: savedOwner, binding, tickets, prepared: { ...typed.prepared, name: token, admission }, watch, scalarLegacy: typed.scalarLegacy });
            tickets.cleanup = () => {
              if (typedSavedVariables.delete(copied) && scope) releaseBinding = scope.cleanup(async () => { await binding?.release(); });};
          } catch (error) { await binding?.release(); await savedOwner.close(); throw error; }
        }
        await owner.ledger.checkpoint(signal);
      }
    }
  } : undefined, scope);
  try {
    for (const frame of destination.locals) for (const [, saved] of frame instanceof LocalVariables ? frame.materialized : frame) {
      if (saved.heldValue) saved.heldValue = stateMonitor(destination)!.values.scope.hold(saved.heldValue.value);
    }
    return destination;
  } catch (error) { stateMonitor(destination)?.closeValues(); throw error; }
}
export function cloneGetoptsBinding(state: State): GetoptsBinding {
  return { cursor: state.getopts ? cloneGetoptsState(state.getopts.cursor) : createGetoptsState() };
}
function shellCharacterWidth(bytes: Uint8Array, offset: number, byteCount: boolean): number {
  if (byteCount) return 1;
  const first = bytes[offset]!;
  const length = first >= 0xc2 && first <= 0xdf ? 2 : first >= 0xe0 && first <= 0xef ? 3 : first >= 0xf0 && first <= 0xf4 ? 4 : 1;
  if (offset + length > bytes.length) return 1;
  for (let index = 1; index < length; index++) {
    const byte = bytes[offset + index]!;
    if (byte < 0x80 || byte > 0xbf || index === 1 && (first === 0xe0 && byte < 0xa0 || first === 0xed && byte > 0x9f || first === 0xf0 && byte < 0x90 || first === 0xf4 && byte > 0x8f)) return 1;
  }
  return length;
}
export function exportedEnvironment(state: State): Record<string, string> {
  const env = Object.create(null) as Record<string, string>;
  // Local bindings hide shell values, but only exported, set values replace
  // an outer binding in the environment passed to commands.
  for (const locals of state.locals) {
    for (const [key, saved] of locals instanceof LocalVariables ? locals.exported : locals) {
      if (saved.exported && saved.value !== undefined) setEnvironmentValue(env, key, saved.heldValue?.value ?? saved.value);
    }
  }
  const raw = stateMonitor(state)?.raw ?? state;
  const exported = raw.exported;
  const names = exported instanceof ExportedVariables ? exported.defined(raw.variables) : exported;
  for (const key of names) {
    const value = state.variables[key];
    if (value !== undefined) setEnvironmentValue(env, key, stateMonitor(state)?.values.get(key, value) ?? value);
  }
  if (state.exportedFunctions) {
    for (const key of state.exportedFunctions) {
      const body = state.functions.get(key);
      if (body) env[`BASH_FUNC_${key}%%`] = exportedFunctionText(body);
    }
  }
  return env;
}

export function saveVariable(state: State, name: string): SavedVariable {
  const monitor = stateMonitor(state);
  const heldValue = state.variables[name] !== undefined ? monitor?.values.hold(name, state.variables[name]!) : undefined;
  return { attributes: state.variableAttributes?.get(name), value: state.variables[name], ...(heldValue ? { heldValue } : {}), exported: state.exported.has(name), readOnly: state.readonlyVariables?.has(name) ?? false, ...(name === "OPTIND" ? { getopts: cloneGetoptsBinding(state) } : {}), ...(name === "DIRSTACK" ? { dirstackDisabled: state.dirstackDisabled ?? false } : {}) };
}

export function hasActiveVariableAttributes(state: State): boolean {
  const attrs = state.variableAttributes;
  if (!attrs || attrs.activeCount === 0) return false;
  let active = attrs.activeCount;
  // These integers already have dedicated guards in fast paths.
  if (attrs.get("OPTIND") === "i") active--;
  for (const name of ["UID", "EUID", "PPID"]) {
    if (attrs.get(name) === "i" && state.readonlyVariables?.has(name)) active--;
  }
  return active > 0;
}
export function publishVariable(state: State, name: string, value: ShellValue): void {
  if (name === "PATH") delete state.hashedCommands;
  const monitor = stateMonitor(state);
  if (monitor) {
    if (typeof value === "string") {
      monitor.publishStringVariable(name, value);
      return;
    }
    const text = shellValueText(value);
    const publish = () => monitor.values.publish(name, value, () => { state.variables[name] = text; return true; });
    if (name === "BASH_ARGV0" && !state.bashArgv0Disabled) monitor.positionals.publish(zeroPositionKey, value, publish);
    else publish();
    return;
  }
  state.variables[name] = shellValueText(value);
  if (name === "GLOBIGNORE") {
    state.globIgnoreActive = state.variables[name] !== "";
    if (state.globIgnoreActive) state.dotglob = true;
  }
  writeDynamicVariable(state, name, shellValueText(value));
}
export function tryRestoreVariableSync(state: State, name: string, saved: SavedVariable): boolean {
  if (typedSavedVariables.has(saved)) return false;
  try {
    const monitor = stateMonitor(state);
    if (syncLocalArrayVariables.delete(saved) || monitor?.store?.get(name)) {
      const arrStore = monitor?.store;
      if (arrStore?.get(name)) {
        const rmTickets = arrStore.owner.charge({ generation: true, version: true, epoch: true, work: 8 });
        arrStore.stashRecycled(name, rmTickets);
        monitor!.epoch = rmTickets.epoch;
      }
    }
    if (saved.attributes !== undefined) {
      writableVariableAttributes(state).set(name, saved.attributes);
    } else writableVariableAttributes(state).delete(name);
    const store = monitor?.values;
    if (saved.value === undefined) {
      if (monitor) delete monitor.proxy.variables[name];
      else delete state.variables[name];
    } else if (saved.heldValue && store) {
      store.restoreHeld(name, saved.heldValue, () => { state.variables[name] = saved.value!; });
      delete saved.heldValue;
    } else publishVariable(state, name, saved.value);
    if (saved.exported) state.exported.add(name);
    else state.exported.delete(name);
    if (name === "OPTIND" && saved.getopts) {
      state.getopts = { cursor: cloneGetoptsState(saved.getopts.cursor) };
    }
    if (saved.dirstackDisabled !== undefined) state.dirstackDisabled = saved.dirstackDisabled;
    if (saved.readOnly) { state.readonlyVariables ??= new Set(); state.readonlyVariables.add(name); }
    else state.readonlyVariables?.delete(name);
  } finally {
    saved.heldValue?.release();
    delete saved.heldValue;
  }
  return true;
}
export async function restoreVariable(state: State, name: string, saved: SavedVariable): Promise<void> {
  if (tryRestoreVariableSync(state, name, saved)) return;
  try {
  if (saved.attributes !== undefined) writableVariableAttributes(state).set(name, saved.attributes); else writableVariableAttributes(state).delete(name);
  const restoreScalar = (): void => {
    const store = stateMonitor(state)?.values;
    if (saved.value === undefined) delete state.variables[name];
    else if (saved.heldValue && store) {
      store.restoreHeld(name, saved.heldValue, () => { state.variables[name] = saved.value!; });
      delete saved.heldValue;
    } else publishVariable(state, name, saved.value);};
  const typed = typedSavedVariables.get(saved)!;
  typedSavedVariables.delete(saved);
  const store = requireArrays(state);
  let released: Promise<void> | undefined;
  stateMonitor(state)!.publish(typed.tickets, name, () => {
    if (typed.binding) {
      delete state.variables[name];
      released = store.publish(name, typed.binding, typed.tickets, typed.prepared, true);
    } else {
      released = store.remove(name, typed.tickets);
      restoreScalar();
    }
    if (saved.exported) state.exported.add(name);
    else state.exported.delete(name);
    if (saved.readOnly || !typed.scalarLegacy || name === "OPTIND") {
      if (saved.readOnly) { state.readonlyVariables ??= new Set(); state.readonlyVariables.add(name); } else state.readonlyVariables?.delete(name);
    }
    if (name === "OPTIND" && saved.getopts) state.getopts = saved.getopts;
    if (saved.dirstackDisabled !== undefined) state.dirstackDisabled = saved.dirstackDisabled;});
  typed.watch.close();
  await released;
  await typed.owner.close();

  } finally { saved.heldValue?.release(); delete saved.heldValue; }
}
function decimalIndex(value: string): number {
  let position = 0;
  while (position < value.length && /[\t\n\v\f\r ]/u.test(value[position]!)) position++;
  const negative = value[position] === "-";
  if (negative || value[position] === "+") position++;
  let index = 0;
  for (; position < value.length; position++) {
    const digit = value.charCodeAt(position) - 48;
    if (digit < 0 || digit > 9) break;
    index = (Math.imul(index, 10) + digit) | 0;
  }
  return negative ? -index | 0 : index;
}
function saturatedProduct(left: number, right: number): number {
  return right !== 0 && left > Math.floor(Number.MAX_SAFE_INTEGER / right) ? Number.MAX_SAFE_INTEGER : left * right;
}
function saturatedSum(left: number, right: number): number {
  return left > Number.MAX_SAFE_INTEGER - right ? Number.MAX_SAFE_INTEGER : left + right;
}
export function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error ? String(error.code) : undefined;
}
export function message(error: unknown, onInternalError?: InternalErrorHandler): string {
  if (error instanceof ExpansionFailure || error instanceof CommandFailure || error instanceof ArrayFailure || error instanceof BraceExpansionFailure) return error.message;
  return publicDiagnosticMessage(error, onInternalError);
}
function filesystemDiagnostic(error: unknown, target: string | undefined, onInternalError?: InternalErrorHandler): string | undefined {
  const descriptions: Readonly<Record<string, string>> = { ENOENT: "No such file or directory", EACCES: "Permission denied", EPERM: "Operation not permitted", ENOTDIR: "Not a directory", EISDIR: "Is a directory", ELOOP: "Too many levels of symbolic links", ENOSPC: "No space left on device", EROFS: "Read-only file system" };
  const description = descriptions[errorCode(error) ?? ""];
  if (!description) return undefined;
  publicDiagnosticMessage(error, onInternalError);
  return target === undefined ? description : `${target}: ${description}`;
}
function cdUtf8Width(codePoint: number): number {
  return codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
}
function cdDiagnostic(fragments: readonly string[], maxBytes: number): string {
  if (maxBytes === Infinity) return fragments.join("");
  const suffix = " [truncated]".slice(0, maxBytes);
  const chunks: string[] = [];
  let bytes = 0;
  let suffixBoundary = 0;
  let units = 0;
  for (const fragment of fragments) {
    let index = 0;
    while (index < fragment.length) {
      const codePoint = fragment.codePointAt(index)!;
      const width = cdUtf8Width(codePoint);
      if (bytes + width > maxBytes) {
        chunks.push(fragment.slice(0, index));
        return `${chunks.join("").slice(0, suffixBoundary)}${suffix}`;
      }
      bytes += width;
      const length = codePoint > 0xffff ? 2 : 1;
      index += length;
      units += length;
      if (bytes <= maxBytes - suffix.length) suffixBoundary = units;
    }
    chunks.push(fragment);
  }
  return chunks.join("");
}
class CdLookup {
  private spent = 0;
  private probes = 0;

  constructor(private readonly signal: AbortSignal, private readonly limits: ResolvedShellLimits, private readonly paths: PathLookup,
    private readonly cwd?: { path: string; entry: ResolvedFusePath; fs: FuseFileSystem; charge(): void }) {}

  async charge(amount: number): Promise<void> {
    this.signal.throwIfAborted();
    if (amount > this.limits.maxCdWork - this.spent) throw new PublicDiagnostic("cd: helper work limit exceeded");
    while (amount > 0) {
      const step = Math.min(amount, 128 - this.spent % 128);
      this.spent += step;
      amount -= step;
      if (this.spent % 128 === 0) {
        this.signal.throwIfAborted();
        await yieldTurn(this.signal);
        this.signal.throwIfAborted();
      }
    }
  }
  private async scan(value: string, search = false): Promise<{
    bytes: number; components: { start: number; end: number; bytes: number }[];
  }> {
    let bytes = 0;
    let start = 0;
    let startBytes = 0;
    let slots = 1;
    const components: { start: number; end: number; bytes: number }[] = [];
    for (let index = 0; index < value.length;) {
      const codePoint = value.codePointAt(index)!;
      const width = cdUtf8Width(codePoint);
      if (bytes + width > this.limits.maxCdPathBytes) throw new PublicDiagnostic(search ? "cd: CDPATH byte limit exceeded" : "cd: path byte limit exceeded");
      if (search && codePoint === 58 && ++slots > this.limits.maxCdPathComponents) throw new PublicDiagnostic("cd: CDPATH component limit exceeded");
      // Account synchronously between checkpoints; charge handles boundary crossings.
      if (width < 128 - this.spent % 128) {
        this.signal.throwIfAborted();
        if (width > this.limits.maxCdWork - this.spent) throw new PublicDiagnostic("cd: helper work limit exceeded");
        this.spent += width;
      } else await this.charge(width);
      if (search && codePoint === 58) {
        components.push({ start, end: index, bytes: bytes - startBytes });
        start = index + 1;
        startBytes = bytes + width;
      }
      bytes += width;
      index += codePoint > 0xffff ? 2 : 1;
    }
    if (search) components.push({ start, end: value.length, bytes: bytes - startBytes });
    return { bytes, components };
  }
  async find(fs: FuseFileSystem, cwd: string, target: string, cdpath: string | undefined, physical: boolean, exhaustedRevision?: number): Promise<{ path: string; physicalPath: string; entry: ResolvedFusePath; print?: string }> {
    const targetBytes = (await this.scan(target)).bytes;
    const absolute = target.startsWith("/");
    const cwdBytes = absolute ? 0 : (await this.scan(cwd)).bytes;
    const eligible = !absolute && target !== "." && target !== ".." && !target.startsWith("./") && !target.startsWith("../");
    const search = eligible && cdpath ? await this.scan(cdpath, true) : undefined;
    let directory: ResolvedFusePath | undefined;
    let pinnedFs: FuseFileSystem | undefined;
    let reusable = !!search && cwd === normalizePath(cwd, "/");
    const prefix = cwd === "/" ? "" : cwd;
    const parents: { name: string; entry: ResolvedFusePath }[] = [];
    let parentRevision = this.paths.revision;
    const releaseParents = async (keep = 0): Promise<void> => {
      const results = await Promise.allSettled(parents.splice(keep).map(parent => parent.entry.forget()));
      const failure = results.find(result => result.status === "rejected");
      if (failure?.status === "rejected") throw failure.reason;
    };
    const probe = async (component: string, componentBytes: number, resolvePhysical = physical): Promise<{ path: string; physicalPath: string; entry: ResolvedFusePath; print?: string }> => {
      const rawBytes = absolute ? targetBytes : component.startsWith("/") ? componentBytes + 1 + targetBytes
        : cwdBytes + 1 + (component ? componentBytes + 1 : 0) + targetBytes;
      if (rawBytes > this.limits.maxCdPathBytes) throw new PublicDiagnostic("cd: path byte limit exceeded");
      await this.charge(2 * rawBytes);
      const raw = absolute ? target : pathOf({ cwd }, component ? `${component}/${target}` : target || ".");
      let path = normalizePath(raw, cwd);
      const operand = resolvePhysical ? raw : path;
      if (!resolvePhysical) {
        const components: string[] = [];
        let validated = 0;
        let inherited = absolute || component.startsWith("/") ? 0 : cwd.split("/").filter(Boolean).length;
        for (const component of raw.split("/")) {
          await this.charge(1);
          if (component === "..") {
            // Logical .. can leave a removed cwd; only validate components added by the operand.
            if (components.length > inherited && components.length > validated) {
              await this.charge(rawBytes);
              const parent = `/${components.join("/")}`;
              const stat = await statFusePath(fs, parent, { signal: this.signal });
              this.signal.throwIfAborted();
              if (stat.type !== "directory") throw new FsError("ENOTDIR", { path: parent });
              // Resolving this directory also validates every logical ancestor.
              validated = components.length;
            }
            components.pop();
            validated = Math.min(validated, components.length);
            inherited = Math.min(inherited, components.length);
          } else if (component && component !== ".") components.push(component);
        }
      }
      const pathBytes = (await this.scan(path)).bytes;
      this.signal.throwIfAborted();
      if (++this.probes > this.limits.maxCdProbes) throw new PublicDiagnostic("cd: probe limit exceeded");
      await this.charge(1);
      this.signal.throwIfAborted();
      let entry;
      let entryFs = fs;
      let resolvedPrefix: string | undefined;
      try {
        // Keep only the current absolute ancestry. Siblings share its lookups,
        // while mutations and opaque execution force a fresh full-path walk.
        const revision = this.paths.revision;
        if (revision !== parentRevision) {
          await releaseParents();
          parentRevision = revision;
        }
        if (search && component.startsWith("/") && revision !== undefined && operand === path
          && !raw.split("/").includes("..") && isWellFormedString(operand, false) && !operand.includes("\0")
          && pathBytes <= (fs.pathLimits?.maxPathBytes ?? Infinity)
          && operand.split("/").filter(Boolean).length <= (fs.pathLimits?.maxPathComponents ?? Infinity)) {
          const names = operand.slice(1).split("/");
          let shared = 0;
          while (shared < parents.length && shared < names.length - 1 && parents[shared]!.name === names[shared]) shared++;
          await releaseParents(shared);
          try {
            for (let index = shared; index < names.length; index++) {
              this.signal.throwIfAborted();
              const child = await resolveFusePath(fs, new BytePath(new TextEncoder().encode(names[index]!)), {
                signal: this.signal, root: parents.at(-1)?.entry.ino ?? fs.root, maxSymlinks: 0,
              });
              if (index === names.length - 1) entry = child;
              else if (child.attr.type === "directory") parents.push({ name: names[index]!, entry: child });
              else {
                await child.forget();
                throw new FsError("ENOTDIR", { path: operand });
              }
              if (revision !== this.paths.revision) {
                await entry?.forget();
                entry = undefined;
                await releaseParents();
                break;
              }
            }
            if (entry) resolvedPrefix = operand.slice(0, operand.lastIndexOf("/"));
          } catch (error) {
            this.signal.throwIfAborted();
            if (!(error instanceof FsError)) throw error;
            if (error.code !== "ELOOP") {
              if (error.path !== undefined) throw error;
              const annotated = toFsError(error, { path: operand });
              annotated.message = `${error.message} '${operand}'`;
              throw annotated;
            }
          }
        }
        // A borrowed root changes symlink and parent traversal boundaries. Use it
        // only for ordinary relative paths, retaining the full resolver otherwise.
        const pinned = resolvePhysical && path !== cwd && this.cwd?.path === cwd ? this.cwd.entry : undefined;
        if ((pinned || search && reusable) && !absolute && !component.startsWith("/") && !raw.split("/").includes("..")
          && operand.startsWith(`${prefix}/`) && operand.length > prefix.length + 1
          && isWellFormedString(operand, false) && !operand.includes("\0")
          && (resolvePhysical ? rawBytes : pathBytes) <= (fs.pathLimits?.maxPathBytes ?? Infinity)
          && operand.split("/").filter(Boolean).length <= (fs.pathLimits?.maxPathComponents ?? Infinity)) {
          try {
            // Byte operands leave error annotation to us, using the full path.
            if (pinned) pinnedFs ??= scopeFuseFileSystem({ ...this.cwd!.fs, root: pinned.ino }, this.cwd!.charge, this.signal,
              { maxPathComponents: fs.pathLimits?.maxPathComponents ?? Infinity });
            const parent = pinned ?? (directory ??= await resolveFusePath(fs, new BytePath(new TextEncoder().encode(cwd)), { signal: this.signal, maxSymlinks: 0 }));
            const borrowed = pinned ? pinnedFs! : fs;
            entry = await resolveFusePath(borrowed, new BytePath(new TextEncoder().encode(operand.slice(prefix.length + 1))), {
              signal: this.signal, root: parent.ino, maxSymlinks: 0,
            });
            entryFs = borrowed;
            resolvedPrefix = prefix;
          } catch (error) {
            this.signal.throwIfAborted();
            if (!(error instanceof FsError)) throw error;
            if (error.code !== "ELOOP") {
              if (error.path !== undefined) throw error;
              const annotated = toFsError(error, { path: operand });
              annotated.message = `${error.message} '${operand}'`;
              throw annotated;
            }
            if (!directory) reusable = false;
          }
        }
        entry ??= await resolveFusePath(fs, operand, { signal: this.signal });
      } catch (error) {
        this.signal.throwIfAborted();
        if (resolvePhysical || raw === path || !(error instanceof FsError) || error.code !== "ENOENT") throw error;
        return probe(component, componentBytes, true);
      }
      let physicalPath: string;
      try {
        this.signal.throwIfAborted();
        if (entry.attr.type !== "directory") throw new FsError("ENOTDIR", { path });
        await this.charge(1);
        this.signal.throwIfAborted();
        await entryFs.access(entry.ino, ACCESS_MODES.X_OK, { signal: this.signal });
        this.signal.throwIfAborted();
        await this.charge(1);
        try { physicalPath = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(entry.canonicalPath.bytes()); }
        catch (cause) { throw new FsError("ENOTSUP", { syscall: "realpath", cause, message: "path cannot be represented as UTF-8" }); }
        if (resolvedPrefix !== undefined) physicalPath = resolvedPrefix + physicalPath;
        await this.scan(physicalPath);
        // Finish search cleanup before handing the selected lookup to cwd.
        const parent = directory;
        directory = undefined;
        await parent?.forget();
        await releaseParents();
        this.signal.throwIfAborted();
        if (resolvePhysical) path = physicalPath;
        if (entryFs === pinnedFs) {
          // The selected cwd owns this scope; it must outlive the probe's parent.
          entry = { ...entry, forget: pinnedFs.destroy.bind(pinnedFs) };
          pinnedFs = undefined;
        } else {
          await pinnedFs?.destroy();
          pinnedFs = undefined;
        }
        return {
          path, physicalPath, entry, ...(component ? { print: physical ? `${component}${component.endsWith("/") ? "" : "/"}${target}` : path } : {}), };
      } catch (error) {
        await entry.forget().catch(() => {});
        throw error;
      }
    };
    const misses = new Map<string, number>();
    let failed = false;
    try {
      for (const component of search?.components ?? []) {
        // Absolute entries cannot change with cwd; reuse only this search's stable misses.
        if (cdpath![component.start] === "/" && exhaustedRevision !== undefined && exhaustedRevision === this.paths.revision) continue;
        const value = cdpath!.slice(component.start, component.end);
        const revision = value.startsWith("/") ? this.paths.revision : undefined;
        if (revision !== undefined && misses.get(value) === revision) {
          await this.charge(1);
          continue;
        }
        try {
          return await probe(value, component.bytes);
        } catch (error) {
          this.signal.throwIfAborted();
          if (!(error instanceof FsError) || !["ENOENT", "ENOTDIR", "EACCES"].includes(error.code)) throw error;
          if (revision !== undefined && revision === this.paths.revision) misses.set(value, revision);
        }
      }
      return await probe("", 0);
    } catch (error) { failed = true; throw error; }
    finally {
      try { await directory?.forget().catch(error => { if (!failed) throw error; }); }
      finally {
        try { await releaseParents().catch(error => { if (!failed) throw error; }); }
        finally { await pinnedFs?.destroy().catch(error => { if (!failed) throw error; }); }
      }
    }
  }
}
class DirectoryStackWork {
  private spent = 0;
  private flushed = 0;
  private outputBytes = 0;
  private chunk = "";
  private chunkBytes = 0;
  private readonly limits: ResolvedShellLimits;

  constructor(private readonly name: string, private readonly signal: AbortSignal, private readonly stdout: ByteSink, private readonly budget: Budget) {
    this.limits = budget.limits;
  }

  fail(text: string, status = 1): never {
    throw new CommandFailure(cdDiagnostic([this.name, ": ", text], this.limits.maxDirectoryDiagnosticBytes), status);
  }
  async charge(amount: number): Promise<void> {
    this.signal.throwIfAborted();
    if (!Number.isSafeInteger(amount) || amount < 0 || amount > this.limits.maxCdWork - this.spent) this.fail("helper work limit exceeded");
    while (amount > 0) {
      const step = Math.min(amount, 128 - this.spent % 128);
      this.spent += step;
      amount -= step;
      if (this.spent % 128 === 0) await this.flushWork();
    }
  }
  async flushWork(): Promise<void> {
    this.signal.throwIfAborted();
    if (this.flushed === this.spent) return;
    this.budget.directoryStackPendingSteps += this.spent - this.flushed;
    this.flushed = this.spent;
    // Partial phases share a turn budget across operations within this execution.
    if (this.budget.directoryStackPendingSteps < 128 && !hasYieldCheckpoint(this.signal)) {
      runInternalYieldCheckpoint(this.signal);
    } else {
      this.budget.directoryStackPendingSteps = 0;
      await yieldTurn(this.signal);
    }
    this.signal.throwIfAborted();
  }
  async scan(value: string, kind: "argument" | "path" | "HOME"): Promise<number> {
    let bytes = 0;
    for (let offset = 0; offset < value.length;) {
      const point = value.codePointAt(offset)!;
      const width = cdUtf8Width(point);
      if (width > this.limits.maxCdPathBytes - bytes) this.fail(`${kind} byte limit exceeded`);
      // Preserve per-code-point limits; only create promises at work checkpoints.
      if (width < 128 - this.spent % 128) {
        this.signal.throwIfAborted();
        if (width > this.limits.maxCdWork - this.spent) this.fail("helper work limit exceeded");
        this.spent += width;
      } else await this.charge(width);
      bytes += width;
      offset += point > 0xffff ? 2 : 1;
    }
    return bytes;
  }
  async number(token: string): Promise<bigint> {
    let phase: "leading" | "sign" | "digits" | "trailing" = "leading";
    let negative = false;
    let digits = false;
    let value = 0n;
    await this.charge(1);
    for (let offset = 1; offset < token.length; offset++) {
      await this.charge(1);
      const code = token.charCodeAt(offset);
      const whitespace = code === 32 || code >= 9 && code <= 13;
      if (phase === "leading" && whitespace) continue;
      if (phase === "leading" && (code === 43 || code === 45)) {
        negative = code === 45;
        phase = "sign";
        continue;
      }
      if (code >= 48 && code <= 57 && phase !== "trailing") {
        phase = "digits";
        digits = true;
        value = value * 10n + BigInt(code - 48);
        if (value > (negative ? 9_223_372_036_854_775_808n : 9_223_372_036_854_775_807n)) this.fail("invalid directory stack index", 2);
      } else if (phase === "digits" && whitespace || phase === "trailing" && whitespace) phase = "trailing";
      else this.fail("invalid directory stack index", 2);
    }
    if (!digits) this.fail("invalid directory stack index", 2);
    return negative ? -value : value;
  }
  async emit(text: string): Promise<void> {
    for (let offset = 0; offset < text.length;) {
      const start = offset;
      const available = Math.min(128, 16_384 - this.chunkBytes, this.limits.maxDirectoryStackOutputBytes - this.outputBytes, this.limits.maxCdWork - this.spent);
      let bytes = 0;
      do {
        const point = text.codePointAt(offset)!;
        const width = cdUtf8Width(point);
        if (bytes && width > available - bytes) break;
        if (width > this.limits.maxDirectoryStackOutputBytes - this.outputBytes - bytes) this.fail("display byte limit exceeded");
        bytes += width;
        offset += point > 0xffff ? 2 : 1;
      } while (offset < text.length && bytes < available);
      await this.charge(bytes);
      if (bytes > 16_384 - this.chunkBytes) await this.flushOutput();
      this.chunk += text.slice(start, offset);
      this.chunkBytes += bytes;
      this.outputBytes += bytes;
    }
  }
  async flushOutput(): Promise<void> {
    this.signal.throwIfAborted();
    if (!this.chunkBytes) return;
    const text = this.chunk;
    this.chunk = "";
    this.chunkBytes = 0;
    await writeText(this.stdout, text);
    this.signal.throwIfAborted();
  }
  async display(cwd: string, stack: DirectoryStack | undefined, options: { long: boolean; lines: boolean; verbose: boolean; index?: number }, home: string | undefined): Promise<void> {
    await this.scan(cwd, "path");
    const homeBytes = !options.long && home !== undefined ? await this.scan(home, "HOME") : 0;
    const start = options.index ?? 0;
    const end = options.index ?? (stack ? stack.entries.length - 1 : 0);
    for (let index = start; index <= end; index++) {
      await this.charge(1);
      let entry = index === 0 ? cwd : directoryStackEntry(stack!, index - 1)!;
      if (homeBytes > 1 && home !== undefined && entry.length >= home.length) {
        let matches = true;
        for (let offset = 0; offset < home.length;) {
          this.signal.throwIfAborted();
          if (this.spent === this.limits.maxCdWork) this.fail("helper work limit exceeded");
          const start = offset;
          const end = offset + Math.min(home.length - offset, 128 - this.spent % 128, this.limits.maxCdWork - this.spent);
          // Compare through the first mismatch, stopping at the next work checkpoint.
          do {
            matches = entry.charCodeAt(offset) === home.charCodeAt(offset);
            offset++;
          } while (matches && offset < end);
          await this.charge(offset - start);
          if (!matches) break;
        }
        if (matches) {
          if (entry.length > home.length) await this.charge(1);
          if (entry.length === home.length || entry[home.length] === "/") entry = `~${entry.slice(home.length)}`;
        }
      }
      if (index !== start && !options.lines && !options.verbose) await this.emit(" ");
      if (options.verbose) await this.emit(`${String(index).padStart(2, " ")}  `);
      await this.emit(entry);
      if (options.lines || options.verbose) await this.emit("\n");
    }
    if (!options.lines && !options.verbose) await this.emit("\n");
    await this.flushOutput();
  }
}
const closedSink: ByteSink = { async write() { throw Object.assign(new PublicDiagnostic("Bad file descriptor"), { code: "EBADF" }); } };
const closedSource: ByteSource = { [Symbol.asyncIterator]() {
  let closed = false;
  let completion = Promise.resolve();
  const enqueue = <Value>(operation: () => Value | PromiseLike<Value>): Promise<Value> => {
    const pending = completion.then(operation);
    completion = pending.then(() => {}, () => {});
    return pending;};
  const iterator: AsyncIterableIterator<Uint8Array> = {
    next() {
      return enqueue<IteratorResult<Uint8Array>>(() => {
        if (closed) return { done: true, value: undefined };
        closed = true;
        throw Object.assign(new PublicDiagnostic("Bad file descriptor"), { code: "EBADF" });});
    }, return(value?: unknown) { return enqueue(async () => { closed = true; return { done: true, value: await value }; }); }, throw(error?: unknown) { return enqueue(() => { closed = true; throw error; }); }, [Symbol.asyncIterator]() { return this; }, };
  return iterator;
} };
export interface RuntimeOutcomeFrame {
  report?: CancellationReport | undefined;
}
interface InvokeOutcomeRecord {
  readonly promise: Promise<CommandResult>;
  readonly boundary: CancellationBoundary;
  finalized: boolean;
  consumed: boolean;
  selection?: CancellationSelection<CommandResult> | undefined;
}
/** Internal to the shell/runtime pair; it is not exported by the package root. */

export class RuntimeCancellationState {
  private _records: Set<InvokeOutcomeRecord> | undefined;
  private _diagnostics: WeakMap<object, NounsetDiagnosticFailure> | undefined;
  private _closed = false;
  recordDiagnostic(promise: Promise<CommandResult>, failure: NounsetDiagnosticFailure): void {
    if (!this._closed) (this._diagnostics ??= new WeakMap()).set(promise, failure);
  }
  consumeDiagnostic(rawReturn: unknown): NounsetDiagnosticFailure | undefined {
    if (!this._diagnostics) return undefined;
    if (rawReturn === null || typeof rawReturn !== "object" && typeof rawReturn !== "function") return undefined;
    const failure = this._diagnostics.get(rawReturn);
    this._diagnostics.delete(rawReturn);
    return failure;
  }
  bind(promise: Promise<CommandResult>, boundary: CancellationBoundary): InvokeOutcomeRecord {
    if (this._closed) throw new Error("Cancellation outcome admission is closed");
    const record: InvokeOutcomeRecord = { promise, boundary, finalized: false, consumed: false };
    (this._records ??= new Set()).add(record);
    return record;
  }
  finalize(record: InvokeOutcomeRecord, selection: CancellationSelection<CommandResult>): void {
    if (record.consumed || !this._records?.has(record)) return;
    record.selection = selection;
    record.finalized = true;
  }
  consume(rawReturn: unknown, capturedReason: unknown): CancellationReport | undefined {
    if (!this._records) return undefined;
    for (const record of this._records) {
      if (record.promise !== rawReturn) continue;
      record.consumed = true;
      this._records.delete(record);
      const selection = record.selection;
      if (!record.finalized || selection?.outcome.kind !== "throw"
        || !Object.is(selection.outcome.reason, capturedReason)) return undefined;
      return selection.report;
    }
    return undefined;
  }
  discard(record: InvokeOutcomeRecord | undefined): void {
    if (!record) return;
    record.consumed = true;
    this._records?.delete(record);
  }
  close(): void {
    this._closed = true;
    if (this._records) {
      for (const record of this._records) record.consumed = true;
      this._records.clear();
    }
    this._diagnostics = undefined;
  }
}
interface CancellationAdmissionOwner {
  assertAdmissionOpen(): void;
}
class InvocationCancellationOwner implements CancellationAdmissionOwner, CancellationOwnerSubscriber {
  declare readonly kind: "callback";
  declare active: boolean;
  declare private readonly _parent: InvocationScope;
  declare readonly prepared: PreparedChildCancellation;
  declare private readonly _outcomes: RuntimeCancellationState;
  declare private readonly _publicPromise: Promise<CommandResult> | undefined;
  declare private _finalizedPromise: Promise<void> | undefined;
  declare private _resolveFinalized: (() => void) | undefined;
  declare private _completed: boolean;
  declare private _admissionOpen: boolean;
  declare private _boundary: CancellationBoundary | undefined;
  declare private _boundaryClosed: boolean;
  declare private _record: InvokeOutcomeRecord | undefined;
  declare private _observedOrigin: CancellationOrigin | undefined;
  declare private _resolveCapture: ((captured: CapturedCancellationOutcome<CommandResult>) => void) | undefined;
  declare private _rawPromise: Promise<CommandResult> | undefined;
  declare private _outcomeFrame: RuntimeOutcomeFrame | undefined;
  declare private _settled: boolean;
  declare private _queuedOrigin: boolean;
  declare private _finish: Promise<CancellationSelection<CommandResult>> | undefined;
  constructor( parent: InvocationScope, prepared: PreparedChildCancellation, outcomes: RuntimeCancellationState, publicPromise?: Promise<CommandResult>, ) {
    this._parent = parent;
    this.prepared = prepared;
    this._outcomes = outcomes;
    this._publicPromise = publicPromise;
    parent.addChildOwner(this);
  }
  _onScopeClose(): Promise<void> | undefined {
    this.requestClose();
    if (!this._completed) {
      return (this._finalizedPromise ??= new Promise<void>(resolve => { this._resolveFinalized = resolve; }));
    }
    return undefined;
  }
  assertAdmissionOpen(): void {
    if (!this._admissionOpen) throw new Error("Cancellation invocation admission is closed");
  }
  requestClose(): void { this._admissionOpen = false; }
  activate(subscribe = true): CancellationBoundary {
    this.assertAdmissionOpen();
    const boundary = activateChildCancellation(this.prepared);
    this._boundary = boundary;
    try {
      if (subscribe) subscribeCancellationOwner(boundary, this); else admitCancellationSubscriptionCapacity(boundary);
      if (this._publicPromise) this._record = this._outcomes.bind(this._publicPromise, boundary);
      return boundary;
    } catch (error) {
      this._closeBoundary();
      throw error;
    }
  }
  callback(origin: CancellationOrigin): void {
    if (!this._resolveCapture || this._settled || this._queuedOrigin) return;
    this._queuedOrigin = true;
    queueMicrotask(() => {
      if (this._settled) return;
      this._settled = true;
      this._observedOrigin = origin;
      const resolve = this._resolveCapture;
      this._resolveCapture = undefined;
      this._outcomeFrame = undefined;
      resolve?.({ kind: "throw", reason: origin.signal.reason });
      void this._rawPromise?.catch(() => undefined);});
  }
  private _settleReturn(value: CommandResult): void {
    if (this._settled) return;
    this._settled = true;
    const resolve = this._resolveCapture;
    this._resolveCapture = undefined;
    this._outcomeFrame = undefined;
    resolve?.({ kind: "return", value });
  }
  private _settleThrow(reason: unknown): void {
    if (this._settled) return;
    this._settled = true;
    const resolve = this._resolveCapture;
    const frame = this._outcomeFrame;
    this._resolveCapture = undefined;
    this._outcomeFrame = undefined;
    resolve?.(frame?.report && Object.is(frame.report.origin.signal.reason, reason)
      ? { kind: "throw", reason, report: frame.report }
      : { kind: "throw", reason });
  }
  capture( execute: () => Promise<CommandResult>, frame: RuntimeOutcomeFrame, ): Promise<CapturedCancellationOutcome<CommandResult>> {
    this._outcomeFrame = frame;
    let raw: Promise<CommandResult>;
    try { raw = Promise.resolve(execute()); }
    catch (reason) {
      this._settled = true;
      this._outcomeFrame = undefined;
      return Promise.resolve({ kind: "throw", reason });
    }
    this._rawPromise = raw;
    return new Promise(resolve => {
      this._resolveCapture = resolve;
      void raw.then( value => { this._settleReturn(value); }, reason => { this._settleThrow(reason); }, );
      if (this._settled) void raw.catch(() => undefined);});
  }
  finish(barrier: Promise<void>, captured: CapturedCancellationOutcome<CommandResult>): Promise<CancellationSelection<CommandResult>> {
    this._finish ??= this._finishOnce(barrier, captured);
    return this._finish;
  }
  finishSync(captured: CapturedCancellationOutcome<CommandResult>): CancellationSelection<CommandResult> {
    this.requestClose();
    try {
      this._closeBoundary();
      const selection = selectRuntimeCancellationOutcome(this._boundary!, captured, this._observedOrigin);
      if (this._record) this._outcomes.finalize(this._record, selection);
      return selection;
    } finally {
      this._completed = true;
      this._resolveFinalized?.();
      this._parent.removeChildOwner(this);
    }
  }
  async abandon(barrier: Promise<void>): Promise<void> {
    this.requestClose();
    try { await barrier; }
    finally {
      this._outcomes.discard(this._record);
      this._closeBoundary();
      this._completed = true;
      this._resolveFinalized?.();
      this._parent.removeChildOwner(this);
    }
  }
  private async _finishOnce(barrier: Promise<void>, captured: CapturedCancellationOutcome<CommandResult>): Promise<CancellationSelection<CommandResult>> {
    this.requestClose();
    try {
      await barrier;
      this._closeBoundary();
      const selection = selectRuntimeCancellationOutcome(this._boundary!, captured, this._observedOrigin);
      if (this._record) this._outcomes.finalize(this._record, selection);
      return selection;
    } finally {
      this._completed = true;
      this._resolveFinalized?.();
      this._parent.removeChildOwner(this);
    }
  }
  private _closeBoundary(): void {
    if (!this._boundary || this._boundaryClosed) return;
    this._boundaryClosed = true;
    if (this.active) {
      try { unsubscribeCancellationOwner(this._boundary, this); } catch (error) { this._parent.failures.push(error); }
    }
    const result = this._boundary.close();
    if (result.failures.length > 0) this._parent.failures.push(...result.failures);
  }
}
Object.assign(InvocationCancellationOwner.prototype, {
  kind: "callback", active: false, _finalizedPromise: undefined, _resolveFinalized: undefined, _completed: false, _admissionOpen: true, _boundary: undefined, _boundaryClosed: false, _record: undefined, _observedOrigin: undefined, _resolveCapture: undefined, _rawPromise: undefined, _outcomeFrame: undefined, _settled: false, _queuedOrigin: false, _finish: undefined, });
export const mapfileCallbackStates = new WeakSet<State>();
const runtimeFileSystems = new WeakMap<FuseFileSystem, FuseFileSystem>();
const relativeRedirectSymlink = Symbol("relative redirect symlink");
export const NEVER_ABORTED_SIGNAL = Object.freeze({
  aborted: false, reason: undefined, onabort: null, throwIfAborted(): void {}, addEventListener(): void {}, removeEventListener(): void {}, dispatchEvent(): boolean { return true; }, }) as unknown as AbortSignal;
import { abortManagedController, combineManagedSignals, releaseCombinedSignal, createManagedControlController, interruptible, isSyncResolved, toNativeAbortSignal, type ManagedControlController } from "safe-bash-contracts/runtime-control";
export { interruptible };
const emptyWords: readonly Word[] = [];
const emptyShellValues: readonly ShellValue[] = [];
export const emptyStrings: readonly string[] = [];
const emptySavedVariables = new Map<string, SavedVariable>();
const emptyInputs = new Set<{ close(): void | Promise<void> }>();
const emptyOutputs = new Set<OutputFinalizer>();
export const singleStatusZero: readonly number[] = [0];
export const singleStatusOne: readonly number[] = [1];
const fastSharedTextEncoder = new TextEncoder();
const fatalUtf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
let fallbackAssignmentCache: WeakMap<Word, { name: string; value: Word; append: boolean } | null> | undefined;
const assignmentCache = {
  get(word: Word): { name: string; value: Word; append: boolean } | null | undefined {
    const val = (word as { _cachedAssign?: { name: string; value: Word; append: boolean } | null })._cachedAssign;
    return val !== undefined ? val : fallbackAssignmentCache?.get(word);
  }, set(word: Word, value: { name: string; value: Word; append: boolean } | null): void {
    if (Object.isExtensible(word)) {
      (word as { _cachedAssign?: { name: string; value: Word; append: boolean } | null })._cachedAssign = value;
    } else (fallbackAssignmentCache ??= new WeakMap()).set(word, value);
  }, };
export const SYNC_UNIT_ZERO: { readonly exitCode: number; readonly terminated: boolean } = Object.freeze({ exitCode: 0, terminated: false });
export const SYNC_UNIT_ONE: { readonly exitCode: number; readonly terminated: boolean } = Object.freeze({ exitCode: 1, terminated: false });
export const syncPipePools = { clear: undefined as (() => void) | undefined };
export function clearRuntimePools(): void {
  syncPipePools.clear?.();
}
export function arithTreeTouchesArray(tree: ArithmeticProgram["tree"], store: ReturnType<typeof arrayStore>, depth = 0): boolean {
  if (!tree || !store || store.bindings.size === 0) return false;
  if (depth > 128) return true;
  switch (tree.kind) {
    case "literal": return false;
    case "name": return tree.subscript === undefined && store.bindings.has(tree.name);
    case "unary":
      if ((tree.operator === "++" || tree.operator === "--") && tree.operand.kind === "name" && tree.operand.subscript !== undefined) return true;
      return arithTreeTouchesArray(tree.operand, store, depth + 1);
    case "binary":
      if ((tree.operator === "=" || tree.operator === "+=" || tree.operator === "-=" || tree.operator === "*=" || tree.operator === "/=" || tree.operator === "%=" || tree.operator === "<<=" || tree.operator === ">>=" || tree.operator === "&=" || tree.operator === "^=" || tree.operator === "|=") && tree.left.kind === "name" && tree.left.subscript !== undefined) return true;
      return arithTreeTouchesArray(tree.left, store, depth + 1) || arithTreeTouchesArray(tree.right, store, depth + 1);
    case "conditional":
      return arithTreeTouchesArray(tree.condition, store, depth + 1) || arithTreeTouchesArray(tree.yes, store, depth + 1) || arithTreeTouchesArray(tree.no, store, depth + 1);
    default:
      return false;
  }
}
export interface CasePatternResume {
  subject: string;
  clauseIndex: number;
  matched?: boolean;
  patternIndex: number;
  pattern: string | undefined;
  remaining: number;
}

export interface ParsedEvalUnit {
  readonly script: Script;
  readonly unitsCharged: number;
  readonly next: number;
  readonly lineIndex?: SourceLineIndex;
}
const evalSingleUnitCache = new Map<string, ParsedEvalUnit>();
const evalSingleUnitCacheKeys: string[] = [];
// Parser charges account for syntax allocations; source length alone does not.
const maxEvalSingleUnitCacheUnits = 131_072;
// Sparse scripts also retain source strings, independently of syntax allocations.
const maxEvalSingleUnitCacheBytes = 1_048_576;
let evalSingleUnitCacheUnits = 0;
let evalSingleUnitCacheBytes = 0;
export function isDefaultShellSyntax(syntax: NonNullable<State["extensions"]>["syntax"] | undefined): boolean {
  if (!syntax) return true;
  return ( !syntax.listTerminators?.length && !syntax.specialParameters?.length && !syntax.arrayKeys && !syntax.indexedDeclarations?.length && !syntax.indexedElementOperators);
}
export function getOrParseEvalUnit(source: string, unitLocale: boolean, parseBudget: ParseBudget, extglob = false): ParsedEvalUnit {
  const key = source.length * 2 <= maxEvalSingleUnitCacheBytes
    ? (extglob ? "1:" : "0:") + (unitLocale ? "1:" : "0:") + parseBudget.maxSyntaxDepth + ":" + source : undefined;
  const existing = key === undefined ? undefined : evalSingleUnitCache.get(key);
  if (existing !== undefined) {
    parseBudget.admit(existing.unitsCharged);
    return existing;
  }
  const beforeUnits = parseBudget.admittedUnits;
  const lineIndex = new SourceLineIndex(source, parseBudget);
  const unit = parseShellUnit(source, 0, unitLocale, parseBudget, lineIndex, undefined, false, undefined, undefined, extglob);
  const unitsCharged = parseBudget.admittedUnits - beforeUnits;
  if (unit.next < source.length || (unit.script.warnings && unit.script.warnings.length > 0)) {
    return { ...unit, unitsCharged, lineIndex };
  }
  const entry: ParsedEvalUnit = {
    ...unit, unitsCharged, };
  if (key === undefined || key.length * 2 > maxEvalSingleUnitCacheBytes || unitsCharged > maxEvalSingleUnitCacheUnits) return entry;
  while (evalSingleUnitCache.size >= 512 || evalSingleUnitCacheUnits + unitsCharged > maxEvalSingleUnitCacheUnits
    || evalSingleUnitCacheBytes + key.length * 2 > maxEvalSingleUnitCacheBytes) {
    // FIFO/LRU evict the next needed source in a cycle just over capacity.
    // Random replacement preserves reuse without retaining admission history.
    const index = Math.floor(Math.random() * evalSingleUnitCacheKeys.length);
    const key = evalSingleUnitCacheKeys[index]!;
    const evicted = evalSingleUnitCache.get(key)!;
    evalSingleUnitCacheKeys[index] = evalSingleUnitCacheKeys[evalSingleUnitCacheKeys.length - 1]!;
    evalSingleUnitCacheKeys.pop();
    evalSingleUnitCache.delete(key);
    evalSingleUnitCacheUnits -= evicted.unitsCharged;
    evalSingleUnitCacheBytes -= key.length * 2;
  }
  evalSingleUnitCache.set(key, entry);
  evalSingleUnitCacheKeys.push(key);
  evalSingleUnitCacheUnits += unitsCharged;
  evalSingleUnitCacheBytes += key.length * 2;
  return entry;
}
interface GlobIgnoreCache {
  prepared?: {
    value: string;
    nocaseglob: boolean;
    extglob: boolean;
    bytes: boolean;
    scope: ValueScope;
    work: StringWork;
    literals: Set<string>;
    extensions: Map<string, Awaited<ReturnType<typeof compilePattern>>[]>;
    matchers: Awaited<ReturnType<typeof compilePattern>>[];
  };
}
interface GlobDirectoryListing {
  path: string;
  entries?: Awaited<ReturnType<typeof readDirectory>>;
}
interface GlobDirectoryCache {
  names?: Map<string, Set<string>>;
  matches?: Map<Awaited<ReturnType<typeof readDirectory>>, Map<string, Awaited<ReturnType<typeof readDirectory>>[number][]>>;
  sizes?: Map<string, bigint>;
  sizeBytes?: number;
  entries: Map<string, Awaited<ReturnType<typeof readDirectory>> | null>;
  remainingBytes: number;
  scope: ValueScope;
}

export class Runtime {
  [key: string]: any;
  persistentIO(state: State, io: IO): IO {
    const frame = execDescriptorFrames.get(stateMonitor(state)?.raw ?? state);
    if (!frame || io.execFrame === frame && io.execVersion === frame.descriptors.version) return io;
    const changed = new Map(frame.descriptors.updatedSince(io.execFrame === frame ? io.execVersion ?? 0 : 0));
    const descriptors = new DescriptorTable(io.descriptors ?? new Map([[0, { input: io.stdin }], [1, { output: io.stdout }], [2, { output: io.stderr }]]));
    for (const [number, descriptor] of changed) descriptors.set(number, descriptor);
    return { ...io, descriptors, execFrame: frame, execVersion: frame.descriptors.version,
      ...(changed.has(0) ? { stdin: descriptors.get(0)?.closed ? closedSource : descriptors.get(0)?.input ?? closedSource, stdinIsDefault: false } : {}),
      ...(changed.has(1) ? { stdout: descriptors.get(1)?.closed ? closedSink : descriptors.get(1)?.output ?? closedSink } : {}),
      ...(changed.has(2) ? { stderr: descriptors.get(2)?.closed ? closedSink : descriptors.get(2)?.output ?? closedSink } : {}) };
  }
  static clearStaticPools(): void { clearRuntimePools(); }
  declare readonly commands: CommandRegistry;
  declare readonly middleware: readonly Middleware[];
  declare readonly budget: Budget;
  declare readonly signal: AbortSignal;
  declare readonly commandSignal: AbortSignal;
  declare readonly cancellation: CancellationBoundary;
  declare readonly cancellationState: RuntimeCancellationState;
  declare readonly cancellationOwner: CancellationAdmissionOwner | undefined;
  declare readonly cancellationDepth: number;
  declare readonly cancellationMaxDepth: number;
  declare readonly outcomeFrame: RuntimeOutcomeFrame | undefined;
  declare readonly sourceFs: FuseFileSystem;
  declare private readonly _rawFs: FuseFileSystem;
  private readonly conditionalCollation: ConditionalCollationCache = {};
  private trapEventSignal: AbortSignal | undefined;
  private readonly parameterSubscripts = new WeakMap<WordPart, {
    index: LiteralIndex;
    byteLocale: boolean;
    depth: number;
    syntax: NonNullable<State["extensions"]>["syntax"] | undefined;
    extglob: boolean;
    unitsCharged: number;
  }>();
  private static readonly printfSubscripts = new WeakMap<ParseBudget, {
    index: LiteralIndex;
    byteSource: boolean;
    byteLocale: boolean;
    depth: number;
    syntax: NonNullable<State["extensions"]>["syntax"] | undefined;
    extglob: boolean;
    unitsCharged: number;
  }>();
  private tracePrefix: {
    source: string;
    byteLocale: boolean;
    depth: number;
    line: number;
    syntax: NonNullable<State["extensions"]>["syntax"] | undefined;
    extglob: boolean;
    word: Word;
    unitsCharged: number;
  } | undefined;
  private promptWord: {
    source: string;
    byteLocale: boolean;
    depth: number;
    line: number;
    syntax: NonNullable<State["extensions"]>["syntax"] | undefined;
    extglob: boolean;
    word: Word;
    unitsCharged: number;
  } | undefined;
  private directoryReferences = new WeakMap<State, { path: string; physical: boolean; entry: ResolvedFusePath; fs: ReturnType<typeof scopeFuseFileSystem>; lifetime: DescriptorLifetime; release(): Promise<void> }>();
  private missingCwds = new WeakMap<State, string>();
  private directoryFileSystem: ReturnType<typeof scopeFuseFileSystem> | undefined;
  declare private _fs: FuseFileSystem | undefined;
  private fsScope: InvocationScope | undefined;
  declare private _contextFsMask: number;
  declare private _contextFsSignal: AbortSignal | undefined;
  declare private _contextFs: FuseFileSystem | undefined;
  declare private _redirectFsMask: number;
  declare private _redirectFsRoot: ResolvedFusePath | undefined;
  declare private _redirectFs: { fs: FuseFileSystem; lifetime: DescriptorLifetime } | undefined;
  declare _fileWrites: Map<string, Promise<void>> | undefined;
  declare _outputFiles: Map<string, OutputFile> | undefined;
  declare private _syncArithState: State | undefined;
  declare private _syncArithRawVars: Record<string, string | undefined> | undefined;
  declare private _syncArithLine: number | undefined;
  declare _syncArithRawWriteOnly: boolean;
  declare _syncArithTouched: Set<string> | undefined;
  declare _fastSubPositional: readonly string[] | undefined;
  declare _syncReturnDepth: number;
  declare _syncPendingReturnStatus: number | undefined;
  declare private _syncArithRefs: ArithmeticReferences | undefined;
  declare private _syncReadOnlyArithRefs: ArithmeticReferences | undefined;
  declare _activeSyncLoopAssignedVars: Set<string> | undefined;
  declare _activeSyncArrayLoopWords: WeakSet<Word> | undefined;
  declare _activeSyncLoopHasFileMutations: boolean;
  declare _inSyncLoopPreflight: boolean;
  declare _activeSyncLoopIO: IO | undefined;
  declare _syncLoopInvariantSubMap: WeakMap<Extract<WordPart, { kind: "substitution" }>, { text: string; outBytes: number; exitStatus: number; dynamic?: boolean }> | undefined;
  declare _syncLoopHasStaticInvSub: boolean;
  constructor( fs: FuseFileSystem, commands: CommandRegistry, middleware: readonly Middleware[], budget: Budget, signal: AbortSignal = budget.signal, fileWrites: Map<string, Promise<void>> | undefined = undefined, outputFiles: Map<string, OutputFile> | undefined = undefined, commandSignal: AbortSignal = signal, cancellation: CancellationBoundary, cancellationState: RuntimeCancellationState, cancellationOwner: CancellationAdmissionOwner | undefined, cancellationDepth: number, cancellationMaxDepth: number, outcomeFrame: RuntimeOutcomeFrame | undefined = undefined, ) {
    this.commands = commands;
    this.middleware = middleware;
    this.budget = budget;
    this.signal = signal;
    this.commandSignal = commandSignal;
    this.cancellation = cancellation;
    this.cancellationState = cancellationState;
    this.cancellationOwner = cancellationOwner;
    this.cancellationDepth = cancellationDepth;
    this.cancellationMaxDepth = cancellationMaxDepth;
    if (outcomeFrame !== undefined) this.outcomeFrame = outcomeFrame;
    this._rawFs = runtimeFileSystems.get(fs) ?? fs;
    if (fileWrites !== undefined) this._fileWrites = fileWrites;
    if (outputFiles !== undefined) this._outputFiles = outputFiles;
    this._fs = undefined;
    this._contextFs = undefined;
    this._redirectFs = undefined;
    this._redirectFsRoot = undefined;
    this.sourceFs = runtimeFileSystems.get(fs) ?? fs;
    registerInternalYieldCheckpoint(signal, budget.yieldCheckpoint);
    if (commandSignal !== signal) {
      inheritYieldCheckpoint(signal, commandSignal);
      registerInternalYieldCheckpoint(commandSignal, budget.yieldCheckpoint);
    }
    this.signal = toNativeAbortSignal(signal);
    this.commandSignal = toNativeAbortSignal(commandSignal);
  }
  get fileWrites(): Map<string, Promise<void>> {
    return this._fileWrites ??= new Map();
  }
  get outputFiles(): Map<string, OutputFile> {
    return this._outputFiles ??= new Map();
  }
  releaseAnchorResources(): void {
    // The invocation's FUSE scope releases these retained lookup references.
    this.directoryReferences = new WeakMap();
    this.missingCwds = new WeakMap();
    this.directoryFileSystem = undefined;
    this._fs = undefined;
    this._contextFs = undefined;
    this._redirectFs = undefined;
    this._redirectFsRoot = undefined;
  }
  get fs(): FuseFileSystem {
    if (!this._fs) {
      const created = scopeFuseFileSystem(this._rawFs, this.budget.chargeFs, this.signal,
        { maxPathComponents: this.budget.limits.maxPathnameComponents });
      if (this.fsScope) this.fsScope.registerFinalizer(() => created.destroy());
      else this.budget.executionCleanup.register(() => created.destroy(), true);
      runtimeFileSystems.set(created, this.sourceFs);
      this._fs = created;
    }
    return this._fs;
  }
  getContextFsFor(umask: number, sig: AbortSignal, io?: IO): FuseFileSystem {
    if (!io && this._contextFs && this._contextFsMask === umask && this._contextFsSignal === sig) return this._contextFs;
    const descriptors = io ? descriptorFileSystem(this.sourceFs, io, this.budget.limits.maxInputBytes,
      () => this.budget.fail("maxInputBytes"), io[invocationScope].failures) : undefined;
    const created = scopeFuseFileSystem(descriptors ?? this.sourceFs, this.budget.chargeFs, toNativeAbortSignal(sig),
      { creationMask: umask, maxPathComponents: this.budget.limits.maxPathnameComponents });
    Object.defineProperty(created, creationUmask, { value: umask, enumerable: true });
    if (descriptors) Object.defineProperty(created, budgetedFileOutput, {
      value: (path: string) => descriptorPath(path) !== undefined, enumerable: true,
    });
    const cleanup = async (): Promise<void> => {
      const failures: unknown[] = [];
      try { await created.destroy(); } catch (error) { failures.push(error); }
      try { await descriptors?.destroy(); } catch (error) { failures.push(error); }
      throwCleanupFailures(failures);
    };
    if (io) io[invocationScope].registerFinalizer(cleanup);
    else if (this.fsScope) this.fsScope.registerFinalizer(cleanup);
    else this.budget.executionCleanup.register(cleanup, true);
    runtimeFileSystems.set(created, this.sourceFs);
    if (!io) {
      this._contextFsMask = umask;
      this._contextFsSignal = sig;
      this._contextFs = created;
    }
    return created;
  }
  createFileSystemFinalizer(umask: number, io: IO, original: FuseFileSystem): NonNullable<CommandContext["finalizeFileSystem"]> {
    const scope = io[invocationScope], pending = new Set<Promise<unknown>>();
    let closed = false;
    scope.registerFinalizer(async () => {
      closed = true;
      await Promise.allSettled(pending);
    });
    return (requested, operation) => {
      if (closed) return Promise.reject(new Error("Filesystem finalization is closed"));
      if (requested !== original) return Promise.reject(new Error("Filesystem finalization cannot replace invocation authority"));
      const controller = new AbortController();
      const descriptors = descriptorFileSystem(this.sourceFs, io, this.budget.limits.maxInputBytes,
        () => this.budget.fail("maxInputBytes"), scope.failures);
      const fs = scopeFuseFileSystem(descriptors, this.budget.cleanupChargeFs, controller.signal,
        { creationMask: umask, maxPathComponents: this.budget.limits.maxPathnameComponents });
      const running = (async () => {
        try { return await operation(fs, controller.signal); }
        finally {
          controller.abort(new FsError("EBADF"));
          try { await fs.destroy(); } finally { await descriptors.destroy?.(); }
        }
      })();
      pending.add(running);
      void running.then(() => pending.delete(running), () => pending.delete(running));
      return running;
    };
  }
  private async getRedirectFs(umask: number, scope: InvocationScope, directory?: { entry: ResolvedFusePath; fs: FuseFileSystem }): Promise<{ fs: FuseFileSystem; release(): Promise<void> }> {
    while (this._redirectFs && (this._redirectFsMask !== umask || this._redirectFsRoot !== directory?.entry)) {
      const previous = this._redirectFs;
      this._redirectFs = undefined;
      await previous.lifetime.release();
    }
    while (scope.parent) scope = scope.parent;
    if (!this._redirectFs) {
      // Borrow the cwd scope's live inode. Symlinks need the full namespace walk,
      // including follow confirmation; abandon this leaf-only open before following.
      const fs = directory ? { ...directory.fs, root: directory.entry.ino,
        async readlink(): Promise<Uint8Array> { throw relativeRedirectSymlink; } } : this.sourceFs;
      const created = scopeFuseFileSystem(fs, this.budget.chargeFs, this.commandSignal,
        { creationMask: umask, maxPathComponents: this.budget.limits.maxPathnameComponents });
      const lifetime = new DescriptorLifetime(async () => {
        try { await created.destroy(); }
        finally { scope.removeSealCallback(cleanup); }
      });
      const cleanup = () => lifetime.release();
      scope.registerFinalizer(cleanup);
      this._redirectFsMask = umask;
      this._redirectFsRoot = directory?.entry;
      this._redirectFs = { fs: created, lifetime };
    }
    // Descriptors can outlive the cached mask and their command's invocation.
    const { fs, lifetime } = this._redirectFs;
    const release = lifetime.acquire();
    scope.registerFinalizer(release);
    return { fs, async release() {
      try { await release(); }
      finally { scope.removeSealCallback(release); }
    } };
  }
  private async ereDiagnostic(io: IO, detail: string): Promise<void> {
    try { await this.diagnostic(io, detail); }
    catch (reason) {
      this.signal.throwIfAborted();
      if (reason instanceof ShellLimitError) throw reason;
      throw new NounsetDiagnosticFailure(reason);
    }
  }
  extractSimpleErePattern(_pattern: Word, _state?: State): { text: string; literal: boolean; isVar?: string } | undefined { return undefined; }
  trySyncEre(_subject: string, _pattern: Word, _state: State, _ignoreYield = false): number | undefined { return undefined; }
  private tryFastExecuteCommandSync(_command: Command, _state: State, _originalIO: IO, _fileShortcut: boolean, _terminal: any, _diagnosticLine: number): number | Promise<number> | CasePatternResume | undefined { return undefined; }
  private async ere(subject: string, pattern: Word, state: State, io: IO, negated = false): Promise<number> {
    const scope = io[invocationScope];
    scope.assertOpen();
    const syncRes = state.xtrace ? undefined : this.trySyncEre(subject, pattern, state, true);
    if (syncRes !== undefined) return syncRes;
    const monitor = stateMonitor(state);
    const existingStore = monitor?.store;
    const existingRematch = existingStore?.get("BASH_REMATCH");
    const simplePat = state.xtrace ? undefined : this.extractSimpleErePattern(pattern);
    if ( monitor && existingStore && existingRematch && !existingRematch.associative && existingRematch.references === 1 && !existingStore.watches.has("BASH_REMATCH") && !monitor.hasOverlay("BASH_REMATCH") && !monitor.globalVariableFrame("BASH_REMATCH") && !state.readonlyVariables?.has("BASH_REMATCH") && !state.exported.has("BASH_REMATCH") && simplePat) {
      const collation = state.variables.LC_ALL || state.variables.LC_COLLATE || state.variables.LANG || "C";
      const characters = state.variables.LC_ALL || state.variables.LC_CTYPE || state.variables.LANG || "C";
      const unicode = !["C", "POSIX"].includes(characters);
      const p0 = { value: simplePat.text, quoted: simplePat.literal };
      const ledger = new EreLedger({
        maxExpansionBytes: this.budget.limits.maxExpansionBytes, maxExpansionFields: this.budget.limits.maxExpansionFields, });
      let result: Awaited<ReturnType<typeof matchEre>> | undefined;
      let syntaxErr = false;
      try {
        const program = await compileEre([{ text: p0.value, literal: !!p0.quoted }], ledger, this.signal, !!state.nocasematch, {
          ranges: true, classes: true, unicode, collate: collation }, unicode);
        result = await matchEre(program, subject, ledger, this.signal);
      } catch (error) {
        this.signal.throwIfAborted();
        if (error instanceof EreSyntaxError || error instanceof EreUnsupportedError) syntaxErr = true; else throw error;
      }
      if (!syntaxErr && result !== undefined && !existingStore.watches.has("BASH_REMATCH") && !monitor.hasOverlay("BASH_REMATCH") && existingRematch.references === 1) {
        const status = result.matched ? 0 : 1;
        const capLen = result.matched ? result.captures.length : 0;
        for (const key of existingRematch.values.keys()) {
          if (key >= capLen) existingRematch.remove(key);
        }
        existingRematch.maximum = capLen - 1;
        for (let index = 0; index < capLen; index++) {
          const span = result.captures[index]!;
          const value = span === null ? "" : sliceScalarString(subject, span.start, span.end);
          const byteLen = shellValueByteLength(value);
          const elem = existingRematch.values.get(index);
          if (elem && elem.text?.references === 1 && elem.text.bytes === byteLen) elem.text.shellValue = value; else {
            existingRematch.owner.chargeWork(byteLen);
            const token = new OwnedText(value, byteLen, existingRematch.owner.reserve({ payload: byteLen, metadata: 32, work: 4 }));
            try { existingRematch.insert(index, token); }
            catch (error) { token.release(); throw error; }
          }
        }
        delete state.variables.BASH_REMATCH;
        const tickets = existingStore.owner.charge({ generation: true, version: true, epoch: true, work: 8 });
        monitor.epoch = tickets.epoch;
        existingStore.changed(tickets, "BASH_REMATCH");
        return status;
      }
    }
    const store = requireArrays(state);
    let operation: ArrayOwner | undefined;
    let holding: ReturnType<ArrayOwner["hold"]> | undefined;
    let staged: IndexedBinding | undefined;
    let closing: Promise<void> | undefined;
    const close = (): Promise<void> => closing ??= Promise.resolve().then(async () => {
      try { await staged?.release(); } finally { try { await operation?.close(); } finally { holding?.release(); } }});
    let primary = false;
    try {
      operation = ArrayOwner.create(store.owner.ledger, store.owner);
      holding = store.owner.hold();
      await this.prepareArrayObservers(state, operation);
      operation.reserve({ metadata: 64, allocatedSlots: 1, work: 2 });
      const fragments: EreFragment[] = [];
      if ( pattern.parts.length === 1 && pattern.parts[0]!.kind === "text" && !pattern.parts[0]!.value.includes("\\") && !pattern.parts[0]!.value.includes("~")) {
        const p0 = pattern.parts[0]!;
        operation.reserve({ metadata: 64, allocatedSlots: 1, payload: shellValueByteLength(p0.value), work: p0.value.length + 2 });
        fragments.push({ text: p0.value, literal: !!p0.quoted });
      } else {
        await this.word(pattern, state, io, false, false, false, false, (text, literal) => {
          operation!.reserve({ metadata: 64, allocatedSlots: 1, payload: shellValueByteLength(text), work: text.length + 2 });
          fragments.push({ text, literal });});
      }
      if (state.xtrace) await this.trace(`[[ ${negated ? "! " : ""}${subject || "''"} =~ ${fragments.map(fragment => fragment.text).join("") || "''"} ]]`, state, io);
      const collation = state.variables.LC_ALL || state.variables.LC_COLLATE || state.variables.LANG || "C";
      const characters = state.variables.LC_ALL || state.variables.LC_CTYPE || state.variables.LANG || "C";
      const unicode = !["C", "POSIX"].includes(characters);
      await textToken(operation, subject, this.signal);
      const name = "BASH_REMATCH";
      const watch = await store.watch(name, operation, this.signal);
      const ledger = new EreLedger({
        maxExpansionBytes: this.budget.limits.maxExpansionBytes, maxExpansionFields: this.budget.limits.maxExpansionFields, });
      let result: Awaited<ReturnType<typeof matchEre>>;
      try {
        const program = await compileEre(fragments, ledger, this.signal, !!state.nocasematch, {
          ranges: true, classes: true, unicode, collate: collation }, unicode);
        result = await matchEre(program, subject, ledger, this.signal);
      }
      catch (error) {
        this.signal.throwIfAborted();
        if (error instanceof EreSyntaxError || error instanceof EreUnsupportedError) {
          await this.ereDiagnostic(io, `[[ ${error.message}`);
          return 2;
        }
        throw error;
      }
      const status = result.matched ? 0 : 1;
      this.signal.throwIfAborted();
      scope.assertOpen();
      const global = monitor!.globalVariableFrame(name)?.get(name);
      const saved = global ? typedSavedVariables.get(global)! : undefined;
      const exported = global ? global.exported : state.exported.has(name);
      const binding = saved ? saved.binding : store.get(name);
      if (exported && binding?.associative !== false) throw new ArrayFailure("exported binding cannot be indexed");
      if (!watch.valid()) throw new ArrayFailure("stale binding");
      const supersede = await stateMonitor(state)!.prepareTypedPublication(name, operation, this.signal);
      const tickets = operation.reserve({ generation: true, version: true, epoch: true, work: 8 });
      const prepared = await store.prepareName(name, operation, this.signal);
      staged = IndexedBinding.create(store.owner);
      if (result.matched) for (let index = 0; index < result.captures.length; index++) {
        const span = result.captures[index]!;
        const size = span === null ? 0 : span.end - span.start;
        operation.reserve({ payload: size, metadata: 32, work: size + 2 });
        const value = span === null ? "" : sliceScalarString(subject, span.start, span.end);
        const token = await textToken(staged.owner, value, this.signal);
        try { staged.insert(index, token); } catch (error) { token.release(); throw error; }
      }
      this.signal.throwIfAborted();
      scope.assertOpen();
      if (!global && state.exported.has(name) && store.get(name)?.associative !== false) throw new ArrayFailure("exported binding cannot be indexed");
      if (!watch.valid()) throw new ArrayFailure("stale binding");
      let released: Promise<void> | undefined;
      stateMonitor(state)!.publish(tickets, name, () => {
        if (global && saved) {
          // The oldest saved binding is the global; leave every visible local intact.
          typedSavedVariables.set(global, { ...saved, binding: staged });
          global.heldValue?.release();
          delete global.heldValue;
          global.value = undefined;
          global.readOnly = false;
          released = saved.binding?.release();
          return;
        }
        supersede();
        // Regex captures replace the special result, including its readonly attribute.
        state.readonlyVariables?.delete(name);
        delete state.variables[name];
        released = store.publish(name, staged!, tickets, prepared);});
      staged = undefined;
      watch.close();
      await released;
      return status;
    } catch (error) { primary = true; throw error; }
    finally {
      await close().catch(error => {
        if (primary) scope.failures.push(error);
        else throw new NounsetDiagnosticFailure(error);});
    }
  }
  static rootCancellationAdmission(budget: Budget): CancellationAdmissionSnapshot {
    const maxDepth = saturatedSum(budget.limits.maxCommands, saturatedSum(budget.limits.maxSubstitutionDepth, 1));
    return {
      depth: 0, maxDepth, resourceLimit: Runtime.cancellationResourceLimit(budget, 0, maxDepth, 2), };
  }
  private static cancellationResourceLimit(budget: Budget, depth: number, maxDepth: number, controls: number): number {
    const remainingCommands = Math.max(0, budget.limits.maxCommands - budget.commands);
    const remainingDepth = Math.max(0, maxDepth - depth);
    return saturatedSum(saturatedSum(4, controls), saturatedSum(remainingCommands, remainingDepth));
  }
  private cancellationAdmission(depth: number, controls = 0): CancellationAdmissionSnapshot {
    return {
      depth, maxDepth: this.cancellationMaxDepth, resourceLimit: Runtime.cancellationResourceLimit(this.budget, depth, this.cancellationMaxDepth, controls), };
  }
  observeRuntimeReturn<Value>( rawReturn: Value | PromiseLike<Value>, frame: RuntimeOutcomeFrame, downstream: () => Promise<CommandResult> | undefined = () => undefined, ): Promise<Value> {
    const raw = rawReturn as unknown;
    return Promise.resolve(rawReturn).then( value => {
        if (raw !== downstream()) frame.report = undefined;
        return value;
      }, reason => {
        const report = this.cancellationState.consume(raw, reason);
        if (report) frame.report = report;
        else if (raw !== downstream()) frame.report = undefined;
        const diagnostic = this.cancellationState.consumeDiagnostic(raw);
        if (diagnostic) throw diagnostic;
        throw reason;
      }, );
  }
  private invokeChild( options: ShellInvokeOptions, state: State, parent: InvocationScope, validate: () => void, execute: (runtime: Runtime, scope: InvocationScope) => Promise<CommandResult>, ): Promise<CommandResult> {
    const publicPromise: Promise<CommandResult> = Promise.resolve().then(async () => {
      if (!this.cancellation.deliverySignal.aborted) parent.assertOpen();
      const childDepth = this.cancellationDepth + 1;
      const prepared = prepareChildCancellation( this.cancellation, options, this.cancellationAdmission(childDepth), );
      this.cancellationOwner?.assertAdmissionOpen();
      validate();
      let scope: InvocationScope | undefined;
      let boundary: CancellationBoundary;
      let owner: InvocationCancellationOwner | undefined;
      try {
        if (prepared.owned) {
          owner = new InvocationCancellationOwner(parent, prepared, this.cancellationState, publicPromise);
          scope = parent.child();
          boundary = owner.activate();
        } else {
          scope = parent.child();
          boundary = activateChildCancellation(prepared);
        }
      } catch (error) {
        if (owner) await owner.abandon(scope?.close() ?? Promise.resolve());
        else await scope?.close();
        throw error;
      }
      const frame: RuntimeOutcomeFrame = {};
      const runtime = new Runtime( this.sourceFs, this.commands, this.middleware, this.budget, combineManagedSignals(boundary.deliverySignal, scope.signal), this.fileWrites, this.outputFiles, boundary.deliverySignal, boundary, this.cancellationState, owner ?? this.cancellationOwner, prepared.owned ? childDepth : this.cancellationDepth, this.cancellationMaxDepth, frame, );
      let captured: CapturedCancellationOutcome<CommandResult>;
      const executeChild = (): Promise<CommandResult> => execute(runtime, scope);
      if (owner) captured = await owner.capture(executeChild, frame);
      else {
        try { captured = { kind: "return", value: await executeChild() }; }
        catch (reason) {
          captured = frame.report && Object.is(frame.report.origin.signal.reason, reason)
            ? { kind: "throw", reason, report: frame.report }
            : { kind: "throw", reason };
        }
      }
      let selection: CancellationSelection<CommandResult>;
      if (owner) selection = await owner.finish(scope.close(), captured);
      else {
        await scope.close();
        const close = boundary.close();
        scope.failures.push(...close.failures);
        selection = selectRuntimeCancellationOutcome(boundary, captured);
      }
      if (selection.outcome.kind === "throw") {
        const reason = selection.outcome.reason;
        if (reason instanceof NounsetDiagnosticFailure) {
          this.cancellationState.recordDiagnostic(publicPromise, reason);
          throw reason.reason;
        }
        throw reason;
      }
      return selection.outcome.value;});
    return publicPromise;
  }
  clearOutcomeReport(): void {
    if (this.outcomeFrame) this.outcomeFrame.report = undefined;
  }
  async diagnostic(io: IO, text: ShellValue): Promise<void> {
    const prefix = `${io.scriptName ?? "shell"}: line ${io.diagnosticLine ?? 1}: `;
    if (typeof text === "string") return writeDiagnostic(io.stderr, `${prefix}${text}\n`, this.signal);
    const allocation = this.budget.values.scope();
    try {
      const value = concatShellValues([prefix, text, "\n"], allocation);
      await io.stderr.write(shellValueBytes(value, allocation));
    } finally { allocation.close(); }
  }
  async writeVariable(state: State, name: string, value: ShellValue, io: IO, origin: "assignment" | "arithmetic" | "getopts" | "read" = "assignment", dereference = true): Promise<void> {
    const suppliedName = name;
    if (dereference) name = this.referenceName(state, name);
    const target = name.includes("[") && !state.variableAttributes?.has(name) ? variableTarget(name) : undefined;
    if (target?.subscript !== undefined) {
      await this.arrayAssignment({ kind: "element", name: target.name, append: false, index: stringIndex(target.subscript, this.budget.parsing, parseArraySubscript(target.subscript, this.budget.parsing, byteLocale(state.variables), state.depth, false, state.extensions?.syntax, !!state.extglob)), value: { offset: 0, parts: [{ kind: "text", value: shellValueText(value), quoted: true, ...(typeof value === "string" ? {} : { byteValue: value }) }] } }, state, io, undefined, origin === "read" ? "read" : "assignment");
      return;
    }
    if (arrayStore(state)?.get(name)) throw new ArrayFailure(origin === "arithmetic" ? "indexed arithmetic is unsupported" : "indexed write requires prepared publication");
    if (state.readonlyVariables?.has(name)) throw new PublicDiagnostic(`${name}: readonly variable`);
    const maxBytes = this.budget.limits.maxExpansionBytes;
    if ((typeof value !== "string" || value.length * 3 > maxBytes) && shellValueByteLength(value) > maxBytes) this.budget.fail("maxExpansionBytes");
    if (state.variableAttributes?.get(name)) value = await this.attributeValue(state, name, value, io, origin);
    publishVariable(state, name, value);
    if (state.allexport) state.exported.add(name);
    // read through a nameref changes OPTIND without moving the scanner.
    if (name === "OPTIND" && origin !== "getopts" && (origin !== "read" || suppliedName === "OPTIND")) this.syncGetopts(state);
  }
  private declareAttributes(state: State, name: string, enabled: Set<string>, disabled: Set<string>): void {
    let attributes = state.variableAttributes?.get(name) ?? "";
    for (const flag of disabled) attributes = attributes.split(flag).join("");
    for (const flag of enabled) if ("ilunt".includes(flag) && !attributes.includes(flag)) attributes += flag;
    if (enabled.has("l")) attributes = attributes.split("u").join("");
    if (enabled.has("u")) attributes = attributes.split("l").join("");
    writableVariableAttributes(state).set(name, attributes);
  }
  private async attributeValue(state: State, name: string, value: ShellValue, io: IO, origin = "assignment", previous?: ShellValue): Promise<ShellValue> {
    const attributes = state.variableAttributes?.get(name) ?? "";
    if (attributes.includes("i") && origin !== "arithmetic") {
      const evaluate = async (input: ShellValue): Promise<bigint> => {
        const program = prepareArithmetic(shellValueText(input) || "0", this.budget.parsing);
        try { return await this.shellArithmetic(program, state, io); }
        catch (error) {
          if (typeof input !== "string" && error instanceof ArithmeticDiagnostic && error.source === program.source) {
            throw new ExpansionFailure(error.message, undefined, error.withBytes(input, io[valueScope]));
          }
          throw error;
        }
      };
      try { value = String(await evaluate(value) + (previous === undefined ? 0n : await evaluate(previous))); }
      catch (error) {
        // Bash reports fatal integer assignment nounset as 127 in the parent shell,
        // while child execution environments retain status 1.
        if (error instanceof NounsetFailure) throw new NounsetFailure(error.message, error.line, state.isolated ? 1 : 127);
        if (error instanceof PublicDiagnostic) throw new ExpansionFailure(error.message);
        throw error;
      }
    }
    if (attributes.includes("l") || attributes.includes("u")) {
      return this.transformValue(value, attributes.includes("l") ? "L" : "U", state, io);
    }
    if (shellValueByteLength(value) > this.budget.limits.maxExpansionBytes) this.budget.fail("maxExpansionBytes");
    return value;
  }
  syncGetopts(state: State): void {
    state.getopts ??= cloneGetoptsBinding(state);
    const value = this.variable(state, "OPTIND");
    if (value === undefined) {
      state.getopts.cursor = createGetoptsState();
    } else state.getopts.cursor = withGetoptsIndex(state.getopts.cursor, decimalIndex(value));
  }
  private reconcileGetopts(state: State, previous: string | undefined): void {
    if (state.variables.OPTIND !== previous) this.syncGetopts(state);
  }
  private unsetVariable(state: State, name: string, internal = false, dereference = true): void {
    if (dereference) name = this.findReferenceName(state, name) ?? name;
    if (state.readonlyVariables?.has(name)) throw new PublicDiagnostic(`${name}: readonly variable`);
    delete state.variables[name];
    if (name === "PATH") delete state.hashedCommands;
    if (name === "GLOBIGNORE") { state.globIgnoreActive = false; state.dotglob = false; }
    if (name === "DIRSTACK") state.dirstackDisabled = true;
    if (name === "RANDOM") state.randomDisabled = true;
    if (name === "SECONDS") state.secondsDisabled = true;
    if (name === "EPOCHSECONDS") state.epochSecondsDisabled = true;
    if (name === "EPOCHREALTIME") state.epochRealtimeDisabled = true;
    if (name === "SRANDOM") state.srandomDisabled = true;
    if (name === "BASH_ARGV0") state.bashArgv0Disabled = true;
    state.exported.delete(name);
    writableVariableAttributes(state).delete(name);
    if (name === "OPTIND" && !internal) this.syncGetopts(state);
  }
  private rethrowArithmeticControl(error: unknown): void {
    this.signal.throwIfAborted();
    if (error instanceof ExpansionFailure || error instanceof Flow || error instanceof ShellLimitError || error instanceof ShellSyntaxError) throw error;
  }
  private arithmeticValue(program: ArithmeticProgram, state: State, io: IO): Promise<bigint> {
    if (!program.source.includes("$")) return this.shellArithmetic(program, state, io);
    return evaluatePositionalArithmetic(program, {
      parseBudget: this.budget.parsing, positional: state.positional, positionalOffset: state.positionalOffset ?? 0, arg0: state.arg0 ?? "virtual-bash", owner: arrayStore(state)?.owner, maximumBytes: this.budget.limits.maxExpansionBytes, checkpoint: () => this.signal.throwIfAborted(), requireParameter: (name, value) => this.requireParameter(value, name, state, io), limit: () => this.budget.fail("maxExpansionBytes"), }, prepared => this.shellArithmetic(prepared, state, io));
  }
  private get syncArithRefs(): ArithmeticReferences {
    return this._syncArithRefs ??= this.createSyncArithRefs();
  }
  private createSyncArithRefs(_readOnly = false): ArithmeticReferences { throw new Error("unavailable"); }
  private syncShellArithmetic(_program: ArithmeticProgram, _state: State, _line: number | undefined): bigint { return 0n; }
  syncShellArithmeticNonZero(_program: ArithmeticProgram, _state: State, _line: number | undefined): boolean | undefined { return undefined; }
  private canSyncArithmeticOperands(_tree: ArithmeticProgram["tree"], _state: State, _line?: number, _depth = 0): boolean { return false; }
  canSyncArithmeticWithoutFault(_tree: ArithmeticProgram["tree"], _state: State, _line?: number, _depth = 0): boolean { return false; }
  canSyncPatternWordParts(_word: Word, _rawState: State): boolean { return false; }
  tryBuildSyncPatternWord(_word: Word, _rawState: State, _io: IO, _diagnosticLine?: number): string | undefined { return undefined; }
  private async shellArithmetic(program: ArithmeticProgram, state: State, io: IO, variables?: Record<string, string>, assignments?: Map<string, SavedVariable>): Promise<bigint> {
    // Array resolution may decline after earlier mutations; evaluate those programs only once.
    if (variables === undefined && !(program.hasMutation && program.hasSubscript) && this.canSyncArithmeticOperands(program.tree, state, io.diagnosticLine)) {
      const snap = this.budget.parsing.snapshot();
      try {
        return this.syncShellArithmetic(program, state, io.diagnosticLine);
      } catch (error) {
        if (!(error instanceof ArrayFailure)) throw error;
        this.budget.parsing.restore(snap);
      }
    }
    const resolvedVariables = variables ?? this.arithmeticVariables(state, io.diagnosticLine);
    let depth = 0;
    const resolving = new Set<string>();
    const references: ArithmeticReferences = {
      isSync: false, resolve: (variable, subscript) => {
        this.signal.throwIfAborted();
        const reference = this.findReferenceName(state, variable);
        if (reference === undefined) return variable;
        const target = variableTarget(reference)!;
        if (subscript !== undefined && target.subscript !== undefined) throw new PublicDiagnostic(`\`${target.name}[${target.subscript}]': not a valid identifier`);
        const name = target.name;
        subscript ??= target.subscript;
        const binding = arrayStore(state)?.get(name);
        if (subscript === undefined && !binding) return variable;
        return (async () => {
          let index: ArrayIndex | undefined;
          let key: string | undefined;
          if (binding?.associative) {
            const word = parseArraySubscript(subscript ?? "0", this.budget.parsing, byteLocale(state.variables), state.depth, false, state.extensions?.syntax, !!state.extglob);
            if (word.parts.some(part => part.kind !== "text")) await this.refreshCwd(state);
            const fields = await this.valueWord(word, state, io, false);
            const value = concatShellValues(fields, io[valueScope]);
            key = shellValueText(value);
            const identity = await binding.keyIdentity(value, binding.owner, this.signal);
            index = binding.keys.get(identity)?.index;
          } else {
            const identity = JSON.stringify([name, subscript]);
            if (resolving.has(identity)) throw new PublicDiagnostic("Arithmetic subscript recursion nesting");
            resolving.add(identity);
            if (++depth > this.budget.limits.maxSyntaxDepth) throw new PublicDiagnostic(`Arithmetic subscript nesting exceeds ${this.budget.limits.maxSyntaxDepth}`);
            let number: bigint;
            try {
              let operand = prepareArithmetic(subscript ?? "0", this.budget.parsing);
              if (operand.error) {
                const word = parseArraySubscript(subscript ?? "0", this.budget.parsing, byteLocale(state.variables), state.depth, false, state.extensions?.syntax, !!state.extglob);
                await this.refreshCwd(state);
                const fields = await this.valueWord(word, state, io, false);
                operand = prepareArithmetic(shellValueText(concatShellValues(fields, io[valueScope])), this.budget.parsing);
              }
              number = await evaluateArithmeticReferences(operand, references, this.budget.parsing);
            } catch (error) {
              this.rethrowArithmeticControl(error);
              throw new ExpansionFailure(message(error, this.budget.onInternalError), io.diagnosticLine);
            } finally { depth--; resolving.delete(identity); }
            if (number < 0n) number += (BigInt(binding?.maximum ?? ((this.presenceArrayLength(state, name) ?? (state.variables[name] === undefined ? 0 : 1)) - 1)) + 1n);
            if (number < 0n || number > maximumArrayIndex) throw new ArrayFailure("index outside 0..9223372036854775807");
            index = arrayIndexValue(number);
          }
          return JSON.stringify([name, index === undefined ? null : String(index), key, subscript === undefined]);
        })();
      }, read: reference => {
        this.signal.throwIfAborted();
        if (!reference.startsWith("[")) return resolvedVariables[reference];
        const [name, decimal, key] = JSON.parse(reference) as [string, string | null, string?];
        const index = decimal === null ? undefined : arrayIndexValue(BigInt(decimal));
        const binding = arrayStore(state)?.get(name);
        const length = this.presenceArrayLength(state, name);
        const value = binding ? binding.get(index ?? -1) : length !== undefined ? this.presenceArrayElement(state, name, index ?? -1) : index === 0 ? state.variables[name] : undefined;
        if (state.nounset && value === undefined) throw new NounsetFailure(`${name}[${key ?? index}]: unbound variable`, io.diagnosticLine);
        if (value !== undefined && shellValueByteLength(value) > this.budget.limits.maxExpansionBytes) this.budget.fail("maxExpansionBytes");
        return value;
      }, write: async (reference, value) => {
        if (!reference.startsWith("[")) {
          resolvedVariables[reference] = value;
          const name = this.findReferenceName(state, reference);
          if (name === undefined) return;
          const saved = assignments?.get(name);
          // let writes through its temporary scalar, but retains the caller's
          // attributes and array elements. A shadowed nameref stays temporary.
          if (saved && !saved.attributes?.includes("n")) {
            if (state.allexport) saved.exported = true;
            const typed = typedSavedVariables.get(saved);
            if (typed?.binding) {
              let binding: IndexedBinding | undefined = await typed.binding.copy(this.signal);
              try {
                const index = binding.associative ? (await binding.keyIndex("0", typed.owner, this.signal, true))! : 0;
                const token = await textToken(binding.owner, value, this.signal);
                try { binding.insert(index, token); } catch (error) { token.release(); throw error; }
                typedSavedVariables.set(saved, { ...typed, binding });
                binding = undefined;
                await typed.binding.release();
              } finally { await binding?.release(); }
            } else {
              saved.heldValue?.release();
              delete saved.heldValue;
              saved.value = value;
              if (name === "OPTIND") saved.getopts = cloneGetoptsBinding(state);
            }
          }
          return;
        }
        const [name, index, key, scalar] = JSON.parse(reference) as [string, string | null, string | null, boolean];
        await this.arrayAssignment({
          kind: "element", name, append: false, index: { decimal: String(index ?? 0), ...(key == null ? {} : { word: { offset: 0, parts: [{ kind: "text", value: key, quoted: true }] } }) }, value: { offset: 0, parts: [{ kind: "text", value, quoted: true }] }, }, state, io);
        if (scalar && state.allexport) state.exported.add(name);
      }, };
    return evaluateArithmeticReferences(program, references, this.budget.parsing);
  }
  private async expandedArithmeticValue(program: ArithmeticProgram, state: State, io: IO, trace = false): Promise<bigint> {
    if (trace && state.xtrace && !program.error) await this.trace(`(( ${program.source} ))`, state, io);
    if (!(program.hasMutation && program.hasSubscript) && this.canSyncArithmeticOperands(program.tree, state, io.diagnosticLine)) {
      const snap = this.budget.parsing.snapshot();
      try {
        return this.syncShellArithmetic(program, state, io.diagnosticLine);
      } catch (error) {
        if (!(error instanceof ArrayFailure)) throw error;
        this.budget.parsing.restore(snap);
      }
    }
    const allocation = this.budget.values.scope();
    try {
      if (program.error) {
        // Arithmetic alone needs no path; shell expansion does, including in
        // subscripts resolved by the general evaluator.
        await this.refreshCwd(state);
        const canCacheWord = !byteLocale(state.variables) && (state.depth + (io.parameterDepth ?? 0)) === 0;
        const cachedProg = program as { _cachedArithWord?: Word; _cachedArithSyntax?: unknown };
        let word = canCacheWord && cachedProg._cachedArithSyntax === state.extensions?.syntax ? cachedProg._cachedArithWord : undefined;
        if (!word) {
          word = parseArithmeticExpansion(program.source, this.budget.parsing, byteLocale(state.variables), state.depth + (io.parameterDepth ?? 0), io.diagnosticLine ?? 1, state.extensions?.syntax, !!state.extglob);
          if (canCacheWord) { cachedProg._cachedArithWord = word; cachedProg._cachedArithSyntax = state.extensions?.syntax; }
        }
        const fastSource = this.fastValueWord(word, state, io, false, false, true, false, undefined, io.diagnosticLine);
        if (typeof fastSource === "string") {
          program = prepareArithmetic(fastSource, this.budget.parsing);
          if (trace && state.xtrace) await this.trace(`(( ${program.source} ))`, state, io);
          if (!(program.hasMutation && program.hasSubscript) && this.canSyncArithmeticOperands(program.tree, state, io.diagnosticLine)) {
            const snap = this.budget.parsing.snapshot();
            try {
              return this.syncShellArithmetic(program, state, io.diagnosticLine);
            } catch (error) {
              if (!(error instanceof ArrayFailure)) throw error;
              this.budget.parsing.restore(snap);
            }
          }
        } else {
          const operandIO = this.parameterOperandIO(word, state, { ...io, [valueScope]: allocation });
          const fields = await this.valueWord(word, state, operandIO, false, false, true);
          const source = shellValueText(concatShellValues(fields, allocation));
          this.signal.throwIfAborted();
          program = prepareArithmetic(source, this.budget.parsing);
          if (trace && state.xtrace) await this.trace(`(( ${program.source} ))`, state, io);
        }
      }
      return await this.shellArithmetic(program, state, { ...io, [valueScope]: allocation });
    } finally { allocation.close(); }
  }
  arithmeticVariables(state: State, line?: number): Record<string, string> {
    return new Proxy(state.variables, {
      get: (target, key) => {
        this.signal.throwIfAborted();
        const name = typeof key === "string" ? this.findReferenceName(state, key) : key;
        if (arrayStore(state)?.get(String(name))) throw new ArrayFailure("indexed arithmetic is unsupported");
        const value = (name === undefined ? undefined : typeof name === "string" && dynamicVariableNames.has(name) ? this.variable(state, name) : Reflect.get(target, name))
          ?? (name === "LINENO" ? String(line ?? 1)
            : name === "_" ? state.lastArgument ?? ""
            : name === "FUNCNAME" ? this.variable(state, name)
            : name === "BASH_SOURCE" ? state.sourceNames?.[0]
            : name === "BASH_LINENO" ? this.variable(state, name)
            : undefined);
        if (state.nounset && typeof key === "string" && value === undefined) throw new NounsetFailure(`${key}: unbound variable`, line);
        return value;
      }, set: (_target, key, value: string) => {
        const name = this.findReferenceName(state, String(key));
        if (name === undefined) return true;
        if (arrayStore(state)?.get(name)) throw new ArrayFailure("indexed arithmetic is unsupported");
        if (state.readonlyVariables?.has(name)) throw new PublicDiagnostic(`${name}: readonly variable`);
        // Arithmetic writes signed decimal integers, which case attributes cannot change.
        if (shellValueByteLength(value) > this.budget.limits.maxExpansionBytes) this.budget.fail("maxExpansionBytes");
        publishVariable(state, name, value);
        if (state.allexport) state.exported.add(name);
        // Bash resets the scanner only when arithmetic names OPTIND directly.
        if (key === "OPTIND") this.syncGetopts(state);
        return true;
      }, });
  }
  // Assignments fail when no target can be reached; reads, declarations and unset
  // use findReferenceName to apply their own behavior at the depth limit.
  referenceName(state: State, name: string): string {
    const target = this.findReferenceName(state, name);
    if (target === undefined) throw completedExit(1);
    return target;
  }
  findReferenceName(state: State, name: string): string | undefined {
    if (!hasActiveVariableAttributes(state)) return name;
    const seen = new Set<string>();
    let target = variableTarget(name);
    while (target && state.variableAttributes?.get(target.name)?.includes("n") && state.variables[target.name]) {
      this.signal.throwIfAborted();
      if (seen.has(target.name)) throw new ExpansionFailure(`${target.name}: circular name reference`);
      if (seen.size === 8) return undefined;
      seen.add(target.name);
      name = state.variables[target.name]! + (target.subscript === undefined ? "" : `[${target.subscript}]`);
      target = variableTarget(name);
      if (!target) throw new ExpansionFailure(`${name}: invalid name reference`);
    }
    return name;
  }
  variable(state: State, name: string): string | undefined {
    const resolved = this.findReferenceName(state, name);
    if (resolved === undefined) return undefined;
    name = resolved;
    if (name === "$" || name === "BASHPID") return "1";
    if (name === "!") return "";
    if (dynamicVariableNames.has(name)) return readDynamicVariable(stateMonitor(state)?.raw ?? state, name) ?? state.variables[name];
    const binding = arrayStore(state)?.get(name);
    if (binding) return binding.get(binding.associative ? binding.keys.get("30")?.index ?? -1 : 0);
    if (name === "DIRSTACK" && !state.dirstackDisabled) return state.logicalCwd ?? state.cwd;
    if (name === "BASH_SUBSHELL") return state.variables.BASH_SUBSHELL ?? "0";
    if (name === "FUNCNAME" && state.variables.FUNCNAME === undefined) return state.functionNames?.length ? state.callerFrames?.[0]?.routine : undefined;
    if (name === "BASH_SOURCE") return state.sourceNames?.[0];
    if (name === "BASH_LINENO") return this.presenceArrayElement(state, name, 0);
    if (name === "_" && state.variables._ === undefined) return state.lastArgument ?? "";
    return state.variables[name];
  }
  async variablePresent(state: State, name: string, io: IO, operand?: Word): Promise<boolean> {
    const simple = this.tryVariablePresentSync(state, name, operand);
    if (simple !== undefined) return simple;
    const suppliedSubscript = name.includes("[") && !operand?.parts.every(part => part.kind === "text");
    const supplied = variableTarget(name);
    const reference = this.findReferenceName(state, supplied?.name ?? name);
    if (reference === undefined) return false;
    // An element nameref is not an array name. Only the caller's selector runs.
    if (supplied && reference.includes("[")) {
      const selector = supplied.subscript;
      if (selector !== undefined && selector !== "@" && selector !== "*") {
        await this.arrayIndex(undefined, { decimal: selector, source: selector }, state, io, requireArrays(state).owner);
      }
      return false;
    }
    name = reference + (supplied?.subscript === undefined ? "" : `[${supplied.subscript}]`);
    const bracket = name.indexOf("[");
    const base = bracket < 0 ? name : name.slice(0, bracket);
    const resolved = this.referenceName(state, base);
    const binding = arrayStore(state)?.get(resolved);
    const selector = name.slice(bracket + 1, -1);
    if (selector === "") return false;
    const length = this.presenceArrayLength(state, resolved);
    if (!binding?.associative && (selector === "@" || selector === "*")) return length !== undefined ? length > 0 : binding ? binding.values.size > 0 : this.variable(state, base) !== undefined;
    const store = requireArrays(state);
    try {
      // A literal conditional operand still needs subscript expansion.
      // Preserve keys already produced by operand expansion as literal values.
      const index = binding?.associative && suppliedSubscript
        ? await binding.keyIndex(selector, store.owner, this.signal)
        : await this.arrayIndex(binding, { decimal: selector, source: selector }, state, io, store.owner, false, length !== undefined ? length - 1 : binding?.maximum ?? (this.variable(state, base) === undefined ? -1 : 0));
      if (length !== undefined) return index !== undefined && this.presenceArrayElement(state, resolved, index) !== undefined;
      return index !== undefined && (binding ? binding.getValue(index) !== undefined
        : index === 0 && this.variable(state, base) !== undefined);
    } catch (error) {
      if (error instanceof ArrayFailure) throw new PublicDiagnostic(error.message);
      throw error;
    }
  }
  presenceArrayLength(state: State, name: string): number | undefined {
    if (name === "DIRSTACK" && !state.dirstackDisabled) return state.directoryStack?.entries.length ?? 1;
    if (name === "FUNCNAME" && state.variables.FUNCNAME === undefined && !arrayStore(state)?.get(name)) {
      if (!state.functionNames?.length) return 0;
      return (state.callerFrames?.length ?? 0) + (state.callerTopLevel === false ? 0 : 1);
    }
    if (name === "BASH_LINENO") return (state.callerFrames?.length ?? 0) + (state.callerTopLevel === false ? 0 : 1);
    return this.presenceArrayEntries(state, name)?.length;
  }
  presenceArrayElement(state: State, name: string, index: ArrayIndex): string | undefined {
    if (name === "DIRSTACK" && !state.dirstackDisabled) {
      if (Number(index) === 0) return state.logicalCwd ?? state.cwd;
      return state.directoryStack ? directoryStackEntry(state.directoryStack, Number(index) - 1) : undefined;
    }
    if (name === "FUNCNAME" && state.variables.FUNCNAME === undefined && !arrayStore(state)?.get(name)) {
      if (!state.functionNames?.length) return undefined;
      if (Number(index) === (state.callerFrames?.length ?? 0) && state.callerTopLevel !== false) return "main";
      return state.callerFrames?.[Number(index)]?.routine;
    }
    if (name === "BASH_LINENO") {
      if (Number(index) === (state.callerFrames?.length ?? 0) && state.callerTopLevel !== false) return "0";
      const frame = state.callerFrames?.[Number(index)];
      return frame === undefined ? undefined : String(frame.line);
    }
    return this.presenceArrayEntries(state, name)?.[Number(index)];
  }
  presenceArrayEntries(state: State, name: string): readonly string[] | undefined {
    if (name === "DIRSTACK" && !state.dirstackDisabled) return [state.logicalCwd ?? state.cwd, ...state.directoryStack ? directoryStackEntries(state.directoryStack) : []];
    if (name === "FUNCNAME" && state.variables.FUNCNAME === undefined && !arrayStore(state)?.get(name)) {
      if (!state.functionNames?.length) return [];
      const names = state.callerFrames?.map(frame => frame.routine) ?? [];
      return state.callerTopLevel === false ? names : [...names, "main"];
    }
    if (name === "BASH_LINENO") {
      const lines = state.callerFrames?.map(frame => String(frame.line)) ?? [];
      return state.callerTopLevel === false ? lines : [...lines, "0"];
    }
    if (name === "BASH_SOURCE") return state.sourceNames ?? [];
    return undefined;
  }
  tryVariablePresentSync(_state: State, _name: string, _operand?: Word): boolean | undefined { return undefined; }
  private requireParameter(value: string | undefined, name: string, state: State, io: IO, line?: number): void {
    if (value === undefined && state.nounset) throw new NounsetFailure(`${name}: unbound variable`, io.diagnosticLine ?? line);
  }
  async assignVariable(state: State, name: string, value: ShellValue, io: IO, origin: "assignment" | "getopts" | "read" = "assignment"): Promise<void> {
    if (origin === "read") {
      const supplied = variableTarget(name);
      if (supplied?.subscript !== undefined) {
        const reference = this.referenceName(state, supplied.name);
        if (variableTarget(reference)?.subscript !== undefined) {
          throw new PublicDiagnostic(`read: \`${reference}': not a valid identifier`);
        }
      }
    }
    const resolved = this.referenceName(state, name);
    if (resolved !== name && !name.includes("[")) {
      const target = variableTarget(resolved)!;
      if ((target.subscript === "@" || target.subscript === "*") && arrayStore(state)?.get(target.name)?.associative) {
        throw new PublicDiagnostic(`${resolved}: bad array subscript`);
      }
    }
    if (!arrayStore(state)?.get(resolved)) { await this.writeVariable(state, name, value, io, origin); return; }
    name = resolved;
    await this.arrayZero(state, name, io, async () => value, false, false, origin === "read" ? "assignment" : origin);
    if (state.allexport) state.exported.add(name);
  }
  async prepareVariable(state: State, name: string, saved: SavedVariable, scalarLegacy = false): Promise<void> {
    const store = requireArrays(state);
    const failures = stateMonitor(state)!.session.scope.failures;
    const owner = ArrayOwner.create(store.owner.ledger, store.owner);
    let holding: ReturnType<ArrayOwner["hold"]> | undefined;
    let binding: IndexedBinding | undefined;
    let primaryPresent = false;
    let primary: unknown;
    const cleanup = async (action: () => void | Promise<void>): Promise<void> => {
      try { await action(); }
      catch (error) {
        if (primaryPresent) failures.push(error);
        else { primaryPresent = true; primary = error; }
      }};
    try {
      holding = store.owner.hold();
      const watch = await store.watch(name, owner, this.signal);
      const tickets = owner.reserve({ generation: true, version: true, epoch: true, slots: 1, metadata: 64, work: 14 });
      const token = await textToken(owner, name, this.signal);
      const admission = owner.reserve({ slots: 1, metadata: 32, work: 5 });
      if (saved.value !== undefined) {
        const held = saved.heldValue;
        if (held?.textBytes !== undefined) owner.reserve({ payload: held.textBytes, metadata: 32, work: 4 });
        else {
          const token = await textToken(owner, held?.value ?? saved.value, this.signal);
          if (held && typeof held.value === "string") held.textBytes = token.bytes;
        }
      }
      if (!watch.valid()) throw new ArrayFailure("stale binding");
      binding = scalarLegacy ? undefined : store.get(name)?.retain();
      typedSavedVariables.set(saved, { owner, binding, tickets, prepared: { name: token, admission, identity: store.bindings.get(name)?.identity }, watch, scalarLegacy });
      tickets.cleanup = () => { typedSavedVariables.delete(saved); };
    } catch (error) {
      primaryPresent = true;
      primary = error;
      await cleanup(() => binding?.release());
      await cleanup(() => owner.close());
    } finally { await cleanup(() => holding?.release()); }
    if (primaryPresent) throw primary;
  }
  async prepareArrayObservers(state: State, owner: ArrayOwner): Promise<void> {
    owner.reserve({ metadata: 128, work: 6 });
    if (localVariableBindings(state).size) for (const frame of state.locals) for (const [name, saved] of frame) {
      // Saved arrays are retained when declared. Unprepared snapshots are scalars,
      // even when a nested local now exposes an array with the same name.
      if (!typedSavedVariables.has(saved)) await this.prepareVariable(state, name, saved, true);
      await owner.ledger.checkpoint(this.signal);
    }
    for (const frame of stateMonitor(state)!.overlayFrames()) for (const [name, record] of frame) {
      const saved = record as SavedVariable;
      if (!saved.superseded && !typedSavedVariables.has(saved)) await this.prepareVariable(state, name, saved, true);
      await owner.ledger.checkpoint(this.signal);
    }
  }
  async discardVariable(saved: SavedVariable): Promise<void> {
    saved.heldValue?.release();
    delete saved.heldValue;
    const typed = typedSavedVariables.get(saved);
    if (!typed) return;
    typedSavedVariables.delete(saved);
    typed.watch.close();
    await typed.binding?.release();
    await typed.owner.close();
  }
  async indexedEnvironment(state: State, env: Readonly<Record<string, string>>): Promise<void> {
    const store = requireArrays(state);
    const operation = ArrayOwner.create(store.owner.ledger, store.owner);
    const holding = store.owner.hold();
    const epoch = stateMonitor(state)!.epoch;
    try {
      const keys = Object.keys(env);
      operation.reserve({ metadata: 128 + keys.length * 64, allocatedSlots: keys.length * 2, work: keys.length * 5 + 8 });
      for (const key of keys) {
        const value = env[key];
        if (key.includes("\0") || key.includes("=") || typeof value !== "string" || value.includes("\0")) throw new TypeError("Invalid invoke environment entry");
        if (state.readonlyVariables?.has(key)) throw new ArrayFailure("readonly environment collision");
      }
      const publications = new Map<string, Admission>();
      for (const key of keys) {
        await textToken(store.owner, key, this.signal);
        await textToken(store.owner, getEnvironmentValue(env, key)!, this.signal);
        publications.set(key, operation.reserve({ generation: true, version: true, epoch: true, work: 8 }));
      }
      const controls = operation.reserve({ epoch: true, work: state.exported.size + keys.length + 5 });
      this.signal.throwIfAborted();
      if (stateMonitor(state)!.epoch !== epoch) throw new ArrayFailure("stale state snapshot");
      stateMonitor(state)!.publish(controls, undefined, () => {
        for (const key of state.exported) delete state.variables[key];
        state.exported = new Set(keys);});
      for (const key of keys) {
        const tickets = publications.get(key)!;
        stateMonitor(state)!.publish(tickets, key, () => {
          void store.remove(key, tickets);
          publishVariable(state, key, getEnvironmentValue(env, key)!);});
      }
    } finally { try { await operation.close(); } finally { holding.release(); } }
  }
  async unsetIndexed(state: State, name: string, index?: ArrayIndex | "members"): Promise<void> {
    const store = requireArrays(state);
    const operation = ArrayOwner.create(store.owner.ledger, store.owner);
    const holding = store.owner.hold();
    let staged: IndexedBinding | undefined;
    try {
      if (state.readonlyVariables?.has(name)) throw new ArrayFailure("readonly binding");
      const watch = await store.watch(name, operation, this.signal);
      const tickets = operation.reserve({ generation: true, version: true, epoch: true, work: 8 });
      const current = store.get(name);
      let maximum = current?.maximum ?? -1;
      if (index !== undefined && current) {
        if (index === "members") {
          staged = IndexedBinding.create(store.owner);
          staged.assigned = current.assigned;
        } else {
          this.signal.throwIfAborted();
          if (!watch.valid()) throw new ArrayFailure("stale binding");
          if (!current.values.has(index)) return;
          await this.prepareArrayObservers(state, operation);
          if (index === current.maximum) {
            maximum = -1;
            for (const key of current.values.keys()) {
              operation.reserve({ work: 2 }).release();
              if (key !== index && key > maximum) maximum = key;
              await operation.ledger.checkpoint(this.signal, 2);
            }
          }
          if (current.references !== 1) staged = await current.copy(this.signal);
        }
      }
      this.signal.throwIfAborted();
      if (state.readonlyVariables?.has(name)) throw new ArrayFailure("readonly binding");
      if (!watch.valid()) throw new ArrayFailure("stale binding");
      let released: Promise<void> | undefined;
      stateMonitor(state)!.publish(tickets, name, () => {
        if (current && index !== undefined && index !== "members") {
          const target = staged ?? current;
          target.remove(index);
          target.maximum = maximum;
          if (staged) released = store.publish(name, staged, tickets);
          else store.revise(name, current, tickets);
        } else if (staged) released = store.publish(name, staged, tickets);
        else if (index === undefined) {
          released = store.remove(name, tickets);
          if (name === "DIRSTACK") state.dirstackDisabled = true;
          delete state.variables[name];
          state.exported.delete(name);
          writableVariableAttributes(state).delete(name);
        } else if (index === 0 || index === "members") {
          delete state.variables[name];
          if (name === "OPTIND") this.syncGetopts(state);
        }});
      staged = undefined;
      watch.close();
      await released;
    } finally { try { await staged?.release(); await operation.close(); } finally { holding.release(); } }
  }
  private assertArrayWritable(state: State, name: string, origin: "assignment" | "declaration" | "dynamic" = "assignment"): void {
    if (origin === "dynamic" || !state.readonlyVariables?.has(name)) return;
    throw new DiscardCommandFailure(name, 1, origin);
  }
  async arrayZero(state: State, name: string, io: IO, expand: () => Promise<ShellValue | undefined>, append = false, freeze = false, origin: "assignment" | "getopts" = "assignment"): Promise<void> {
    const store = requireArrays(state);
    const operation = ArrayOwner.create(store.owner.ledger, store.owner);
    const holding = store.owner.hold();
    const valueAllocation = this.budget.values.scope();
    let staged: IndexedBinding | undefined;
    let retained: IndexedBinding | undefined;
    let token: OwnedText | undefined;
    try {
      const watch = await store.watch(name, operation, this.signal);
      const tickets = operation.reserve({ generation: true, version: true, epoch: true, work: 8 });
      let frozenAttributes: Set<string> | undefined;
      if (freeze) {
        store.owner.reserve({ metadata: state.readonlyVariables ? 32 : 96, slots: 1, work: 5 });
        if (!state.readonlyVariables) frozenAttributes = stateMonitor(state)!.prepareCollection(new Set<string>(), "readonlyVariables");
      }
      const expanded = await expand();
      this.signal.throwIfAborted();
      this.assertArrayWritable(state, name);
      if (!watch.valid()) throw new ArrayFailure("stale binding");
      const current = store.get(name);
      if (!current) throw new ArrayFailure("stale binding");
      retained = current.retain();
      if (current.associative) staged = await current.copy(this.signal);
      const index = staged ? (await staged.keyIndex("0", operation, this.signal, true))! : 0;
      const previous = current.getValue(index) ?? "";
      const integer = state.variableAttributes?.get(name)?.includes("i");
      let value = expanded;
      if (value !== undefined) {
        if (append && !integer) value = typeof previous === "string" && typeof value === "string"
          ? await this.arrayJoin(operation, [previous, value], "") : concatShellValues([previous, value], valueAllocation);
        value = await this.attributeValue(state, name, value, io, "assignment", append ? previous : undefined);
      }
      token = value === undefined ? undefined : await textToken(operation, value, this.signal);
      const supersede = await stateMonitor(state)!.prepareTypedPublication(name, operation, this.signal);
      await this.prepareArrayObservers(state, operation);
      if (!watch.valid()) throw new ArrayFailure("stale binding");
      // The store and this operation own two references; any others need a snapshot.
      if (!staged && current.references > 2) staged = await current.copy(this.signal);
      this.signal.throwIfAborted();
      this.assertArrayWritable(state, name);
      if (!watch.valid()) throw new ArrayFailure("stale binding");
      let released: Promise<void> | undefined;
      stateMonitor(state)!.publish(tickets, name, () => {
        (staged ?? current).insert(index, token);
        token = undefined;
        supersede();
        if (staged) released = store.publish(name, staged, tickets);
        else store.revise(name, current, tickets);
        if (name === "OPTIND" && value !== undefined) publishVariable(state, name, value);
        if (name === "OPTIND" && origin !== "getopts") this.syncGetopts(state);
        if (state.allexport) state.exported.add(name);
        if (freeze) { state.readonlyVariables ??= frozenAttributes!; state.readonlyVariables.add(name); }});
      staged = undefined;
      watch.close();
      await released;
    } finally {
      token?.release();
      try { await staged?.release(); }
      finally {
        try { await retained?.release(); }
        finally { try { await operation.close(); } finally { valueAllocation.close(); holding.release(); } }
      }
    }
  }
  async arrayJoin(owner: ArrayOwner, values: readonly string[], separator: string): Promise<string>;
  async arrayJoin(owner: ArrayOwner, values: readonly ShellValue[], separator: ShellValue): Promise<ShellValue>;
  async arrayJoin(owner: ArrayOwner, values: readonly ShellValue[], separator: ShellValue): Promise<ShellValue> {
    const raw = typeof separator !== "string" || values.some(value => typeof value !== "string");
    let bytes = 0;
    for (const value of values) {
      const length = typeof value === "string" ? value.length : shellValueByteLength(value);
      owner.reserve({ work: length + 1 }).release();
      bytes = exactSum(bytes, shellValueByteLength(value));
      await owner.ledger.checkpoint(this.signal, length + 1);
    }
    bytes = exactSum(bytes, Math.max(0, values.length - 1) * shellValueByteLength(separator));
    owner.reserve({ metadata: exactSum(exactSum(96, values.length * 32), raw ? exactSum(bytes * 2, 64) : 0), payload: bytes, allocatedSlots: values.length * (raw ? 2 : 1), work: values.length * 3 + 7 });
    this.signal.throwIfAborted();
    const allocation = raw ? this.budget.values.scope() : undefined;
    try {
      const result = raw ? concatShellValues(values.flatMap((value, index) => index ? [separator, value] : [value]), allocation) : values.join(separator as string);
      await owner.ledger.checkpoint(this.signal);
      return result;
    } finally { allocation?.close(); }
  }
  private async arrayIndex(binding: IndexedBinding | undefined, index: { decimal: string; source?: string; word?: Word }, state: State, io: IO, owner: ArrayOwner, create: boolean | "builtin" = false, relativeMaximum = binding?.maximum ?? -1): Promise<ArrayIndex | undefined> {
    if (!binding?.associative) {
      if (index.source === "") throw new ArrayFailure("bad array subscript");
      const word = index.word ?? parseArraySubscript(index.source ?? index.decimal, this.budget.parsing, byteLocale(state.variables), state.depth, false, state.extensions?.syntax, !!state.extglob);
      const fast = this.fastValueWord(word, state, io, false, false, false, false);
      const source = fast !== undefined ? shellValueText(fast) : shellValueText(concatShellValues(await this.valueWord(word, state, io, false), io[valueScope]));
      owner.reserve({ work: source.length + 1 }).release();
      let number: bigint;
      try {
        number = await this.arithmeticValue(prepareArithmetic(source || "0", this.budget.parsing), state, io);
      } catch (error) {
        this.rethrowArithmeticControl(error);
        throw new ExpansionFailure(message(error, this.budget.onInternalError), io.diagnosticLine);
      }
      if (number < 0n) number += (BigInt(relativeMaximum) + 1n);
      const maximum = maximumArrayIndex;
      if (number < 0n) throw new NegativeArrayIndexFailure(`index outside 0..${maximum}`);
      if (number > maximum) throw new ArrayFailure(`index outside 0..${maximum}`);
      return arrayIndexValue(number);
    }
    const key = await this.associativeKey(index, state, io, create);
    return key === undefined ? undefined : binding.keyIndex(key, owner, this.signal, create !== false);
  }

  private async associativeKey(index: { decimal: string; source?: string; word?: Word }, state: State, io: IO, create: boolean | "builtin"): Promise<ShellValue | undefined> {
    const word = index.word ?? parseArraySubscript(index.source ?? index.decimal, this.budget.parsing, byteLocale(state.variables), state.depth, false, state.extensions?.syntax, !!state.extglob);
    const fast = this.fastValueWord(word, state, io, false, false, false, false);
    const resolvedValue = fast !== undefined ? fast : await (async () => {
      const fields = await this.valueWord(word, state, io, false);
      return fields.length === 1 ? fields[0]! : concatShellValues(fields, io[valueScope]);
    })();
    if (shellValueByteLength(resolvedValue) === 0) {
      if (create === "builtin") throw new ArrayFailure("empty associative subscript");
      await this.diagnostic(io, "associative array: bad array subscript");
      if (create) throw completedExit(1);
      return undefined;
    }
    return resolvedValue;
  }

  private async writeDirectoryStackEntry(state: State, io: IO, index: ArrayIndex, path: string, origin: "assignment" | "declaration" | "dynamic"): Promise<void> {
    const tail = state.directoryStack;
    if (!tail || typeof index !== "number" || index <= 0 || index >= tail.entries.length) return;
    const work = new DirectoryStackWork("DIRSTACK", this.signal, io.stdout, this.budget);
    try {
      const removedBytes = await work.scan(directoryStackEntry(tail, index - 1)!, "path");
      const addedBytes = await work.scan(path, "path");
      const bytes = tail.bytes - removedBytes + addedBytes;
      if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > this.budget.limits.maxDirectoryStackBytes) work.fail("directory stack byte limit exceeded");
      await work.charge(1);
      await work.flushWork();
      this.assertArrayWritable(state, "DIRSTACK", origin);
      // Detach shared entries only when this state first writes a slot.
      const currentEntries = stateMonitor(state)!.raw.directoryStack!.entries;
      const entries = sharedDirectoryStackEntries.has(currentEntries) ? [...currentEntries] : currentEntries;
      // Publish first so a rejected mutation leaves the slot intact and a
      // successful write invalidates the cached DIRSTACK binding.
      state.directoryStack = { entries, head: tail.head, bytes };
      entries[(tail.head + index) % entries.length] = path;
    } finally { await work.flushWork(); }
  }
  private async expandCompoundEntries(assignment: Extract<ArrayAssignment, { kind: "compound" }>, state: State, io: IO, operation: ArrayOwner, associativePairs: boolean): Promise<Array<{ entry: import("./arrays/syntax.js").ArrayEntry; fields: ShellValue[] }>> {
    const expandedEntries: Array<{ entry: import("./arrays/syntax.js").ArrayEntry; fields: ShellValue[] }> = [];
    if (associativePairs) {
      // The first word selects key/value pairs. Expand each word as a scalar,
      // including words that the parser recognized as [key]=value entries.
      const expandPairWord = (word: Word): Promise<ShellValue[]> => {
        operation.reserve({ metadata: 32 + word.parts.length * 64, slots: word.parts.length + 1, work: word.parts.length + 1 });
        // Pair lists do not expand literal tildes, braces, or pathname globs.
        const parts = word.parts.map(part => part.kind === "text" ? { ...part, quoted: true } : part);
        return this.valueWord({ ...word, parts }, state, io, false);
      };
      for (let index = 0; index < assignment.entries.length; index += 2) {
        const keyEntry = assignment.entries[index]!;
        const valueEntry = assignment.entries[index + 1];
        const keyWord = compoundEntryWords.get(keyEntry) ?? keyEntry.value;
        const valueWord = valueEntry ? compoundEntryWords.get(valueEntry) ?? valueEntry.value : undefined;
        const key = await this.arrayJoin(operation, await expandPairWord(keyWord), " ");
        const fields = valueWord ? await expandPairWord(valueWord) : [""];
        if (shellValueByteLength(key) === 0) {
          await this.diagnostic(io, "associative array: bad array subscript");
          continue;
        }
        operation.reserve({ metadata: 160, slots: 4, work: 4 });
        const part: WordPart = { kind: "text", value: shellValueText(key), quoted: true };
        if (typeof key !== "string") invokedValues.set(part, key);
        expandedEntries.push({ entry: {
          index: { decimal: part.value, source: part.value, word: { offset: keyWord.offset, parts: [part] } },
          value: valueWord ?? keyWord,
        }, fields });
      }
    } else for (const entry of assignment.entries) {
      const original = compoundEntryWords.get(entry);
      let expandedEntry = false;
      if (entry.index && original && state.braceexpand !== false && original.parts.some(part => part.kind === "text" && !part.quoted && part.value.includes("{"))) {
        for await (const expanded of expandBraces(original, this.budget, this.signal)) {
          if (expanded === original) break;
          expandedEntry = true;
          const fields = await this.valueWord(expanded, state, io, true, false, false, false, undefined, false, false);
          operation.reserve({ metadata: 32, slots: 1, work: 1 });
          expandedEntries.push({ entry: { value: expanded }, fields });
        }
      }
      if (expandedEntry) continue;
      const fields = await this.valueWord(entry.value, state, io, entry.index === undefined, false, false, false, undefined, false, entry.index === undefined, entry.index === undefined ? undefined : 0);
      operation.reserve({ metadata: 32, slots: 1, work: 1 });
      expandedEntries.push({ entry, fields });
    }
    return expandedEntries;
  }
  tryFastArrayAssignmentSync(..._args: any[]): boolean { return false; }
  async arrayAssignment(assignment: ArrayAssignment, state: State, io: IO, declaration?: "readonly", origin: "assignment" | "declaration" | "local" | "printf" | "read" | "dynamic" = "assignment", associative?: boolean, skipSyncFastPath = false): Promise<void> {
    const dynamic = origin === "dynamic";
    if (dynamic) skipSyncFastPath = true;
    const local = origin === "local";
    if (origin === "local") { origin = "declaration"; skipSyncFastPath = true; }
    const printf = origin === "printf";
    const builtin = printf || origin === "read";
    if (origin === "printf" || origin === "read") origin = "assignment";
    if (!skipSyncFastPath && this.tryFastArrayAssignmentSync(assignment, state, io, io.diagnosticLine, declaration, associative, false)) return;
    if (!declaration && !skipSyncFastPath) {
      const m = stateMonitor(state);
      const ck = m?.store?.owner.ledger.checkpoint(this.signal, 8);
      if (ck) await ck;
      if (this.tryFastArrayAssignmentSync(assignment, state, io, io.diagnosticLine, declaration, associative, true)) return;
    }
    const name = assignment.name;
    this.signal.throwIfAborted();
    if (state.readonlyVariables?.has(name) && arrayStore(state)?.get(name)?.associative) { await this.diagnostic(io, `${name}: readonly variable`); throw completedExit(1); }
    this.assertArrayWritable(state, name, origin);
    if (assignment.kind === "compound" && state.variableAttributes?.get(name)?.includes("n") && !state.variables[name]) {
      writableVariableAttributes(state).set(name, state.variableAttributes.get(name)!.split("n").join(""));
      if (origin === "assignment") await this.diagnostic(io, `warning: ${name}: removing nameref attribute`);
    }
    if (controlNames.has(name) && !(printf && (name === "IFS" || name === "OPTIND"))) throw new ArrayFailure("control binding cannot be indexed");
    const store = requireArrays(state);
    const operation = ArrayOwner.create(store.owner.ledger, store.owner);
    const holding = store.owner.hold();
    let staged: IndexedBinding | undefined;
    try {
      if (name === "BASH_SOURCE") {
        if (assignment.kind === "compound") throw completedExit(1, state.subshellEnvironment ? "exit" : "discard");
        // Bash evaluates indexed writes but keeps the source stack owned by call frames.
        await this.valueWord(assignment.value, state, io, false, false, false, false, undefined, false, false, 0);
        await this.arrayIndex(undefined, assignment.index, state, io, operation, true, (state.sourceNames?.length ?? 0) - 1);
        return;
      }
      if (name === "DIRSTACK" && !state.dirstackDisabled && assignment.kind === "element") {
        const fields = await this.valueWord(assignment.value, state, io, false, false, false, false, undefined, false, false, 0);
        const index = (await this.arrayIndex(undefined, assignment.index, state, io, operation, true, (state.directoryStack?.entries.length ?? 1) - 1))!;
        const tail = state.directoryStack;
        // Bash only replaces saved directories; assigning index zero never changes cwd.
        if (!tail || typeof index !== "number" || index === 0 || index >= tail.entries.length) return;
        const previous = assignment.append ? directoryStackEntry(tail, index - 1)! : undefined;
        let value = concatShellValues(fields, io[valueScope]);
        if (previous !== undefined && !state.variableAttributes?.get(name)?.includes("i")) value = await this.arrayJoin(operation, [previous, value], "");
        value = await this.attributeValue(state, name, value, io, "assignment", previous);
        await this.writeDirectoryStackEntry(state, io, index, shellValueText(value), origin);
        if (declaration) { state.readonlyVariables ??= new Set(); state.readonlyVariables.add(name); }
        return;
      }
      // A new local chooses its own kind, while initializer words still read
      // the caller until the local binding is published.
      let current = local ? undefined : store.get(name);
      if (associative !== undefined && current && current.associative !== associative) throw new ArrayFailure("cannot convert array kind");
      const isAssociative = associative ?? current?.associative;
      const associativePairs = isAssociative && assignment.kind === "compound" && assignment.entries.length > 0 && !assignment.entries[0]!.index;
      let initialMaximum = local ? -1 : current?.maximum ?? (state.variables[name] === undefined ? -1 : 0);
      let selectedIndex: ArrayIndex | undefined;
      let selectedKey: ShellValue | undefined;
      let planned: ArrayIndex | null = assignment.append && assignment.kind === "compound" ? arrayIndexValue(BigInt(initialMaximum) + 1n) : 0;
      if (assignment.kind === "element") {
        operation.reserve({ work: assignment.index.decimal.length + 1 }).release();
      } else for (const entry of assignment.entries) {
        if (isAssociative && !associativePairs && !entry.index) {
          const error = new ArrayFailure("associative compound entry requires a subscript");
          if (origin === "assignment") throw new FatalCommandFailure(error.message, 1);
          throw error;
        }
        operation.reserve({ work: entry.value.parts.length + (entry.index?.decimal.length ?? 0) + 2 }).release();
        if (entry.index) {
          const index = numericIndex(entry.index);
          planned = !isAssociative && index !== undefined ? arrayIndexValue(BigInt(index) + 1n) : null;
        } else {
          const quotedScalar = (part: WordPart): boolean => {
            const selector = getArraySelector(part);
            return part.quoted && !(part.kind === "variable" && (part.name === "@" || selector && selector.kind !== "element" && selector.separator === "@"));};
          const certain = entry.value.parts.every(part => part.kind === "text" ? part.quoted || !/[*?[]/u.test(part.value) : quotedScalar(part));
          const demanded = entry.value.parts.some(part => part.kind === "text" ? part.quoted || part.value.length > 0 : quotedScalar(part));
          if (demanded && planned !== null && planned > maximumArrayIndex) throw new ArrayFailure("index outside 0..9223372036854775807");
          if (certain && planned !== null) planned = arrayIndexValue(BigInt(planned) + 1n); else planned = null;
        }
        await operation.ledger.checkpoint(this.signal, entry.value.parts.length + 2);
      }
      // Associative appends publish each entry before expanding the next one.
      // Keep pair-list syntax even when a later key looks like [key]=value.
      const entryWidth = associativePairs ? 2 : 1;
      if (isAssociative && assignment.kind === "compound" && assignment.append && assignment.entries.length > entryWidth) {
        for (let index = 0; index < assignment.entries.length; index += entryWidth) {
          operation.reserve({ metadata: 32 + entryWidth * 64, slots: entryWidth + 1, work: entryWidth + 1 });
          const entries = assignment.entries.slice(index, index + entryWidth);
          await this.arrayAssignment({ ...assignment, entries: associativePairs
            ? entries.map(entry => ({ value: compoundEntryWords.get(entry) ?? entry.value })) : entries },
          state, io, index + entryWidth >= assignment.entries.length ? declaration : undefined, origin, associative, true);
        }
        return;
      }
      // Word expansion can mutate this binding. Finish it before taking the
      // publication snapshot, and choose the append cursor from the new maximum.
      let expandedEntries: Array<{ entry: import("./arrays/syntax.js").ArrayEntry; fields: ShellValue[] }> = [];
      let elementFields: ShellValue[] | undefined;
      let attributedElement: ShellValue | undefined;
      if (assignment.kind === "element") {
        elementFields = await this.valueWord(assignment.value, state, io, false, false, false, false, undefined, false, false, 0);
        // Expand the value before evaluating a potentially side-effecting subscript.
        current = store.get(name);
        if (!(associative ?? current?.associative)) selectedIndex = await this.arrayIndex(current, assignment.index, state, io, operation, true, current?.maximum ?? (state.variables[name] === undefined ? -1 : 0));
        else {
          selectedKey = await this.associativeKey(assignment.index, state, io, builtin ? "builtin" : true);
        }
        if ((selectedIndex !== undefined || selectedKey !== undefined) && state.variableAttributes?.get(name)?.includes("i")) {
          // Key expansion and integer conversion can change this table. Resolve
          // the previous value now, but choose the publication slot afterward.
          const binding = store.get(name);
          const previousIndex = selectedKey === undefined ? selectedIndex
            : assignment.append ? await binding?.keyIndex(selectedKey, operation, this.signal) : undefined;
          const previous = assignment.append ? binding?.getValue(previousIndex ?? -1)
            ?? (selectedKey === undefined && selectedIndex === 0 ? state.variables[name] : undefined) ?? "" : undefined;
          attributedElement = await this.attributeValue(state, name, concatShellValues(elementFields, io[valueScope]), io, "assignment", previous);
        }
      } else {
        expandedEntries = await this.expandCompoundEntries(assignment, state, io, operation, !!associativePairs);
      }
      if (name === "DIRSTACK" && !state.dirstackDisabled && !local && !dynamic && assignment.kind === "compound") {
        // Compound writes expand against the original stack and replace only
        // explicitly supplied saved slots. Neither replacement nor append grows it.
        const length = state.directoryStack?.entries.length ?? 1;
        const maximum = assignment.append ? length - 1 : -1;
        let cursor: ArrayIndex = assignment.append ? length : 0;
        staged = IndexedBinding.create(operation);
        for (const { entry, fields } of expandedEntries) {
          if (entry.index) cursor = (await this.arrayIndex(undefined, entry.index, state, io, operation, true, maximum))!;
          const values = entry.index ? [concatShellValues(fields, io[valueScope])] : fields;
          for (let value of values) {
            if (typeof cursor === "number" && cursor > 0 && cursor < length) {
              const previous = assignment.append && entry.append ? directoryStackEntry(state.directoryStack!, cursor - 1)! : undefined;
              if (previous !== undefined && !state.variableAttributes?.get(name)?.includes("i")) value = await this.arrayJoin(operation, [previous, value], "");
              value = await this.attributeValue(state, name, value, io, "assignment", previous);
              const token = await valueToken(staged.owner, value, this.signal);
              try { staged.insert(cursor, token); } catch (error) { token.release(); throw error; }
            }
            cursor = arrayIndexValue(BigInt(cursor) + 1n);
          }
        }
        for (const [index, entry] of staged.values) await this.writeDirectoryStackEntry(state, io, index, entry.text!.value, origin);
        if (declaration) { state.readonlyVariables ??= new Set(); state.readonlyVariables.add(name); }
        return;
      }
      current = local ? undefined : store.get(name);
      initialMaximum = local ? -1 : current?.maximum ?? (state.variables[name] === undefined ? -1 : 0);
      const replacingAssociative = isAssociative && assignment.kind === "compound" && !assignment.append;
      // Indexed replacements and appends observe each preceding arithmetic write.
      // Associative replacements evaluate against the original binding.
      // Expand words against the original binding first, then use ordinary element
      // assignment publication so arithmetic reads the current array, not a draft.
      if (assignment.kind === "compound" && !replacingAssociative && expandedEntries.length > 0
        && (state.variableAttributes?.get(name)?.includes("i")
          || !isAssociative && expandedEntries.some(({ entry }) => entry.index && numericIndex(entry.index) === undefined))) {
        let cursor = assignment.append ? arrayIndexValue(BigInt(initialMaximum) + 1n) : 0;
        if (!assignment.append) await this.arrayAssignment({ ...assignment, entries: [] }, state, io, undefined, local ? "local" : origin, associative, true);
        for (const { entry, fields } of expandedEntries) {
          const values = entry.index ? [concatShellValues(fields, io[valueScope])] : fields;
          for (const value of values) {
            const binding = store.get(name);
            const index = entry.index && !isAssociative
              ? (await this.arrayIndex(binding, entry.index, state, io, operation, true, binding?.maximum ?? (state.variables[name] === undefined ? -1 : 0)))! : cursor;
            if (index > maximumArrayIndex) throw new ArrayFailure("index outside 0..9223372036854775807");
            const part: WordPart = { kind: "text", value: shellValueText(value), quoted: true };
            if (typeof value !== "string") invokedValues.set(part, value);
            await this.arrayAssignment({ kind: "element", name, append: entry.append ?? false,
              index: isAssociative ? entry.index! : { decimal: String(index) }, value: { offset: entry.value.offset, parts: [part] } },
            state, io, undefined, origin, associative, true);
            cursor = arrayIndexValue(BigInt(index) + 1n);
          }
        }
        if (declaration) await this.arrayAssignment({ ...assignment, append: true, entries: [] }, state, io, declaration, origin, associative, true);
        return;
      }
      this.assertArrayWritable(state, name, origin);
      const watch = await store.watch(name, operation, this.signal);
      const supersede = await stateMonitor(state)!.prepareTypedPublication(name, operation, this.signal);
      await this.prepareArrayObservers(state, operation);
      const tickets = operation.reserve({ generation: true, version: true, epoch: true, work: 8 });
      let frozenAttributes: Set<string> | undefined;
      if (declaration && !state.readonlyVariables?.has(name)) {
        store.owner.reserve({ metadata: state.readonlyVariables ? 32 : 96, slots: 1, work: 5 });
        if (!state.readonlyVariables) frozenAttributes = stateMonitor(state)!.prepareCollection(new Set<string>(), "readonlyVariables");
      }
      const prepared = await store.prepareName(name, operation, this.signal);
      const preserve = assignment.kind === "element" || assignment.append;
      // Stage only changed cells when observers leave the binding unshared.
      // Indexed values have already expanded against the original array;
      // dynamic subscripts use element publication above.
      // Associative appends reach here one entry at a time; stage its key too.
      // Case conversion can run while staging; only integer conversion can
      // evaluate shell expressions and must finish before choosing the binding.
      const canReviseInPlace = current?.references === 1 && !controlNames.has(name)
        && (assignment.kind === "compound"
          ? assignment.append && (current.associative
            ? !state.variableAttributes?.get(name)?.includes("i") && expandedEntries.length === 1 && !!expandedEntries[0]!.entry.index
            : !state.variableAttributes?.get(name)?.includes("i") && expandedEntries.every(({ entry }) => !entry.index || numericIndex(entry.index) !== undefined))
          : (current.associative ? selectedKey !== undefined : selectedIndex !== undefined)
            && (!state.variableAttributes?.get(name)?.includes("i") || attributedElement !== undefined));
      const pendingInPlace = new Map<ArrayIndex, { token: import("./arrays/bindings.js").OwnedText; slot: Admission }>();
      const pendingKeys: Array<{
        identity: string;
        index: ArrayIndex;
        text: import("./arrays/bindings.js").OwnedText;
        admission: Admission;
      }> = [];
      try {
        staged = canReviseInPlace ? undefined : preserve && current ? await current.copy(this.signal) : IndexedBinding.create(store.owner, isAssociative);
        if (preserve && !current && state.variables[name] !== undefined) {
          const token = await textToken(staged!.owner, stateMonitor(state)?.values.get(name, state.variables[name]!) ?? state.variables[name]!, this.signal);
          try {
            const index = isAssociative ? (await staged!.keyIndex("0", operation, this.signal, true))! : 0;
            staged!.insert(index, token);
          } catch (error) { token.release(); throw error; }
        }
        let writes = 0;
        let cursor = assignment.append && assignment.kind === "compound" ? arrayIndexValue(BigInt(initialMaximum) + 1n) : 0;
        const targetBinding = canReviseInPlace ? current! : staged!;
        const insert = async (index: ArrayIndex, value: ShellValue, append = false) => {
          if (index > maximumArrayIndex) throw new ArrayFailure("index outside 0..9223372036854775807");
          const previousBinding = replacingAssociative ? current : targetBinding;
          const previousIndex = replacingAssociative
            ? current?.keys.get(targetBinding.keyByIndex.get(index)!)?.index : index;
          const previous = append ? pendingInPlace.get(index)?.token.shellValue ?? previousBinding?.getValue(previousIndex ?? -1) ?? "" : undefined;
          if (append && !state.variableAttributes?.get(name)?.includes("i")) value = await join([previous!, value]);
          if (attributedElement !== undefined) value = attributedElement;
          else if (state.variableAttributes?.get(name)) value = await this.attributeValue(state, name, value, io, "assignment", previous); else if (shellValueByteLength(value) > this.budget.limits.maxExpansionBytes) this.budget.fail("maxExpansionBytes");
          const token = await valueToken(targetBinding.owner, value, this.signal);
          if (canReviseInPlace) {
            let slot: Admission | undefined;
            try {
              slot = targetBinding.owner.reserve({ slots: 1, metadata: 32, work: 5 });
              targetBinding.owner.share(token.admission);
              const previous = pendingInPlace.get(index);
              pendingInPlace.set(index, { token, slot });
              previous?.slot.release();
              previous?.token.release();
            } catch (error) {
              slot?.release();
              token.release();
              throw error;
            }
          } else {
            try { staged!.insert(index, token); } catch (error) { token.release(); throw error; }
          }
          writes++;};
        const join = async (values: readonly ShellValue[]): Promise<ShellValue> => values.every(value => typeof value === "string")
          ? this.arrayJoin(operation, values as readonly string[], "") : concatShellValues(values, io[valueScope]);
        if (assignment.kind === "element") {
          let index: ArrayIndex;
          if (selectedIndex !== undefined) index = selectedIndex;
          else if (selectedKey !== undefined) {
            if (canReviseInPlace) {
              const stagedKey = await targetBinding.stageKeyIndex(selectedKey, operation, this.signal);
              if (stagedKey.pendingKey) pendingKeys.push(stagedKey.pendingKey);
              index = stagedKey.index;
            } else index = (await targetBinding.keyIndex(selectedKey, operation, this.signal, true))!;
          } else index = (await this.arrayIndex(targetBinding, assignment.index, state, io, operation, builtin ? "builtin" : true))!;
          const value = await join(elementFields!);
          // Expansion can initialize the unset target as a scalar. Preserve that
          // value when promoting it to an indexed binding.
          if (!current && state.variables[name] !== undefined && (index !== 0 || assignment.append)) {
            const scalar = stateMonitor(state)?.values.get(name, state.variables[name]!) ?? state.variables[name]!;
            const token = await valueToken(targetBinding.owner, scalar, this.signal);
            try { targetBinding.insert(0, token); } catch (error) { token.release(); throw error; }
          }
          await insert(index, value, assignment.append);
        } else for (const { entry, fields } of expandedEntries) {
          let index: ArrayIndex | undefined;
          if (entry.index) {
            if (canReviseInPlace && targetBinding.associative) {
              const key = (await this.associativeKey(entry.index, state, io, true))!;
              const stagedKey = await targetBinding.stageKeyIndex(key, operation, this.signal);
              if (stagedKey.pendingKey) pendingKeys.push(stagedKey.pendingKey);
              index = stagedKey.index;
            } else index = await this.arrayIndex(targetBinding, entry.index, state, io, operation, true);
          }
          if (index !== undefined) {
            const value = await join(fields);
            await insert(index, value, entry.append);
            cursor = arrayIndexValue(BigInt(index) + 1n);
          } else for (const value of fields) {
            if (!canReviseInPlace && !state.variableAttributes?.get(name) && typeof value === "string" && value.length <= 64 && cursor <= maximumArrayIndex && shellValueByteLength(value) <= this.budget.limits.maxExpansionBytes) {
              const fastTok = tryTextTokenSync(targetBinding.owner, value, this.signal);
              if (fastTok) {
                try { staged!.insert(cursor, fastTok); } catch (error) { fastTok.release(); throw error; }
                writes++;
                cursor = arrayIndexValue(BigInt(cursor) + 1n);
                continue;
              }
            }
            await insert(cursor, value);
            cursor = arrayIndexValue(BigInt(cursor) + 1n);
          }
        }
        this.signal.throwIfAborted();
        this.assertArrayWritable(state, name, origin);
        const scalarInitialized = assignment.kind === "element" && !current && !store.get(name)
          && state.variables[name] !== undefined && watch.watch.typedVersion === watch.typedVersion;
        if ((!watch.valid() && !scalarInitialized) || (canReviseInPlace && (store.get(name) !== current || current!.references !== 1))) throw new ArrayFailure("stale binding");
        if (canReviseInPlace) {
          stateMonitor(state)!.publish(tickets, name, () => {
            supersede();
            delete state.variables[name];
            for (const keyItem of pendingKeys) {
              current!.commitStagedKey(keyItem);
            }
            pendingKeys.length = 0;
            for (const [index, item] of pendingInPlace) {
              current!.insert(index, item.token, item.slot);
            }
            pendingInPlace.clear();
            current!.assigned = true;
            store.revise(name, current!, tickets);
            if (declaration) { state.readonlyVariables ??= frozenAttributes!; state.readonlyVariables.add(name); }});
        } else {
          staged!.assigned = true;
          if (declaration || !(assignment.kind === "compound" && assignment.append && writes === 0 && current?.assigned)) {
            let released: Promise<void> | undefined;
            stateMonitor(state)!.publish(tickets, name, () => {
              supersede();
              // Preserve the cached IFS join character and getopts index;
              // indexed printf writes only change the visible array elements.
              if (name !== "IFS" && name !== "OPTIND") delete state.variables[name];
              released = store.publish(name, staged!, tickets, prepared);
              if (declaration) { state.readonlyVariables ??= frozenAttributes!; state.readonlyVariables.add(name); }});
            staged = undefined;
            await released;
          }
        }
      } finally {
        for (const keyItem of pendingKeys) {
          keyItem.admission.release();
          keyItem.text.release();
        }
        for (const item of pendingInPlace.values()) {
          item.slot.release();
          item.token.release();
        }
      }
      watch.close();
    } finally { try { await staged?.release(); await operation.close(); } finally { holding.release(); } }
  }
  async run(script: Script, state: State, io: IO): Promise<number> {
    try { return await this.finishShell(state, io, (await this.runUnit(script, state, io)).exitCode); }
    finally {
      try { await closeExecDescriptors(state); }
      finally { await io[invocationScope].cleanup(() => this.releaseCwd(state)); }
    }
  }
  private extensionContext(state: State, io: IO, command = "", args: readonly string[] = [], argumentValues: readonly ShellValue[] = args, signal = AbortSignal.any([this.signal, this.budget.executionCleanup.controller.signal])): ShellExtensionContext {
    const frame = state.extensions!;
    let bindings: ShellExtensionBindings | undefined;
    let input: ShellExtensionInput | undefined;
    const createBindings = this.extensionBindings.bind(this, state, io, command);
    const createInput = this.extensionInput.bind(this, state, io);
    return {
      bufferedFileOutput: this.bufferedFileOutput.bind(this, io),
      get functionTrace() { return state.tracedFunctions?.has(state.functionNames?.[0] ?? "") ?? false; },
      command, args, argumentValues, status: state.status, functionDepth: state.functionDepth, sourceDepth: state.sourceDepth ?? 0, stdin: io.stdin, stdout: io.stdout, stderr: io.stderr, signal, scope: frame, get bindings() { return bindings ??= createBindings(); }, get input() { return input ??= createInput(); }, variable: name => state.variables[name], accountSource: source => this.budget.source(shellValueByteLength(source)), diagnostic: message => this.diagnostic(io, message), evaluate: async (source, options) => {
        this.signal.throwIfAborted();
        if (state.depth >= this.budget.limits.maxSubstitutionDepth) this.budget.fail("maxSubstitutionDepth");
        this.budget.source(shellValueByteLength(source));
        const byteSource = typeof source !== "string";
        const text = byteSource ? latin1Text(shellValueBytes(source)) : source;
        const restoration = stateMonitor(state)?.restoration(true);
        try {
          state.depth++;
          return await this.runCurrentText(text, state, { ...io, diagnosticOffset: (io.diagnosticLine ?? 1) - 1 }, false, options?.name === undefined ? undefined : `${io.scriptName ?? "shell"}: ${options.name}`, byteSource, false);
        } finally {
          if (restoration) restoration.apply(() => { state.depth--; });
          else state.depth--;
        }
      }, registerCleanup: cleanup => {
        let completion: Promise<void> | undefined;
        const close = (): Promise<void> => completion ??= Promise.resolve().then(cleanup);
        frame.cleanup.push(close);
        io[invocationScope].register(close);
      }, registerExecutionCleanup: cleanup => {
        this.budget.executionCleanup.register(cleanup);
        return AbortSignal.any([this.commandSignal, this.budget.signal, this.budget.executionCleanup.controller.signal]);
      }, interruptWait: status => {
        validateExitCode(status);
        return !signal.aborted && (frame.waiting?.(status) ?? false);
      }, waitInterruptibly: async operation => {
        signal.throwIfAborted();
        const scope = io[invocationScope];
        scope.assertOpen();
        if (typeof operation !== "function") throw new TypeError("Cooperative wait requires a callable operation");
        if (frame.waiting) throw new Error("A cooperative wait is already active in this shell scope");
        const controller = new AbortController();
        const reason = Object.freeze({});
        let interruption: { status: number } | undefined;
        const interrupt = (status: number): boolean => {
          if (interruption || signal.aborted || scope.signal.aborted) return false;
          interruption = { status };
          controller.abort(reason);
          return true;};
        const close = (): void => { if (frame.waiting === interrupt) delete frame.waiting; };
        scope.register(close);
        frame.waiting = interrupt;
        try {
          const value = await scope.run(() => operation(AbortSignal.any([signal, scope.signal, controller.signal])));
          signal.throwIfAborted();
          return { kind: "completed", value };
        } catch (error) {
          signal.throwIfAborted();
          if (interruption && error === reason) return { kind: "interrupted", status: interruption.status };
          throw error;
        } finally { close(); }
      }, };
  }
  private extensionBindings(state: State, io: IO, command: string): ShellExtensionBindings {
    const scope = io[invocationScope];
    scope.assertOpen();
    const allocation = this.budget.values.scope();
    const references = new Set<() => Promise<void>>();
    scope.register(async () => {
      try { await Promise.all([...references].map(close => close())); }
      finally { allocation.close(); }});
    const assertOpen = (): void => { this.signal.throwIfAborted(); scope.assertOpen(); allocation.assertOpen(); };
    const checkName = (name: string): void => {
      assertOpen();
      if (typeof name !== "string" || !/^[a-zA-Z_][a-zA-Z_0-9]*$/u.test(name)) throw new TypeError("Invalid binding name");};
    const checkIndex = (index: number, maximum: 2147483647 | 4294967295 = 2147483647): void => {
      if (!Number.isSafeInteger(index) || index < 0 || index > maximum) throw new RangeError(`Binding index outside 0..${maximum}`);};
    const retain = (value: ShellValue | undefined): ShellValue | undefined => {
      if (value !== undefined && typeof value !== "string") allocation.hold(value);
      return value;};
    return Object.freeze({
      describe: (name: string) => {
        checkName(name);
        const resolved = variableTarget(this.referenceName(state, name))?.name ?? name;
        const binding = arrayStore(state)?.get(resolved);
        const kind = binding ? binding.associative ? "associative" : "indexed" : state.variables[resolved] === undefined ? "unset" : "scalar";
        return Object.freeze({ ...(resolved === name ? {} : { name: resolved }), kind, readonly: state.readonlyVariables?.has(resolved) ?? false, exported: state.exported.has(resolved), ...(protectedReadArrays.has(resolved) ? { assignable: false } : {}) });
      }, get: (name: string, index = 0) => {
        checkName(name);
        checkIndex(index, 4294967295);
        const binding = arrayStore(state)?.get(name);
        const scalar = state.variables[name];
        return retain(binding ? binding.getValue(index) : index === 0 && scalar !== undefined ? stateMonitor(state)?.values.get(name, scalar) ?? scalar : undefined);
      }, assign: async (name: string, value: ShellValue) => {
        assertOpen();
        if (typeof name !== "string" || !variableTarget(name)) throw new TypeError("Invalid binding name");
        await scope.run(() => this.assignVariable(state, name, value, io, command === "read" ? "read" : "assignment"));
        assertOpen();
      }, prepareReference: async (reference: ShellValue): Promise<ShellBindingResult<ShellBindingReference>> => {
        assertOpen();
        let owned: ValueScope | undefined;
        let closed = false;
        let completion: Promise<void> | undefined;
        const work = new Set<Promise<unknown>>();
        const close = (): Promise<void> => {
          closed = true;
          return completion ??= Promise.resolve().then(async () => {
            await Promise.allSettled([...work]);
            try { owned?.close(); }
            finally { references.delete(close); }});};
        references.add(close);
        const failure = (value: ShellValue, suffix: string, prefix = ""): ShellBindingResult<never> => {
          const diagnostic = concatShellValues([prefix, value, suffix], allocation);
          allocation.hold(diagnostic);
          return Object.freeze({ ok: false, diagnostic });};
        try {
          owned = this.budget.values.scope();
          owned.hold(reference);
          const text = shellValueText(reference);
          const match = /^([a-zA-Z_][a-zA-Z_0-9]*)(?:\[([^\[\]]+)\])?$/u.exec(text);
          if (!match) {
            const result = failure(reference, "': not a valid identifier", "`");
            await close();
            return result;
          }
          const name = match[1]!;
          const subscript = match[2];
          const reservation = owned.reserve(128 + text.length * 2, 1);
          const run = (action: () => Promise<ShellBindingResult<void>>): Promise<ShellBindingResult<void>> => {
            try {
              assertOpen();
              if (closed) throw new Error("Binding reference is closed");
              if (work.size) throw new Error("Binding reference is busy");
              const pending = scope.run(() => Promise.resolve().then(() => {
                this.signal.throwIfAborted();
                return action();
              }));
              work.add(pending);
              void pending.then(() => { work.delete(pending); }, () => { work.delete(pending); });
              return pending;
            } catch (error) { return Promise.reject(error); }};
          const handle: ShellBindingReference = Object.freeze({
            unbindName: () => run(async () => {
              if (state.readonlyVariables?.has(text)) return failure(reference, ": cannot unset: readonly variable");
              if (arrayStore(state)?.get(text)) await this.unsetIndexed(state, text);
              else this.unsetVariable(state, text);
              return Object.freeze({ ok: true, value: undefined });
            }), assignInteger: (value: number) => run(async () => {
              if (!Number.isSafeInteger(value)) throw new TypeError("Binding integer must be a safe integer");
              if (state.readonlyVariables?.has(name)) return failure(name, ": readonly variable");
              if (subscript === undefined) await this.assignVariable(state, name, String(value), io);
              else {
                const index = literalIndex(subscript, name.length + 1);
                await this.arrayAssignment({
                  kind: "element", name, index, append: false, value: { offset: 0, parts: [{ kind: "text", value: String(value), quoted: true }] }, }, state, io, undefined, "assignment", undefined, true);
              }
              return Object.freeze({ ok: true, value: undefined });
            }), close, });
          reservation.commit(handle);
          return Object.freeze({ ok: true, value: handle });
        } catch (error) {
          try { await close(); }
          catch (cleanup) { scope.failures.push(cleanup); }
          throw error;
        }
      }, openIndexed: async (name: string, options: { readonly clear?: boolean } = {}) => {
        checkName(name);
        name = this.referenceName(state, name);
        if (!isShellIdentifier(name)) throw new PublicDiagnostic(`${command}: \`${name}': not a valid identifier`);
        const clear = options.clear;
        if (clear !== undefined && typeof clear !== "boolean") throw new TypeError("Invalid indexed writer options");
        return this.incrementalIndexed(state, io, name, clear === true);
      }, prepare: async (name: string, options: { readonly kind: "indexed"; readonly clear?: boolean }) => {
        checkName(name);
        if (options.kind !== "indexed" || options.clear !== undefined && typeof options.clear !== "boolean") throw new TypeError("Unsupported binding preparation");
        if (state.readonlyVariables?.has(name)) throw new ArrayFailure("readonly binding");
        if (controlNames.has(name)) throw new ArrayFailure("control binding cannot be indexed");
        if (state.exported.has(name)) throw new ArrayFailure("exported binding cannot be indexed");
        const clear = options.clear === true;
        const store = requireArrays(state);
        let prepared: PreparedBinding | undefined;
        let preparing: Promise<void> | undefined;
        let active: Promise<void> | undefined;
        let closed = false;
        let completion: Promise<void> | undefined;
        const close = (): Promise<void> => {
          closed = true;
          return completion ??= (async () => {
            await Promise.allSettled([preparing, active]);
            await prepared?.close();
          })();};
        scope.register(close);
        const validate = (): void => {
          assertOpen();
          if (closed) throw new ArrayFailure("binding transaction is closed");
          if (state.readonlyVariables?.has(name)) throw new ArrayFailure("readonly binding");
          if (state.exported.has(name)) throw new ArrayFailure("exported binding cannot be indexed");
          prepared!.validate();};
        const run = (action: () => Promise<void>): Promise<void> => {
          try {
            validate();
            if (active) throw new ArrayFailure("binding transaction is busy");
            const work = scope.run(action);
            active = work;
            void work.then(() => { if (active === work) active = undefined; }, () => { if (active === work) active = undefined; });
            return work;
          } catch (error) { return Promise.reject(error); }};
        try {
          preparing = scope.run(async () => {
            prepared = await store.prepare(name, this.signal, !clear);
            validate();
            if (!clear && !store.get(name) && state.variables[name] !== undefined) {
              const value = stateMonitor(state)!.values.get(name, state.variables[name]!);
              const token = await textToken(prepared.binding.owner, value, this.signal);
              try { validate(); prepared.binding.insert(0, token); }
              catch (error) { token.release(); throw error; }
            }
            validate();});
          await preparing;
          return Object.freeze({
            get: (index: number) => { validate(); checkIndex(index); return retain(prepared!.binding.getValue(index)); }, set: (index: number, value: ShellValue) => run(async () => {
              checkIndex(index);
              const token = await textToken(prepared!.binding.owner, value, this.signal);
              try { validate(); prepared!.binding.insert(index, token); }
              catch (error) { token.release(); throw error; }
            }), unset: (index: number) => run(async () => {
              checkIndex(index);
              const binding = prepared!.binding;
              binding.values.get(index)?.slot.release();
              let maximum: ArrayIndex = -1;
              for (const key of binding.values.keys()) {
                if (key > maximum) maximum = key;
                await binding.owner.ledger.checkpoint(this.signal, 2);
                validate();
              }
              binding.maximum = maximum;
            }), commit: () => run(async () => {
              await this.prepareArrayObservers(state, prepared!.binding.owner);
              const supersede = await stateMonitor(state)!.prepareTypedPublication(name, prepared!.binding.owner, this.signal);
              validate();
              let retirement: Promise<void> | undefined;
              stateMonitor(state)!.publish(prepared!.tickets, name, () => {
                supersede();
                delete state.variables[name];
                retirement = prepared!.publish();});
              await retirement;
              this.signal.throwIfAborted();
            }), close, });
        } catch (error) { await close(); throw error; }
      }, });
  }
  private async incrementalIndexed(state: State, io: IO, name: string, clear: boolean): Promise<ShellIndexedWriter & { trySetSync(index: number, value: ShellValue): boolean }> {
    const scope = io[invocationScope];
    scope.assertOpen();
    this.signal.throwIfAborted();
    if (state.readonlyVariables?.has(name)) throw new ArrayFailure("readonly binding");
    if (controlNames.has(name)) throw new ArrayFailure("control binding cannot be indexed");
    const store = requireArrays(state);
    const owner = store.owner;
    const monitor = stateMonitor(state)!;
    let lifetime: ArrayOwner | undefined;
    let holding: Admission | undefined;
    let identity: number | undefined;
    let admittedLocal: SavedVariable | undefined;
    let preparing: Promise<void> | undefined;
    let active: Promise<void> | undefined;
    let closed = false;
    let completion: Promise<void> | undefined;
    const close = (): Promise<void> => {
      closed = true;
      return completion ??= (async () => {
        await Promise.allSettled([preparing, active]);
        try { await lifetime?.close(); }
        finally { holding?.release(); }
      })();};
    scope.register(close);
    const localIdentity = (): SavedVariable | undefined => {
      for (let index = state.locals.length - 1; index >= 0; index--) {
        owner.reserve({ work: 2 }).release();
        const saved = state.locals[index]!.get(name);
        if (saved) return saved;
      }
      return undefined;};
    const validate = (): void => {
      this.signal.throwIfAborted();
      scope.assertOpen();
      if (closed) throw new ArrayFailure("indexed writer is closed");
      owner.assertOpen();
      if (arrayStore(state) !== store || store.owner !== owner || identity !== undefined && store.bindings.get(name)?.identity !== identity) throw new ArrayFailure("incremental target identity changed");
      if (localIdentity() !== admittedLocal) throw new ArrayFailure("incremental target local identity changed");};
    try {
      admittedLocal = localIdentity();
      preparing = scope.run(async () => {
        holding = owner.hold();
        lifetime = ArrayOwner.create(owner.ledger, owner);
        lifetime.reserve({ metadata: 192, work: 12 });
        await textToken(lifetime, name, this.signal);
        const watch = await store.watch(name, lifetime, this.signal);
        try {
          await this.prepareArrayObservers(state, lifetime);
          validate();
          if (state.readonlyVariables?.has(name)) throw new ArrayFailure("readonly binding");
          if (!watch.valid()) throw new ArrayFailure("binding changed during writer admission");
          if (clear || !store.get(name)) {
            const prepared = await store.prepare(name, this.signal, false);
            try {
              if (!clear && state.variables[name] !== undefined) {
                const value = monitor.values.get(name, state.variables[name]!);
                const token = await textToken(prepared.binding.owner, value, this.signal);
                try { prepared.validate(); prepared.binding.insert(0, token); }
                catch (error) { token.release(); throw error; }
              }
              validate();
              if (state.readonlyVariables?.has(name)) throw new ArrayFailure("readonly binding");
              if (!watch.valid()) throw new ArrayFailure("binding changed during writer admission");
              prepared.validate();
              // Clearing an indexed destination is an assignment even without elements.
              if (clear) prepared.binding.assigned = true;
              let retirement: Promise<void> | undefined;
              monitor.publish(prepared.tickets, name, () => {
                delete state.variables[name];
                retirement = prepared.publish();});
              await retirement;
            } finally { await prepared.close(); }
          }
          identity = store.bindings.get(name)?.identity;
          if (identity === undefined) throw new ArrayFailure("incremental target is not indexed");
          validate();
        } finally { watch.close(); }});
      await preparing;
    } catch (error) {
      try { await close(); } catch (cleanup) { scope.failures.push(cleanup); }
      throw error;
    }
    const insertSync = (index: number, value: ShellValue): boolean => {
      const current = store.get(name);
      if (!current || current.associative || current.references !== 1 || state.locals.length !== 0 || monitor.hasAnyOverlays() || store.watches.size !== 0) return false;
      const token = tryTextTokenSync(current.owner, value, this.signal);
      if (!token) return false;
      try {
        const tickets = current.owner.ledger.charge({ generation: true, version: true, epoch: true, metadata: 128, work: 14 });
        monitor.publish(tickets, name, () => {
          current.insert(index, token);
          store.revise(name, current, tickets);});
        return true;
      } catch (error) {
        token.release();
        throw error;
      }
    };
    return Object.freeze({
      trySetSync: (index: number, value: ShellValue): boolean => {
        validate();
        if (!Number.isSafeInteger(index) || index < 0 || index > 4294967295) throw new ArrayFailure("index outside 0..4294967295");
        if (active || state.variableAttributes?.get(name)) return false;
        return insertSync(index, value);
      },
      set: (index: number, value: ShellValue): Promise<void> => {
        try {
          validate();
          if (!Number.isSafeInteger(index) || index < 0 || index > 4294967295) throw new ArrayFailure("index outside 0..4294967295");
          if (active) throw new ArrayFailure("indexed writer is busy");
          const work = scope.run(async () => {
            await resolvedVoid;
            if (state.variableAttributes?.get(name)) value = await this.attributeValue(state, name, value, io);
            validate();
            if (insertSync(index, value)) return;
            const current = store.get(name)!;
            const operation = ArrayOwner.create(owner.ledger, lifetime!);
            let retained = false;
            let staged: IndexedBinding | undefined;
            let token: OwnedText | undefined;
            try {
              current.retain();
              retained = true;
              const watch = await store.watch(name, operation, this.signal);
              const tickets = operation.reserve({ generation: true, version: true, epoch: true, work: 8 });
              await this.prepareArrayObservers(state, operation);
              token = await textToken(operation, value, this.signal);
              validate();
              if (!watch.valid() || store.get(name) !== current) throw new ArrayFailure("incremental target changed during write");
              if (current.references > 2) staged = await current.copy(this.signal);
              validate();
              if (!watch.valid() || store.get(name) !== current) throw new ArrayFailure("incremental target changed during write");
              const target = staged ?? current;
              let retirement: Promise<void> | undefined;
              monitor.publish(tickets, name, () => {
                target.insert(index, token!);
                token = undefined;
                if (staged) retirement = store.publish(name, staged, tickets);
                else store.revise(name, current, tickets);});
              staged = undefined;
              watch.close();
              await retirement;
              this.signal.throwIfAborted();
            } finally {
              token?.release();
              try { await staged?.release(); }
              finally {
                try { if (retained) await current.release(); }
                finally { await operation.close(); }
              }
            }});
          active = work;
          void work.then(() => { if (active === work) active = undefined; }, () => { if (active === work) active = undefined; });
          return work;
        } catch (error) { return Promise.reject(error); }
      }, close, });
  }
  private extensionInput(state: State, io: IO): ShellExtensionInput {
    const scope = io[invocationScope];
    const assertOpen = (): void => { this.signal.throwIfAborted(); scope.assertOpen(); };
    assertOpen();
    const checkDescriptor = (descriptor: number): void => {
      assertOpen();
      if (!Number.isSafeInteger(descriptor) || descriptor < 0) throw new RangeError("Invalid input descriptor");};
    return Object.freeze({ validateOpen: (descriptor: number): void => {
      checkDescriptor(descriptor);
      const entry = io.descriptors?.get(descriptor);
      const input = entry?.input ?? (!io.descriptors && descriptor === 0 ? io.stdin : undefined);
      const output = entry?.output ?? (!io.descriptors ? descriptor === 1 ? io.stdout : descriptor === 2 ? io.stderr : undefined : undefined);
      if (entry?.closed || (!input || input === closedSource) && (!output || output === closedSink)) throw new FsError("EBADF", { message: "Closed input descriptor" });
    }, observe: (descriptor: number) => {
      checkDescriptor(descriptor);
      const entry = io.descriptors?.get(descriptor);
      const input = entry?.input ?? (!io.descriptors && descriptor === 0 ? io.stdin : undefined);
      const output = entry?.output ?? (!io.descriptors ? descriptor === 1 ? io.stdout : descriptor === 2 ? io.stderr : undefined : undefined);
      if (entry?.closed || (!input || input === closedSource) && (!output || output === closedSink)) throw new FsError("EBADF", { syscall: "observe" });
      const readable = input !== undefined && input !== closedSource;
      if (entry?.pipe) return observeDescriptor(pipeObservation(entry.pipe.endpoint, input instanceof ShellInput ? () => input.probeRead() : undefined), scope, this.budget, this.signal);
      const file = (input instanceof ShellInput ? input.descriptor : undefined) ?? entry?.file;
      const probe = file?.probeRead?.bind(file);
      return observeDescriptor({ readable, async probeRead(signal) {
        signal.throwIfAborted();
        const local = input instanceof ShellInput ? input.probeRead() : undefined;
        if (!file && local) return local;
        const timeout = local?.timeout ?? (file && (await file.fileInfo({ signal }))?.seekable && (await file.getattr({ signal })).type === "file" ? "ignore" : "unknown");
        if (input instanceof ShellInput && input.bufferedBytes > 0) return { readiness: "ready", timeout };
        if (probe) {
          try { return { readiness: await probe({ signal }), timeout }; }
          catch (error) {
            signal.throwIfAborted();
            if (!(error instanceof FsError) || error.code !== "ENOTSUP") throw error;
          }
        }
        if (local) return local;
        return { readiness: timeout === "ignore" ? "ready" : "unknown", timeout };
      } }, scope, this.budget, this.signal);
    }, borrow: (descriptor: number) => {
      checkDescriptor(descriptor);
      io = this.persistentIO(state, io);
      const entry = io.descriptors?.get(descriptor);
      const source = entry?.closed ? undefined : entry?.input ?? (descriptor === 0 && !io.descriptors ? io.stdin : undefined);
      if (!source) throw new FsError("EBADF", { message: "Unreadable input descriptor" });
      if (!(source instanceof ShellInput)) throw new FsError("ENOTSUP", { message: "Input descriptor has no enrolled shared cursor" });
      const resource: { input?: ShellInput } = {};
      let closed = false;
      let completion: Promise<void> | undefined;
      const release = (): Promise<void> => {
        closed = true;
        return completion ??= Promise.resolve().then(() => resource.input?.close());};
      scope.register(release);
      const input = new ShellInput(source, this.budget, this.signal);
      resource.input = input;
      const stdinIsDefault = entry?.stdinIsDefault ?? (descriptor === 0 ? io.stdinIsDefault : undefined);
      return Object.freeze({
        ...(stdinIsDefault === undefined ? {} : { stdinIsDefault }), read: async (raw: boolean, options: { readonly count?: number; readonly delimiter?: number; readonly exact?: boolean; readonly timeoutMs?: number } = {}) => {
          assertOpen();
          if (closed) throw new Error("Input borrow is closed");
          const { count, delimiter, exact, timeoutMs } = options;
          assertOpen();
          if (closed) throw new Error("Input borrow is closed");
          if (typeof raw !== "boolean" || count !== undefined && (!Number.isSafeInteger(count) || count < 0) || delimiter !== undefined && (!Number.isInteger(delimiter) || delimiter < 0 || delimiter > 255) || exact !== undefined && typeof exact !== "boolean" || timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) throw new TypeError("Invalid input read options");
          return scope.run(() => input.line(raw, { ...(count === undefined ? {} : { count }), ...(delimiter === undefined ? {} : { delimiter }), ...(exact === undefined ? {} : { exact }), ...(timeoutMs === undefined ? {} : { timeoutMs }), byteCount: byteLocale(state.variables) }));
        }, record: async (options: { readonly delimiter?: number } = {}) => {
          assertOpen();
          if (closed) throw new Error("Input borrow is closed");
          const { delimiter } = options;
          assertOpen();
          if (closed) throw new Error("Input borrow is closed");
          if (delimiter !== undefined && (!Number.isInteger(delimiter) || delimiter < 0 || delimiter > 255)) throw new TypeError("Invalid input record options");
          return scope.run(() => input.record(delimiter === undefined ? {} : { delimiter }));
        }, tryRecordSync: (options: { readonly delimiter?: number } = {}) => {
          assertOpen();
          if (closed) throw new Error("Input borrow is closed");
          const { delimiter } = options;
          assertOpen();
          if (closed) throw new Error("Input borrow is closed");
          if (delimiter !== undefined && (!Number.isInteger(delimiter) || delimiter < 0 || delimiter > 255)) throw new TypeError("Invalid input record options");
          return input.tryRecordSync(delimiter === undefined ? {} : { delimiter });
        }, readiness: () => {
          assertOpen();
          if (closed) throw new Error("Input borrow is closed");
          return input.readiness();
        }, release, });
    } });
  }
  private async startExtensions(state: State, io: IO): Promise<void> {
    const frame = state.extensions;
    if (!frame || frame.started) return;
    frame.started = true;
    if (frame.isIdleTrapState) return;
    for (const [name, builtin] of frame.builtins) if (shellBuiltinNames.has(name) && builtin.replace !== true) throw new TypeError(`Extension builtin conflicts with existing builtin: ${name}`);
    for (const entry of frame.entries) if (entry.instance.start) await entry.instance.start(this.extensionContext(state, io));
  }
  private tryStartExtensionsSync(state: State): boolean {
    const frame = state.extensions;
    if (!frame || frame.started) return true;
    if (frame.isIdleTrapState) {
      frame.started = true;
      return true;
    }
    return false;
  }
  private async extensionEvent(event: ShellExtensionEvent, state: State, io: IO, status: number, command = ""): Promise<boolean> {
    if (!hasActiveExtensions(state)) return false;
    this.signal.throwIfAborted();
    if (!this.tryStartExtensionsSync(state)) await this.startExtensions(state, io);
    const previous = state.status;
    state.status = status;
    state.extensions.eventDepth = (state.extensions.eventDepth ?? 0) + 1;
    const monitor = stateMonitor(state)!;
    const pipelineStatuses = monitor.lazyPipeStatus;
    const pipelineBinding = monitor.store?.get("PIPESTATUS")?.retain();
    try {
      for (const entry of state.extensions.entries) {
        this.signal.throwIfAborted();
        if (event === "command" && isIdlePortableTrapInstance(entry.instance, event)) continue;
        if (event === "error" && io.errorExtensions && !io.errorExtensions.includes(entry)) continue;
        const handler = entry.instance.event;
        // Portable trap handlers only inspect cancellation. Custom handlers retain
        // separate signals so their abort listeners cannot interfere with each other.
        const signal = handler && portableTrapEvents.has(handler)
          ? this.trapEventSignal ??= AbortSignal.any([this.signal, this.budget.executionCleanup.controller.signal])
          : undefined;
        const result = await handler?.call(entry.instance, event, this.extensionContext(state, io, command, [], [], signal));
        if (result !== undefined) {
          if (event !== "command" || !result || (result.action !== "skip" && result.action !== "return")) throw new TypeError("Invalid extension lifecycle control");
          if (result.action === "return") throw new Flow("return", validateExitCode(result.status), 1, status);
          return true;
        }
      }
      return false;
    } catch (error) {
      // Loop control leaving a substitution's ERR action must retain the failed status.
      if (event === "error" && !state.loopDepth && error instanceof Flow && (error.kind === "break" || error.kind === "continue")) {
        throw completedExit(status, error.kind, error.levels);
      }
      throw error;
    } finally {
      state.extensions.eventDepth!--;
      try {
        if (!this.signal.aborted) {
          state.status = previous;
          if (pipelineStatuses) {
            await publishPipelineStatus(state, pipelineStatuses, this.signal, io[invocationScope]);
          } else if (pipelineBinding) {
            const store = monitor.activate(true);
            const owner = monitor.internalOwner();
            const tickets = owner.charge({ generation: true, version: true, epoch: true, work: 8 });
            const prepared = store.prepareExistingName("PIPESTATUS", 10, owner, this.signal);
            let released: Promise<void> | undefined;
            monitor.publish(tickets, "PIPESTATUS", () => {
              delete state.variables.PIPESTATUS;
              released = store.publish("PIPESTATUS", pipelineBinding.retain(), tickets, prepared, false, owner);
            });
            await released;
          }
        }
      } finally { await pipelineBinding?.release(); }
    }
  }
  private async extensionCheckpoint(point: ShellExecutionCheckpoint, state: State, io: IO): Promise<void> {
    try {
      for (const checkpoint of state.extensions!.checkpoints) {
        await io[invocationScope].run(() => Promise.resolve().then(async () => {
          const context = this.extensionContext(state, io);
          context.signal.throwIfAborted();
          await checkpoint(point, context);
          context.signal.throwIfAborted();
        }));
      }
    } catch (reason) {
      this.signal.throwIfAborted();
      if (reason instanceof Flow) throw reason;
      throw new ExtensionCheckpointFailure(reason);
    }
  }
  private async beginShellExit(state: State, io: IO, status: number): Promise<number> {
    const frame = state.extensions;
    if (!frame || frame.exiting) return status;
    if (frame.exitStatus !== undefined) return frame.exitStatus;
    this.signal.throwIfAborted();
    if (!hasActiveExtensions(state)) {
      frame.exitStatus = status;
      return status;
    }
    state = trackState(state, this.budget, io[invocationScope]);
    frame.exiting = true;
    frame.exitStatus = status;
    try {
      try { await this.extensionEvent("exit", state, io, status); }
      catch (error) { if (error instanceof Flow && (error.kind === "exit" || error.kind === "return") && !(error instanceof ExtensionCheckpointFailure)) { if (!error.expansionFailure) status = error.status; } else throw error; }
      this.signal.throwIfAborted();
    } catch (reason) { extensionExitFailures.set(frame, { reason }); }
    finally { frame.exiting = false; }
    frame.exitStatus = status;
    return status;
  }
  tryResetWarmInvocation(_state: State, _expectedCwd: string): boolean { return false; }
  tryFinishShellSync(state: State): boolean {
    const frame = state.extensions;
    if (!frame || frame.exiting) return true;
    if (!hasActiveExtensions(state) && frame.cleanup.length === 0) {
      frame.exiting = true;
      this.signal.throwIfAborted();
      return true;
    }
    return false;
  }
  private releaseExtensionsSyncIfEmpty(state: State): boolean {
    if (!state.extensions?.cleanup.length) {
      this.signal.throwIfAborted();
      return true;
    }
    return false;
  }
  async finishShell(state: State, io: IO, status: number): Promise<number> {
    if (this.tryFinishShellSync(state)) return status;
    const frame = state.extensions;
    if (!frame || frame.exiting) return status;
    let failure: { reason: unknown } | undefined;
    try {
      status = await this.beginShellExit(state, io, status);
      failure = extensionExitFailures.get(frame);
    } catch (reason) { failure = { reason }; }
    try { await this.releaseExtensions(state); }
    catch (cleanup) {
      this.signal.throwIfAborted();
      if (failure?.reason instanceof ExtensionCheckpointFailure) io[invocationScope].failures.push(cleanup);
      else {
        if (failure) throw new AggregateError([failure.reason, cleanup], "Shell completion and extension cleanup failed");
        throw cleanup;
      }
    }
    this.signal.throwIfAborted();
    if (failure) throw failure.reason instanceof ExtensionCheckpointFailure && !state.isolated ? failure.reason.reason : failure.reason;
    return status;
  }
  private async releaseExtensions(state: State): Promise<void> {
    if (!state.extensions?.cleanup.length) {
      this.signal.throwIfAborted();
      return;
    }
    const cleanup = await Promise.allSettled(state.extensions.cleanup.map(close => close()));
    this.signal.throwIfAborted();
    throwCleanupFailures(cleanup.filter(result => result.status === "rejected").map(result => result.reason));
  }
  private async finishReturn(event: "function-return" | "source-return", state: State, io: IO, status: number, previous = status): Promise<number> {
    while (true) {
      try { await this.extensionEvent(event, state, io, previous); return status; }
      catch (error) {
        if (error instanceof ExtensionCheckpointFailure) throw error;
        if (error instanceof Flow && error.kind === "return" && event === "function-return") { status = error.status; previous = error.previousStatus ?? status; continue; }
        if (error instanceof Flow && error.kind === "exit") throw new Flow("exit", await this.beginShellExit(state, io, error.status), 1, error.previousStatus);
        throw error;
      }
    }
  }
  runUnit(script: Script, state: State, io: IO): { exitCode: number; terminated: boolean } | Promise<{ exitCode: number; terminated: boolean }> {
    if (state.noexec) return SYNC_UNIT_ZERO;
    const monitor = ensureStateMonitor(state, this.budget, io[invocationScope]);
    if (this.tryStartExtensionsSync(state)) {
      if (state.extensions?.syntax.indexedDeclarations?.includes("readonly")) io.assignmentDiagnosticContext ??= { name: undefined };
      try {
        for (let listIndex = 0; listIndex < script.lists.length; listIndex++) {
          const list = script.lists[listIndex]!;
          if (list.terminator) return this.runUnitFrom(script, monitor.proxy, io, listIndex, 0, false);
          for (let index = 0; index < list.pipelines.length; index++) {
            if (state.noexec) throw new Flow("discard", 0);
            const operator = index > 0 ? list.operators[index - 1] : undefined;
            if ((operator === "&&" && state.status !== 0) || (operator === "||" && state.status === 0)) continue;
            return this.runUnitFrom(script, monitor.proxy, io, listIndex, index, false);
          }
        }
        const finalCode = script.lists.length ? state.status : 0;
        return finalCode === 0 ? SYNC_UNIT_ZERO : finalCode === 1 ? SYNC_UNIT_ONE : { exitCode: finalCode, terminated: false };
      } catch (error) {
        if (error instanceof Flow && error.kind === "discard") {
          this.signal.throwIfAborted();
          throwCleanupFailures(io[invocationScope].failures);
          state.status = error.status;
          return { exitCode: error.status, terminated: false };
        }
        if (error instanceof NounsetDiagnosticFailure) {
          if (state.isolated) throw error;
          throw error.reason;
        }
        if (error instanceof Flow && (error.kind === "exit" || error.kind === "return" || error.kind === "break" || error.kind === "continue")) {
          if (this.tryFinishShellSync(state)) return { exitCode: error.status, terminated: true };
          return this.finishShell(monitor.proxy, io, error.status).then(exitCode => ({ exitCode, terminated: true }));
        }
        throw error;
      }
    }
    return this.runUnitFrom(script, monitor.proxy, io, 0, 0, true);
  }
  private async continueRunUnitAfterFastPromise( fastPromise: Promise<{ exitCode: number; terminated: boolean }>, script: Script, state: State, io: IO, listIndex: number, pipelineIndex: number, ): Promise<{ exitCode: number; terminated: boolean }> {
    try {
      const res = await fastPromise;
      if (res.terminated) return res;
      const list = script.lists[listIndex]!;
      // The next pipeline has not been selected; evaluate its conditional operator.
      if (pipelineIndex + 1 < list.pipelines.length) return await this.runUnitFrom(script, state, io, listIndex, pipelineIndex + 1, false, false);
      if (listIndex + 1 < script.lists.length) return await this.runUnitFrom(script, state, io, listIndex + 1, 0, false, false);
      return res;
    } catch (error) {
      if (error instanceof NounsetDiagnosticFailure) {
        if (state.isolated) throw error;
        throw error.reason;
      }
      if (error instanceof Flow && (error.kind === "exit" || error.kind === "return" || error.kind === "break" || error.kind === "continue")) return { exitCode: await this.finishShell(state, io, error.status), terminated: true };
      throw error;
    }
  }
  private async runUnitFrom(script: Script, state: State, io: IO, startListIndex: number, startPipelineIndex: number, needStartExtensions: boolean, skipFirstSync = !needStartExtensions): Promise<{ exitCode: number; terminated: boolean }> {
    try {
      if (needStartExtensions) await this.startExtensions(state, io);
      return { exitCode: await this.inputUnit(script, state, io, startListIndex, startPipelineIndex, skipFirstSync), terminated: false };
    } catch (error) {
      if (error instanceof NounsetDiagnosticFailure) {
        if (state.isolated) throw error;
        throw error.reason;
      }
      if (error instanceof Flow && (error.kind === "exit" || error.kind === "return" || error.kind === "break" || error.kind === "continue")) return { exitCode: await this.finishShell(state, io, error.status), terminated: true };
      throw error;
    }
  }
  private async inputUnit(script: Script, state: State, io: IO, startListIndex = 0, startPipelineIndex = 0, skipFirstSync = false): Promise<number> {
    try { return await this.script(script, state, io, startListIndex, startPipelineIndex, skipFirstSync); }
    catch (error) {
      if (!(error instanceof Flow) || error.kind !== "discard") throw error;
      this.signal.throwIfAborted();
      throwCleanupFailures(io[invocationScope].failures);
      state.status = error.status;
      return error.status;
    }
  }
  isPureSyncValueWord(..._args: any[]): boolean { return false; }
  async script(script: Script, state: State, io: IO, startListIndex = 0, startPipelineIndex = 0, skipFirstSync = false): Promise<number> {
    // With errexit off, negation suppresses the pipeline failure, not failures
    // in nested function or compound-command bodies. Conditions suppress both.
    if (io.execution?.ignoreErrexit === "pipeline") io = { ...io, execution: { ignoreErrexit: false } };
    if (state.extensions?.syntax.indexedDeclarations?.includes("readonly")) io.assignmentDiagnosticContext ??= { name: undefined };
    for (let listIndex = startListIndex; listIndex < script.lists.length; listIndex++) {
      const list = script.lists[listIndex]!;
      if (state.noexec) throw new Flow("discard", 0);
      if (list.terminator) {
        io = this.persistentIO(state, io);
        const hook = state.extensions?.listTerminators.get(list.terminator.operator);
        if (!hook) throw new TypeError("Missing captured shell list terminator handler");
        let description = backgroundListTexts.get(list);
        if (description === undefined) {
          description = scriptText({ lists: [list] }, "");
          backgroundListTexts.set(list, description);
        }
        let admissionOpen = true;
        let preparation: Promise<PreparedShellChild> | undefined;
        let failure: { reason: unknown } | undefined;
        let status = 0;
        try {
          status = validateExitCode(await hook.execute({
            ...this.extensionContext(state, io), commandText: description, prepareChild: options => {
              if (!admissionOpen || preparation) return Promise.reject(this.commandSignal.aborted ? this.commandSignal.reason : new TypeError("Shell child preparation is single-use and dispatch-scoped"));
              preparation = this.prepareListChild(list, script, state, io, options);
              void preparation.catch(() => undefined);
              return preparation;
            }, }));
        } catch (reason) { failure = { reason }; }
        finally { admissionOpen = false; }
        await preparation?.catch(() => undefined);
        this.commandSignal.throwIfAborted();
        if (failure) throw failure.reason;
        state.status = status;
        continue;
      }
      const firstIndex = listIndex === startListIndex ? startPipelineIndex : 0;
      for (let index = firstIndex; index < list.pipelines.length; index++) {
        io = this.persistentIO(state, io);
        if (state.noexec) throw new Flow("discard", 0);
        const operator = index > 0 ? list.operators[index - 1] : undefined;
        const resumingEnteredPipeline = skipFirstSync && listIndex === startListIndex && index === startPipelineIndex;
        // The sync executor already selected this RHS before nested commands changed status.
        if (!resumingEnteredPipeline && ((operator === "&&" && state.status !== 0) || (operator === "||" && state.status === 0))) continue;
        const pipeline = list.pipelines[index]!;
        const ignored = io.execution?.ignoreErrexit || index < list.pipelines.length - 1 || (pipeline.negate && (state.errexit ? true : "pipeline"));
        let completion: Restoration | undefined;
        try { completion = stateMonitor(state)?.restoration(); }
        catch (error) {
          if (!(error instanceof ArrayFailure)) throw error;
          await this.diagnostic(io, error.message);
          throw completedExit(1);
        }
        try {
          const status = await this.pipeline(pipeline, state, ignored ? (io.execution?.ignoreErrexit ? io : { ...io, execution: { ignoreErrexit: ignored } }) : io);
          if (completion) completion.completeStatus(status);
          else state.status = status;
        } finally { completion?.close(); }
      }
    }
    return script.lists.length ? state.status : 0;
  }
  private childProcessId(): number {
    const identityOwner = this.budget.session ?? this.budget;
    const processId = (childIdentities.get(identityOwner) ?? 1000) + 1;
    if (!Number.isSafeInteger(processId)) throw new RangeError("Shell child identity exhausted");
    childIdentities.set(identityOwner, processId);
    return processId;
  }
  private async processSubstitutionJob(state: State, io: IO): Promise<{ resolve(status: number): void; reject(reason: unknown): void } | undefined> {
    const entries = state.extensions?.entries.filter(entry => entry.instance.processSubstitution);
    if (!entries?.length) return undefined;
    if (!this.tryStartExtensionsSync(state)) await this.startExtensions(state, io);
    let resolve!: (status: number) => void;
    let reject!: (reason: unknown) => void;
    const completion = new Promise<number>((accept, fail) => { resolve = accept; reject = fail; });
    void completion.catch(() => undefined);
    const child = { processId: this.childProcessId(), run: () => completion };
    for (const entry of entries) await entry.instance.processSubstitution!(child);
    return { resolve, reject };
  }
  private async coprocess(command: Extract<Command, { kind: "coproc" }>, state: State, io: IO): Promise<number> {
    const hook = state.extensions?.listTerminators.get("&");
    if (!hook) throw new TypeError("Missing captured shell list terminator handler");
    const numbers: number[] = [];
    for (let number = 63; number >= 10 && numbers.length < 2; number--) {
      if (!io.descriptors?.has(number) || io.descriptors.get(number)!.closed) numbers.push(number);
    }
    if (numbers.length !== 2) throw new PublicDiagnostic("Too many open file descriptors");
    const [readNumber, writeNumber] = numbers as [number, number];
    const list: AndOr = { pipelines: [{ commands: [command.body], negate: false }], operators: [] };
    const script: Script = { lists: [list] };
    return validateExitCode(await hook.execute({
      ...this.extensionContext(state, io), commandText: commandText(command, ""),
      prepareChild: async options => {
        const release = this.budget.reserveBackgroundJob();
        const lifetimes: DescriptorLifetime[] = [];
        const pipes: ReturnType<typeof createBytePipe>[] = [];
        let prepared = false;
        let installed = false;
        try {
          const signal = AbortSignal.any([this.commandSignal, this.budget.executionCleanup.controller.signal]);
          const childSignal = AbortSignal.any([signal, options.signal]);
          const incoming = createBytePipe({ highWaterMark: this.budget.limits.pipeHighWaterMark, signal, admitWrite: this.budget.pipelineInput });
          pipes.push(incoming);
          const outgoing = createBytePipe({ highWaterMark: this.budget.limits.pipeHighWaterMark, signal, admitWrite: this.budget.pipelineInput });
          pipes.push(outgoing);
          const descriptors: Descriptor[] = [];
          for (const endpoint of [incoming.endpoints!.read, incoming.endpoints!.write, outgoing.endpoints!.read, outgoing.endpoints!.write]) {
            const pipe = ownPipeDescriptor(endpoint, this.budget);
            let input: ShellInput | undefined;
            const lifetime = new DescriptorLifetime(async () => {
              try { await input?.close(); }
              catch (reason) { if (!childSignal.aborted || !Object.is(reason, childSignal.reason)) throw reason; }
              finally { await pipe.close(); }
            });
            lifetimes.push(lifetime);
            if (endpoint.direction === "read") input = new ShellInput(endpoint.readable, this.budget, endpoint === incoming.endpoints!.read ? childSignal : signal);
            descriptors.push(endpoint.direction === "read" ? { input: input!, stdinIsDefault: false, pipe, lifetime }
              : { output: this.budget.sink(endpoint.writable, endpoint === outgoing.endpoints!.write ? childSignal : signal), pipe, lifetime });
          }
          const [childInput, writer, reader, childOutput] = descriptors as [Descriptor, Descriptor, Descriptor, Descriptor];
          const inherited = new Map(io.descriptors);
          inherited.set(0, childInput);
          inherited.set(1, childOutput);
          const child = await this.prepareListChild(list, script, state, {
            ...io, stdin: childInput.input!, stdinIsDefault: false, stdout: childOutput.output!, descriptors: inherited,
          }, { ...options, stdin: "inherit" }, release);
          prepared = true;
          const binding = await this.extensionBindings(state, io, "coproc").prepare(command.name, { kind: "indexed", clear: true });
          try {
            await binding.set(0, String(readNumber));
            await binding.set(1, String(writeNumber));
            await this.assignVariable(state, `${command.name}_PID`, String(child.processId), io);
            await binding.commit();
          } finally { await binding.close(); }
          reader.coprocess = writer.coprocess = true;
          await this.persistDescriptor(state, readNumber, reader);
          await this.persistDescriptor(state, writeNumber, writer);
          const record = { name: command.name, processId: child.processId, done: false,
            descriptors: new Map([[readNumber, reader], [writeNumber, writer]]), binding: arrayStore(state)?.get(command.name) };
          const raw = stateMonitor(state)?.raw ?? state;
          let active = coprocesses.get(raw);
          if (!active) coprocesses.set(raw, active = new Set());
          active.add(record);
          options.registerCleanup(() => { record.done = true; });
          installed = true;
          return child;
        } finally {
          try { await Promise.all(lifetimes.map(lifetime => lifetime.release())); }
          finally {
            if (!prepared) release();
            if (!installed) await Promise.all(pipes.map(pipe => pipe.abort()));
          }
        }
      },
    }));
  }
  private async prepareListChild(list: AndOr, script: Script, state: State, io: IO, options: ShellChildPreparation, reservedRelease?: () => void): Promise<PreparedShellChild> {
    this.signal.throwIfAborted();
    if (!options || !(options.signal instanceof AbortSignal) || typeof options.registerCleanup !== "function"
      || options.stdin !== "inherit" && options.stdin !== "async-default") throw new TypeError("Invalid shell child preparation");
    const signal = AbortSignal.any([this.commandSignal, options.signal, this.budget.executionCleanup.controller.signal]);
    signal.throwIfAborted();
    const release = reservedRelease ?? this.budget.reserveBackgroundJob();
    const scope = new InvocationScope(signal);
    const references = new PipeDescriptorFrame(scope);
    const descriptors = new PreparedDescriptorFrame(references, this.budget);
    let child: State | undefined;
    let runtime: Runtime | undefined;
    let execution: Promise<number> | undefined;
    let closing: Promise<void> | undefined;
    let closed = false;
    let ready!: () => void;
    const acquisition = new Promise<void>(resolve => { ready = resolve; });
    const close = (): Promise<void> => {
      closed = true;
      return closing ??= Promise.resolve().then(async () => {
        try {
          await acquisition;
          await execution?.catch(() => undefined);
          await scope.close();
          if (child) stateMonitor(child)?.closeValues();
          throwCleanupFailures(scope.failures);
        } finally { release(); }
      });};
    try {
      options.registerCleanup(close);
      if (state.depth >= this.budget.limits.maxSubstitutionDepth) this.budget.fail("maxSubstitutionDepth");
      child = tryCloneStateSync(state) ?? await cloneState(state, signal);
      if (closed) throw new TypeError("Shell child preparation is closed");
      signal.throwIfAborted();
      child.extensions = forkExtensions(state.extensions, "subshell");
      child.isolated = true;
      child.commandString = false;
      child.subshellEnvironment = true;
      child.variables.BASH_SUBSHELL = String(Number(state.variables.BASH_SUBSHELL ?? 0) + 1);
      child.depth++;
      const allocation = this.budget.values.scope();
      scope.register(() => allocation.close());
      const childIO = isolateIO({ ...io, [invocationScope]: scope, [valueScope]: allocation }, references);
      descriptors.acquire(childIO.descriptors!);
      const terminal: IO["terminal"] = list.pipelines.length === 1 ? { target: list.pipelines[0]!, frame: descriptors, deferErrexit: true } : undefined;
      Object.assign(childIO, { terminal });
      if (options.stdin === "async-default" && !io.compoundInputRedirected) {
        const input = new ShellInput((async function* () {})(), this.budget, signal);
        scope.register(async () => {
          try { await input.close(); }
          catch (reason) { if (!signal.aborted || !Object.is(reason, signal.reason)) throw reason; }});
        Object.assign(childIO, { asyncDefaultInput: input });
      }
      runtime = new Runtime(this.sourceFs, this.commands, this.middleware, this.budget, signal, this.fileWrites, this.outputFiles, signal, this.cancellation, this.cancellationState, this.cancellationOwner, this.cancellationDepth, this.cancellationMaxDepth);
      const processId = this.childProcessId();
      const childScript: Script = { ...script, lists: [{ pipelines: list.pipelines, operators: list.operators }] };
      return Object.freeze({ processId, get processStatus() { return terminal?.processStatus; }, run: (): Promise<number> => {
        if (closed || execution) return Promise.reject(new TypeError("Prepared shell child run is single-use"));
        execution = Promise.resolve().then(async () => {
          signal.throwIfAborted();
          try { return await runtime!.run(childScript, child!, childIO); }
          catch (reason) {
            if (reason instanceof Flow && reason.kind === "return") return runtime!.finishShell(child!, childIO, reason.status);
            if (reason instanceof NounsetDiagnosticFailure) throw reason.reason;
            throw reason;
          }});
        return execution;
      } });
    } catch (reason) {
      ready();
      try { await close(); } catch { this.commandSignal.throwIfAborted(); }
      throw reason;
    } finally { ready(); }
  }
  async pipeline(pipeline: Pipeline, state: State, io: IO): Promise<number> {
    this.signal.throwIfAborted();
    const raw = stateMonitor(state)?.raw ?? state;
    const active = coprocesses.get(raw);
    if (active) for (const record of active) {
      if (!record.done) continue;
      active.delete(record);
      const frame = execDescriptorFrames.get(raw);
      for (const [number, descriptor] of record.descriptors) {
        if (frame?.descriptors.get(number)?.lifetime === descriptor.lifetime) await this.persistDescriptor(state, number);
      }
      if (!state.readonlyVariables?.has(record.name) && arrayStore(state)?.get(record.name) === record.binding) await this.unsetIndexed(state, record.name);
      if (!state.readonlyVariables?.has(`${record.name}_PID`) && this.variable(state, `${record.name}_PID`) === String(record.processId)) await this.unsetIndexed(state, `${record.name}_PID`);
    }
    io = this.persistentIO(state, io);
    if (pipeline.commands.length > 1 && state.extensions) io = { ...io, errorExtensions: captureErrorExtensions(state.extensions) };
    const started = pipeline.timing ? performance.now() : undefined;
    try {
    const terminal = io.terminal?.target === pipeline ? io.terminal : undefined;
    let status: number;
    if (pipeline.commands.length === 1) {
      const command = pipeline.commands[0]!;
      status = await this.command(command, state, terminal ? { ...io, terminal: {
        target: command, frame: terminal.frame,
        deferErrexit: terminal.deferErrexit === true && (command.kind === "simple" || command.kind === "subshell"),
      } } : io, false, pipeline.negate);
    } else {
      const pipefail = state.pipefail;
      const lastpipe = !!state.lastpipe && !state.monitor;
      const serialPreparation = hasActiveExtensions(state);
      if (!serialPreparation && this.directoryReferences.get(raw)?.path !== state.cwd) await this.refreshCwd(state);
      const release = this.budget.reservePipelineStages(pipeline.commands.length);
      const retained = new Set<Promise<unknown>>();
      let setupClosed = false;
      const retain = (work: Promise<unknown>): void => {
        retained.add(work);
        const settled = (): void => {
          retained.delete(work);
          if (setupClosed && !retained.size) release();};
        void work.then(settled, settled);};
      const pipes: ReturnType<typeof createBytePipe>[] = [];
      const controllers: ManagedControlController[] = [];
      const written = new Set<number>();
      const completed = new Set<number>();
      const closing = new Set<TurnHandle>();
      let statuses: number[];
      let loopControl: Flow | undefined;
      let unsealScope: (() => void) | undefined;
      try {
        for (let index = 1; index < pipeline.commands.length; index++) pipes.push(createBytePipe({
          highWaterMark: this.budget.limits.pipeHighWaterMark, signal: this.signal, admitWrite: this.budget.pipelineInput, }));
        for (let index = 0; index < pipeline.commands.length; index++) {
          controllers.push(createManagedControlController());
        }
        unsealScope = io[invocationScope].onSeal(() => {
          const closedReason = new Error("Invocation is closed");
          for (const controller of controllers) abortManagedController(controller, closedReason);});
        let transferred: (() => void) | undefined;
        let pendingTransfers = pipeline.commands.length;
        const retireBaseline = terminal
          ? new Promise<void>(resolve => { transferred = resolve; }).then(() => terminal.frame.reconcile(new Map()))
          : undefined;
        if (retireBaseline) {
          retain(retireBaseline);
          void retireBaseline.catch(() => undefined);
        }
        let preparedStages = 0;
        let acceptPreparation: (() => void) | undefined;
        let rejectPreparation: ((reason: unknown) => void) | undefined;
        // lastpipe may mutate the caller only after every other stage has copied it.
        const installation = lastpipe || state.extensions?.checkpoints.length ? new Promise<void>((resolve, reject) => {
          acceptPreparation = () => { if (++preparedStages === pipeline.commands.length) resolve(); };
          rejectPreparation = reject;
        }).then(async () => {
          if (retireBaseline) await retireBaseline;
          if (state.extensions?.checkpoints.length) await this.extensionCheckpoint("child-job-install", state, io);
        }) : undefined;
        if (installation) {
          retain(installation);
          void installation.catch(() => undefined);
        }
        let preparation: Promise<void> | undefined;
        const tasks = pipeline.commands.map(async (command, index) => {
          const previousPreparation = preparation;
          let finishPreparation: (() => void) | undefined;
          let failPreparation: ((reason: unknown) => void) | undefined;
          if (serialPreparation) {
            preparation = new Promise<void>((resolve, reject) => { finishPreparation = resolve; failPreparation = reject; });
            void preparation.catch(() => undefined);
          }
          const inCurrentShell = lastpipe && index === pipeline.commands.length - 1;
          let admitted = false;
          const admit = (): void => {
            if (admitted) return;
            admitted = true;
            if (--pendingTransfers === 0) transferred?.();};
          try {
          const incoming = pipes[index - 1];
          const outgoing = pipes[index];
          const childDepth = this.cancellationDepth + 1;
          const controls: readonly CancellationControlOriginInput[] = [
            { role: "pipeline-control", signal: controllers[index]!.signal }, ];
          const prepared = prepareChildCancellation( this.cancellation, undefined, this.cancellationAdmission(childDepth, controls.length), controls, );
          const owner = new InvocationCancellationOwner(io[invocationScope], prepared, this.cancellationState);
          let boundary: CancellationBoundary;
          try { boundary = owner.activate(false); }
          catch (error) { await owner.abandon(Promise.resolve()); throw error; }
          const signal = boundary.deliverySignal;
          const frame: RuntimeOutcomeFrame = {};
          const runtime = new Runtime( this.sourceFs, this.commands, this.middleware, this.budget, signal, this.fileWrites, this.outputFiles, boundary.deliverySignal, boundary, this.cancellationState, owner, childDepth, this.cancellationMaxDepth, frame, );
          let captured: CapturedCancellationOutcome<CommandResult>;
          let cleanupRefs: PipeDescriptorFrame | undefined;
          let cleanupDescFrame: PreparedDescriptorFrame | undefined;
          let cleanupInput: ShellInput | undefined;
          let stageOwnsCleanup = false;
          try {
          const rawStateForChild = stateMonitor(state)?.raw ?? state;
          const isPureStage = !inCurrentShell && !terminal && !(io.descriptors && (io.descriptors.size > 3 || io.descriptors.get(0)?.closed || io.descriptors.get(1)?.closed || io.descriptors.get(2)?.closed)) && runtime.isPureExternalStageCommand(command, rawStateForChild);
          const references = isPureStage ? undefined : (cleanupRefs = new PipeDescriptorFrame(io[invocationScope]));
          const descriptorFrame = isPureStage ? undefined : (cleanupDescFrame = new PreparedDescriptorFrame(references!, this.budget));
          const reading = incoming?.endpoints?.read;
          const writing = outgoing?.endpoints?.write;
          const readReference = reading && references ? references.open(reading, this.budget) : undefined;
          const writeReference = writing && references ? references.open(writing, this.budget) : undefined;
          const input = (cleanupInput = incoming
            ? new ShellInput(reading?.readable ?? incoming.readable, this.budget, signal, { provenance: "stream", poll: pollIncomingPipe, incoming } as unknown as ConstructorParameters<typeof ShellInput>[3], true)
            : new ShellInput(io.stdin, this.budget, signal, undefined, true));
          const writable = writing?.writable ?? outgoing?.writable;
          stageOwnsCleanup = true;
          let stageResult: CommandResult;
          {
            let preparedChild: State | undefined;
            let preparationFailed = false;
            let started = false;
            let checkpointFailure: ExtensionCheckpointFailure | undefined;
            let outcome: CapturedCancellationOutcome<CommandResult>;
            try {
              let exitCode: number;
              try {
                // Run DEBUG in the parent, then copy that stage's state before the
                // next event mutates it. Only stage preparation is serialized.
                if (previousPreparation) await previousPreparation;
                if (state.extensions && !state.extensions.eventDepth && (command.kind === "arithmetic" || command.kind === "conditional")) publishCommandSpelling(state, commandSpelling(command));
                const event = command.kind === "simple" ? this.beforeCommand(command, state, io) : false;
                const skip = event ? await event : false;
                const isFastPure = isPureStage || runtime.isPureExternalStageCommand(command, rawStateForChild);
                const forkedExt = isFastPure ? forkExtensions(state.extensions, "pipeline") : undefined;
                const child: State = inCurrentShell ? state : isFastPure
                  ? Object.assign(cloneRawState(rawStateForChild, false), {
                        extensions: forkedExt, isolated: true, commandString: false, _readOnlyStage: true, }, )
                  : (tryCloneStateSync(state) ?? await cloneState(state, this.signal));
                preparedChild = inCurrentShell ? undefined : child;
                if (!inCurrentShell) {
                  child.subshellEnvironment = true;
                  child.variables.BASH_SUBSHELL = String(Number(state.variables.BASH_SUBSHELL ?? 0) + 1);
                  (child as { _subshellInLoop?: boolean })._subshellInLoop = false;
                }
                if (!inCurrentShell && !child._readOnlyStage) {
                  child.extensions = undefined;
                  child.extensions = forkExtensions(state.extensions, "pipeline");
                  child.isolated = true;
                  child.commandString = false;
                }
                finishPreparation?.();
                let childIO: IO;
                if (isPureStage) {
                  childIO = {
                    ...io, nameExpansionContext: undefined, descriptors: undefined, terminal: undefined, stdin: input, ...(incoming ? { asyncDefaultInput: undefined, stdinIsDefault: false } : {}), stdout: outgoing ? new BudgetedPipeStageSink(this.budget, writable!, signal, written, index, controllers[index]!) : signalSink(io.stdout, signal), stderr: signalSink(io.stderr, signal), } as unknown as IO;
                } else {
                  const inherited = isolateIO(io, references!);
                  childIO = {
                    ...inherited, stdin: input, ...(incoming ? { asyncDefaultInput: undefined } : {}), ...(incoming ? { stdinIsDefault: false } : {}), stdout: outgoing ? new BudgetedPipeStageSink(this.budget, writable!, signal, written, index, controllers[index]!) : signalSink(io.stdout, signal), stderr: signalSink(io.stderr, signal), terminal: { target: command, frame: descriptorFrame!, deferErrexit: command.kind === "simple" }, };
                  const descriptors = inherited.descriptors as Map<number, Descriptor>;
                  descriptors.set(0, incoming ? { input, stdinIsDefault: false, ...(readReference ? { pipe: readReference } : {}) } : { ...descriptors.get(0), input });
                  descriptors.set(1, outgoing ? { output: childIO.stdout, ...(writeReference ? { pipe: writeReference } : {}) } : { ...descriptors.get(1), output: childIO.stdout });
                  descriptors.set(2, { ...descriptors.get(2), output: childIO.stderr });
                  childIO.descriptors = descriptors;
                  descriptorFrame!.acquire(descriptors);
                }
                if (command.kind === "simple") childIO = { ...childIO, pipelineCommand: { command, skip } };
                admit();
                acceptPreparation?.();
                if (retireBaseline) await retireBaseline;
                if (installation) {
                  await installation;
                  signal.throwIfAborted();
                }
                // Share the lookup's owning scope and lifetime, but keep each
                // stage's pathname independent for cd and rename tracking.
                const directory = !serialPreparation ? this.directoryReferences.get(raw) : undefined;
                if (directory?.path === child.cwd) runtime.directoryReferences.set(stateMonitor(child)?.raw ?? child, { ...directory, release: directory.lifetime.acquire() });
                const work = inCurrentShell
                  ? runtime.command(command, child, { ...childIO, terminal: undefined })
                    .finally(() => io[invocationScope].cleanup(() => runtime.releaseCwd(child)))
                  : runtime.runPipelineStageWork(command, child, childIO, io, reason => { checkpointFailure = reason; });
                preparedChild = undefined;
                started = true;
                retain(work);
                exitCode = await interruptible(work, signal);
              } catch (error) {
                if (error instanceof ExtensionCheckpointFailure) checkpointFailure = error;
                if (!started) {
                  preparationFailed = true;
                  rejectPreparation?.(error);
                }
                if (!(error instanceof PipelineClosed)) throw error;
                exitCode = 141;
              }
              outcome = { kind: "return", value: { exitCode } };
            } catch (reason) {
              outcome = { kind: "throw", reason };
            } finally {
              admit();
              const cleanupFailures: unknown[] = [];
              if (preparedChild) {
                const child = preparedChild;
                await io[invocationScope].cleanup(async () => {
                  try { await runtime.releaseExtensions(child); }
                  finally { stateMonitor(child)?.closeValues(); }});
              }
              completed.add(index);
              if (incoming && !reading) {
                const upstream = index - 1;
                const close = scheduleTurn(() => {
                  closing.delete(close);
                  if (written.has(upstream) && !completed.has(upstream)) abortManagedController(controllers[upstream]!, SHARED_PIPELINE_CLOSED);});
                closing.add(close);
                try { await incoming.abort(); }
                catch (reason) { cleanupFailures.push(reason); }
              }
              const closedInput = input.close();
              if (!isSyncResolved(closedInput)) {
                try { await closedInput.catch((error: unknown) => { if (!(error instanceof PipelineClosed)) throw error; }); }
                catch (reason) { cleanupFailures.push(reason); }
              }
              if (isPureStage) {
                if (reading) {
                  const closedRead = reading.close();
                  if (!isSyncResolved(closedRead)) {
                    try { await closedRead; }
                    catch (reason) { cleanupFailures.push(reason); }
                  }
                }
                if (writing) {
                  const closedWrite = writing.close();
                  if (!isSyncResolved(closedWrite)) {
                    try { await closedWrite; }
                    catch (reason) { cleanupFailures.push(reason); }
                  }
                }
              } else {
                if (!descriptorFrame!.closeSyncIfIdle()) {
                  try { await descriptorFrame!.close(); }
                  catch (reason) { cleanupFailures.push(reason); }
                }
                const closedRefs = references!.close();
                if (!isSyncResolved(closedRefs)) {
                  try { await closedRefs; }
                  catch (reason) { cleanupFailures.push(reason); }
                }
              }
              if (outgoing && !writing) {
                const closedOut = outgoing.close();
                if (!isSyncResolved(closedOut)) await closedOut.catch(() => undefined);
              }
              if (checkpointFailure || installation && preparationFailed) io[invocationScope].failures.push(...cleanupFailures);
              else if (cleanupFailures.length) {
                io[invocationScope].failures.push(...cleanupFailures.slice(1));
                outcome = { kind: "throw", reason: cleanupFailures[0] };
              }
            }
            if (outcome.kind === "throw") throw outcome.reason;
            stageResult = outcome.value;
          }
          captured = { kind: "return", value: stageResult };
          } catch (reason) {
            rejectPreparation?.(reason);
            if (!stageOwnsCleanup) {
              if (cleanupRefs) await io[invocationScope].cleanup(() => cleanupRefs!.close());
              if (cleanupDescFrame) await io[invocationScope].cleanup(() => cleanupDescFrame!.close());
              if (cleanupInput) await io[invocationScope].cleanup(() => cleanupInput!.close());
            }
            captured = frame.report && Object.is(frame.report.origin.signal.reason, reason)
              ? { kind: "throw", reason, report: frame.report }
              : { kind: "throw", reason };
          }
          const selection = owner.finishSync(captured);
          if (selection.outcome.kind === "throw") {
            const reason = selection.outcome.reason;
            if (!inCurrentShell || !(reason instanceof Flow) || (reason.kind !== "break" && reason.kind !== "continue")) throw reason;
            loopControl = reason;
            return reason.status;
          }
          return selection.outcome.value.exitCode;
          } catch (reason) {
            failPreparation?.(reason);
            rejectPreparation?.(reason);
            throw reason;
          } finally { admit(); }});
        for (const task of tasks) retain(task);
        statuses = await interruptible(Promise.all(tasks), this.signal);
      } finally {
        unsealScope?.();
        try {
          for (const close of closing) cancelTurn(close);
          for (const [index, controller] of controllers.entries()) if (!completed.has(index) || written.has(index)) abortManagedController(controller, SHARED_PIPELINE_CLOSED);
          const aborts = pipes.map((pipe) => pipe.abort());
          for (const abort of aborts) retain(abort);
          await Promise.all(aborts);
        } finally {
          setupClosed = true;
          if (!retained.size) release();
        }
      }
      await this.publishStatus(state, statuses, io);
      if (terminal) terminal.processStatus = statuses.at(-1)!;
      status = pipefail ? statuses.findLast((status) => status !== 0) ?? 0 : statuses.at(-1)!;
      if (loopControl) {
        throw new Flow(loopControl.kind, pipeline.negate ? Number(status === 0) : status, loopControl.levels, loopControl.previousStatus);
      }
    }
    if (pipeline.commands.length > 1 && !terminal?.deferErrexit) await this.errexit(status, state, io);
    return pipeline.negate && !terminal ? Number(status === 0) : status;
    } finally {
      if (pipeline.commands.length > 1 && (state.evalDepth || state.sourceDepth)) await this.finishBuiltinBodyAssignments(state, io[invocationScope]);
      if (started !== undefined) {
        const elapsed = (performance.now() - started) / 1000;
        // Virtual commands have no separately attributable process CPU usage.
        const timing = pipeline.timing === "portable"
          ? `real ${elapsed.toFixed(2)}\nuser 0.00\nsys 0.00\n`
          : formatTime(state.variables.TIMEFORMAT ?? "\nreal\t%3lR\nuser\t%3lU\nsys\t%3lS", elapsed);
        await writeDiagnostic(io.stderr, timing, this.signal);
      }
    }
  }
  async runCommandIsolated(command: Command, state: State, io: IO, fileShortcut = false): Promise<number> {
    try {
      if (!this.tryStartExtensionsSync(state)) await this.startExtensions(state, io);
      return await this.command(command, state, io, fileShortcut);
    }
    catch (error) {
      if (error instanceof NounsetDiagnosticFailure) throw error;
      if (error instanceof Flow && (error.kind === "exit" || error.kind === "discard")) return this.finishShell(state, io, error.status);
      if (error instanceof Flow && error.kind === "return") return error.status;
      throw error;
    }
  }
  async runPipelineStageWork( command: Command, child: State, childIO: IO, io: IO, onCheckpointFailure: (reason: ExtensionCheckpointFailure) => void, ): Promise<number> {
    let stageOutcome: CapturedCancellationOutcome<number>;
    let hadCheckpointFailure = false;
    try {
      let stageStatus = await this.runCommandIsolated(command, child, childIO);
      if (!this.tryFinishShellSync(child)) stageStatus = await this.finishShell(child, childIO, stageStatus);
      stageOutcome = { kind: "return", value: stageStatus };
    } catch (reason) {
      if (reason instanceof ExtensionCheckpointFailure) {
        hadCheckpointFailure = true;
        onCheckpointFailure(reason);
      }
      stageOutcome = { kind: "throw", reason };
    }
    try {
      if (!this.releaseExtensionsSyncIfEmpty(child)) await this.releaseExtensions(child);
    } catch (cleanup) {
      if (hadCheckpointFailure) io[invocationScope].failures.push(cleanup);
      else stageOutcome = { kind: "throw", reason: cleanup };
    } finally {
      await io[invocationScope].cleanup(() => this.releaseCwd(child));
      stateMonitor(child)?.closeValues();
    }
    if (stageOutcome.kind === "throw") throw stageOutcome.reason;
    return stageOutcome.value;
  }
  async errexit(status: number, state: State, io: IO): Promise<void> {
    this.signal.throwIfAborted();
    if (status !== 0 && !io.execution?.ignoreErrexit) {
      await this.extensionEvent("error", state, io, status);
      if (state.errexit) throw new Flow("exit", status);
    }
  }
  isPureExternalStageCommand(_command: Command, _rawState: State): boolean { return false; }
  private publishStatus(state: State, statuses: readonly number[], io: IO, terminal?: IO["terminal"]): Promise<void> | void {
    this.signal.throwIfAborted();
    try { throwCleanupFailures(io[invocationScope].failures); }
    catch (error) { throw new NounsetDiagnosticFailure(error); }
    if (state._readOnlyStage || (state.isolated === true && terminal && !hasActiveExtensions(state))) return;
    return publishPipelineStatus(trackState(state, this.budget, io[invocationScope]), statuses, this.signal, io[invocationScope]);
  }
  private runTerminalBeforeExit( command: Command, state: State, terminal: NonNullable<IO["terminal"]>, status: number, completionIO: IO, ): Promise<void> | void {
    const publishes = command.kind === "simple" || command.kind === "subshell" || command.kind === "arithmetic" || command.kind === "conditional";
    if (!publishes) return;
    const reported = terminal.publicationNegate && (command.kind === "conditional" || command.kind === "arithmetic") ? Number(status === 0) : status;
    const statuses = reported === 0 ? singleStatusZero : reported === 1 ? singleStatusOne : [reported];
    // Arithmetic and conditional ERR handlers observe the preceding pipeline.
    const errorBeforeStatus = (command.kind === "arithmetic" || command.kind === "conditional")
      && status !== 0 && !terminal.deferErrexit && !completionIO.execution?.ignoreErrexit
      && (state.errexit || hasActiveExtensions(state));
    const publishing = errorBeforeStatus
      ? this.errexit(status, state, completionIO).then(() => this.publishStatus(state, statuses, completionIO, terminal))
      : this.publishStatus(state, statuses, completionIO, terminal);
    if (!publishing && (terminal.deferErrexit || status === 0 || (!state.errexit && !hasActiveExtensions(state)) || completionIO.execution?.ignoreErrexit)) {
      this.signal.throwIfAborted();
      terminal.published = status;
      return;
    }
    return (async () => {
      if (publishing) await publishing;
      terminal.published = status;
      // Pipeline stages and standalone background jobs defer completion error handling.
      // Commands inside compound bodies still perform their own error handling.
      if (!terminal.deferErrexit && !errorBeforeStatus) await this.errexit(status, state, completionIO);
    })();
  }
  private beforeCommand(command: Command, state: State, io: IO): false | Promise<boolean> {
    if (state.extensions && (command.kind === "simple" || command.kind === "arithmetic" || command.kind === "conditional")) {
      const description = commandSpelling(command);
      if (!state.extensions.eventDepth) publishCommandSpelling(state, description);
      if (hasActiveExtensions(state)) {
        io = { ...io, diagnosticLine: io.diagnosticCommandLines?.get(command) ?? (command.line ?? 1) + (io.diagnosticOffset ?? 0) };
        return this.extensionEvent("command", state, io, state.status, description);
      }
    }
    return false;
  }
  async command(command: Command, state: State, io: IO, fileShortcut = false, publicationNegate = false): Promise<number> {
    if (!(io.descriptors instanceof DescriptorTable)) io.descriptors = new DescriptorTable(io.descriptors ?? new Map<number, Descriptor>([
      [0, { input: io.stdin, ...(io.stdinIsDefault === undefined ? {} : { stdinIsDefault: io.stdinIsDefault }) }], [1, { output: io.stdout }], [2, { output: io.stderr }], ]));
    io[invocationScope].assertOpen();
    if (command.kind === "subshell" && state.extensions && !state.extensions.eventDepth) {
      let description = subshellCommandTexts.get(command);
      if (description === undefined) {
        description = commandText(command, "");
        subshellCommandTexts.set(command, description);
      }
      publishCommandSpelling(state, description);
    }
    if (io.pipelineCommand?.command === command) {
      if (io.pipelineCommand.skip) return state.status;
    } else if (!fileShortcut) {
      // $(<file) reads data without executing a command for DEBUG to trace.
      const event = this.beforeCommand(command, state, io);
      if (event && await event) return state.status;
    }
    // A newly installed ERR trap applies to later commands, not this invocation.
    if (state.extensions) io = { ...io, errorExtensions: captureErrorExtensions(state.extensions) };
    const publishes = command.kind === "simple" || command.kind === "subshell" || command.kind === "arithmetic" || command.kind === "conditional";
    const terminal = io.terminal?.target === command ? io.terminal : undefined;
    if (terminal && publicationNegate) terminal.publicationNegate = true;
    const scope = io[invocationScope];
    let status: number;
    scope.enterWork();
    try { status = await this.executeCommand(command, state, io, fileShortcut); }
    catch (error) {
      if (publishes && error instanceof Flow && completedFlows.has(error)) {
        completedFlows.delete(error);
        this.signal.throwIfAborted();
        if (!io[invocationScope].failures.length) await this.publishStatus(state, [error.status], io);
      }
      if (publicationNegate && error instanceof Flow && (error.kind === "break" || error.kind === "continue")) {
        throw new Flow(error.kind, Number(error.status === 0), error.levels, error.previousStatus);
      }
      throw error;
    }
    finally {
      try {
        if (command.kind === "simple" && (state.evalDepth || state.sourceDepth)) await this.finishBuiltinBodyAssignments(state, scope);
      } finally { scope.leaveWork(); }
    }
    if (terminal && state.extensions?.exitStatus !== undefined && !state.extensions.exiting) state.extensions.exitStatus = status;
    if (publishes) {
      const checkError = !terminal?.completed && !terminal?.deferErrexit && status !== 0;
      const errorBeforeStatus = command.kind === "arithmetic" || command.kind === "conditional";
      if (checkError && errorBeforeStatus) await this.errexit(status, state, io);
      const reported = publicationNegate && (command.kind === "conditional" || command.kind === "arithmetic") ? Number(status === 0) : status;
      if (terminal?.published !== status) {
        const statuses = reported === 0 ? singleStatusZero : reported === 1 ? singleStatusOne : [reported];
        const publishing = this.publishStatus(state, statuses, io, terminal);
        if (publishing) await publishing;
      }
      if (checkError && !errorBeforeStatus) await this.errexit(status, state, io);
    }
    return status;
  }
  private async releaseCwd(state: State): Promise<void> {
    const raw = stateMonitor(state)?.raw ?? state;
    const held = this.directoryReferences.get(raw);
    this.directoryReferences.delete(raw);
    this.missingCwds.delete(raw);
    await held?.release();
  }
  private async finishBuiltinBodyAssignments(state: State, scope: InvocationScope): Promise<void> {
    for (const frame of stateMonitor(state)?.overlayFrames() ?? []) {
      for (const [name, saved] of frame) {
        if (saved.builtinAssignmentDepth !== state.depth) continue;
        frame.delete(name);
        await scope.cleanup(async () => {
          if (saved.superseded) await this.discardVariable(saved);
          else await restoreVariable(state, name, saved);
        });
      }
    }
  }
  private async refreshCwd(state: State): Promise<void> {
    if (this.sourceFs.getpath) {
      // Tracking shell state did not consume command filesystem admissions in
      // the synchronous runtime. Retain that accounting while owning native
      // lookup lifetimes through the execution cleanup barrier.
      if (!this.directoryFileSystem) {
        const fs = scopeFuseFileSystem(this.sourceFs, () => {}, this.commandSignal,
          { maxPathComponents: this.budget.limits.maxPathnameComponents });
        this.directoryFileSystem = fs;
        if (this.fsScope) this.fsScope.registerFinalizer(() => fs.destroy());
        else this.budget.executionCleanup.register(() => fs.destroy(), true);
      }
      const directoryFs = this.directoryFileSystem;
      const raw = stateMonitor(state)?.raw ?? state;
      let held = this.directoryReferences.get(raw);
      if (held && held.path !== state.cwd) {
        await this.releaseCwd(state);
        held = undefined;
      }
      this.missingCwds.delete(raw);
      try {
        if (!held) {
          const entry = await resolveFusePath(directoryFs, state.cwd, { signal: this.signal });
          if (entry.attr.type === "directory") {
            // A streamed substitution can outlive the frame that resolved cwd.
            const lifetime = new DescriptorLifetime(() => this.commandSignal.aborted ? directoryFs.destroy() : entry.forget());
            held = { path: state.cwd, physical: false, entry, fs: directoryFs, lifetime, release: lifetime.release.bind(lifetime) };
            this.directoryReferences.set(raw, held);
          } else await entry.forget();
        }
        if (held) {
          held.physical = false;
          const path = await held.fs.getpath!(held.entry.ino, { signal: this.signal });
          let decoded: string;
          try { decoded = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(path.bytes()); }
          catch (cause) { throw new FsError("ENOTSUP", { syscall: "getcwd", cause, message: "directory path cannot be represented as UTF-8" }); }
          state.cwd = held.path = decoded;
          held.physical = true;
        }
      } catch (error) {
        this.signal.throwIfAborted();
        // An absent initial cwd is allowed. An acquired cwd cannot silently
        // retarget a new directory that reuses its old pathname.
        if (!(error instanceof FsError) || error.code !== "ENOENT") throw error;
        if (!held) this.missingCwds.set(raw, state.cwd);
        if (held) {
          let replacement: ResolvedFusePath | undefined;
          try { replacement = await resolveFusePath(directoryFs, held.path, { signal: this.signal }); }
          catch (missing) { if (!(missing instanceof FsError) || missing.code !== "ENOENT") throw missing; }
          if (replacement) { await replacement.forget(); throw error; }
        }
      }
    }
  }
  private isLiteralPathIndependentBuiltin(command: Extract<Command, { kind: "simple" }>, state: State): boolean {
    const name = command.words[0]?.plain;
    if (!name || state.externalInvocation || state.keyword || state.disabledBuiltins?.has(name)
      || state.functions.has(name) || state.extensions?.builtins.has(name)) return false;
    if (name === "echo") {
      const definition = this.commands.get(name);
      if (!definition || !defaultEchoExecutors.has(definition.execute)) return false;
    } else if (!["shift", "set", "export", "let"].includes(name)) return false;
    // Quoted text cannot glob; unquoted expansion syntax keeps the usual refresh.
    // Indirect arithmetic in let refreshes cwd at the point it needs a path.
    return command.words.every(word => word.parts.every(part => part.kind === "text"
      && (part.quoted || !["*", "?", "[", "~", "{", "("].some(character => part.value.includes(character)))));
  }
  async executeCommand(command: Command, state: State, originalIO: IO, fileShortcut = false): Promise<number> {
    const raw = stateMonitor(state)?.raw ?? state;
    const checkedCwd = this.directoryReferences.get(raw)?.path === state.cwd || this.missingCwds.get(raw) === state.cwd;
    const deferredCwd = (command.kind === "arithmetic" || command.kind === "conditional" && isCwdIndependentConditional(command.expression, checkedCwd)
      || checkedCwd && (command.kind === "function" || command.kind === "subshell" || command.kind === "simple" && this.isLiteralPathIndependentBuiltin(command, state)))
      && command.redirects.length === 0 && !fileShortcut
      && this.middleware.length === 0 && !state.xtrace && !hasActiveExtensions(state);
    // Arithmetic expansion resolves cwd when it needs a path. Function registration
    // and path-independent conditionals/builtins keep the initial pin; commands that can observe or rename cwd refresh it.
    if (!checkedCwd && !deferredCwd) await this.refreshCwd(state);
    originalIO = this.persistentIO(state, originalIO);
    const terminal = originalIO.terminal?.target === command ? originalIO.terminal : undefined;
    if (!state._readOnlyStage) state = trackState(state, this.budget, originalIO[invocationScope]);
    if (originalIO.asyncDefaultInput) {
      if (!originalIO.descriptors?.get(0)?.closed && !command.redirects.some(redirect => redirect.descriptor === 0)) {
        const descriptors = new Map(originalIO.descriptors);
        descriptors.set(0, { input: originalIO.asyncDefaultInput, stdinIsDefault: true });
        originalIO = { ...originalIO, terminal: undefined, descriptors, stdin: originalIO.asyncDefaultInput, stdinIsDefault: true, asyncDefaultInput: undefined };
      } else originalIO = { ...originalIO, terminal: undefined, asyncDefaultInput: undefined };
    }
    originalIO = activeIO(originalIO);
    const diagnosticLine = originalIO.diagnosticCommandLines?.get(command) ?? (command.line ?? 1) + (originalIO.diagnosticOffset ?? 0);
    const references = command.kind === "subshell" ? new PipeDescriptorFrame(originalIO[invocationScope]) : undefined;
    if (command.kind === "subshell") originalIO = isolateIO(originalIO, references!);
    this.budget.tick();
    if (this.budget.commands % 128 === 0) {
      if (hasYieldCheckpoint(this.signal) || this.budget.commands % 2048 === 0) await yieldTurn(this.signal);
      else runYieldCheckpoint(this.signal);
    }
    this.signal.throwIfAborted();
    const fastCmdRes = this.tryFastExecuteCommandSync(command, state, originalIO, fileShortcut, terminal, diagnosticLine);
    let casePatternResume: CasePatternResume | undefined;
    if (typeof fastCmdRes === "object" && "subject" in fastCmdRes) casePatternResume = fastCmdRes;
    else if (fastCmdRes !== undefined) return await fastCmdRes;
    if (checkedCwd && !deferredCwd) await this.refreshCwd(state);
    const hasRedirects = command.redirects.length > 0 || fileShortcut || command.kind === "subshell";
    const inputs = hasRedirects ? new Set<{ close(): void | Promise<void> }>() : emptyInputs;
    const outputs = hasRedirects ? new Set<OutputFinalizer>() : emptyOutputs;
    const processSubstitutions: ProcessSubstitutionFinalizer[] = [];
    const allocation = this.budget.values.scope();
    const expansionOwners: ArrayOwner[] = [];
    const savedExecDescriptors = new Map<number, SavedExecDescriptor>();
    // Terminal commands never return to their original descriptors.
    originalIO = {
      ...originalIO, savedExecDescriptors: terminal ? undefined : savedExecDescriptors, terminal: undefined, diagnosticLine, substitutionDiagnosticLine: originalIO.substitutionDiagnosticLineForCommand?.(command) ?? diagnosticLine, [valueScope]: allocation, [arrayExpansionOwners]: expansionOwners, processSubstitutions, };
    let io = originalIO;
    let diagnosticFailure: NounsetDiagnosticFailure | undefined;
    let outputTracker: OutputFailureTracker | undefined;
    const snapshotHolder: { scope?: InvocationScope; finish?: () => void; persistentRedirects?: boolean } = {};
    const execState = stateMonitor(state)?.raw ?? state;
    try {
      try {
        let status = 0;
        if (command.kind === "simple") {
          status = await this.simple(command, state, originalIO, inputs, outputs, snapshotHolder, fileShortcut, terminal);
          if (originalIO.assignmentDiagnosticContext) originalIO.assignmentDiagnosticContext.name = undefined;
        } else {
          const compoundResult = await this.executeCompoundCommand(command, state, io, inputs, outputs, allocation, terminal, casePatternResume);
          status = compoundResult.status;
          io = compoundResult.io;
          if (compoundResult.diagnosticFailure) diagnosticFailure = compoundResult.diagnosticFailure;
        }
        if (terminal) {
          const before = this.runTerminalBeforeExit(command, state, terminal, status, terminal.io ?? io);
          if (before) await before;
          if (!this.tryFinishShellSync(state)) status = await this.finishShell(state, terminal.io ?? io, status);
          terminal.completed = true;
        }
        if (outputs.size > 0 || inputs.size > 0 || processSubstitutions.length > 0) {
          await this.finishCommandResources(status, outputs, inputs, processSubstitutions, outputTracker = {});
        }
        return status;
      } finally {
        const frame = execDescriptorFrames.get(execState);
        const retirements: { descriptor: Descriptor; result: Promise<void> }[] = [];
        for (const [number, saved] of savedExecDescriptors) {
          if (frame && !snapshotHolder.persistentRedirects && frame.descriptors.revision(number) !== saved.revision) {
            const release = frame.releases.get(number);
            const descriptor = frame.descriptors.get(number)!;
            if (saved.release) frame.releases.set(number, saved.release); else frame.releases.delete(number);
            frame.descriptors.set(number, saved.descriptor);
            if (release) retirements.push({ descriptor, result: release() });
          } else if (saved.release) retirements.push({ descriptor: saved.descriptor, result: saved.release() });
        }
        const retired = await Promise.allSettled(retirements.map(retirement => retirement.result));
        for (const [index, result] of retired.entries()) {
          const descriptor = retirements[index]!.descriptor.file;
          if (result.status === "rejected" && descriptor) {
            ((outputTracker ??= {}).list ??= []).push({ descriptor, reason: result.reason });
          }
        }
        throwCleanupFailures(retired.filter(result => result.status === "rejected").map(result => result.reason));
      }
    } catch (caught) {
      const errResult = await this.handleExecuteCommandError( caught, command, state, io, terminal, outputs, inputs, processSubstitutions, outputTracker, );
      if (errResult.diagnosticFailure) diagnosticFailure = errResult.diagnosticFailure;
      return errResult.status;
    } finally {
      try {
        if (!references && outputs.size === 0 && inputs.size === 0 && processSubstitutions.length === 0) allocation.close(); else await this.cleanupCommandResources(references, outputs, inputs, processSubstitutions, allocation, diagnosticFailure, io);
      } finally {
        try {
          if (expansionOwners.length) {
            const closed = await Promise.allSettled(expansionOwners.map(owner => owner.close()));
            throwCleanupFailures(closed.filter(result => result.status === "rejected").map(result => result.reason));
          }
        } finally {
          snapshotHolder.finish?.();
          if (snapshotHolder.scope) await snapshotHolder.scope.close();
        }
      }
    }
  }
  private async finishCommandResources( status: number, outputs: Set<OutputFinalizer>, inputs: Set<{ close(): void | Promise<void> }>, processSubstitutions: (() => Promise<void>)[], outputFailuresOut?: OutputFailureTracker, ): Promise<void> {
    if (outputs.size > 0) {
      const pending = [...outputs];
      outputs.clear();
      const settled = await Promise.allSettled(pending.map(close => close({ status })));
      for (const [index, result] of settled.entries()) {
        const descriptor = pending[index]?.descriptor;
        if (result.status === "rejected" && descriptor && outputFailuresOut) {
          (outputFailuresOut.list ??= []).push({ descriptor, reason: result.reason });
        }
      }
      if (status !== 0 && outputFailuresOut) outputFailuresOut.outputStatus = status;
      throwCleanupFailures(settled.filter(result => result.status === "rejected").map(result => result.reason));
    }
    if (inputs.size > 0) {
      const pendingInputs = [...inputs];
      inputs.clear();
      await Promise.allSettled(pendingInputs.map(input => input.close()));
    }
    if (processSubstitutions.length > 0) {
      const pending = processSubstitutions.splice(0);
      for (const callback of pending) await callback();
    }
  }
  private async cleanupCommandResources( references: PipeDescriptorFrame | undefined, outputs: Set<OutputFinalizer>, inputs: Set<{ close(): void | Promise<void> }>, processSubstitutions: (() => Promise<void>)[], allocation: ReturnType<Runtime["budget"]["values"]["scope"]>, diagnosticFailure: NounsetDiagnosticFailure | undefined, io: IO, ): Promise<void> {
    await Promise.allSettled([
      ...(references ? [references.close()] : []), ...[...outputs].map(async close => close({ reason: new FsError("ECANCELED", { syscall: "redirect" }) })), ...[...inputs].map(async input => input.close()), ]).then(async results => {
      if (processSubstitutions.length > 0) await Promise.allSettled(processSubstitutions.splice(0).map(callback => callback()));
      const failures = results.filter(result => result.status === "rejected").map(result => result.reason);
      if (diagnosticFailure) io[invocationScope].failures.push(...failures);
      else throwCleanupFailures(failures);
    }).finally(() => allocation.close());
  }
  private async executeCompoundCommand( command: Exclude<Command, { kind: "simple" }>, state: State, io: IO, inputs: Set<{ close(): void | Promise<void> }>, outputs: Set<OutputFinalizer>, allocation: ReturnType<Runtime["budget"]["values"]["scope"]>, terminal: IO["terminal"], casePatternResume?: CasePatternResume, ): Promise<{ status: number; io: IO; diagnosticFailure: NounsetDiagnosticFailure | undefined }> {
    let status = 0;
    let diagnosticFailure: NounsetDiagnosticFailure | undefined;
    if (command.kind === "coproc") {
      status = await this.coprocess(command, state, io);
      return { status, io, diagnosticFailure };
    }
    if (command.kind === "function") {
      if (state.readonlyFunctions?.has(command.name)) {
        await this.diagnostic(io, `${command.name}: readonly function`);
        status = 1;
      } else if ((state.profile === "sh" || state.posix) && (specialBuiltinNames.has(command.name) || state.extensions?.builtins.get(command.name)?.special)) {
        await this.diagnostic(io, `\`${command.name}': is a special builtin`);
        throw new Flow("exit", 2);
      } else {
        const body = { ...command.body, sourceName: io.scriptName ?? "shell", sourceFile: state.sourceNames?.[0] ?? "environment" };
        const offset = io.diagnosticOffset ?? 0;
        const bodyLine = io.functionCommandLines?.get(command.body);
        if (bodyLine !== undefined) body.line = bodyLine - offset;
        functionDiagnostics.set(body, { offset, ...(bodyLine === undefined ? {} : { lines: io.functionCommandLines! }) });
        writableFunctions(state).set(command.name, body);
        if (state.allexport) (state.exportedFunctions ??= new Set()).add(command.name);
        status = 0;
      }
      return { status, io, diagnosticFailure };
    }
    const functionFlow = io.functionBodyFlow?.target === command ? io.functionBodyFlow : undefined;
    // Compound redirections keep background readers on the inherited cursor.
    // A redirection on a simple function call does not establish this scope.
    if (command.redirects.length) io = { ...io, compoundInputRedirected: command.redirects.some(redirect =>
      ["<", "<>", "<&", "<<", "<<-", "<<<"].includes(redirect.operator)) };
    if (command.kind === "subshell") {
      const child = tryCloneStateSync(state) ?? await cloneState(state, this.signal);
      const directory = this.directoryReferences.get(stateMonitor(state)?.raw ?? state);
      // Share the lookup lifetime, but keep child cd/rename path state separate.
      if (directory) this.directoryReferences.set(stateMonitor(child)?.raw ?? child, { ...directory, release: directory.lifetime.acquire() });
      child.extensions = undefined;
      let started = false;
      try {
        child.extensions = forkExtensions(state.extensions, "subshell");
        child.isolated = true;
        child.commandString = false;
        child.subshellEnvironment = true;
        child.variables.BASH_SUBSHELL = String(Number(state.variables.BASH_SUBSHELL ?? 0) + 1);
        child.loopDepth = 0;
        // Bash parenthesized groups stop inherited loop control, unlike command substitutions.
        (child as { _subshellInLoop?: boolean })._subshellInLoop = false;
        if (state.extensions?.checkpoints.length) await this.extensionCheckpoint("child-job-install", state, io);
        // Expansion side effects and named descriptors belong to the child too.
        io = await this.redirect(command.redirects, child, io, inputs, outputs, true);
        if (terminal) {
          terminal.io = io;
          await terminal.frame.reconcile(io.descriptors!);
        }
        started = true;
        status = await this.run(command.body, child, io);
      } finally {
        try {
          if (!started) {
            try {
              if (child.extensions?.cleanup.length) await io[invocationScope].cleanup(() => this.releaseExtensions(child));
            } finally {
              try { await closeExecDescriptors(child); }
              finally { await io[invocationScope].cleanup(() => this.releaseCwd(child)); }
            }
          }
        } finally { stateMonitor(child)?.closeValues(); }
      }
      return { status, io, diagnosticFailure };
    }
    try {
      io = await this.redirect(command.redirects, state, io, inputs, outputs, false, true);
      if (terminal) {
        terminal.io = io;
        await terminal.frame.reconcile(io.descriptors!);
      }
      if (command.kind === "conditional") {
        if (io.assignmentDiagnosticContext) io.assignmentDiagnosticContext.name = "[[";
        try {
          const directory = this.directoryReferences.get(stateMonitor(state)?.raw ?? state);
          // The getter's receiver is the conditional context, not the runtime.
          // eslint-disable-next-line @typescript-eslint/no-this-alias
          const runtime = this;
          status = await evaluateConditional(command.expression, {
            ...(directory?.path === state.cwd ? { statCwdChild: async (name: Uint8Array) => {
              this.signal.throwIfAborted();
              // Cwd tracking is uncharged; each predicate's fresh lookup is not.
              this.budget.chargeFs();
              const child = await directory.fs.lookup(directory.entry.ino, name, { signal: this.signal });
              try { this.signal.throwIfAborted(); return child.attr; }
              finally { await directory.fs.forget(child.ino, 1); }
            } } : {}),
            ...(state.xtrace ? { trace: async (expression: string) => this.trace(`[[ ${expression} ]]`, state, io) } : {}),
            descriptorExists: number => {
              const descriptor = io.descriptors?.get(number);
              return descriptor !== undefined && !descriptor.closed;
            },
            shellPredicates: { sameFile: (left, right) => sameDescriptorFile(this.fs, io, left, right, this.signal), descriptorStat: async number => {
              const descriptor = io.descriptors?.get(number);
              if (!descriptor || descriptor.closed) return undefined;
              if (!descriptor.file) throw new FsError("ENOTSUP", { message: "descriptor metadata is unavailable" });
              return descriptor.file.getattr({ signal: this.signal });
            } },
            get fs() { return runtime.fs; }, cwd: state.cwd, signal: this.signal, predicateIdentity: io.capabilities?.predicateIdentity, reference: name => state.variableAttributes?.get(name)?.includes("n") ?? false, locale: state.variables.LC_ALL || state.variables.LC_COLLATE || state.variables.LANG || "C", characterLocale: state.variables.LC_ALL || state.variables.LC_CTYPE || state.variables.LANG || "", ignoreCase: !!state.nocasematch, extglob: true, work: { remaining: this.budget.limits.maxExpansionBytes, signal: this.signal, exhausted: (): never => this.budget.fail("maxExpansionBytes"), allocation }, expand: async (word, pattern = false) => {
              const fast = !pattern ? this.fastValueWord(word, state, { ...io, nameExpansionContext: "conditional" }, false, false, false, false) : undefined;
              if (fast !== undefined) return fast;
              return concatShellValues(await this.valueWord(word, state, { ...io, nameExpansionContext: "conditional" }, false, pattern, false, pattern), allocation);
            }, arithmetic: async value => {
              try { return await this.arithmeticValue(prepareArithmetic(value || "0", this.budget.parsing), state, io); }
              catch (error) {
                this.signal.throwIfAborted();
                if (!(error instanceof PublicDiagnostic)) throw error;
                await this.diagnostic(io, `[[: ${error.message}`);
                return undefined;
              }
            }, regex: (subject, pattern, negated) => this.ere(subject, pattern, state, { ...io, nameExpansionContext: "conditional" }, negated), option: name => shellOptionEnabled(state, name, true), present: (name, operand) => this.variablePresent(state, name, io, operand), }, this.conditionalCollation);
        } catch (error) {
          this.signal.throwIfAborted();
          if (error instanceof NounsetDiagnosticFailure) { diagnosticFailure = error; throw error; }
          if (error instanceof EreProfileLimitError) {
            try { await this.diagnostic(io, `[[ ${error.message}`); }
            catch (reason) { this.signal.throwIfAborted(); if (reason instanceof ShellLimitError) throw reason; diagnosticFailure = new NounsetDiagnosticFailure(reason); throw diagnosticFailure; }
            status = 3;
          } else if (error instanceof ConditionalUnsupported) {
            try { await this.diagnostic(io, error.message); }
            catch (reason) { this.signal.throwIfAborted(); if (reason instanceof ShellLimitError) throw reason; diagnosticFailure = new NounsetDiagnosticFailure(reason); throw diagnosticFailure; }
            status = 2;
          } else if (error instanceof PublicDiagnostic) {
            await this.diagnostic(io, `[[: ${error.message}`);
            status = 1;
          } else {
            if (error instanceof ExpansionFailure || error instanceof Flow || error instanceof ShellLimitError || error instanceof ShellSyntaxError || error instanceof ArrayFailure) throw error;
            diagnosticFailure = new NounsetDiagnosticFailure(error);
            throw diagnosticFailure;
          }
        }
      } else if (command.kind === "arithmetic") {
        if (io.assignmentDiagnosticContext) io.assignmentDiagnosticContext.name = "((";
        try {
          status = Number(await this.expandedArithmeticValue(command.expression, state, io, true) === 0n);
        }
        catch (error) {
          this.rethrowArithmeticControl(error);
          if (io.execution) io.execution.arithmeticDiagnostic = true;
          const detail = message(error, this.budget.onInternalError);
          await this.diagnostic(io, error instanceof PublicDiagnostic && detail.endsWith(": readonly variable") ? detail : `((: ${detail}`);
          status = 1;
        }
      } else if (command.kind === "group") {
        const resume = (command as { _resumeSyncCursor?: { listIndex: number; pipelineIndex: number } })._resumeSyncCursor;
        if (resume) {
          (command as { _resumeSyncCursor?: undefined })._resumeSyncCursor = undefined;
          status = await this.script(command.body, state, io, resume.listIndex, resume.pipelineIndex, true);
        } else {
          status = await this.script(command.body, state, io);
        }
      } else if (command.kind === "if") {
        const ifResume = (command as { _resumeSyncScript?: { script: Script; listIndex: number; pipelineIndex: number } })._resumeSyncScript;
        if (ifResume) {
          (command as { _resumeSyncScript?: undefined })._resumeSyncScript = undefined;
          status = await this.script(ifResume.script, state, io, ifResume.listIndex, ifResume.pipelineIndex, true);
        } else {
          const conditionResume = (command as { _resumeSyncIfCondition?: { branchIndex: number; listIndex: number; pipelineIndex: number } })._resumeSyncIfCondition;
          (command as { _resumeSyncIfCondition?: undefined })._resumeSyncIfCondition = undefined;
          let matchedBranch = false;
          for (let branchIndex = conditionResume?.branchIndex ?? 0; branchIndex < command.branches.length; branchIndex++) {
            const branch = command.branches[branchIndex]!;
            const resume = branchIndex === conditionResume?.branchIndex ? conditionResume : undefined;
            const conditionStatus = await this.script(branch.condition, state, { ...io, execution: { ignoreErrexit: true } }, resume?.listIndex ?? 0, resume?.pipelineIndex ?? 0, resume !== undefined);
            if (conditionStatus === 0) {
              status = await this.script(branch.body, state, io);
              matchedBranch = true;
              break;
            }
          }
          if (!matchedBranch) status = command.otherwise ? await this.script(command.otherwise, state, io) : 0;
        }
      } else if (command.kind === "case") {
        if (state.xtrace) await this.trace(`case ${command.subject.spelling ?? command.subject.plain ?? ""} in`, state, io);
        const caseResumeSlow = (command as { _resumeSyncScript?: { script: Script; listIndex: number; pipelineIndex: number } })._resumeSyncScript;
        if (caseResumeSlow) {
          (command as { _resumeSyncScript?: undefined })._resumeSyncScript = undefined;
          status = await this.script(caseResumeSlow.script, state, io, caseResumeSlow.listIndex, caseResumeSlow.pipelineIndex, true);
        } else
        if (hasActiveExtensions(state)) {
          const description = `case ${command.subject.spelling ?? command.subject.plain ?? ""} in `;
          if (!state.extensions.eventDepth) publishCommandSpelling(state, description);
          if (await this.extensionEvent("command", state, io, state.status, description)) status = state.status;
          else {
            const subject = (await this.word(command.subject, state, { ...io, nameExpansionContext: "case" }, false)).join(" ");
            const work = { remaining: this.budget.limits.maxExpansionBytes, signal: this.signal, exhausted: (): never => this.budget.fail("maxExpansionBytes"), allocation };
            const matchSubject = await patternText(subject, byteLocale(state.variables), work);
            let fallthrough = false;
            let patterns = 0;
            for (const clause of command.clauses) {
              let matched = fallthrough;
              if (!matched) for (const word of clause.patterns) {
                if (++patterns % 128 === 0) await yieldTurn(this.signal);
                const literal = !state.nocasematch && word.parts.length > 0 && word.parts.every(part => part.quoted)
                  ? this.fastValueWord(word, state, { ...io, nameExpansionContext: "case" }, false, false, false, false) : undefined;
                if (typeof literal === "string") {
                  if (literal === subject) { matched = true; break; }
                  continue;
                }
                const pattern = (await this.word(word, state, { ...io, nameExpansionContext: "case" }, false, true))[0] ?? "";
                if (await matchesPattern(await patternText(pattern, byteLocale(state.variables), work), matchSubject, work, !!state.nocasematch, !!state.extglob,
                  { collate: state.variables.LC_ALL || state.variables.LC_COLLATE || state.variables.LANG || "C", ctype: state.variables.LC_ALL || state.variables.LC_CTYPE || state.variables.LANG || "" })) { matched = true; break; }
              }
              if (!matched) continue;
              status = clause.body.lists.length ? await this.script(clause.body, state, io) : 0;
              if (clause.terminator === ";;" || clause.terminator === "esac") break;
              fallthrough = clause.terminator === ";&";
            }
          }
        } else {
          const subject = casePatternResume?.subject ?? (await this.word(command.subject, state, { ...io, nameExpansionContext: "case" }, false)).join(" ");
          const work = { remaining: casePatternResume?.remaining ?? this.budget.limits.maxExpansionBytes, signal: this.signal, exhausted: (): never => this.budget.fail("maxExpansionBytes"), allocation };
          const matchSubject = await patternText(subject, byteLocale(state.variables), work);
          let fallthrough = false;
          let patterns = 0;
          for (let clauseIndex = casePatternResume?.clauseIndex ?? 0; clauseIndex < command.clauses.length; clauseIndex++) {
            const clause = command.clauses[clauseIndex]!;
            const resume = clauseIndex === casePatternResume?.clauseIndex ? casePatternResume : undefined;
            let matched = fallthrough || resume?.matched;
            if (!matched) for (let patternIndex = resume?.patternIndex ?? 0; patternIndex < clause.patterns.length; patternIndex++) {
              if (++patterns % 128 === 0) await yieldTurn(this.signal);
              const word = clause.patterns[patternIndex]!;
              const resumedPattern = patternIndex === resume?.patternIndex ? resume.pattern : undefined;
              const literal = resumedPattern === undefined && !state.nocasematch && word.parts.length > 0 && word.parts.every(part => part.quoted)
                ? this.fastValueWord(word, state, { ...io, nameExpansionContext: "case" }, false, false, false, false) : undefined;
              if (typeof literal === "string") {
                if (literal === subject) { matched = true; break; }
                continue;
              }
              const pattern = resumedPattern ?? (await this.word(word, state, { ...io, nameExpansionContext: "case" }, false, true))[0] ?? "";
              if (await matchesPattern(await patternText(pattern, byteLocale(state.variables), work), matchSubject, work, !!state.nocasematch, !!state.extglob,
                { collate: state.variables.LC_ALL || state.variables.LC_COLLATE || state.variables.LANG || "C", ctype: state.variables.LC_ALL || state.variables.LC_CTYPE || state.variables.LANG || "" })) { matched = true; break; }
            }
            if (!matched) continue;
            status = clause.body.lists.length ? await this.script(clause.body, state, io) : 0;
            if (clause.terminator === ";;" || clause.terminator === "esac") break;
            fallthrough = clause.terminator === ";&";
          }
        }
      } else {
      const loopRestoration = stateMonitor(state)?.restoration();
      state.loopDepth++;
      try {
        if (command.kind === "for") {
          const rawLoopState = stateMonitor(state)?.raw ?? state;
          const range = command.words?.length === 1 && rawLoopState.braceexpand !== false
            ? parseNumericBraceRange(command.words[0]!) : undefined;
          if (range) {
            // Admit the entire expansion before body effects, but retain no unused terms.
            if (range.count > this.budget.limits.maxExpansionFields) this.budget.fail("maxExpansionFields");
            if (range.count * range.maxTermBytes > this.budget.limits.maxExpansionBytes) this.budget.fail("maxExpansionBytes");
            this.budget.cpuCheckpoint();
            io[valueScope]?.reserveBytes(128 + (range.prefix.length + range.suffix.length) * 2);
          }
          const quotedPositionals = command.words?.length === 1
            && (command.words[0]!.spelling === '"$@"' || command.words[0]!.spelling === '"${@}"');
          // shift advances an offset or replaces the vector; set and function calls
          // also replace it. Retain the entry vector and offset without copying it.
          const borrowPositionals = (!command.words || quotedPositionals) && !hasActiveExtensions(rawLoopState)
            && !stateMonitor(state)?.positionals.hasObjectValues();
          let arrayLoopValues: readonly ShellValue[] | undefined;
          if (command.words?.length === 1 && !hasActiveExtensions(rawLoopState)) {
            const word = command.words[0]!;
            const part = word.parts.find(part => part.kind === "variable");
            if (part?.kind === "variable" && !rawLoopState.variableAttributes?.get(part.name)?.includes("n") && word.spelling === '"${' + part.name + '[@]}"') {
              const binding = arrayStore(rawLoopState)?.get(part.name);
              if (binding && !binding.associative) {
                const owner = this.arrayExpansionOwner(state, io);
                const holding = owner.hold();
                binding.retain();
                try {
                  await this.prepareArrayObservers(state, owner);
                  const snapshot = await binding.loopValues(owner, this.signal);
                  if (snapshot.values.length > this.budget.limits.maxExpansionFields) this.budget.fail("maxExpansionFields");
                  if (snapshot.bytes > this.budget.limits.maxExpansionBytes) this.budget.fail("maxExpansionBytes");
                  arrayLoopValues = snapshot.values;
                } finally { await binding.release(); holding.release(); }
              }
            }
          }
          const values = range ? undefined : borrowPositionals ? rawLoopState.positional
            : arrayLoopValues ?? (command.words ? await this.valueWords(command.words, state, io) : this.positionalValues(state));
          const start = borrowPositionals ? rawLoopState.positionalOffset ?? 0 : 0;
          if (values && borrowPositionals && quotedPositionals) {
            if (values.length - start > this.budget.limits.maxExpansionFields) this.budget.fail("maxExpansionFields");
            if (this.budget.limits.maxExpansionBytes !== Infinity) {
              let bytes = 0;
              for (let index = start; index < values.length; index++) {
                if ((index & 127) === 0) this.budget.cpuCheckpoint();
                bytes += shellValueByteLength(values[index]!);
                if (bytes > this.budget.limits.maxExpansionBytes) this.budget.fail("maxExpansionBytes");
              }
            }
          }
          const canFastAssignLoopVar = isShellIdentifier(command.name) && command.name !== "OPTIND" && !command.name.includes("[") && !rawLoopState.readonlyVariables?.has(command.name) && !hasActiveVariableAttributes(rawLoopState) && !guestArrays(rawLoopState) && !arrayStore(rawLoopState)?.get(command.name);
          let description: string | undefined;
          let loopTurn = 0;
          const count = range?.count ?? values!.length;
          for (let index = start; index < count; index++) {
            const value = range ? `${range.prefix}${range.start + index * range.step}${range.suffix}` : values![index]!;
            this.budget.loop();
            if ((++loopTurn & 127) === 0) {
              if (this.budget._hasExternalSignal || hasYieldCheckpoint(this.signal) || (loopTurn & 2047) === 0) await yieldTurn(this.signal);
              else runYieldCheckpoint(this.signal);
            }
            if (state.xtrace || hasActiveExtensions(rawLoopState)) {
              description ??= `for ${command.name} in ${command.words?.map(word => word.spelling ?? word.plain ?? "").join(" ") ?? '"$@"'}`;
              if (state.xtrace) await this.trace(description, state, io);
              if (hasActiveExtensions(rawLoopState)) {
                if (!rawLoopState.extensions?.eventDepth) publishCommandSpelling(state, description);
                if (await this.extensionEvent("command", state, io, state.status, description)) continue;
              }
            }
            if (io.assignmentDiagnosticContext) io.assignmentDiagnosticContext.name = undefined;
            if (state.variableAttributes?.get(command.name)?.includes("n")) {
              const target = shellValueText(value);
              if (!variableTarget(target) || target === command.name) throw new CommandFailure(`${target}: invalid name reference`, 1);
              await this.writeVariable(state, command.name, value, io, "assignment", false);
            } else if (canFastAssignLoopVar && !rawLoopState.variableAttributes?.get(command.name) && !rawLoopState.readonlyVariables?.has(command.name) && !arrayStore(rawLoopState)?.get(command.name)) {
              publishVariable(rawLoopState, command.name, value);
              if (rawLoopState.allexport) state.exported.add(command.name);
            } else await this.assignVariable(state, command.name, value, io);
            const result = await this.loopBody(command.body, state, io);
            status = result.status;
            if (result.stop) break;
          }
        } else if (command.kind === "arithmetic-for") {
          const rawArithState = stateMonitor(state)?.raw ?? state;
          const evaluate = async (program: ArithmeticProgram | undefined): Promise<bigint | undefined> => {
            if (hasActiveExtensions(rawArithState)) {
              const description = `((${program?.source.trimStart() ?? "1"}))`;
              if (!rawArithState.extensions.eventDepth) publishCommandSpelling(state, description);
              if (await this.extensionEvent("command", state, io, state.status, description)) return 0n;
            }
            if (!program) return 1n;
            try { return await this.expandedArithmeticValue(program, state, io); }
            catch (error) {
              this.rethrowArithmeticControl(error);
              const detail = message(error, this.budget.onInternalError);
              await this.diagnostic(io, error instanceof PublicDiagnostic && detail.endsWith(": readonly variable") ? detail : `((: ${detail}`);
              return undefined;
            }};
          const evaluateSyncNonZero = (program: ArithmeticProgram | undefined): boolean | Promise<bigint | undefined> => {
            if (hasActiveExtensions(rawArithState)) return evaluate(program);
            if (!program) return true;
            if (!program.error && !guestArrays(rawArithState) && (!program.hasMutation || !arithTreeTouchesArray(program.tree, arrayStore(rawArithState))) && !program.hasSubscript && !hasActiveVariableAttributes(rawArithState)) {
              const snap = this.budget.parsing.snapshot();
              try { const r = this.syncShellArithmeticNonZero(program, rawArithState, io.diagnosticLine); if (r !== undefined) return r; }
              catch (error) {
                if (error instanceof ArrayFailure) this.budget.parsing.restore(snap); else {
                  this.rethrowArithmeticControl(error);
                  const detail = message(error, this.budget.onInternalError);
                  return this.diagnostic(io, error instanceof PublicDiagnostic && detail.endsWith(": readonly variable") ? detail : `((: ${detail}`).then(() => undefined);
                }
              }
            }
            return evaluate(program);};
          const initOrPromise = evaluateSyncNonZero(command.expressions[0]);
          if ((typeof initOrPromise === "boolean" ? initOrPromise : await initOrPromise) === undefined) return { status: 1, io, diagnosticFailure };
          let loopTurn = 0;
          const arithMonitor = stateMonitor(state);
          const enableArithForBatch = !this._syncArithRawWriteOnly && Boolean(arithMonitor) && !hasActiveExtensions(rawArithState) && !hasActiveVariableAttributes(rawArithState) && !rawArithState.readonlyVariables?.size && !rawArithState.allexport;
          const batchTouched = enableArithForBatch ? new Set<string>() : undefined;
          if (enableArithForBatch) {
            this._syncArithRawWriteOnly = true;
            this._syncArithTouched = batchTouched;
          }
          try {
            while (true) {
              if ((++loopTurn & 127) === 0) {
                if (this.budget._hasExternalSignal || hasYieldCheckpoint(this.signal) || (loopTurn & 2047) === 0) await yieldTurn(this.signal);
                else runYieldCheckpoint(this.signal);
              }
              const condOrPromise = evaluateSyncNonZero(command.expressions[1]);
              if (typeof condOrPromise === "boolean") {
                if (!condOrPromise) break;
              } else {
                const condition = await condOrPromise;
                if (condition === undefined) return { status: 1, io, diagnosticFailure };
                if (condition === 0n) break;
              }
              this.budget.loop();
              const result = await this.loopBody(command.body, state, io);
              status = result.status;
              if (result.stop) break;
              const stepOrPromise = evaluateSyncNonZero(command.expressions[2]);
              if ((typeof stepOrPromise === "boolean" ? stepOrPromise : await stepOrPromise) === undefined) { status = 1; break; }
            }
          } finally {
            if (enableArithForBatch && arithMonitor && batchTouched) {
              this._syncArithRawWriteOnly = false;
              this._syncArithTouched = undefined;
              for (const vName of batchTouched) {
                const vVal = rawArithState.variables[vName];
                if (typeof vVal === "string") arithMonitor.publishStringVariable(vName, vVal);
                else if (vVal === undefined) delete arithMonitor.proxy.variables[vName];
              }
            }
          }
        } else if (command.kind === "select") {
          const values = command.words ? await this.valueWords(command.words, state, io) : this.positionalValues(state);
          if (values.length) {
          const input = io.stdin instanceof ShellInput ? io.stdin : new ShellInput(io.stdin, this.budget, this.signal);
          const work = { remaining: this.budget.limits.maxExpansionBytes * 8, signal: this.signal, exhausted: (): never => this.budget.fail("maxExpansionBytes") };
          let showMenu = true;
          while (true) {
            this.budget.loop();
            const responseAllocation = this.budget.values.scope();
            try {
              if (showMenu) {
                const output = this.bufferedFileOutput(io, 2);
                try { await selectMenu(values, state.variables.COLUMNS, byteLocale(state.variables), output ?? io.stderr, work, responseAllocation); }
                finally { await output?.flush(); }
              }
              const prompt = stateMonitor(state)?.values.get("PS3", state.variables.PS3 ?? "#? ") ?? state.variables.PS3 ?? "#? ";
              await io.stderr.write(shellValueBytes(prompt, responseAllocation));
              const line = await input.selectLine(responseAllocation);
              if (state.readonlyVariables?.has("REPLY")) {
                await this.diagnostic(io, "REPLY: readonly variable");
                await writeText(io.stdout, "\n");
                status = 1;
                break;
              }
              await this.writeVariable(state, "REPLY", line.value, io);
              if (!line.terminated) { await writeText(io.stdout, "\n"); status = 1; break; }
              const bytes = shellValueBytes(line.value, responseAllocation);
              if (!bytes.length) { showMenu = true; continue; }
              let choice = 0;
              let phase: "start" | "digits" | "tail" = "start";
              let valid = true;
              let negative = false;
              let digits = false;
              for (const byte of bytes) {
                const pending = stringCheckpoint(work);
                if (pending) await pending;
                if (byte === 32 || byte >= 9 && byte <= 13) { if (phase === "digits") phase = "tail"; continue; }
                if (phase === "start" && (byte === 43 || byte === 45)) { negative = byte === 45; phase = "digits"; continue; }
                if (phase === "tail" || byte < 48 || byte > 57) { valid = false; continue; }
                phase = "digits";
                digits = true;
                choice = Math.min(values.length + 1, choice * 10 + byte - 48);
              }
              await this.assignVariable(state, command.name, valid && digits && !negative && choice >= 1 && choice <= values.length ? values[choice - 1]! : "", io);
            } finally { responseAllocation.close(); }
            const result = await this.loopBody(command.body, state, io);
            status = result.status;
            if (result.stop) break;
            showMenu = shellValueByteLength(stateMonitor(state)?.values.get("REPLY", state.variables.REPLY ?? "") ?? state.variables.REPLY ?? "") === 0;
          }
          }
        } else {
          const conditionExecution = { ignoreErrexit: true, arithmeticDiagnostic: false };
          const conditionIO = { ...io, execution: conditionExecution };
          let loopTurn = 0;
          while (true) {
            if ((++loopTurn & 127) === 0) {
              if (this.budget._hasExternalSignal || hasYieldCheckpoint(this.signal) || (loopTurn & 2047) === 0) await yieldTurn(this.signal);
              else runYieldCheckpoint(this.signal);
            }
            conditionExecution.arithmeticDiagnostic = false;
            let condition: number;
            try { condition = await this.script(command.condition, state, conditionIO); }
            catch (error) {
              if (!(error instanceof Flow) || (error.kind !== "break" && error.kind !== "continue")) throw error;
              status = error.status;
              if (--error.levels > 0) throw error;
              if (error.kind === "break") break;
              continue;
            }
            if (conditionExecution.arithmeticDiagnostic || (condition === 0) !== (command.kind === "while")) break;
            this.budget.loop();
            const result = await this.loopBody(command.body, state, io);
            status = result.status;
            if (result.stop) break;
          }
        }
      } finally {
        if (loopRestoration) loopRestoration.decrementLoopDepth();
        else state.loopDepth--;
      }
      }
      return { status, io, diagnosticFailure };
    } catch (error) {
      if (error instanceof Flow && !(error instanceof NounsetDiagnosticFailure) && (error.kind === "return" || error.kind === "exit" && !error.expansionFailure) && functionFlow) {
        await functionFlow.run(error, io);
      }
      throw error;
    }
  }
  private async handleExecuteCommandError( caught: unknown, command: Command, state: State, io: IO, terminal: IO["terminal"], outputs: Set<OutputFinalizer>, inputs: Set<{ close(): void | Promise<void> }>, processSubstitutions: (() => Promise<void>)[], outputTracker: OutputFailureTracker = {}, ): Promise<{ status: number; diagnosticFailure: NounsetDiagnosticFailure | undefined }> {
      let diagnosticFailure: NounsetDiagnosticFailure | undefined;
      const error = caught instanceof ExecutionFailure ? caught.original : caught;
      const diagnostic = (caught instanceof ExecutionFailure ? caught.diagnostic : undefined)
        ?? (error instanceof ExpansionFailure ? error.diagnostic : undefined);
      if (caught instanceof ExecutionFailure) io = caught.io;
      if (error instanceof NounsetDiagnosticFailure) diagnosticFailure = error;
      this.signal.throwIfAborted();
      if (error instanceof Flow) {
        if (terminal && error.kind === "exit" && !(error instanceof NounsetDiagnosticFailure)) {
          await this.finishShell(state, terminal.io ?? io, error.status);
          terminal.completed = true;
        }
        try {
          await this.finishCommandResources(error.status, outputs, inputs, processSubstitutions, outputTracker);
        }
        catch (reason) {
          this.signal.throwIfAborted();
          if (!outputTracker.list?.length) throw reason;
          await writeText(io.stderr, `${io.scriptName ?? "shell"}: line ${io.diagnosticLine ?? 1}: ${message(reason, this.budget.onInternalError)}\n`);
          for (const failure of outputTracker.list) failure.descriptor.acknowledgeReleaseFailure(failure.reason);
        }
      }
      if (error instanceof Flow || error instanceof ShellLimitError || error instanceof ShellSyntaxError) throw error;
      this.clearOutcomeReport();
      if (error instanceof HereDocumentSyntaxError) {
        await writeDiagnostic(io.stderr, error.diagnostic);
        if (command.kind !== "simple" && command.kind !== "subshell" && command.kind !== "arithmetic" && command.kind !== "conditional") await this.errexit(1, state, io);
        return { status: 1, diagnosticFailure };
      }
      if (errorCode(error) === "EPIPE") {
        acknowledgeOutputFailure(io, error);
        if (outputTracker.list) for (const failure of outputTracker.list) failure.descriptor.acknowledgeReleaseFailure(failure.reason);
        if (command.kind !== "simple" && command.kind !== "subshell" && command.kind !== "arithmetic" && command.kind !== "conditional") await this.errexit(141, state, io);
        return { status: 141, diagnosticFailure };
      }
      if (error instanceof CommandLaunchFailure && launchFailures.has(state)) {
        const report = launchFailureHandlers.get(state);
        if (report) {
          await report(error.execReason);
          return { status: error.status, diagnosticFailure };
        }
      }
      const publicMessage = message(error, this.budget.onInternalError);
      const line = error instanceof ExpansionFailure ? error.line ?? io.diagnosticLine ?? 1 : io.diagnosticLine ?? 1;
      if (error instanceof NounsetFailure || error instanceof ParameterExpansionFailure) {
        const detail = error instanceof ParameterExpansionFailure ? diagnostic ?? publicMessage : publicMessage;
        try { await this.diagnostic({ ...io, diagnosticLine: line }, detail); }
        catch (reason) {
          this.signal.throwIfAborted();
          if (reason instanceof ShellLimitError) throw reason;
          diagnosticFailure = new NounsetDiagnosticFailure(reason);
          throw diagnosticFailure;
        }
        throw completedExit(error instanceof NounsetFailure ? !state.isolated || state.commandString ? 127 : error.status : state.isolated ? 1 : 127, "exit", 1, undefined, true);
      }
      if (error instanceof ArrayFailure) await this.diagnostic({ ...io, diagnosticLine: line }, diagnostic ?? publicMessage);
      else {
        try {
          const origin = io.assignmentDiagnosticContext;
          const namedDeclaration = error instanceof DiscardCommandFailure && error.origin === "declaration" && origin?.name !== undefined;
          const detail = diagnostic ?? `${namedDeclaration ? `${origin.name}: ` : ""}${publicMessage}`;
          await this.diagnostic({ ...io, diagnosticLine: line }, detail);
          acknowledgeOutputFailure(io, error);
          if (outputTracker.list) for (const failure of outputTracker.list) failure.descriptor.acknowledgeReleaseFailure(failure.reason);
        }
        catch (failure) { this.signal.throwIfAborted(); publicDiagnosticMessage(failure, this.budget.onInternalError); }
      }
      if (error instanceof FailglobFailure) throw completedExit(1, state.errexit ? "exit" : "discard");
      if (error instanceof ArithmeticExpansionFailure) throw completedExit(1, state.subshellEnvironment ? "exit" : "discard");
      if (error instanceof ExpansionFailure || error instanceof BraceExpansionFailure) throw completedExit(error instanceof ParameterExpansionFailure && !state.isolated ? 127 : 1);
      if (error instanceof FatalCommandFailure) throw completedExit(error.status);
      if (error instanceof DiscardCommandFailure) throw completedExit(error.status, state.subshellEnvironment ? "exit" : "discard");
      const status = outputTracker.outputStatus ?? (error instanceof CommandFailure ? error.status : 1);
      if (command.kind !== "simple" && command.kind !== "subshell" && command.kind !== "arithmetic" && command.kind !== "conditional") await this.errexit(status, state, io);
      return { status, diagnosticFailure };
  }
  async loopBody(body: Script, state: State, io: IO, startListIndex = 0, startPipelineIndex = 0): Promise<{ status: number; stop: boolean }> {
    let status = 0;
    let control: Flow | undefined;
    try { status = await this.script(body, state, io, startListIndex, startPipelineIndex); }
    catch (error) {
      if (!(error instanceof Flow) || (error.kind !== "break" && error.kind !== "continue")) throw error;
      control = error;
      status = error.status;
    }
    if (state.extensions?.checkpoints.length) await this.extensionCheckpoint("loop-body-complete", state, io);
    if (control && --control.levels > 0) throw control;
    return { status, stop: control?.kind === "break" };
  }
  async document(document: HereDocument, state: State, io: IO, line = document.endLine): Promise<ShellValue> {
    this.signal.throwIfAborted();
    let value = "";
    let fragments: ShellValue[] | undefined;
    const allocation = this.budget.values.scope();
    let size = 0;
    let words = 0;
    const warnings: string[] = [];
    const expansion = { hasAt: false, emptySlice: false };
    const starFragments = new Set<number>();
    const emptyFragments = new Set<number>();
    const append = (part: ShellValue, unquoted = false, preserveEmpty = false): void => {
      if (!fragments && typeof part === "string" && !unquoted && !preserveEmpty) value += part;
      else {
        if (!fragments) {
          allocation.reserve(64 + value.length * 2, 2);
          fragments = value ? [value] : [];
          value = "";
        }
        allocation.reserve(32 + (typeof part === "string" ? part.length * 2 : 0), 1);
        if (unquoted) { allocation.reserve(32, 1); starFragments.add(fragments.length); }
        if (preserveEmpty) { allocation.reserve(32, 1); emptyFragments.add(fragments.length); }
        fragments.push(part);
      }
    };
    try {
      for (const word of hereDocumentWords(document, line, byteLocale(state.variables), warnings, this.budget.parsing, state.extensions?.syntax, !!state.extglob)) {
        this.signal.throwIfAborted();
        for (const warning of warnings.splice(0)) await writeDiagnostic(io.stderr, `shell: warning: ${warning}\n`);
        if (++words % 128 === 0) await yieldTurn(this.signal);
        const unquotedStar = word.parts.some(part => part.kind === "variable" && part.name === "*" && !part.length && !part.operator && !part.substring && !part.transform);
        expansion.emptySlice = false;
        for (const part of await this.valueWord(word, state, { ...io, nameExpansionContext: "document", documentExpansion: expansion }, false, false, false, false, undefined, true, false)) {
          size += shellValueByteLength(part);
          if (size > this.budget.limits.maxExpansionBytes) this.budget.fail("maxExpansionBytes");
          append(part, unquotedStar, expansion.emptySlice && shellValueByteLength(part) === 0);
        }
      }
      if (expansion.hasAt && starFragments.size && fragments) {
        // Bash splits unquoted $* only when the document also expands an @ list.
        // Protected text on either side keeps boundary fields; empty IFS uses space.
        const original = fragments;
        fragments = undefined;
        const ifs = this.ifs(state) ?? " \t\n";
        const separators = ifs === "" ? " " : stateMonitor(state)?.values.get("IFS", ifs) ?? ifs;
        let present = false;
        let boundary = false;
        let pendingSpaces = 0;
        const field = (part: ShellValue): void => {
          if (boundary) { pendingSpaces++; boundary = false; }
          if (pendingSpaces) { append(" ".repeat(pendingSpaces)); pendingSpaces = 0; }
          append(part);
          present = true;
        };
        for (const [index, part] of original.entries()) {
          if (!starFragments.has(index)) {
            if (shellValueByteLength(part) > 0 || emptyFragments.has(index)) field(part);
            continue;
          }
          for await (const piece of this.splitRawValue(part, separators, { ...io, [valueScope]: allocation }, byteLocale(state.variables))) {
            if (!piece.separator) field(piece.value);
            else if (piece.whitespace) { if (present) boundary = true; }
            else { pendingSpaces++; present = false; boundary = false; }
          }
        }
        if (pendingSpaces > 1) append(" ".repeat(pendingSpaces - 1));
      }
      return fragments ? concatShellValues(fragments, io[valueScope] ?? allocation) : value;
    } finally {
      try {
        for (const warning of warnings.splice(0)) await writeDiagnostic(io.stderr, `shell: warning: ${warning}\n`);
      } finally { allocation.close(); }
    }
  }
  private async persistDescriptor(state: State, number: number, descriptor: Descriptor = { closed: true }): Promise<void> {
    const raw = stateMonitor(state)?.raw ?? state;
    let frame = execDescriptorFrames.get(raw);
    if (!frame) {
      frame = { descriptors: new DescriptorTable(), releases: new Map() };
      execDescriptorFrames.set(raw, frame);
      this.budget.executionCleanup.register(() => closeExecDescriptors(raw));
    }
    const lifetimeRelease = descriptor.lifetime?.acquire();
    let pipe: PipeDescriptorReference | undefined;
    try { pipe = descriptor.pipe?.acquire(); }
    catch (reason) { await lifetimeRelease?.(); throw reason; }
    if (pipe) descriptor = { ...descriptor, pipe };
    const release = pipe ? async () => { try { await pipe.close(); } finally { await lifetimeRelease?.(); } } : lifetimeRelease;
    const previousRelease = frame.releases.get(number);
    const previousDescriptor = frame.descriptors.get(number);
    if (release) frame.releases.set(number, release); else frame.releases.delete(number);
    frame.descriptors.set(number, descriptor);
    try { await previousRelease?.(); }
    catch (reason) {
      // This command owns the retirement failure; cleanup must not replay it.
      previousDescriptor?.file?.acknowledgeReleaseFailure(reason);
      throw reason;
    }
  }
  async redirect(redirects: readonly Redirect[], state: State, io: IO, inputs: Set<{ close(): void | Promise<void> }>, outputs: Set<OutputFinalizer>, isolatedInlineInput = false, persistMoves = false, fileShortcut = false, line?: number, persistNamed = false, descriptorState = state): Promise<IO> {
    this.signal.throwIfAborted();
    if (redirects.length > this.budget.limits.maxRedirects) this.budget.fail("maxRedirects");
    io.descriptors ??= new Map<number, Descriptor>([
      [0, { input: io.stdin, ...(io.stdinIsDefault === undefined ? {} : { stdinIsDefault: io.stdinIsDefault }) }], [1, { output: io.stdout }], [2, { output: io.stderr }], ]);
    if (redirects.length === 0 && !fileShortcut) {
      const d0 = io.descriptors.get(0);
      const d1 = io.descriptors.get(1);
      const d2 = io.descriptors.get(2);
      if ( (io.stdin === closedSource ? (!d0 || d0.closed) : (d0 && !d0.closed && d0.input === io.stdin && d0.stdinIsDefault === io.stdinIsDefault)) && io.stdout !== closedSink && io.stderr !== closedSink && d1 && !d1.closed && d1.output === io.stdout && d2 && !d2.closed && d2.output === io.stderr) {
        return io;
      }
    }
    const inputDescriptor = io.descriptors.get(0);
    const outputDescriptor = io.descriptors.get(1);
    const errorDescriptor = io.descriptors.get(2);
    const descriptors = new DescriptorTable(io.descriptors);
    if (inputDescriptor?.input !== io.stdin) descriptors.set(0, { input: io.stdin, ...(io.stdinIsDefault === undefined ? {} : { stdinIsDefault: io.stdinIsDefault }) });
    if (outputDescriptor?.output !== io.stdout) descriptors.set(1, { output: io.stdout });
    if (errorDescriptor?.output !== io.stderr) descriptors.set(2, { output: io.stderr });
    const replaced = new Set<number>();
    const namedDescriptors = new Set<number>();
    const references = new PipeDescriptorFrame(io[invocationScope]);
    inputs.add(references);
    const temporaryOutputs = new Map<DescriptorLifetime, OutputFinalizer>();
    let redirectsComplete = false;
    let outputParent: { path: string; entry: ResolvedFusePath; fs: FuseFileSystem; revision: object | undefined } | undefined;
    let variable: string | undefined;
    const replaceDescriptor = async (number: number, next?: Descriptor): Promise<void> => {
      if (variable) namedDescriptors.add(number);
      if (!variable && io.savedExecDescriptors && !io.savedExecDescriptors.has(number)) {
        // Capture after earlier redirects, including persistent named allocations.
        const descriptor = descriptors.get(number) ?? { closed: true };
        const frame = execDescriptorFrames.get(stateMonitor(descriptorState)?.raw ?? descriptorState);
        io.savedExecDescriptors.set(number, { descriptor, revision: frame?.descriptors.revision(number), release: descriptor.lifetime?.acquire() });
      }
      if (variable && next) {
        if (number > 255) throw new PublicDiagnostic("Too many open file descriptors");
        const target = variableTarget(this.referenceName(state, variable))!;
        if (state.readonlyVariables?.has(target.name)) throw new PublicDiagnostic(`${target.name}: readonly variable`);
        await this.assignVariable(state, variable, String(number), currentIO());
        await this.persistDescriptor(descriptorState, number, next);
        // This redirect already applied the revision; later temporary overrides win.
        const frame = execDescriptorFrames.get(stateMonitor(descriptorState)?.raw ?? descriptorState)!;
        io = { ...io, execFrame: frame, execVersion: frame.descriptors.version };
        if (state.varredir_close) inputs.add({ close: async () => {
          if (!persistNamed || !redirectsComplete) await this.persistDescriptor(descriptorState, number);
        } });
      }
      const previous = descriptors.get(number);
      if (previous?.pipe && references.references.has(previous.pipe)) await previous.pipe.close();
      if (next) descriptors.set(number, next);
      else descriptors.delete(number);
      const lifetime = previous?.lifetime;
      const finalize = lifetime && temporaryOutputs.get(lifetime);
      if (lifetime && finalize) {
        for (const descriptor of descriptors.values()) {
          if (!descriptor.closed && descriptor.lifetime === lifetime) return;
        }
        // Drop this redirect's ownership; persistent and child frames keep their leases.
        temporaryOutputs.delete(lifetime);
        outputs.delete(finalize);
        try { await finalize({ status: 0 }); }
        catch (reason) {
          previous?.file?.acknowledgeReleaseFailure(reason);
          throw reason;
        }
      }
    };
    let errorTarget: string | undefined;
    if (io.stdin === closedSource) descriptors.delete(0);
    if (io.stdout === closedSink) descriptors.delete(1);
    if (io.stderr === closedSink) descriptors.delete(2);
    const currentIO = (): IO => {
      const descriptor = descriptors.get(0)?.closed ? undefined : descriptors.get(0);
      const stdinIsDefault = descriptor?.input ? descriptor.stdinIsDefault : false;
      return {
        ...(io.compoundInputRedirected === undefined ? {} : { compoundInputRedirected: io.compoundInputRedirected }),
        ...(io.execVersion === undefined ? {} : { execVersion: io.execVersion }),
        ...(io.execFrame === undefined ? {} : { execFrame: io.execFrame }),
        functionErrexitIO: io.functionErrexitIO,
        capabilities: io.capabilities, ...(io.argv0 === undefined ? {} : { argv0: io.argv0 }), [invocationScope]: io[invocationScope], ...(io.admittedHandles === undefined ? {} : { admittedHandles: io.admittedHandles }), ...(io.processSignals === undefined ? {} : { processSignals: io.processSignals }), ...(io[valueScope] === undefined ? {} : { [valueScope]: io[valueScope] }), ...(io[arrayExpansionOwners] === undefined ? {} : { [arrayExpansionOwners]: io[arrayExpansionOwners] }), ...(io.execution === undefined ? {} : { execution: io.execution }), ...(io.diagnosticLine === undefined ? {} : { diagnosticLine: io.diagnosticLine }), ...(io.diagnosticOffset === undefined ? {} : { diagnosticOffset: io.diagnosticOffset }), ...(io.assignmentDiagnosticContext === undefined ? {} : { assignmentDiagnosticContext: io.assignmentDiagnosticContext }), ...(io.functionCommandLines === undefined ? {} : { functionCommandLines: io.functionCommandLines }), ...(io.diagnosticCommandLines === undefined ? {} : { diagnosticCommandLines: io.diagnosticCommandLines }), ...(io.scriptName === undefined ? {} : { scriptName: io.scriptName }), ...(io.substitutionDiagnosticLine === undefined ? {} : { substitutionDiagnosticLine: io.substitutionDiagnosticLine }), ...(io.substitutionDiagnosticLineForCommand === undefined ? {} : { substitutionDiagnosticLineForCommand: io.substitutionDiagnosticLineForCommand }), ...(io.processSubstitutions === undefined ? {} : { processSubstitutions: io.processSubstitutions }), stdin: descriptor?.input ?? closedSource, ...(stdinIsDefault === undefined ? {} : { stdinIsDefault }), stdout: descriptors.get(1)?.closed ? closedSink : descriptors.get(1)?.output ?? closedSink, stderr: descriptors.get(2)?.closed ? closedSink : descriptors.get(2)?.output ?? closedSink, descriptors, };};
    try { for (const redirect of redirects) {
      variable = typeof redirect.descriptor === "string" ? redirect.descriptor : undefined;
      let number = typeof redirect.descriptor === "number" ? redirect.descriptor : 10;
      if (variable) {
        while (descriptors.has(number) && !descriptors.get(number)!.closed) number++;
      }
      replaced.add(number);
      if (redirect.document || redirect.operator === "<<<") {
        const hereString = redirect.operator === "<<<";
        let value: ShellValue;
        try { value = redirect.document ? await this.document(redirect.document, state, currentIO(), line) : concatShellValues(await this.valueWord(redirect.target, state, currentIO(), false, false, hereString), io[valueScope]); }
        catch (error) {
          if (error instanceof NounsetFailure) throw error;
          if (error instanceof ParameterExpansionFailure && !isolatedInlineInput) throw error;
          if (error instanceof ParameterExpansionFailure) throw new CommandFailure(error.message, state.isolated ? 1 : 127);
          if (error instanceof ExpansionFailure) throw new PublicDiagnostic(error.message);
          throw error;
        }
        if (hereString) {
          if (shellValueByteLength(value) >= this.budget.limits.maxExpansionBytes) this.budget.fail("maxExpansionBytes");
          value = concatShellValues([value, "\n"], io[valueScope]);
        }
        const prepared = prepareBytesInput(typeof value === "string" ? value : shellValueBytes(value, io[valueScope]), this.budget);
        const input = new ShellInput(prepared.source, this.budget, this.commandSignal, prepared.options);
        let retireCleanup: (() => void) | undefined = undefined;
        const lifetime = new DescriptorLifetime(async () => {
          try { await input.close(); } finally { await prepared.close(); }
          // Failed input cleanup still needs the invocation fallback to report it.
          retireCleanup?.();
        });
        inputs.add({ close: () => lifetime.release() });
        retireCleanup = io[invocationScope].register(() => lifetime.release());
        await replaceDescriptor(number, { input, stdinIsDefault: false, lifetime });
        continue;
      }
      // Noninteractive POSIX redirects skip field splitting and globbing, but retain brace expansion.
      const targets = await this.valueWord(redirect.target, state, currentIO(), !state.posix, false, false, false, undefined, false, true);
      if (targets.length !== 1) throw new PublicDiagnostic("Ambiguous redirect");
      const value = targets[0]!;
      const target = shellValueText(value);
      errorTarget = target;
      const bothOutput = redirect.operator === "&>" || redirect.operator === "&>>"
        || redirect.operator === ">&" && !redirect.explicitDescriptor && target !== "-" && !/^\d+-?$/u.test(target);
      if (redirect.operator.endsWith("&") && !bothOutput) {
        if (target === "-") {
          if (variable) {
            // Resolve indexed names and namerefs, retaining ambiguous-redirect errors for unset values.
            const target = variableTarget(variable)!;
            const parameter: Extract<WordPart, { kind: "variable" }> = { kind: "variable", name: target.name, quoted: true, operator: "-", alternate: { offset: 0, parts: [] } };
            if (target.subscript !== undefined) setArraySelector(parameter, { kind: "element", index: this.parameterSubscript(parameter, target.subscript, state) });
            const value = shellValueText(await this.valuePart(parameter, state, currentIO()));
            if (!/^\d+$/u.test(value) || Number(value) > 255) throw new PublicDiagnostic(`${variable}: ambiguous redirect`);
            number = Number(value);
          }
          await replaceDescriptor(number);
        }
        else {
          if (!/^\d+-?$/u.test(target)) throw new PublicDiagnostic(`${target}: Bad file descriptor`);
          const move = target.endsWith("-");
          if (move && !redirect.move) throw new PublicDiagnostic(`${target}: ambiguous redirect`);
          const sourceDescriptor = Number(move ? target.slice(0, -1) : target);
          const descriptor = descriptors.get(sourceDescriptor);
          if (!descriptor || descriptor.closed) throw new PublicDiagnostic(`${move ? sourceDescriptor : target}: Bad file descriptor`);
          const destination = descriptors.get(number);
          const pipe = descriptor.pipe && references.acquire(descriptor.pipe);
          await replaceDescriptor(number, { ...descriptor, coprocess: false, ...(pipe ? { pipe } : {}) });
          if (move && sourceDescriptor !== number) {
            descriptors.delete(sourceDescriptor);
            // Temporary moves restore the source when named or replacing an open destination.
            const persistSourceClose = persistMoves && (persistNamed || !variable && (!destination || destination.closed)) && !replaced.has(sourceDescriptor);
            if (descriptor.pipe && (references.references.has(descriptor.pipe) || persistSourceClose)) await descriptor.pipe.close();
            if (persistSourceClose) descriptor.closed = true;
          }
        }
      } else {
        const sourceDescriptor = descriptorPath(target);
        if (sourceDescriptor !== undefined) {
          const descriptor = descriptors.get(sourceDescriptor);
          if (!descriptor || descriptor.closed) throw new PublicDiagnostic(`${target}: Bad file descriptor`);
          const pipe = descriptor.pipe && references.acquire(descriptor.pipe);
          await replaceDescriptor(number, { ...descriptor, coprocess: false, ...(pipe ? { pipe } : {}) });
          if (bothOutput) {
            replaced.add(2);
            const errorPipe = descriptor.pipe && references.acquire(descriptor.pipe);
            await replaceDescriptor(2, { ...descriptor, ...(errorPipe ? { pipe: errorPipe } : {}) });
          }
          continue;
        }
        const path = pathOf(state, target);
        let pathname: string | BytePath = path;
        if (typeof value !== "string") {
          // Text is only for descriptor syntax and diagnostics; file selection owns bytes.
          const absolute = target.startsWith("/") ? value
            : concatShellValues([pathOf(state, ".").slice(0, -1), value], io[valueScope]);
          const bytes = shellValueBytes(absolute, io[valueScope]);
          io[valueScope]?.reserve(bytes.length + 64, 1);
          pathname = new BytePath(bytes);
        }
        const options = { signal: this.commandSignal };
        const append = redirect.operator === ">>" || redirect.operator === "&>>";
        const cwd = this.directoryReferences.get(stateMonitor(state)?.raw ?? state);
        let directory: { entry: ResolvedFusePath; fs: FuseFileSystem } | undefined = typeof value === "string" && (redirect.operator === "<" || append) && cwd?.path === state.cwd && target !== "" && target !== "." && target !== ".." && !target.includes("/")
          && shellValueByteLength(path) <= (this.sourceFs.pathLimits?.maxPathBytes ?? Infinity)
          && path.split("/").filter(Boolean).length <= Math.min(this.sourceFs.pathLimits?.maxPathComponents ?? Infinity, this.budget.limits.maxPathnameComponents)
          ? cwd : undefined;
        let outputPath = directory ? target : pathname;
        if (outputParent && outputParent.revision !== this.sourceFs.metadataRevision) {
          const previous = outputParent;
          outputParent = undefined;
          await previous.entry.forget();
        }
        // Keep one absolute parent during this list. Every leaf still opens separately;
        // expansion mutations and noncanonical parents require a fresh namespace walk.
        if (typeof value === "string" && redirects.length > 1 && (redirect.operator === ">" || redirect.operator === ">|")
          && !state.noclobber && target.startsWith("/") && !path.endsWith("/")
          && this.sourceFs.metadataRevision !== undefined
          && shellValueByteLength(path) <= (this.sourceFs.pathLimits?.maxPathBytes ?? Infinity)
          && path.split("/").filter(Boolean).length <= Math.min(this.sourceFs.pathLimits?.maxPathComponents ?? Infinity, this.budget.limits.maxPathnameComponents)) {
          const separator = path.lastIndexOf("/");
          const parentPath = path.slice(0, separator) || "/";
          const name = path.slice(separator + 1);
          if (name !== "." && name !== "..") {
            if (outputParent?.path !== parentPath) {
              const previous = outputParent;
              outputParent = undefined;
              await previous?.entry.forget();
              const revision = this.sourceFs.metadataRevision;
              const entry = await resolveFusePath(this.fs, parentPath, options);
              if (entry.attr.type === "directory" && new TextDecoder().decode(entry.canonicalPath.bytes()) === parentPath
                && revision === this.sourceFs.metadataRevision) {
                outputParent = { path: parentPath, entry, fs: this.fs, revision };
              } else await entry.forget();
            }
            if (outputParent) {
              directory = outputParent;
              outputPath = name;
            }
          }
        }
        if (redirect.operator === "<" || redirect.operator === "<>") {
          let resource = await this.getRedirectFs(state.umask ?? 0o022, io[invocationScope], directory);
          let resourceFs = resource.fs;
          let descriptorFs = directory?.fs ?? resourceFs;
          let retained = false;
          try {
          const readwrite = redirect.operator === "<>";
          let resolved: ResolvedFusePath | undefined;
          if (!readwrite) {
            try { resolved = await resolveFusePath(resourceFs, directory ? target : pathname, options); }
            catch (error) {
              if (error !== relativeRedirectSymlink) throw error;
              await resource.release();
              resource = await this.getRedirectFs(state.umask ?? 0o022, io[invocationScope]);
              resourceFs = resource.fs;
              descriptorFs = resourceFs;
              resolved = await resolveFusePath(resourceFs, pathname, options);
            }
          }
          try {
          if (resolved) await interruptible(resourceFs.access(resolved.ino, ACCESS_MODES.R_OK, options), this.signal);
          const stat = resolved?.attr;
          if (stat?.type === "directory" && !fileShortcut) throw new PublicDiagnostic(`${target}: Is a directory`);
          const inputOwner: { input?: ShellInput } = {};
          let closing: Promise<void> | undefined;
          const cleanups: (() => void | Promise<void>)[] = [];
          const close = (): Promise<void> => closing ??= (async () => {
            const failures: unknown[] = [];
            try { await inputOwner.input?.close(); } catch (error) { failures.push(error); }
            for (const cleanup of cleanups) {
              try { await cleanup(); }
              catch (error) { if (!failures.some(failure => Object.is(failure, error))) failures.push(error); }
            }
            try { await resource.release(); } catch (error) { failures.push(error); }
            throwCleanupFailures(failures.filter(error => !(error instanceof PipelineClosed
              && this.signal.aborted && Object.is(error, this.signal.reason))));
          })();
          const lifetime = new DescriptorLifetime(async () => {
            try { await close(); }
            finally { if (readwrite) retireCleanup(); }
            // Read-write failures use output recovery; input failures need the fallback.
            retireCleanup();
          });
          const retireCleanup = io[invocationScope].register(() => lifetime.release());
          retained = true;
          const finalize: OutputFinalizer = () => lifetime.release();
          if (readwrite) outputs.add(finalize);
          else inputs.add({ close: () => lifetime.release() });
          const prepared = stat?.type === "directory" ? prepareBytesInput("", this.budget)
            : await prepareFileInput({ fs: resourceFs, signal: this.commandSignal, readwrite, singlePass: fileShortcut, ...(resolved ? { resolved } : {}), cleanupFailurePrioritySignal: this.budget.signal, registerCleanup: close => {
              cleanups.push(close);
            } }, pathname, this.budget);
          if (!cleanups.includes(prepared.close)) cleanups.push(prepared.close);
          io[invocationScope].assertOpen();
          const input = new ShellInput(prepared.source, this.budget, this.commandSignal, prepared.options);
          inputOwner.input = input;
          const file = prepared.options.descriptor;
          if (readwrite && file) Object.assign(finalize, { descriptor: file });
          if (file) descriptorFileSystems.set(file, descriptorFs);
          let appendOutput = false;
          const output = readwrite && file ? this.budget.sink({ async write(chunk) {
            // Reads can buffer ahead; writes must start at the consumed position.
            const positioned = input.seek !== undefined;
            let offset = 0;
            while (offset < chunk.length) {
              const receipt = appendOutput ? await file.append(chunk.subarray(offset), options) : undefined;
              const written = receipt?.count ?? await file.write(BigInt(input.position), chunk.subarray(offset), options);
              if (written === 0) throw new FsError("EIO", { path, syscall: "write" });
              if (positioned) {
                const position = receipt ? receipt.position : BigInt(input.position + written);
                if (position === undefined || position > BigInt(Number.MAX_SAFE_INTEGER)) throw new FsError("ENOTSUP", { path, syscall: "seek" });
                await input.seek!(Number(position), options.signal);
              }
              offset += written;
            }
          } }, this.commandSignal) : undefined;
          if (output && file) budgetedSinks.get(output)!.file = Object.freeze({
            path, seekable: input.seek !== undefined,
            get position() { return BigInt(input.position); },
            getattr: file.getattr, setattr: file.setattr,
            enableAppend() { options.signal?.throwIfAborted(); appendOutput = true; },
            async seek(position: bigint, controls: FsOptions = {}) {
              if (!input.seek) throw new FsError("ESPIPE", { path, syscall: "seek" });
              if (position < 0n || position > BigInt(Number.MAX_SAFE_INTEGER)) throw new FsError("EINVAL", { path, syscall: "seek" });
              await input.seek(Number(position), controls.signal ?? options.signal);
            },
            sync: file.fsync,
          });
          await replaceDescriptor(number, { input, stdinIsDefault: false, lifetime, ...(file ? { file } : {}), ...(output ? { output } : {}) });
          } catch (error) {
            await resolved?.forget().catch(() => {});
            throw error;
          }
          await resolved?.forget();
          } finally { if (!retained) await resource.release(); }
        } else {
          const resource = await this.getRedirectFs(state.umask ?? 0o022, io[invocationScope], directory);
          const resourceFs = resource.fs;
          const resources = [resource];
          let retained = false;
          const retireOutputCleanups: (() => void)[] = [];
          try {
          let flag: "a" | "wx" | "w" = append ? "a" : state.noclobber && redirect.operator !== ">|" ? "wx" : "w";
          // Opening can create a PATH candidate; an idle handle cannot.
          this.budget.beginPathLookupSuspension();
          let fileOutput;
          let outputOwner = io[invocationScope];
          while (outputOwner.parent) outputOwner = outputOwner.parent;
          try {
            const context = { fs: resourceFs, signal: this.commandSignal, cleanupFailurePrioritySignal: this.budget.signal,
              registerCleanup: (cleanup: () => void | Promise<void>) => { retireOutputCleanups.push(outputOwner.register(cleanup)); } };
            bindFileOutputBudget(context, sink => this.budget.sink(sink, this.commandSignal),
              (chunk, write, preserveReceipt) => this.budget.writeCounted(chunk, write, this.commandSignal, preserveReceipt),
              () => this.budget.limits.maxOutputBytes - this.budget.bytes);
            try {
              try { fileOutput = await openFileOutput(context, outputPath, { flag }); }
              catch (error) {
                if (error !== relativeRedirectSymlink) throw error;
                const fallback = await this.getRedirectFs(state.umask ?? 0o022, io[invocationScope]);
                resources.push(fallback);
                context.fs = fallback.fs;
                fileOutput = await openFileOutput(context, pathname, { flag });
              }
            } catch (error) {
              this.signal.throwIfAborted();
              if (flag !== "wx" || !(error instanceof FsError) || error.code !== "EEXIST") throw error;
              // New files need only exclusive acquisition; inspect existing entries for devices.
              let stat;
              try {
                stat = await statFusePath(resourceFs, pathname, options);
              } catch (statError) {
                this.signal.throwIfAborted();
                // Dangling and looping final symlinks still count as existing files.
                if (!(statError instanceof FsError) || (statError.code !== "ENOENT" && statError.code !== "ELOOP")) throw statError;
              }
              if (!stat || stat.type === "file" || stat.type === "directory") throw error;
              flag = "w";
              fileOutput = await openFileOutput(context, pathname, { flag });
            }
            if (outputParent && directory === outputParent && context.fs === resourceFs) {
              // Our leaf creation is the only expected metadata change during this open.
              outputParent.revision = this.sourceFs.metadataRevision;
            }
            descriptorFileSystems.set(fileOutput.descriptor, directory && context.fs === resourceFs ? directory.fs : context.fs);
          } catch (error) {
            if (flag === "wx" && error instanceof FsError && error.code === "EEXIST") throw new PublicDiagnostic(`${errorTarget}: cannot overwrite existing file`);
            throw error;
          } finally {
            this.budget.endPathLookupSuspension();
          }
          const finalize: OutputFinalizer = async completion => {
            // Flush and release can publish or remove backend entries.
            this.budget.beginPathLookupSuspension();
            try {
              if (this.commandSignal.aborted) await fileOutput.abort(this.commandSignal.reason);
              else if ("reason" in completion) await fileOutput.abort(completion.reason);
              else {
                try {
                  await fileOutput.finish();
                  for (const retire of retireOutputCleanups) retire();
                }
                catch (error) {
                  this.signal.throwIfAborted();
                  if (acknowledgedOutputFailures.has(fileOutput.signal) && Object.is(error, fileOutput.signal.reason)) {
                    // finish() can replay the write error instead of a new release failure.
                    await fileOutput.descriptor.release({ discard: true });
                    for (const retire of retireOutputCleanups) retire();
                  } else if (completion.status === 0 || fileOutput.descriptor && !fileOutput.signal.aborted) throw error;
                }
              }
            } finally {
              this.budget.endPathLookupSuspension();
              for (const resource of resources) await resource.release();
            }};
          let completion: Parameters<OutputFinalizer>[0] | undefined;
          const lifetime = new DescriptorLifetime(() => finalize(completion ?? { status: 0 }));
          retained = true;
          const ownerFinalize: OutputFinalizer = value => { completion ??= value; return lifetime.release(); };
          outputs.add(Object.assign(ownerFinalize, fileOutput.descriptor ? { descriptor: fileOutput.descriptor } : {}));
          temporaryOutputs.set(lifetime, ownerFinalize);
          const output = fileOutput.sink;
          budgetedSinks.set(output, { budget: this.budget, write: output.write });
          budgetedSinks.get(output)!.file = Object.freeze({
            path,
            get position() { return fileOutput.position; },
            getattr: fileOutput.descriptor.getattr, setattr: fileOutput.descriptor.setattr,
            enableAppend: fileOutput.enableAppend,
            seek: fileOutput.seek, sync: fileOutput.descriptor.fsync,
          });
          const binding: Descriptor = { output, lifetime, ...(fileOutput.descriptor ? { file: fileOutput.descriptor } : {}) };
          await replaceDescriptor(number, binding);
          if (bothOutput) {
            replaced.add(2);
            await replaceDescriptor(2, { ...binding });
          }
          } finally {
            if (!retained) {
              // Failed output acquisition has already drained its registered cleanup.
              for (const retire of retireOutputCleanups) retire();
              for (const resource of resources) await resource.release();
            }
          }
        }
      }
    } } catch (error) {
      const diagnostic = errorTarget === undefined ? undefined : filesystemDiagnostic(error, errorTarget);
      throw new ExecutionFailure(error, currentIO(), diagnostic);
    } finally { await outputParent?.entry.forget(); }
    // Use the resolved numbers so exec does not evaluate nameref subscripts again.
    if (persistNamed) for (const number of namedDescriptors) await this.persistDescriptor(descriptorState, number, descriptors.get(number));
    redirectsComplete = true;
    return currentIO();
  }
  async fileOperation(path: string, operation: () => Promise<void>): Promise<void> {
    const previous = this.fileWrites.get(path) ?? Promise.resolve();
    const pending = previous.catch(() => undefined).then(() => { this.signal.throwIfAborted(); return operation(); });
    this.fileWrites.set(path, pending);
    try { await interruptible(pending, this.signal); }
    finally { if (this.fileWrites.get(path) === pending) this.fileWrites.delete(path); }
  }
  assignment(word: Word): { name: string; value: Word; append: boolean } | undefined {
    const cached = assignmentCache.get(word);
    if (cached !== undefined) return cached ?? undefined;
    const first = word.parts[0];
    if (first?.kind !== "text" || first.quoted) {
      assignmentCache.set(word, null);
      return undefined;
    }
    const fv = first.value;
    const eqIdx = fv.indexOf("=");
    if (eqIdx <= 0) {
      assignmentCache.set(word, null);
      return undefined;
    }
    const append = fv.charCodeAt(eqIdx - 1) === 43;
    const nameEnd = append ? eqIdx - 1 : eqIdx;
    if (nameEnd <= 0) {
      assignmentCache.set(word, null);
      return undefined;
    }
    const c0 = fv.charCodeAt(0);
    if (!((c0 >= 65 && c0 <= 90) || (c0 >= 97 && c0 <= 122) || c0 === 95)) {
      assignmentCache.set(word, null);
      return undefined;
    }
    for (let i = 1; i < nameEnd; i++) {
      const cc = fv.charCodeAt(i);
      if (!((cc >= 65 && cc <= 90) || (cc >= 97 && cc <= 122) || (cc >= 48 && cc <= 57) || cc === 95)) {
        assignmentCache.set(word, null);
        return undefined;
      }
    }
    const prefixLen = eqIdx + 1;
    const name = fv.slice(0, nameEnd);
    const rhsPlain = word.plain !== undefined ? word.plain.slice(prefixLen) : undefined;
    let rhsParts: readonly WordPart[];
    if (prefixLen === fv.length && word.parts.length === 2 && !isQuoteMarker(first)) {
      rhsParts = [word.parts[1]!];
    } else if (word.parts.length === 1) {
      rhsParts = [{ kind: "text", value: fv.slice(prefixLen), quoted: false }];
    } else {
      rhsParts = [{ ...first, value: fv.slice(prefixLen) }, ...word.parts.slice(1)];
    }
    const result = { name, append, value: rhsPlain !== undefined ? { offset: word.offset, plain: rhsPlain, parts: rhsParts as WordPart[] } : { offset: word.offset, parts: rhsParts as WordPart[] } };
    assignmentCache.set(word, result);
    return result;
  }
  private async trace(words: readonly string[] | string, state: State, io: IO, assignment?: string, output = io.stderr): Promise<void> {
    const quote = (value: string): string => {
      let plain = value.length > 0;
      for (const character of value) {
        if (!"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_@%+=:,./-".includes(character)) {
          plain = false;
          break;
        }
      }
      if (plain) return value;
      if (!value.includes("'")) return `'${value}'`;
      return `'${value.split("'").join("'\\''")}'`;
    };
    // Expanding PS4 must not recursively trace its own command substitutions.
    const status = state.status;
    const substitutionStatus = state.substitutionStatus;
    state.xtrace = false;
    let prefix: string;
    try {
      const source = state.variables.PS4 ?? "";
      const locale = byteLocale(state.variables);
      const depth = state.depth;
      const line = io.diagnosticLine ?? 1;
      const syntax = state.extensions?.syntax;
      const extglob = !!state.extglob;
      let cached = this.tracePrefix;
      if (cached && cached.source === source && cached.byteLocale === locale && cached.depth === depth
        && cached.line === line && cached.syntax === syntax && cached.extglob === extglob) {
        this.budget.parsing.admit(cached.unitsCharged);
      } else {
        const before = this.budget.parsing.admittedUnits;
        const word = parseArithmeticExpansion(source, this.budget.parsing, locale, depth, line, syntax, extglob);
        cached = this.tracePrefix = { source, byteLocale: locale, depth, line, syntax, extglob, word,
          unitsCharged: this.budget.parsing.admittedUnits - before };
      }
      const word = cached.word;
      prefix = shellValueText(concatShellValues(await this.valueWord(word, state, io, false, false, true), io[valueScope]));
    } catch (error) {
      this.signal.throwIfAborted();
      if (!(error instanceof ExpansionFailure)) throw error;
      await this.diagnostic(io, error.message);
      prefix = state.variables.PS4 ?? "";
    } finally {
      state.xtrace = true;
      state.status = status;
      state.substitutionStatus = substitutionStatus;
    }
    try {
      await writeText(output, `${(prefix[0] ?? "").repeat(state.xtraceDepth ?? 0)}${prefix}${assignment === undefined ? "" : `${assignment}=`}${typeof words === "string" ? words : words.map(quote).join(" ")}\n`);
    } catch (error) {
      this.signal.throwIfAborted();
      if (!(error instanceof PublicDiagnostic || error instanceof FsError) || (error as { code?: string }).code !== "EBADF") throw error;
    }
  }
  async simple( command: Extract<Command, { kind: "simple" }>, state: State, originalIO: IO, inputs: Set<{ close(): void | Promise<void> }>, outputs: Set<OutputFinalizer>, snapshotHolder: { scope?: InvocationScope; finish?: () => void; persistentRedirects?: boolean }, fileShortcut = false, terminal?: IO["terminal"], ): Promise<number> {
    state.substitutionStatus = 0;
    const firstAssignment = command.words.length > 0 ? (getArrayAssignment(command.words[0]!) ?? this.assignment(command.words[0]!)) : undefined;
    if (!state.keyword && !firstAssignment && command.redirects.length === 0 && !fileShortcut) {
      const commandWords = command.words;
      let declarationIndex = 0;
      if (commandWords.length > 0) {
        while ((commandWords[declarationIndex]?.plain === "command" || commandWords[declarationIndex]?.plain === "builtin") && !state.extensions?.builtins.has(commandWords[declarationIndex]!.plain!)) {
          declarationIndex++;
          if (commandWords[declarationIndex]?.plain === "--") declarationIndex++;
        }
      }
      const declarationName = commandWords[declarationIndex]?.plain ?? "";
      const declarationBuiltin = declarationName ? state.extensions?.builtins.get(declarationName) : undefined;
      const declaration = declarationBuiltin ? declarationBuiltin.expansion === "declaration" : declarationIndex === 0 && ["export", "declare", "typeset", "local", "readonly"].includes(declarationName);
      if (!declaration) {
        try {
          const wordValues = commandWords.length > 0
            ? (this.fastValueWords(commandWords, state, originalIO, false, false) ?? await this.valueWords(commandWords, state, originalIO, false, false, undefined, declarationIndex + 1))
            : emptyShellValues;
          let allStrings = true;
          for (let i = 0; i < wordValues.length; i++) {
            if (typeof wordValues[i] !== "string") {
              allStrings = false;
              break;
            }
          }
          const words = wordValues.length > 0 ? (allStrings ? (wordValues as readonly string[]) : wordValues.map(shellValueText)) : emptyStrings;
          const special = state.profile === "sh" && (specialBuiltinNames.has(words[0] ?? "") || !!state.extensions?.builtins.get(words[0] ?? "")?.special);
          if (terminal) {
            terminal.io = originalIO;
            await terminal.frame.reconcile(originalIO.descriptors!);
          }
          const rawState = stateMonitor(state)?.raw ?? state;
          if (!state._readOnlyStage && rawState.variables._ !== undefined) delete rawState.variables._;
          if (!state.functions.has(words[0] ?? "") && !["eval", ".", "source"].includes(words[declarationIndex] ?? "")) {
            rawState.lastArgument = words.at(-1) ?? "";
            state.lastArgument = rawState.lastArgument;
          }
          if (!words.length) return state.substitutionStatus;
          if (state.xtrace) await this.trace(words, state, originalIO);
          const args = words.slice(1);
          const argValues = allStrings ? args : wordValues.slice(1);
          try {
            const status = await this.dispatch(wordValues[0]!, args, state, originalIO, emptySavedVariables, false, argValues, emptySavedVariables);
            acknowledgeOutputStatus(originalIO, status);
            return status;
          } catch (error) {
            if (error instanceof Flow) {
              if ((error.kind === "break" || error.kind === "continue" || error.kind === "return") && originalIO.assignmentDiagnosticContext) originalIO.assignmentDiagnosticContext.name = undefined;
              throw error;
            }
            this.signal.throwIfAborted();
            const original = error instanceof ExecutionFailure ? error.original : error;
            if (special && !(original instanceof ShellLimitError) && !(original instanceof ExpansionFailure) && !(original instanceof Flow) && !(original instanceof ShellSyntaxError)) throw new ExecutionFailure(new FatalCommandFailure(message(original, this.budget.onInternalError), 1), error instanceof ExecutionFailure ? error.io : originalIO, error instanceof ExecutionFailure ? error.diagnostic : undefined);
            if (error instanceof ExecutionFailure) throw error;
            throw new ExecutionFailure(error, originalIO);
          }
        } catch (error) {
          if (error instanceof Flow) {
            if ((error.kind === "break" || error.kind === "continue" || error.kind === "return") && originalIO.assignmentDiagnosticContext) originalIO.assignmentDiagnosticContext.name = undefined;
            throw error;
          }
          this.signal.throwIfAborted();
          if (error instanceof ExecutionFailure) throw error;
          throw new ExecutionFailure(error, originalIO);
        }
      }
    }
    return this.simpleWithSetup(command, state, originalIO, inputs, outputs, snapshotHolder, fileShortcut, terminal);
  }
  private async simpleWithSetup( command: Extract<Command, { kind: "simple" }>, state: State, originalIO: IO, inputs: Set<{ close(): void | Promise<void> }>, outputs: Set<OutputFinalizer>, snapshotHolder: { scope?: InvocationScope; finish?: () => void; persistentRedirects?: boolean }, fileShortcut = false, terminal?: IO["terminal"], ): Promise<number> {
    const assignments: ({ name: string; value: Word; append: boolean; kind?: undefined } | ArrayAssignment)[] = [];
    let wordIndex = 0;
    for (; wordIndex < command.words.length; wordIndex++) {
      const assignment = getArrayAssignment(command.words[wordIndex]!) ?? this.assignment(command.words[wordIndex]!);
      if (!assignment) break;
      assignments.push(assignment);
    }
    let commandWords = wordIndex === 0 ? command.words : wordIndex === command.words.length ? emptyWords : command.words.slice(wordIndex);
    if (state.keyword) commandWords = commandWords.filter(word => {
      const assignment = this.assignment(word);
      if (!assignment) return true;
      assignments.push(assignment);
      return false;
    });
    let declarationIndex = 0;
    if (commandWords.length > 0) {
      while ((commandWords[declarationIndex]?.plain === "command" || commandWords[declarationIndex]?.plain === "builtin") && !state.extensions?.builtins.has(commandWords[declarationIndex]!.plain!)) {
        declarationIndex++;
        if (commandWords[declarationIndex]?.plain === "--") declarationIndex++;
      }
    }
    const declarationName = commandWords[declarationIndex]?.plain ?? "";
    const declarationBuiltin = declarationName ? state.extensions?.builtins.get(declarationName) : undefined;
    const declaration = declarationBuiltin ? declarationBuiltin.expansion === "declaration" : declarationIndex === 0 && ["export", "declare", "typeset", "local", "readonly"].includes(declarationName);
    const indexedDeclaration = declaration && ["declare", "typeset", "local", "readonly", "export"].includes(declarationName);
    const compounds = indexedDeclaration && declarationName !== "readonly" && declarationName !== "export" ? new Map<number, ArrayAssignment>() : undefined;
    const wordValues = commandWords.length > 0
      ? (this.fastValueWords(commandWords, state, originalIO, declaration, indexedDeclaration) ?? await this.valueWords(commandWords, state, originalIO, declaration, indexedDeclaration, compounds, declarationIndex + 1))
      : emptyShellValues;
    const allStrings = wordValues.length === 0 || wordValues.every(value => typeof value === "string");
    const words = wordValues.length > 0 ? (allStrings ? (wordValues as readonly string[]) : wordValues.map(shellValueText)) : emptyStrings;
    const special = (state.profile === "sh" || state.posix) && (specialBuiltinNames.has(words[0] ?? "") || !!state.extensions?.builtins.get(words[0] ?? "")?.special);
    const inlineInput = command.redirects.some((redirect) => redirect.document || redirect.operator === "<<<");
    const functionCommand = words.length > 0 && state.functions.has(words[0]!);
    const persistentRedirects = words[declarationIndex] === "exec" && !words.slice(0, declarationIndex).includes("builtin") && !functionCommand && !state.extensions?.builtins.has("exec");
    const externalCommand = words.length > 0 && !shellBuiltinNames.has(words[0]!) && !state.extensions?.builtins.has(words[0]!) && !functionCommand;
    const isolatedInlineInput = inlineInput && externalCommand;
    // Named descriptors are allocated in the caller; ordinary external redirects
    // expand in the child, including when invoking a shell interpreter.
    const isolatedRedirects = externalCommand && command.redirects.length > 0 && command.redirects.every(redirect => typeof redirect.descriptor === "number");
    const outerState = state;
    const snapshotScope = isolatedInlineInput || isolatedRedirects ? (() => {
      const s = originalIO[invocationScope].child();
      snapshotHolder.scope = s;
      void s.run(() => new Promise<void>(resolve => { snapshotHolder.finish = resolve; }));
      return s;
    })() : undefined;
    let io = snapshotScope ? { ...originalIO, [invocationScope]: snapshotScope } : originalIO;
    const previous = words.length > 0 ? (assignments.length > 0 || declaration ? new LocalVariables() : emptySavedVariables) : undefined;
    const assign = async () => {
      // These quotas can cancel an assignment before pending trace bytes can flush.
      const traceOutput = state.xtrace && assignments.length > 1
        && this.budget.limits.maxParseUnits === Infinity && this.budget.limits.maxExpansionBytes === Infinity
        && this.budget.limits.maxMemoryBytes === Infinity ? this.bufferedFileOutput(io, 2) : undefined;
      const flushTrace = async (): Promise<void> => {
        try { await traceOutput?.flush(); }
        catch (error) {
          this.signal.throwIfAborted();
          if (!(error instanceof PublicDiagnostic || error instanceof FsError) || (error as { code?: string }).code !== "EBADF") throw error;
        }
      };
      try {
      for (const original of assignments) {
        // Only literal scalar assignments and a literal PS4 can defer their trace.
        // Everything else may expand commands, emit diagnostics or touch descriptors.
        const prefix = traceOutput ? state.variables.PS4 ?? "" : "";
        const bufferedTrace = traceOutput && !original.kind && !original.append
          && !original.name.includes("[") && !state.variableAttributes?.get(original.name)
          && !state.readonlyVariables?.has(original.name) && !arrayStore(state)?.get(original.name)
          && original.value.parts.every(part => part.kind === "text" && (part.quoted || !part.value.includes("~")))
          && !prefix.includes("$") && !prefix.includes("`") && !prefix.includes("\\");
        if (traceOutput && !bufferedTrace) await flushTrace();
        // A command's scalar prefix shadows the supplied name, including namerefs.
        const refName = words.length && !original.kind ? original.name : this.referenceName(state, original.name);
        const assignment = refName === original.name ? original : { ...original, name: refName };
        const target = !assignment.kind && (!assignment.name.includes("[") || state.variableAttributes?.has(assignment.name))
          ? { name: assignment.name } : variableTarget(assignment.name)!;
        if (assignment.kind && target.subscript !== undefined) throw new ExpansionFailure(`\`${assignment.name}': not a valid identifier`);
        if (!assignment.kind && target.subscript !== undefined) {
          try {
            await this.arrayAssignment({ kind: "element", name: target.name, append: assignment.append, index: stringIndex(target.subscript, this.budget.parsing, parseArraySubscript(target.subscript, this.budget.parsing, byteLocale(state.variables), state.depth, false, state.extensions?.syntax, !!state.extglob)), value: assignment.value }, state, io);
          } catch (error) {
            if (error instanceof PublicDiagnostic) throw new ExpansionFailure(error.message, io.diagnosticLine);
            throw error;
          }
          continue;
        }
        if (assignment.kind) { await this.arrayAssignment(assignment, state, io); continue; }
        if (!words.length && arrayStore(state)?.get(assignment.name)) {
          await this.arrayZero(state, assignment.name, io, async () => {
            const fields = await this.valueWord(assignment.value, state, io, false, false, false, false, undefined, false, false, 0);
            return this.arrayJoin(requireArrays(state).owner, fields, "");
          }, assignment.append);
          if (state.allexport) state.exported.add(assignment.name);
          continue;
        }
        const fastAssigned = this.fastValueWord(assignment.value, state, io, false, false, false, false, 0);
        let value = fastAssigned !== undefined
          ? fastAssigned
          : concatShellValues(await this.valueWord(assignment.value, state, io, false, false, false, false, undefined, false, false, 0), io[valueScope]);
        const builtinFrame = !words.length ? builtinAssignmentFrame(state, assignment.name) : undefined;
        if (builtinFrame) {
          const saved = builtinFrame.get(assignment.name)!;
          builtinFrame.delete(assignment.name);
          // Expand the RHS in the temporary environment, then write the caller's
          // binding, including its attributes and append value.
          await restoreVariable(state, assignment.name, saved);
        }
        if (assignment.append) {
          const binding = arrayStore(state)?.get(assignment.name);
          const current = binding
            ? binding.getValue(binding.associative ? binding.keys.get("30")?.index ?? -1 : 0) ?? ""
            : stateMonitor(state)?.values.get(assignment.name, state.variables[assignment.name] ?? "") ?? state.variables[assignment.name] ?? "";
          value = state.variableAttributes?.get(assignment.name)?.includes("i")
            ? concatShellValues([`(${shellValueText(current) || "0"})+(`, shellValueByteLength(value) ? value : "0", ")"], io[valueScope])
            : concatShellValues([current, value], io[valueScope]);
        }
        if (state.readonlyVariables?.has(assignment.name)) {
          await this.diagnostic(io, `${assignment.name}: readonly variable`);
          if (!words.length && state.evalDepth && !state.subshellEnvironment && state.profile !== "sh" && !state.posix) {
            await this.errexit(1, state, io);
            throw completedExit(1, "discard");
          }
          if (state.profile === "sh" || state.posix || !words.length) throw new Flow("exit", state.profile === "sh" && (special || !words.length) ? 127 : 1);
          continue;
        }
        if (previous && !previous.has(assignment.name)) {
          const saved = saveVariable(state, assignment.name);
          previous.set(assignment.name, saved);
          const existingArray = arrayStore(state)?.get(assignment.name);
          const canSkipTypedScalarOverlay = !existingArray && words[0] === "read" && !state.functions.has("read") && !state.extensions?.builtins.has("read") && !words.some(w => w.startsWith("-a") || (w.startsWith("-") && !w.startsWith("--") && w.includes("a")));
          if (words.length && !canSkipTypedScalarOverlay && (guestArrays(state) || existingArray)) {
            const store = requireArrays(state);
            await this.prepareVariable(state, assignment.name, saved, !existingArray);
            if (existingArray) {
              const publication = store.tickets(assignment.name);
              await store.remove(assignment.name, publication);
              publication.release();
            }
          }
        }
        if (words.length) {
          // Append uses the outer value's attributes before creating the temporary binding.
          if (assignment.append) value = await this.attributeValue(state, assignment.name, value, io);
          writableVariableAttributes(state).delete(assignment.name);
        }
        if (state.xtrace) await this.trace([shellValueText(value)], state, io, assignment.name, bufferedTrace ? traceOutput : io.stderr);
        if (builtinFrame) await this.assignVariable(state, assignment.name, value, io);
        else await this.writeVariable(state, assignment.name, value, io);
        if (words.length) state.exported.add(assignment.name);
      }
      } catch (error) {
        if (error instanceof NegativeArrayIndexFailure) throw new FatalCommandFailure(error.message, 1);
        throw error;
      } finally { if (traceOutput) await flushTrace(); }
    };
    let overlayOpen = false;
    try {
      if (snapshotScope) {
        const directory = this.directoryReferences.get(stateMonitor(state)?.raw ?? state);
        state = await cloneState(state, this.signal, snapshotScope);
        if (directory) {
          this.directoryReferences.set(stateMonitor(state)?.raw ?? state, { ...directory, release: directory.lifetime.acquire() });
          const child = state;
          snapshotScope.register(() => this.releaseCwd(child));
        }
      }
      if (words.length && assignments.length > 0) {
        stateMonitor(state)?.openOverlay(previous!);
        overlayOpen = true;
      }
      // Standalone assignments also supply redirect operands and snapshot input before truncation.
      if (inlineInput || !words.length || (state.profile === "sh" || state.posix) && assignments.some(assignment => state.readonlyVariables?.has(assignment.name))) await assign();
      // A single literal here-string cannot observe or change pre-assignment bindings.
      // Tilde expansion and named descriptors still depend on the caller's state.
      const literalInput = command.redirects.length === 1 && command.redirects[0]!.operator === "<<<"
        && typeof command.redirects[0]!.descriptor === "number"
        && command.redirects[0]!.target.parts.every(part => part.kind === "text" && (part.quoted || !part.value.includes("~")));
      if (inlineInput && previous?.size && !literalInput) {
        if (stateMonitor(state)?.lazyPipeStatus !== undefined) stateMonitor(state)!.activate(true);
        const redirectState = tryCloneStateSync(state) ?? await cloneState(state, this.signal);
        const variables = redirectState.variables;
        for (const [name, saved] of previous) {
          if (saved.exported) redirectState.exported.add(name);
          else redirectState.exported.delete(name);
          if (saved.value === undefined) delete variables[name];
          else publishVariable(redirectState, name, saved.heldValue?.value ?? saved.value);
          const binding = typedSavedVariables.get(saved)?.binding;
          if (binding) {
            const store = requireArrays(redirectState);
            const prepared = await store.prepareName(name, store.owner, this.signal);
            const tickets = store.tickets(name);
            try { await store.publish(name, binding.retain(), tickets, prepared); }
            finally { tickets.release(); }
          }
        }
        const savedIndex = previous.get("OPTIND");
        if (savedIndex?.getopts) redirectState.getopts = { cursor: cloneGetoptsState(savedIndex.getopts.cursor) };
        const parentStore = arrayStore(state);
        const copyOwner = parentStore ? ArrayOwner.create(parentStore.owner.ledger, parentStore.owner) : undefined;
        const holding = parentStore?.owner.hold();
        copyOwner?.reserve({ metadata: 64, work: 3 });
        const publications = new Map<string, { binding: IndexedBinding; tickets: Admission }>();
        if (parentStore && copyOwner) for (const [name, entry] of parentStore.bindings) {
          copyOwner.reserve({ slots: 1, metadata: 32, work: 5 });
          publications.set(name, { binding: entry.binding, tickets: copyOwner.reserve({ generation: true, version: true, epoch: true, work: 8 }) });
        }
        const epoch = stateMonitor(state)?.epoch;
        try {
          io = await this.redirect(command.redirects, redirectState, io, inputs, outputs, isolatedInlineInput, !isolatedInlineInput, false, command.line ?? 1, persistentRedirects, state);
          if (parentStore && stateMonitor(state)!.epoch !== epoch) throw new ArrayFailure("stale state snapshot");
        } finally {
          try {
          const stale = parentStore && stateMonitor(state)!.epoch !== epoch;
          if (!stale) {
          if (parentStore) for (const [name, publication] of publications) {
            const changed = arrayStore(redirectState)!.get(name);
            if (!previous.has(name) && changed && changed !== publication.binding) {
              let released: Promise<void> | undefined;
              stateMonitor(state)!.publish(publication.tickets, name, () => { released = parentStore.publish(name, changed.retain(), publication.tickets); });
              await released;
            }
          }
          state.substitutionStatus = redirectState.substitutionStatus;
          for (const [name, value] of Object.entries(variables)) {
            if (!previous.has(name) && !state.readonlyVariables?.has(name)) publishVariable(state, name, stateMonitor(redirectState)!.values.get(name, value));
          }
          for (const [name, saved] of previous) {
            const typed = typedSavedVariables.get(saved);
            const binding = arrayStore(redirectState)?.get(name);
            if (typed && binding !== typed.binding) {
              typedSavedVariables.set(saved, { ...typed, binding: binding?.retain() });
              await typed.binding?.release();
            }
            saved.value = variables[name];
            const value = stateMonitor(redirectState)!.values.get(name, saved.value ?? "");
            const held = saved.value === undefined ? undefined : stateMonitor(state)!.values.scope.hold(value);
            saved.heldValue?.release();
            if (held) saved.heldValue = held;
            else delete saved.heldValue;
            if (name === "OPTIND") saved.getopts = cloneGetoptsBinding(redirectState);
          }
          if (!previous.has("OPTIND")) state.getopts = cloneGetoptsBinding(redirectState);
          }
          } finally { try { await copyOwner?.close(); } finally { holding?.release(); stateMonitor(redirectState)?.closeValues(); } }
        }
      } else if (!words.length && command.redirects.some(redirect => typeof redirect.descriptor === "string")) {
        // Redirect-only named bindings live in a temporary environment; explicit assignments remain in the caller.
        const redirectState = tryCloneStateSync(state) ?? await cloneState(state, this.signal);
        try {
          io = await this.redirect(command.redirects, redirectState, io, inputs, outputs, false, false, fileShortcut, command.line ?? 1);
          state.substitutionStatus = redirectState.substitutionStatus;
        } finally {
          try { await closeExecDescriptors(redirectState); }
          finally { stateMonitor(redirectState)?.closeValues(); }
        }
      } else io = await this.redirect(command.redirects, state, io, inputs, outputs, isolatedInlineInput, !words.length || shellBuiltinNames.has(words[0]!) || !!state.extensions?.builtins.has(words[0]!) || functionCommand, fileShortcut, command.line ?? 1, persistentRedirects);
      if (terminal) {
        terminal.io = io;
        await terminal.frame.reconcile(io.descriptors!);
      }
      if (!inlineInput && words.length > 0 && assignments.length > 0) await assign();
      if (state.xtrace && words.length) await this.trace(words, state, io.stderr === closedSink ? { ...io, stderr: originalIO.stderr } : io);
      if (fileShortcut) {
        const descriptor = command.redirects[0]!.descriptor;
        const input = typeof descriptor === "number" ? io.descriptors?.get(descriptor)?.input : undefined;
        if (!input) throw new PublicDiagnostic("Bad file descriptor");
        await pipeBytes(input, io.stdout, this.signal);
        return 0;
      }
      if (!snapshotScope) {
        const rawState = stateMonitor(state)?.raw ?? state;
        if (rawState.variables._ !== undefined && !assignments.some(assignment => assignment.name === "_")) delete rawState.variables._;
        if (!functionCommand && !["eval", ".", "source"].includes(words[declarationIndex] ?? "")) {
          rawState.lastArgument = words.at(-1) ?? "";
          state.lastArgument = rawState.lastArgument;
        }
      }
      if (!words.length) return state.substitutionStatus;
      if (persistentRedirects) {
        snapshotHolder.persistentRedirects = true;
        for (const redirect of command.redirects) {
          if (typeof redirect.descriptor === "string") continue;
          const descriptor = redirect.descriptor;
          const numbers = redirect.operator === "&>" || redirect.operator === "&>>" ? [1, 2] : [descriptor];
          for (const number of numbers) {
            await this.persistDescriptor(state, number, io.descriptors?.get(number));
          }
        }
      }
      const args = words.slice(1);
      const argValues = allStrings ? args : wordValues.slice(1);
      const dispatchIO = compounds || functionCommand
        ? { ...io, ...(compounds ? { [declarationArrays]: compounds } : {}), ...(functionCommand && command.redirects.length ? { functionErrexitIO: originalIO } : {}) }
        : io;
      const status = await this.dispatch(wordValues[0]!, args, state, dispatchIO, previous!, false, argValues, previous!);
      acknowledgeOutputStatus(dispatchIO, status);
      return status;
    } catch (error) {
      if (error instanceof Flow) {
        if ((error.kind === "break" || error.kind === "continue" || error.kind === "return") && io.assignmentDiagnosticContext) io.assignmentDiagnosticContext.name = undefined;
        throw error;
      }
      this.signal.throwIfAborted();
      const original = error instanceof ExecutionFailure ? error.original : error;
      if (special && !(original instanceof ShellLimitError) && !(original instanceof ExpansionFailure) && !(original instanceof Flow) && !(original instanceof ShellSyntaxError)) throw new ExecutionFailure(new FatalCommandFailure(message(original, this.budget.onInternalError), 1), error instanceof ExecutionFailure ? error.io : io, error instanceof ExecutionFailure ? error.diagnostic : undefined);
      if (error instanceof ExecutionFailure) throw error;
      throw new ExecutionFailure(error, io);
    } finally {
      if (overlayOpen) {
        let canRestoreSync = true;
        for (const [key, saved] of previous!) {
          if (saved.superseded || typedSavedVariables.has(saved) || arrayStore(state)?.get(key)) {
            canRestoreSync = false;
            break;
          }
        }
        if (canRestoreSync) {
          for (const [key, saved] of previous!) {
            await restoreVariable(state, key, saved);
          }
          stateMonitor(state)?.closeOverlay(previous!);
        } else {
          for (const [key, saved] of previous!) await originalIO[invocationScope].cleanup(async () => {
            if (saved.superseded) await this.discardVariable(saved);
            else await restoreVariable(state, key, saved);});
          await originalIO[invocationScope].cleanup(() => stateMonitor(state)?.closeOverlay(previous!));
        }
        if (previous!.has("OPTIND") && !functionCommand && !this.signal.aborted) {
          // Bash rebinds OPTIND when a temporary environment ends, resetting a
          // cluster at index 1. Explicit local bindings retain their snapshot.
          this.syncGetopts(state);
        }
      } else if (previous) for (const saved of previous.values()) saved.heldValue?.release();
      if (snapshotScope) {
        // Redirect expansion has child-local variables; resolving the external
        // command still updates the invoking shell's command cache.
        if (previous?.has("PATH")) delete outerState.hashedCommands;
        else if (outerState.variables.PATH ?? (outerState.pathUnset ? "" : defaultCommandPath)) {
          const name = words[0]!;
          const entry = state.hashedCommands?.get(name);
          if (entry) writableCommandHash(outerState).set(name, entry);
          else if (outerState.hashedCommands?.has(name)) writableCommandHash(outerState).delete(name);
        }
      }
    }
  }
  private dispatchFastCommand?(_name: string, _definition: any, _values: readonly ShellValue[], _state: State, _io: IO, _scope: InvocationScope): Promise<number>;
  private dispatchFastFunction?(_name: string, _body: Command, _args: readonly string[], _state: State, _io: IO, _pendingResume?: any): Promise<number>;
  private tryFastPredicateSync?(_name: string, _rawArgs: readonly string[]): number | undefined;
  async dispatch(name: ShellValue, args: readonly string[], state: State, io: IO, assignments: Map<string, SavedVariable>, bypassFunctions = false, values: readonly ShellValue[] = args, temporaryEnvironment?: ReadonlyMap<string, SavedVariable>, defaultPath = false, forceBuiltin = false): Promise<number> {
    if ( !state.externalInvocation && this.middleware.length === 0 && typeof name === "string" && !state.extensions?.builtins.has(name) && !bypassFunctions && state.functions.has(name) && this.firstInternalDiscovery(name, state, false) === "function" && !hasActiveExtensions(state) && !guestArrays(state) && !mapfileCallbackStates.has(state) && assignments.size === 0 && !temporaryEnvironment && (values === args || !values.some(value => typeof value !== "string"))) {
      if (this.dispatchFastFunction) return await this.dispatchFastFunction(name, state.functions.get(name)!, args, state, io);
    }
    if ( !state.externalInvocation && this.middleware.length === 0 && typeof name === "string" && !state.disabledBuiltins?.has(name) && !state.extensions?.builtins.has(name) && !(!bypassFunctions && state.functions.has(name)) && (values === args || !values.some(value => typeof value !== "string"))) {
      if (name === "[" || name === "test") {
        const def = this.commands.get(name);
        if (def && defaultPredicateExecutors.has(def.execute)) {
          const fastStatus = this.tryFastPredicateSync?.(name, args);
          if (fastStatus !== undefined) return fastStatus;
        }
      } else if (name === ":") {
        if (state.profile === "sh" && !bypassFunctions) assignments.clear();
        else if (state.posix && !bypassFunctions) {
          for (const saved of assignments.values()) saved.superseded = true;
          for (const frame of stateMonitor(state)?.overlayFrames() ?? []) for (const saved of frame.values()) {
            if (saved.builtinAssignmentDepth === state.depth) saved.superseded = true;
          }
        }
        return 0;
      } else if (name === "true" && (forceBuiltin || !this.hasBuiltinOverride(name))) return 0; else if (name === "false" && (forceBuiltin || !this.hasBuiltinOverride(name))) return 1; else if (name === "echo" && (args.length === 0 || !args[0]!.startsWith("-"))) {
        const def = this.commands.get("echo");
        if (def && (!state.xpg_echo && defaultEchoExecutors.has(def.execute))) {
          const text = args.length === 0 ? "\n" : args.length === 1 ? `${args[0]!}\n` : `${args.join(" ")}\n`;
          const targetSink = io.descriptors?.get(1)?.output ?? io.stdout;
          await writeBytes(targetSink, fastSharedTextEncoder.encode(text), this.commandSignal);
          return 0;
        }
      } else if (name === "read" && !hasActiveVariableAttributes(state) && io.stdin instanceof ShellInput) {
        let raw = false;
        let argIdx = 0;
        let simpleRead = true;
        while (argIdx < args.length && args[argIdx]!.startsWith("-") && args[argIdx] !== "--" && args[argIdx] !== "-") {
          const opt = args[argIdx++]!;
          for (let k = 1; k < opt.length; k++) {
            if (opt[k] === "r") raw = true;
            else if (opt[k] === "s") { /* no-op */ } else { simpleRead = false; break; }
          }
          if (!simpleRead) break;
        }
        if (simpleRead && args[argIdx] === "--") argIdx++;
        if (simpleRead) {
          const varNames = args.slice(argIdx);
          for (let i = 0; i < varNames.length; i++) {
            const vn = varNames[i]!;
            if ( !isShellIdentifier(vn) || state.readonlyVariables?.has(vn) || arrayStore(state)?.get(vn) || state.variableAttributes?.get(vn) || vn === "OPTIND") {
              simpleRead = false;
              break;
            }
          }
          if (simpleRead && varNames.length === 0) {
            if (state.readonlyVariables?.has("REPLY") || arrayStore(state)?.get("REPLY") || state.variableAttributes?.get("REPLY")) simpleRead = false;
          }
          if (simpleRead) {
            const line = await io.stdin.line(raw, { byteCount: byteLocale(state.variables), trackEscapes: varNames.length > 0 });
            try {
              if (varNames.length === 0) {
                publishVariable(state, "REPLY", line.shellValue);
                if (state.allexport) state.exported.add("REPLY");
              } else {
                const separators = stateMonitor(state)?.values.get("IFS", this.ifs(state) ?? " \t\n") ?? this.ifs(state) ?? " \t\n";
                const fields = await line.fields(separators, varNames.length);
                for (let i = 0; i < varNames.length; i++) {
                  const v = fields[i]?.value ?? "";
                  publishVariable(state, varNames[i]!, v);
                  if (state.allexport) state.exported.add(varNames[i]!);
                }
              }
              return line.terminated ? 0 : 1;
            } finally {
              line.release();
            }
          }
        }
      }
    }
    const scope = io[invocationScope].child();
    const externalDef = typeof name === "string" ? this.commands.get(name) : undefined;
    const hashed = typeof name === "string" && !defaultPath && state.hashall !== false ? state.hashedCommands?.get(name) : undefined;
    const implicitPath = defaultPath || state.variables.PATH === undefined && !state.pathUnset;
    const fastCommandPath = typeof name === "string" && (shellBuiltinNames.has(name)
      || (hashed ? !hashed.checkDot && (hashed.path === `/bin/${name}` || hashed.path === `/usr/bin/${name}`) : implicitPath));
    const fastInline = !(typeof name === "string" && state.disabledBuiltins?.has(name)) && !state.externalInvocation && this.middleware.length === 0 && typeof name === "string" && (!externalDef || (!customRegisteredCommands.has(externalDef.execute) && !customRegisteredRegistries.has(this.commands))) && !(!bypassFunctions && state.functions.has(name)) && !state.extensions?.builtins.has(name) && name !== "." && name !== "source" && name !== "eval" && name !== "command" && name !== "builtin" && name !== "type" && name !== "read" && name !== "mapfile" && name !== "readarray";
    if ( this.dispatchFastCommand && fastInline && fastCommandPath && externalDef !== undefined && values.every(value => typeof value === "string") && !implementedBuiltins.has(name) && !(name === "printf" && printfCommandLimits.has(externalDef.execute) && (args.length === 0 || args[0]?.startsWith("-") || args[0]?.includes("n")))) {
      try {
        if (!shellBuiltinNames.has(name) && !defaultPath && state.hashall !== false) {
          const entry = hashed ?? { path: `/bin/${name}`, hits: 0, checkDot: false };
          writableCommandHash(state).set(name, { ...entry, hits: entry.hits + 1 });
        }
        return await this.dispatchFastCommand(name, externalDef, values, state, io, scope);
      } finally {
        await scope.close();
      }
    }
    const runtime = fastInline
      ? this
      : new Runtime( this.sourceFs, this.commands, this.middleware, this.budget, combineManagedSignals(this.signal, scope.signal), this.fileWrites, this.outputFiles, this.commandSignal, this.cancellation, this.cancellationState, this.cancellationOwner, this.cancellationDepth, this.cancellationMaxDepth, this.outcomeFrame, );
    if (!fastInline) {
      runtime.fsScope = scope;
      // Dispatch shares the caller's state, including ownership of cwd changes.
      runtime.directoryFileSystem = this.directoryFileSystem;
      runtime.directoryReferences = this.directoryReferences;
      runtime.missingCwds = this.missingCwds;
    }
    try { return await runtime.dispatchScoped(name, values, state, { ...io, [invocationScope]: scope }, assignments, bypassFunctions, temporaryEnvironment, defaultPath, !fastInline, forceBuiltin); }
    finally { await scope.close(); }
  }
  private async dispatchScoped(nameValue: ShellValue, values: readonly ShellValue[], state: State, io: IO, assignments: Map<string, SavedVariable>, bypassFunctions: boolean, temporaryEnvironment?: ReadonlyMap<string, SavedVariable>, defaultPath = false, signalIsScoped = false, forceBuiltin = false): Promise<number> {
    const { [invocationScope]: scope, [valueScope]: ignoredValueScope, [arrayExpansionOwners]: ignoredArrayExpansionOwners, [declarationArrays]: ignoredDeclarationArrays, argumentValues: ignoredArgumentValues, ...publicIO } = io as IO & { argumentValues?: unknown };
    const allocation = this.budget.values.scope();
    try {
    if (typeof nameValue !== "string") allocation.hold(nameValue);
    const name = shellValueText(nameValue);
    let currentName = nameValue;
    const readName = (): string => shellValueText(currentName);
    const argumentValues = this.admitArguments(values, allocation);
    let allStrings = true;
    for (let i = 0; i < argumentValues.values.length; i++) {
      if (typeof argumentValues.values[i] !== "string") { allStrings = false; break; }
    }
    let builtinFailure: { error: unknown; diagnostic: string } | undefined;
    const hasMiddleware = this.middleware.length > 0;
    // Arithmetic reads shell bindings directly. Keep command environments for
    // middleware and other dispatch targets that can observe their snapshots.
    if (name === "let" && !hasMiddleware && !state.externalInvocation
      && !state.extensions?.builtins.has(name)
      && this.firstInternalDiscovery(name, state, bypassFunctions) === "builtin") {
      return await interruptible(scope.run(() => this.letBuiltin({ ...io, command: name, args: argumentValues.args }, state, assignments)), this.signal);
    }
    // Built-in dispatchers can defer cwd until an operation needs it. Custom
    // commands must pin its identity before a captured host fs can rename it.
    const deferDirectory = !hasMiddleware && !state.externalInvocation
      && (name === "command" || name === "builtin")
      && !state.extensions?.builtins.has(name)
      && this.firstInternalDiscovery(name, state, bypassFunctions) === "builtin";
    let contextCwd = deferDirectory ? undefined : state.cwd;
    const env = exportedEnvironment(state);
    let initialEnv: Record<string, string> | undefined;
    let contextEnv = env;
    const readEnv = (): Record<string, string> => {
      initialEnv ??= { ...env };
      return contextEnv;
    };
    const runtimeFrame: RuntimeOutcomeFrame = {};
    let scopedSignal: AbortSignal | undefined = signalIsScoped ? this.signal : undefined;
    const getScopedSignal = (): AbortSignal => (scopedSignal ??= combineManagedSignals(this.signal, scope.signal));
    let contextFs: FuseFileSystem | undefined, issuedContextFs: FuseFileSystem | undefined;
    const getContextFs = (): FuseFileSystem => {
      if (!contextFs) contextFs = issuedContextFs = this.getContextFsFor(state.umask ?? 0o022, getScopedSignal(), io);
      return contextFs;};
    let finalizer: CommandContext["finalizeFileSystem"];
    const getFileSystemFinalizer = (): NonNullable<CommandContext["finalizeFileSystem"]> => {
      if (finalizer) return finalizer;
      const fs = getContextFs();
      if (fs !== issuedContextFs) throw new Error("Filesystem finalization cannot replace invocation authority");
      return finalizer = this.createFileSystemFinalizer(state.umask ?? 0o022, io, fs);
    };
    let cachedPredicates: NonNullable<CommandContext["shellPredicates"]> | undefined;
    let cachedInputBudget: NonNullable<CommandContext["inputBudget"]> | undefined;
    const getShellPredicates = (): NonNullable<CommandContext["shellPredicates"]> => {
      if (!cachedPredicates) {
        cachedPredicates = {
          variable: name => this.variable(state, name) !== undefined, reference: name => state.variableAttributes?.get(name)?.includes("n") ?? false, option: name => shellOptionEnabled(state, name, true), terminal: () => false, sameFile: (left, right) => sameDescriptorFile(this.fs, io, left, right, getScopedSignal()), descriptorStat: async number => {
            const descriptor = io.descriptors?.get(number);
            if (!descriptor || descriptor.closed) return undefined;
            if (!descriptor.file) throw new FsError("ENOTSUP", { message: "descriptor metadata is unavailable" });
            return descriptor.file.getattr({ signal: getScopedSignal() });
          } };
        variablePresence.set(cachedPredicates, name => this.variablePresent(state, name, io));
      }
      return cachedPredicates;};
    const getInputBudget = (): NonNullable<CommandContext["inputBudget"]> => (cachedInputBudget ??= {
      maxBytes: this.budget.limits.maxInputBytes, check: totalBytes => {
        this.commandSignal.throwIfAborted();
        if (!Number.isSafeInteger(totalBytes) || totalBytes < 0) throw new RangeError("Input byte total must be a nonnegative safe integer");
        if (totalBytes > this.budget.limits.maxInputBytes) this.budget.fail("maxInputBytes");
      }, });
    const context: ShellCommandContext = {
      ...publicIO, ...{ xpgEcho: !!state.xpg_echo, shellStartedAt: state.shellStartedAt ??= Date.now() }, command: name, args: argumentValues.args, ...(allStrings ? {} : { argumentValues }), env,
      get cwd() { return contextCwd ??= state.cwd; }, set cwd(value: string) { contextCwd = value; },
      checkBudget: () => { this.commandSignal.throwIfAborted(); this.budget.yieldCheckpoint(); },
      ...(this.budget.limits.maxMemoryBytes === Infinity ? {} : { memoryBudget: this.budget.memoryBudget }),
      get finalizeFileSystem() { return getFileSystemFinalizer(); },
      commandDiscovery: {
        defaultPath: state.variables.PATH ?? (state.pathUnset ? undefined : defaultCommandPath),
        isExecutable: path => this.virtualExecutable(path) !== undefined,
      },
      get shellPredicates(): NonNullable<CommandContext["shellPredicates"]> { return getShellPredicates(); }, set shellPredicates(replacement: NonNullable<CommandContext["shellPredicates"]>) { cachedPredicates = replacement; }, get fs() { return getContextFs(); }, set fs(replacement: FuseFileSystem) { contextFs = replacement; }, signal: toNativeAbortSignal(this.commandSignal), executionScope: this.budget.executionScope, onInternalError: this.budget.onInternalError, get inputBudget(): NonNullable<CommandContext["inputBudget"]> { return getInputBudget(); }, set inputBudget(replacement: NonNullable<CommandContext["inputBudget"]>) { cachedInputBudget = replacement; }, registerCleanup: (cleanup) => { scope.register(cleanup); }, invoke: (name, args, options) => {
        const invRuntime = new Runtime( this.sourceFs, this.commands, this.middleware, this.budget, this.signal, this.fileWrites, this.outputFiles, this.commandSignal, this.cancellation, this.cancellationState, this.cancellationOwner, this.cancellationDepth, this.cancellationMaxDepth, this.outcomeFrame, );
        const invocation = invRuntime.invoke(name, args, options, context, state, scope);
        void invocation.catch(() => undefined);
        return invocation;
      }, };
    if (hasMiddleware) Object.defineProperty(context, "env", {
      configurable: true, enumerable: true, get: readEnv,
      set(replacement: Record<string, string>) {
        initialEnv ??= env;
        contextEnv = replacement;
      },
    });
    workerRuntimeContexts.set(context, Object.defineProperty({
      budget: this.budget, umask: state.umask ?? 0o022, ignoredSignals: captureIgnoredTrapSignals(state.extensions),
    }, "fs", {
      configurable: true, enumerable: true, get: () => this.getContextFsForFast(0, getScopedSignal()),
    }) as NonNullable<ReturnType<typeof workerRuntimeContexts.get>>);
    if (typeof nameValue !== "string") Object.defineProperty(context, "command", {
      configurable: true, enumerable: true, get: readName, set(replacement: string) { currentName = replacement; }, });
    bindCommandIO(context, io, this.budget.limits);
    bindFileOutputBudget(context, sink => this.budget.sink(sink, getScopedSignal()), (chunk, write) => this.budget.writeCounted(chunk, write, getScopedSignal()), () => this.budget.limits.maxOutputBytes - this.budget.bytes);
    const middleware = hasMiddleware ? this.middleware.map<Middleware>((handler) => (context, next) => {
      scope.assertOpen();
      this.budget.pathLookup.suspendUntilClosed(scope, this.sourceFs);
      let downstream: Promise<CommandResult> | undefined;
      const raw = handler(context, () => {
        downstream = next();
        return downstream;});
      return this.observeRuntimeReturn(raw, runtimeFrame, () => downstream);
    }) : [];
    const terminalHandler = (forwarded: CommandContext): Promise<CommandResult> => scope.run(async () => {
      scope.assertOpen();
      const commandName = !hasMiddleware && typeof nameValue === "string" ? name : (Object.getOwnPropertyDescriptor(forwarded, "command")?.get === readName ? currentName : forwarded.command);
      const forwardedValues = hasMiddleware ? getCommandArguments(forwarded) : argumentValues;
      const admitted = forwardedValues === argumentValues ? argumentValues : this.admitArguments(forwardedValues.values, allocation);
      // Read the accessor's backing value directly so terminal dispatch does
      // not turn an untouched middleware environment into an observed one.
      const envDescriptor = hasMiddleware ? Object.getOwnPropertyDescriptor(forwarded, "env") : undefined;
      const forwardedEnv = hasMiddleware && envDescriptor?.get !== readEnv ? forwarded.env : contextEnv;
      const reconcileEnvironment = hasMiddleware && (initialEnv !== undefined || envDescriptor?.get !== readEnv);
      const baselineEnv = initialEnv ?? env;
      const context = (hasMiddleware
        ? Object.create(Object.getPrototypeOf(forwarded), {
          ...Object.getOwnPropertyDescriptors(forwarded), ...Object.getOwnPropertyDescriptors({
            env: forwardedEnv, args: admitted.args, argumentValues: admitted, [invocationScope]: scope, ...(io[valueScope] === undefined ? {} : { [valueScope]: io[valueScope] }), }), })
        : forwarded) as ShellCommandContext & {
        args: readonly string[];
        argumentValues: CommandArguments;
        [invocationScope]: InvocationScope;
        [valueScope]?: ValueScope;};
      const ensureRuntimeContext = (): void => {
        if (!hasMiddleware && context[invocationScope] === undefined) {
          context.args = admitted.args;
          context.argumentValues = admitted;
          context[invocationScope] = scope;
          if (io[valueScope] !== undefined) context[valueScope] = io[valueScope];
        }};
      const previous = hasMiddleware ? new Map<string, SavedVariable & { overlay: string | undefined }>() : undefined;
      const cwd = hasMiddleware ? state.cwd : "";
      const logicalCwd = state.logicalCwd;
      const directoryStackCwdPublication = state.directoryStackCwdPublication;
      let cwdRestoration: Restoration | undefined;
      if (hasMiddleware) {
      const prevMap = previous!;
      const environmentKeys = reconcileEnvironment ? new Set([...Object.keys(baselineEnv), ...Object.keys(context.env)]) : new Set<string>();
      const typedEnvironment = [...environmentKeys].some(key => arrayStore(state)?.get(key) && baselineEnv[key] !== context.env[key]);
      cwdRestoration = stateMonitor(state)?.restoration(true);
      if (typedEnvironment) {
        const store = requireArrays(state);
        store.owner.reserve({ metadata: 64 + environmentKeys.size * 64, allocatedSlots: environmentKeys.size * 2, work: environmentKeys.size * 4 + 4 });
        const publications = new Map<string, Admission>();
        try {
          for (const key of environmentKeys) {
            const value: unknown = Object.hasOwn(context.env, key) ? context.env[key] : undefined;
            if (key.includes("\0") || key.includes("=") || Object.hasOwn(context.env, key) && (typeof value !== "string" || value.includes("\0"))) throw new TypeError("Invalid middleware environment value");
            if (baselineEnv[key] === value) continue;
            if (state.readonlyVariables?.has(key)) throw new ArrayFailure("readonly environment collision");
          }
          for (const key of environmentKeys) {
            const value = Object.hasOwn(context.env, key) ? context.env[key] : undefined;
            if (baselineEnv[key] === value) continue;
            const saved = { ...saveVariable(state, key), overlay: value };
            prevMap.set(key, saved);
            await this.prepareVariable(state, key, saved);
            if (value !== undefined) await textToken(typedSavedVariables.get(saved)!.owner, value, this.signal);
            publications.set(key, store.tickets(key));
          }
          const cwdPublication = store.tickets();
          for (const [key, saved] of prevMap) {
            if (state.readonlyVariables?.has(key)) throw new ArrayFailure("readonly environment collision");
            if (!typedSavedVariables.get(saved)!.watch.valid()) throw new ArrayFailure("stale binding");
          }
          this.signal.throwIfAborted();
          stateMonitor(state)!.publish(cwdPublication, undefined, () => {
            state.cwd = resolvePath("/", context.cwd);
            if (state.cwd !== cwd) state.logicalCwd = undefined;
          });
          cwdPublication.release();
          for (const [key, saved] of prevMap) {
            const publication = publications.get(key)!;
            stateMonitor(state)!.publish(publication, key, () => {
              void store.remove(key, publication);
              if (saved.overlay === undefined) { delete state.variables[key]; state.exported.delete(key); } else { publishVariable(state, key, saved.overlay); state.exported.add(key); }
              if (key === "OPTIND") this.reconcileGetopts(state, saved.value);});
            typedSavedVariables.get(saved)!.overlayVersion = publication.version;
            publication.release();
          }
        } catch (error) {
          for (const saved of prevMap.values()) await this.discardVariable(saved);
          for (const publication of publications.values()) publication.release();
          cwdRestoration?.close();
          throw error;
        }
      } else {
      state.cwd = resolvePath("/", context.cwd);
      if (state.cwd !== cwd) state.logicalCwd = undefined;
      for (const key of environmentKeys) {
        if (Object.hasOwn(context.env, key) && typeof context.env[key] !== "string") throw new TypeError("Invalid middleware environment value");
        if (baselineEnv[key] === context.env[key]) continue;
        const value = context.env[key];
        if (key.includes("\0") || key.includes("=") || (value !== undefined && (typeof value !== "string" || value.includes("\0")))) throw new TypeError("Invalid middleware environment value");
        prevMap.set(key, { ...saveVariable(state, key), overlay: value });
        if (value === undefined) { delete state.variables[key]; state.exported.delete(key); } else { publishVariable(state, key, value); state.exported.add(key); }
        if (key === "OPTIND") this.reconcileGetopts(state, prevMap.get(key)!.value);
      }
      }
      stateMonitor(state)?.openOverlay(prevMap);
      }
      let persistAssignments = false;
      try {
        const selectedKind = state.externalInvocation ? undefined : this.firstInternalDiscovery(context.command, state, bypassFunctions);
        const body = selectedKind === "function" ? state.functions.get(context.command) : undefined;
        if (body) {
          reportLaunch(state);
          ensureRuntimeContext();
          if (state.depth >= this.budget.limits.maxSubstitutionDepth) this.budget.fail("maxSubstitutionDepth");
          if (state.functionDepth >= this.budget.limits.maxFunctionDepth) this.budget.fail("maxFunctionDepth");
          const positionalSetVersion = state.positionalSetVersion ?? 0;
          const frameOwner = guestArrays(state)?.owner;
          const frameMetadata = frameOwner?.reserve({ metadata: 256 + context.args.length * 32, allocatedSlots: context.args.length + 1, work: context.args.length + 16 });
          try {
          const getoptsEntry = cloneGetoptsBinding(state);
          const functionRestoration = stateMonitor(state)?.restoration(true);
          let getoptsRestoration: Restoration | undefined;
          const locals = new LocalVariables();
          const hasAssignments = assignments.size > 0;
          const callerSetOptions = state.localSetOptions;
          let restoreGetoptsInput: (() => void) | undefined;
          let restorePositionals: (() => void) | undefined;
          try {
            getoptsRestoration = stateMonitor(state)?.restoration();
            const stack = state.locals;
            const argumentsCopy = [...context.args];
            const monitor = stateMonitor(state);
            const preparedLocals = frameOwner ? monitor!.prepareCollection(locals, "locals") : locals;
            const preparedArguments = frameOwner ? monitor!.prepareCollection(argumentsCopy, "positional") : argumentsCopy;
            const entry = () => {
              restoreGetoptsInput = monitor!.suspendGetoptsInput();
              restorePositionals = monitor!.suspendPositionals();
              this.replacePositionals(state, context.argumentValues.values, () => { state.positional = preparedArguments; });
              state.functionDepth++;
              state.depth++;
              // Prefix bindings sit outside the function's explicit locals so
              // unset can remove them and expose the caller's saved binding.
              if (hasAssignments) {
                for (const saved of assignments.values()) saved.functionPrefix = true;
                stack.push(assignments);
                const frames = (monitor?.raw ?? state).locals;
                const prefixes = functionPrefixFrames.get(frames);
                if (prefixes) prefixes.push(assignments);
                else functionPrefixFrames.set(frames, [assignments]);
              }
              stack.push(preparedLocals);
              state.localSetOptions = undefined;
              const rawState = stateMonitor(state)?.raw ?? state;
              (rawState.callerFrames ??= []).unshift(captureCallerFrame(rawState, io, context.command));
              (rawState.functionNames ??= []).unshift(context.command);
              (rawState.sourceNames ??= []).unshift(body.sourceFile ?? "environment");
              if (rawState !== state) state.functionNames = rawState.functionNames;};
            if (frameOwner) {
              const tickets = frameOwner.reserve({ epoch: true, work: 8 });
              monitor!.publish(tickets, undefined, entry);
              tickets.release();
            } else entry();
          } catch (error) {
            try {
              if (restorePositionals) functionRestoration!.apply(restorePositionals, false);
              restoreGetoptsInput?.();
            } finally { getoptsRestoration?.close(); functionRestoration?.close(); }
            throw error;
          }
          const callerLoopDepth = state.loopDepth;
          state.loopDepth = 0;
          let restoredLocals = false;
          const restoreLocals = async (): Promise<void> => {
            if (restoredLocals) return;
            restoredLocals = true;
            if (!this.signal.aborted && scope.failures.length === 0) {
              let allSync = true;
              for (const [, previous] of locals) {
                if (previous.superseded || typedSavedVariables.has(previous)) { allSync = false; break; }
              }
              if (allSync) {
                for (const [name, previous] of locals) {
                  tryRestoreVariableSync(state, name, previous);
                }
                return;
              }
            }
            for (const [name, previous] of locals) await scope.cleanup(async () => {
              if (previous.superseded) { await this.discardVariable(previous); return; }
              const typed = typedSavedVariables.has(previous);
              await restoreVariable(state, name, previous);
              if (!typed && !previous.readOnly) state.readonlyVariables?.delete(name);});};
          const localFrame = state.locals.at(-1)!;
          localRestorations.set(localFrame, restoreLocals);
          let completedReturn: Flow | undefined;
          const leaveFunction = async (error: Flow, bodyIO: IO): Promise<never> => {
            if (error.kind === "return") {
              // Dispatch before the body releases its redirected descriptors.
              const status = hasActiveExtensions(state) ? await this.finishReturn("function-return", state, bodyIO, error.status, error.previousStatus) : error.status;
              completedReturn = new Flow("return", status, 1, error.previousStatus);
              throw completedReturn;
            }
            const implicit = error.previousStatus === undefined;
            if (implicit) {
              // Errexit restores locals while retaining the failing function's arguments.
              for (let index = state.locals.length - 1; index >= 0; index--) {
                await localRestorations.get(state.locals[index]!)?.();
              }
            }
            // Restore the nearest call redirect on errexit; otherwise retain body redirects.
            const exitIO = implicit ? io.functionErrexitIO ?? bodyIO : bodyIO;
            throw new Flow("exit", await this.beginShellExit(state, exitIO, error.status), 1, error.previousStatus);
          };
          let primaryFailure = false;
          const activeExt = hasActiveExtensions(state);
          let outcome: CapturedCancellationOutcome<CommandResult>;
          let checkpointFailure: ExtensionCheckpointFailure | undefined;
          try {
            try {
              if (activeExt) await this.extensionEvent("function-enter", state, io, state.status);
              if (activeExt && await this.extensionEvent("command", state, { ...io, ...context }, state.status, context.command)) outcome = { kind: "return", value: { exitCode: state.status } };
              else {
                const diagnostic = functionDiagnostics.get(body);
                const status = await this.command(body, state, {
                  ...io, ...context, functionBodyFlow: { target: body, run: leaveFunction }, scriptName: body.sourceName ?? io.scriptName ?? "shell", diagnosticOffset: diagnostic?.offset ?? 0, assignmentDiagnosticContext: { name: context.command }, functionCommandLines: diagnostic?.lines, diagnosticCommandLines: diagnostic?.lines, });
                outcome = { kind: "return", value: { exitCode: hasActiveExtensions(state) ? await this.finishReturn("function-return", state, { ...io, ...context }, status) : status } };
              }
            }
            catch (error) {
              if (error instanceof NounsetDiagnosticFailure) throw error;
              if (error instanceof Flow && error.kind === "return") {
                outcome = { kind: "return", value: { exitCode: error !== completedReturn && hasActiveExtensions(state) ? await this.finishReturn("function-return", state, { ...io, ...context }, error.status, error.previousStatus) : error.status } };
              } else {
                // Fatal expansions unwind every function frame before EXIT sees the caller arguments.
                if (error instanceof Flow && error.kind === "exit" && !error.expansionFailure && state.extensions) {
                  await leaveFunction(error, { ...io, ...context });
                }
                throw error;
              }
            }
          } catch (error) {
            primaryFailure = !(error instanceof Flow) || error instanceof NounsetDiagnosticFailure;
            outcome = { kind: "throw", reason: error };
          } finally {
            const activeExt = hasActiveExtensions(state);
            if (activeExt) {
              await scope.cleanup(async () => {
                try { if (!this.signal.aborted) await this.extensionEvent("function-leave", state, io, state.status); }
                catch (error) {
                  if (error instanceof ExtensionCheckpointFailure && !primaryFailure) checkpointFailure = error;
                  else throw error;
                }});
            }
            const restoreControls = () => {
              restorePositionals!();
              restoreGetoptsInput?.();
              state.positionalSetVersion = positionalSetVersion;
              state.functionDepth--;
              state.loopDepth = callerLoopDepth;
              state.depth--;
              if (state.localSetOptions) {
                const options = shellOptions(state, true);
                for (const [name, enabled] of state.localSetOptions) {
                  const option = options.get(name);
                  if (option) option.enabled = enabled;
                }
                // Restore these after posix, whose setter can enable both flags.
                state.inherit_errexit = state.localSetOptions.get("inherit_errexit")!;
                state.expand_aliases = state.localSetOptions.get("expand_aliases")!;
              }
              state.localSetOptions = callerSetOptions;
              localRestorations.delete(localFrame);
              state.locals.pop();
              if (hasAssignments) {
                state.locals.pop();
                functionPrefixFrames.get((stateMonitor(state)?.raw ?? state).locals)!.pop();
              }
              const rawState = stateMonitor(state)?.raw ?? state;
              rawState.functionNames?.shift();
              rawState.sourceNames?.shift();
              rawState.callerFrames?.shift();};
            if (!activeExt && !this.signal.aborted && scope.failures.length === 0 && !locals.has("OPTIND")) {
              if (functionRestoration) functionRestoration.apply(restoreControls, false);
              else restoreControls();
              await restoreLocals();
              getoptsRestoration?.close();
              functionRestoration?.close();
            } else {
              await scope.cleanup(() => {
                if (functionRestoration) functionRestoration.apply(restoreControls, false);
                else restoreControls();});
              await restoreLocals();
              if (locals.has("OPTIND")) await scope.cleanup(() => {
                const restoreGetopts = () => {
                  state.getopts ??= getoptsEntry;
                  state.getopts.cursor = getoptsEntry.cursor;};
                if (getoptsRestoration) getoptsRestoration.apply(restoreGetopts);
                else restoreGetopts();});
              await scope.cleanup(() => getoptsRestoration?.close());
              await scope.cleanup(() => functionRestoration?.close());
            }
            const savedIndex = assignments.get("OPTIND");
            if (savedIndex?.getopts && !this.signal.aborted) {
              // A function prefix acts as a local OPTIND: restore the scanner
              // captured after applying the prefix, before scanning its args.
              savedIndex.getopts.cursor = getoptsEntry.cursor;
            }
          }
          if (checkpointFailure) {
            this.signal.throwIfAborted();
            throw checkpointFailure;
          }
          if (outcome.kind === "throw") throw outcome.reason;
          state.lastArgument = context.args.at(-1) ?? context.command;
          return outcome.value;
          } finally { frameMetadata?.release(); }
        }
        if (selectedKind === "builtin" && (forceBuiltin || !this.hasBuiltinOverride(context.command))) {
          reportLaunch(state);
          ensureRuntimeContext();
          const extensionBuiltin = state.extensions?.builtins.get(context.command);
          const specialBuiltin = !bypassFunctions && (specialBuiltinNames.has(context.command) || !!extensionBuiltin?.special);
          const special = state.profile === "sh" && specialBuiltin;
          persistAssignments = !!state.posix && specialBuiltin;
          if (special) assignments.clear();
          if (extensionBuiltin) {
            const status = validateExitCode(await interruptible(Promise.resolve(extensionBuiltin.execute(this.extensionContext(state, { ...io, ...context }, context.command, context.args, context.argumentValues.values))), this.signal));
            if (special && status !== 0) throw new Flow("exit", status);
            return { exitCode: status };
          }
          if (context.command === "command" || context.command === "builtin" || context.command === "type") return { exitCode: await this.discoveryBuiltin(context, state, io, assignments, defaultPath) };
          if (context.command === "." || context.command === "source") {
            persistAssignments = !!state.posix && !bypassFunctions;
            if (forceBuiltin) for (const saved of assignments.values()) saved.builtinAssignmentDepth = state.depth + 1;
            const exitCode = await this.sourceBuiltin(context, state, { ...io, ...context }, special || (!!state.posix && (!bypassFunctions || forceBuiltin)));
            state.lastArgument = context.args.at(-1) ?? context.command;
            return { exitCode };
          }
          if (context.command === "eval") {
            for (const saved of assignments.values()) saved.evalLocalDepth = state.locals.length;
            if (forceBuiltin) for (const saved of assignments.values()) saved.builtinAssignmentDepth = state.depth + 1;
            const exitCode = await this.evalBuiltin(context, state, { ...io, ...context }, special || (!!state.posix && (!bypassFunctions || forceBuiltin)));
            state.lastArgument = context.args.at(-1) ?? context.command;
            return { exitCode };
          }
          if (context.command === "exec") {
            let execIdx = 0;
            let clearEnvironment = false;
            let login = false;
            let argv0: string | undefined;
            while (execIdx < context.args.length) {
              const f = context.args[execIdx]!;
              if (f === "--") { execIdx += 1; break; }
              if (!f.startsWith("-") || f === "-") break;
              execIdx++;
              for (let index = 1; index < f.length; index++) {
                const flag = f[index];
                if (flag === "c") clearEnvironment = true;
                else if (flag === "l") login = true;
                else if (flag === "a") {
                  argv0 = f.slice(index + 1) || context.args[execIdx++];
                  if (argv0 === undefined) {
                    await this.diagnostic(io, "exec: -a: option requires an argument");
                    return { exitCode: 2 };
                  }
                  break;
                } else {
                  await this.diagnostic(io, `exec: -${flag}: invalid option`);
                  return { exitCode: 2 };
                }
              }
            }
            const execRest = context.args.slice(execIdx);
            const execCmd = execRest[0];
            if (execCmd === undefined) {
              return { exitCode: 0 };
            }
            const execArguments = context.argumentValues.slice(execIdx + 1);
            const result = await context.invoke(execCmd, execArguments.args, {
              replaceEnv: true, env: clearEnvironment ? {} : context.env,
              argv0: login ? `-${argv0 ?? execCmd}` : argv0,
              argumentValues: execArguments,
              externalInvocation: true,
            });
            // A launched replacement owns its exit status; the old shell's
            // EXIT event is already handled, but extension resources still close.
            if (!result.launchFailure && state.extensions) state.extensions.exitStatus = result.exitCode;
            throw completedExit(result.exitCode, "exit");
          }
          const readAssignments = context.command === "read" && assignments.size
            ? [...assignments.values()].filter(saved => !saved.superseded) : undefined;
          try {
            if (context.command === "read" && context.args.some(arg => arg.startsWith("-") && (arg.includes("u") || arg.includes("t")))) {
              const { executeRead } = await import("./read-builtin.js");
              return { exitCode: await executeRead(true, this.extensionContext(state, { ...io, ...context }, context.command, context.args, context.argumentValues.values)) };
            }
            const builtinWork = this.builtin({ ...io, ...context, [declarationArrays]: io[declarationArrays] }, state, assignments, (error, diagnostic) => { builtinFailure = { error, diagnostic }; }, bypassFunctions);
            const builtin = await interruptible(builtinWork, this.signal);
            if (builtin !== undefined) {
              if (special && builtin !== 0 && context.command !== "shift") throw new Flow("exit", builtin);
              return { exitCode: builtin };
            }
          } finally {
            // Indexed read writes belong to the temporary environment, like scalar writes.
            if (readAssignments) for (const saved of readAssignments) delete saved.superseded;
          }
        }
        const disabled = state.disabledBuiltins?.has(context.command);
        const registered = this.commands.get(context.command);
        const direct = registered && customRegisteredCommands.has(registered.execute);
        let externalPath: string | undefined;
        if (!context.command.includes("/") && (state.externalInvocation || disabled || !registered || !shellBuiltinNames.has(context.command))
          && (!direct || disabled || !defaultPath && state.hashall !== false && state.hashedCommands?.has(context.command))) {
          let cached = defaultPath ? undefined : await this.cachedCommandPath(context.command, state);
          if (cached && !cached.validated && (state.checkhash || state.posix) && !(await this.searchPaths(pathOf(state, cached.path), state, false, true)).length) {
            writableCommandHash(state).delete(context.command);
            cached = undefined;
          }
          // The fixed virtual default path requires no guest PATH expansion.
          const implicitPath = defaultPath || state.variables.PATH === undefined && !state.pathUnset;
          const defaultTarget = implicitPath && this.virtualExecutable(`/bin/${context.command}`) !== undefined
            ? `/bin/${context.command}` : undefined;
          try { externalPath = cached?.path ?? defaultTarget ?? (await this.searchPaths(context.command, state, false, false, defaultPath))[0]; }
          catch (error) {
            if (error instanceof CommandLaunchFailure) launchFailures.add(state);
            throw error;
          }
          if (externalPath !== undefined) {
            if (!defaultPath && state.hashall !== false && state.variables.PATH !== "") {
              const entry = cached ? state.hashedCommands!.get(context.command)! : {
                path: externalPath, hits: 0, checkDot: !implicitPath && this.pathSearchChecksCwd(context.command, externalPath, state),
              };
              writableCommandHash(state).set(context.command, { ...entry, hits: entry.hits + 1 });
            }
            if (this.virtualExecutable(pathOf(state, externalPath)) === undefined) {
              ensureRuntimeContext();
              return { exitCode: await this.scriptFile(context, state, io, externalPath, context.args, true) };
            }
          }
        }
        const virtualName = externalPath !== undefined ? this.virtualExecutable(pathOf(state, externalPath))
          : context.command.includes("/") ? this.virtualExecutable(pathOf(state, context.command)) : undefined;
        const definition = disabled && virtualName === undefined ? undefined : this.commands.get(virtualName ?? context.command);
        const printfLimits = context.command === "printf" && definition ? printfCommandLimits.get(definition.execute) : undefined;
        if (!state.externalInvocation && !state.disabledBuiltins?.has("printf") && printfLimits && (context.args.length === 0 || context.args[0]?.startsWith("-") || context.args[0]?.includes("n"))) {
          ensureRuntimeContext();
          return { exitCode: await this.printfBuiltin(context, state, assignments, printfLimits) };
        }
        if (!definition) {
          ensureRuntimeContext();
          if (context.command === "bash" || context.command === "sh" || context.command === "zsh" || virtualName === "bash" || virtualName === "sh" || virtualName === "zsh") {
            reportLaunch(state);
            return { exitCode: await this.interpreter(virtualName ? this.virtualExecutionContext(context, virtualName) : context, state, io) };
          }
          if (context.command.includes("/") || !defaultPath && (state.variables.PATH === undefined && state.pathUnset)) return { exitCode: await this.scriptFile(context, state, io, context.command, context.args, true) };
          if (state.functions.has("command_not_found_handle")) {
            const handlerArguments = this.admitArguments([commandName, ...context.argumentValues.values], allocation);
            return await this.invoke("command_not_found_handle", handlerArguments.args, { argumentValues: handlerArguments }, context, state, scope);
          }
          const localeValue = (key: string) => temporaryEnvironment?.has(key) && !previous?.has(key)
            ? temporaryEnvironment.get(key)!.value ?? "" : state.variables[key] ?? "";
          const displayed = diagnosticCommandName(commandName, byteLocale({
            LC_ALL: localeValue("LC_ALL"), LC_CTYPE: localeValue("LC_CTYPE"), LANG: localeValue("LANG"), }), allocation);
          const report = launchFailureHandlers.get(state);
          if (report) await report("No such file or directory");
          else await this.diagnostic({ ...io, ...context }, concatShellValues([displayed, ": command not found"], allocation));
          launchFailures.add(state);
          return { exitCode: 127 };
        }
        this.budget.beginPathLookupSuspension();
        const renamed = virtualName !== undefined && virtualName !== context.command;
        const executionContext = state.externalInvocation || disabled || renamed
          ? Object.create(Object.getPrototypeOf(forwarded), {
            ...Object.getOwnPropertyDescriptors(forwarded), externalInvocation: { value: true, configurable: true }, }) as ShellCommandContext
          : forwarded;
        const workerState = workerRuntimeContexts.get(forwarded);
        if (workerState && executionContext !== forwarded) workerRuntimeContexts.set(executionContext, workerState);
        try {
          reportLaunch(state);
          const raw = definition.execute(renamed ? this.virtualExecutionContext(executionContext, virtualName) : executionContext);
          const observed = this.observeRuntimeReturn(raw, runtimeFrame);
          return await interruptible(observed, this.signal);
        } finally {
          this.budget.endPathLookupSuspension();
        }
      } finally {
        for (const saved of assignments.values()) delete saved.builtinAssignmentDepth;
        // Merge surviving prefixes only while POSIX mode remains enabled.
        // Superseded saves retain their cleanup without restoring the old value.
        if (persistAssignments && state.posix) for (const [key, saved] of assignments) {
          if (state.variables[key] !== undefined) saved.superseded = true;
        }
        if (persistAssignments && state.posix) for (const frame of stateMonitor(state)?.overlayFrames() ?? []) for (const [key, saved] of frame) {
          if (saved.builtinAssignmentDepth === state.depth && state.variables[key] !== undefined) saved.superseded = true;
        }
        if (hasMiddleware) {
        const prevMap = previous!;
        const restoreCwd = () => {
          if (context.command !== "cd" && state.cwd === context.cwd
            && state.logicalCwd === (context.cwd === cwd ? logicalCwd : undefined)
            && state.directoryStackCwdPublication === directoryStackCwdPublication) {
            state.cwd = cwd;
            state.logicalCwd = logicalCwd;
          }};
        await scope.cleanup(() => {
          if (cwdRestoration) cwdRestoration.apply(restoreCwd, false);
          else restoreCwd();});
        for (const [key, saved] of prevMap) await scope.cleanup(async () => {
          const typed = typedSavedVariables.get(saved);
          if (typed) {
            const owned = typed.binding ? typed.watch.watch.version === typed.overlayVersion : state.variables[key] === saved.overlay && typed.watch.watch.typedVersion === typed.watch.typedVersion;
            if (owned) await restoreVariable(state, key, saved);
            else await this.discardVariable(saved);
            return;
          }
          if (saved.superseded || state.variables[key] !== saved.overlay) { await this.discardVariable(saved); return; }
          await restoreVariable(state, key, saved);});
        await scope.cleanup(() => stateMonitor(state)?.closeOverlay(prevMap));
        await scope.cleanup(() => cwdRestoration?.close());
        }
      }});
    const execute = hasMiddleware ? composeMiddleware(middleware, terminalHandler) : terminalHandler;
    try { return validateExitCode((await interruptible(execute(context), this.signal)).exitCode); }
    catch (error) {
      if (builtinFailure && error === builtinFailure.error) throw new ExecutionFailure(error, io, builtinFailure.diagnostic);
      if (runtimeFrame.report && Object.is(runtimeFrame.report.origin.signal.reason, error) && this.outcomeFrame) this.outcomeFrame.report = runtimeFrame.report;
      throw error;
    }
    } finally {
      allocation.close();
    }
  }
  private virtualExecutionContext<Context extends CommandContext>(context: Context, name: string): Context {
    const normalized = Object.create(Object.getPrototypeOf(context), {
      ...Object.getOwnPropertyDescriptors(context),
      ...Object.getOwnPropertyDescriptors({ command: name, argv0: context.argv0 ?? context.command }),
    }) as Context;
    const workerState = workerRuntimeContexts.get(context);
    if (workerState) workerRuntimeContexts.set(normalized, workerState);
    return normalized;
  }

  virtualExecutable(path: string): string | undefined {
    if (path.endsWith("/") || path.endsWith("/.") || path.endsWith("/..")) return undefined;
    path = resolvePath("/", path);
    const slash = path.lastIndexOf("/");
    const directory = path.slice(0, slash);
    const name = path.slice(slash + 1);
    if ((name === "zsh" || name === "bash" || name === "sh") && (directory === "/bin" || directory === "/usr/bin" || directory === "/tmp")) return name;
    if (directory !== "/bin" && directory !== "/usr/bin") return undefined;
    return this.commands.has(name) || name === "bash" || name === "sh" || name === "zsh" ? name : undefined;
  }

  internalDiscovery(name: string, state: State, bypassFunctions = false): Discovery[] {
    const matches: Discovery[] = [];
    if (!bypassFunctions && state.functions.has(name)) matches.push({ kind: "function", name });
    if (!state.disabledBuiltins?.has(name)) {
      if (implementedBuiltins.has(name) || state.extensions?.builtins.has(name)) matches.push({ kind: "builtin", name });
      else if (this.commands.has(name)) matches.push({ kind: "command", name });
      else if (name === "bash" || name === "sh" || name === "zsh") matches.push({ kind: "interpreter", name });
    }
    if (state.profile === "sh" && (specialBuiltinNames.has(name) || state.extensions?.builtins.get(name)?.special)) matches.sort((left, right) => Number(right.kind === "builtin") - Number(left.kind === "builtin"));
    return matches;
  }
  hasBuiltinOverride(name: string | undefined): boolean {
    if (name !== "true" && name !== "false" && name !== "pwd") return false;
    const definition = this.commands.get(name);
    return definition !== undefined && replacedBuiltinCommands.has(definition.execute);
  }
  firstInternalDiscovery(name: string, state: State, bypassFunctions = false): Discovery["kind"] | undefined {
    const disabled = state.disabledBuiltins?.has(name);
    const isBuiltin = !disabled && (implementedBuiltins.has(name) || Boolean(state.extensions?.builtins.has(name)));
    if (isBuiltin && (state.profile === "sh" || state.posix) && (specialBuiltinNames.has(name) || state.extensions?.builtins.get(name)?.special)) return "builtin";
    if (!bypassFunctions && state.functions.has(name)) return "function";
    if (isBuiltin) return "builtin";
    if (!disabled && this.commands.has(name)) return "command";
    if (name === "bash" || name === "sh" || name === "zsh") return "interpreter";
    return undefined;
  }
  async discoveryBuiltin(context: CommandContext, state: State, io: IO, assignments: Map<string, SavedVariable>, inheritedDefaultPath = false): Promise<number> {
    // Only middleware can replace this dispatcher's IO. Forward its overrides
    // when present; otherwise retain the original IO without reading cwd/fs.
    const forwardedIO = this.middleware.length ? { ...io, ...context } : io;
    const args = [...context.args];
    const command = context.command === "command";
    const builtin = context.command === "builtin";
    let mode: "describe" | "name" | "kind" | "path" = "describe";
    let discover = !command && !builtin;
    let all = false;
    let skipFunctions = false;
    let forcePath = false;
    let defaultPath = false;
    while (args[0]?.startsWith("-") && args[0] !== "-") {
      const option = args.shift()!;
      if (option === "--") break;
      if (builtin) { await this.diagnostic(forwardedIO, `builtin: ${option}: invalid option`); return 2; }
      for (const flag of option.slice(1)) {
        if (command && (flag === "v" || flag === "V")) { discover = true; mode = flag === "v" ? "name" : "describe"; } else if (command && flag === "p") defaultPath = true;
        else if (!command && flag === "a") all = true;
        else if (!command && flag === "f") skipFunctions = true;
        else if (!command && flag === "t") mode = "kind";
        else if (!command && (flag === "p" || flag === "P")) { mode = "path"; if (flag === "P") forcePath = true; } else {
          if (command) {
            await this.diagnostic(forwardedIO, `command: -${flag}: invalid option`);
            await writeDiagnostic(context.stderr, "command: usage: command [-pVv] command [arg ...]\n");
          } else await writeDiagnostic(context.stderr, `${context.command}: ${option}: unsupported option\n`);
          return 2;
        }
      }
    }
    if (!discover) {
      const targetIndex = context.args.length - args.length;
      const target = args.shift();
      if (target === undefined) return 0;
      const targetValue = getCommandArguments(context).values[targetIndex]!;
      if (builtin && (state.disabledBuiltins?.has(target) || !shellBuiltinNames.has(target) && !state.extensions?.builtins.has(target))) {
        await this.diagnostic(forwardedIO, concatShellValues(["builtin: ", targetValue, ": not a shell builtin"], io[valueScope]));
        return 1;
      }
      this.budget.tick();
      if (state.depth >= this.budget.limits.maxSubstitutionDepth) this.budget.fail("maxSubstitutionDepth");
      const restoration = stateMonitor(state)?.restoration(true);
      try { state.depth++; }
      catch (error) { restoration?.close(); throw error; }
      try { return await this.dispatch(targetValue, args, state, forwardedIO, assignments, true, getCommandArguments(context).values.slice(context.args.length - args.length), undefined, command && (defaultPath || inheritedDefaultPath), builtin); }
      finally {
        const restore = () => { state.depth--; };
        if (restoration) restoration.apply(restore);
        else restore();
      }
    }
    let batch: PathLookupBatch | undefined;
    const output = this.bufferedFileOutput(forwardedIO);
    const stdout = output ?? context.stdout;
    try {
      let found = 0;
      for (const name of args) {
        this.signal.throwIfAborted();
        let matches = forcePath || all && mode === "path" ? [] : this.internalDiscovery(name, state, skipFunctions);
        if (!forcePath && !(all && mode === "path") && shellKeywords.has(name)) matches.unshift({ kind: "keyword", name });
        const alias = state.expand_aliases ? state.aliases?.get(name) : undefined;
        if (!forcePath && !(all && mode === "path") && alias !== undefined) matches.unshift({ kind: "alias", name: alias });
        if (!all) matches = matches.slice(0, 1);
        if (mode === "path" && (matches[0]?.kind === "command" && !shellBuiltinNames.has(name)
          || matches[0]?.kind === "interpreter")) matches = [];
        if (all || !matches.length) {
          const cached = !all ? await this.cachedCommandPath(name, state) : undefined;
          if (!cached && args.length > 1) batch ??= new PathLookupBatch(this.budget.pathLookup, this.fs, this.signal);
          const paths = cached ? [cached.path] : await this.searchPaths(name, state, all, true, defaultPath, true, batch);
          matches.push(...paths.map(path => {
            const absolute = command && mode === "describe";
            if ((absolute || state.profile === "sh") && !name.includes("/") && !path.startsWith("/")) {
              const relative = absolute && path.startsWith("./") ? path.slice(2) : path;
              const cwd = state.logicalCwd ?? state.cwd;
              path = `${cwd === "/" ? "" : cwd}/${relative}`;
            }
            return { kind: "file" as const, name: path };
          }));
        }
        if (!matches.length) {
          if (mode === "describe") {
            await output?.flush();
            await writeDiagnostic(context.stderr, `${io.scriptName ?? "shell"}: line ${io.diagnosticLine ?? 1}: ${context.command}: ${name}: not found\n`);
          }
          continue;
        }
        found++;
        for (const match of matches) {
          if (mode === "path" && match.kind !== "file") continue;
          let text: string;
          if (mode === "kind") {
            const kind = match.kind === "command" ? (shellBuiltinNames.has(name) ? "builtin" : "file")
              : match.kind === "interpreter" ? "file" : match.kind;
            text = `${kind}\n`;
          } else if (match.kind === "alias") text = mode === "name"
            ? `alias ${name}='${match.name.split("'").join("'\\''")}'\n`
            : `${name} is aliased to \`${match.name}'\n`;
          else if (mode === "name" || mode === "path") text = `${match.name}\n`;
          else if (match.kind === "function") text = `${name} is a function\n${functionDisplay(name, state.functions.get(name)!)}`;
          else text = `${name} is ${match.kind === "keyword" ? "a shell keyword" : match.kind === "builtin" ? "a shell builtin" : match.kind === "command" ? "a registered command" : match.kind === "interpreter" ? "a virtual shell interpreter" : match.name}\n`;
          await writeText(stdout, text);
        }
      }
      return (command ? found > 0 || args.length === 0 : found === args.length) ? 0 : 1;
    } finally {
      try { if (!this.signal.aborted) await output?.flush(); }
      finally { await batch?.close(); }
    }
  }
  async cachedCommandPath(name: string, state: State, checkedTargets?: Map<string, number>): Promise<{ path: string; validated: boolean } | undefined> {
    this.signal.throwIfAborted();
    const entry = state.hashall !== false ? state.hashedCommands?.get(name) : undefined;
    if (!entry) return undefined;
    if (entry.checkDot || !entry.path.startsWith("/")) {
      const relative = entry.path.startsWith("/") ? name : entry.path;
      const dotted = relative.startsWith("./") ? relative : `./${relative}`;
      const candidate = pathOf(state, dotted);
      const revision = checkedTargets ? this.budget.pathLookup.revision : undefined;
      if (revision !== undefined && checkedTargets?.get(candidate) === revision) return { path: dotted, validated: true };
      if ((await this.searchPaths(dotted, state, false, true)).length) {
        if (checkedTargets && revision !== undefined && revision === this.budget.pathLookup.revision) {
          // Retain only successful checks while this hash query's filesystem is stable.
          if (checkedTargets.size >= 256) checkedTargets.clear();
          checkedTargets.set(candidate, revision);
        }
        return { path: dotted, validated: true };
      }
      if (entry.path.startsWith(".")) {
        const parent = dirname(entry.path);
        if (parent === ".") return undefined;
        try {
          const options = { signal: this.signal };
          const directory = await interruptible(realpathFusePath(this.fs, pathOf(state, parent), options), this.signal);
          const cwd = await interruptible(realpathFusePath(this.fs, state.cwd, options), this.signal);
          if (directory === cwd) return undefined;
        } catch (error) {
          this.signal.throwIfAborted();
          if (errorCode(error) !== "ENOENT" && errorCode(error) !== "ENOTDIR") throw error;
        }
      }
    }
    return { path: entry.path, validated: false };
  }
  pathSearchChecksCwd(name: string, target: string, state: State): boolean {
    for (const candidate of pathTargets(name, state.variables.PATH, this.budget.limits, this.signal, limit => this.budget.fail(limit))) {
      if (candidate.startsWith(".") && resolvePath(state.cwd, dirname(candidate)) === state.cwd) return true;
      if (candidate === target) break;
    }
    return false;
  }
  async searchPaths(name: string, state: State, all = false, discovery = false, defaultPath = false, preferExecutable = false, batch?: PathLookupBatch): Promise<string[]> {
    if (!name) return [];
    let denied: CommandFailure | undefined;
    let nonExecutable: string | undefined;
    const matches: string[] = [];
    // Successful candidates are bounded by the admitted PATH and result list.
    // Reuse only within this search; later searches must check access again.
    const executable = all ? new Set<string>() : undefined;
    let checkedRevision: number | undefined;
    let scanned = 0;
    for (const target of pathTargets(name, defaultPath ? defaultCommandPath : state.variables.PATH ?? (state.pathUnset ? undefined : defaultCommandPath), this.budget.limits, this.signal, limit => this.budget.fail(limit), batch)) {
      if (++scanned % 128 === 0) { this.budget.cpuCheckpoint(); await yieldTurn(this.signal); }
      const resolved = pathOf(state, target);
      if (this.virtualExecutable(resolved) !== undefined) {
        matches.push(target);
        if (!all) return matches;
        continue;
      }
      const revision = this.budget.pathLookup.revision;
      if (revision !== checkedRevision) {
        executable?.clear();
        checkedRevision = revision;
      }
      if (executable?.has(resolved)) {
        matches.push(target);
        continue;
      }
      if (this.budget.pathLookup.hasMiss(resolved)) continue;
      let fileExists = false;
      try {
        const options = { signal: this.signal };
        if (batch) {
          const entry = await batch.resolve(resolved);
          if (!entry) continue;
          try {
            if (entry.attr.type !== "file") continue;
            fileExists = true;
            await interruptible(this.fs.access(entry.ino, ACCESS_MODES.X_OK, options), this.signal);
          } finally {
            await entry.forget();
          }
        } else {
          if (!await interruptible(this.budget.pathLookup.isFile(this.budget.pathLookupFileSystem(this.sourceFs), resolved, this.signal), this.signal)) continue;
          fileExists = true;
          await interruptible(accessFusePath(this.fs, resolved, ACCESS_MODES.X_OK, options), this.signal);
        }
        if (revision !== undefined && revision === this.budget.pathLookup.revision) executable?.add(resolved);
        matches.push(target);
        if (!all) return matches;
      } catch (error) {
        this.signal.throwIfAborted();
        if (error instanceof ShellLimitError) throw error;
        if (error instanceof CommandFailure) { if (discovery) continue; throw error; }
        const code = errorCode(error);
        if (code === "ENOENT" || code === "ENOTDIR") continue;
        if (code !== "EACCES" && code !== "EPERM") throw new CommandLaunchFailure(target, filesystemDiagnostic(error, undefined, this.budget.onInternalError) ?? message(error, this.budget.onInternalError), 126);
        if (fileExists) nonExecutable ??= target;
        denied ??= new CommandLaunchFailure(target, filesystemDiagnostic(error, undefined, this.budget.onInternalError) ?? message(error, this.budget.onInternalError), 126);
      }
    }
    if (denied && !matches.length && !discovery) throw denied;
    if (!matches.length && preferExecutable && !all && state.profile !== "sh" && !name.includes("/")
      && (defaultPath || !!state.variables.PATH) && nonExecutable) matches.push(nonExecutable);
    return matches;
  }
  async processState(context: CommandContext, state: State, io: IO, arg0: ShellValue, args: readonly string[]): Promise<State> {
    if (state.depth >= this.budget.limits.maxSubstitutionDepth) this.budget.fail("maxSubstitutionDepth");
    const variables = Object.create(null) as Record<string, string>;
    for (const key of Object.keys(context.env)) setEnvironmentValue(variables, key, getEnvironmentValue(context.env, key)!);
    variables.PWD = state.logicalCwd ?? state.cwd;
    const exported = new Set(Object.keys(variables));
    if (variables.OLDPWD !== undefined) {
      try {
        if (!variables.OLDPWD || !await interruptible(this.budget.pathLookup.isDirectory(this.fs, pathOf(state, variables.OLDPWD), this.signal), this.signal)) delete variables.OLDPWD;
      } catch (error) {
        this.signal.throwIfAborted();
        if (!(error instanceof FsError)) throw error;
        delete variables.OLDPWD;
      }
    }
    variables.IFS = " \t\n";
    variables.OPTIND = "1";
    variables.PS4 ??= "+ ";
    variables.OPTERR = "1";
    const child = trackState(Object.assign(new RootShellState(state.cwd, variables, exported, forkExtensions(state.extensions, "process"), "1"), {
      logicalCwd: state.logicalCwd,
      umask: state.umask ?? 0o022, functions: new Map(), getopts: { cursor: createGetoptsState() }, directoryStack: { entries: [""], head: 0, bytes: 0 }, dotglob: false, globstar: false, positional: [], arg0: shellValueText(arg0), profile: context.command === "sh" ? "sh" : context.command === "zsh" ? "zsh" : "bash", status: 0, substitutionStatus: 0, depth: state.depth + 1, loopDepth: 0, functionDepth: 0, locals: [], pipefail: false, isolated: true, errexit: false, }), this.budget, io[invocationScope]);
    for (const key of Object.keys(variables)) {
      const value = getEnvironmentValue(variables, key)!;
      if (typeof value !== "string") publishVariable(child, key, value);
    }
    // Publishing byte-valued environment entries must not activate GLOBIGNORE.
    child.globIgnoreActive = false;
    child.dotglob = false;
    for (const name of state.exportedFunctions ?? []) {
      const body = state.functions.get(name);
      const key = `BASH_FUNC_${name}%%`;
      if (body && context.env[key] === exportedFunctionText(body)) {
        writableFunctions(child).set(name, body);
        (child.exportedFunctions ??= new Set()).add(name);
        delete child.variables[key];
        child.exported.delete(key);
      }
    }
    this.replacePositionals(child, getCommandArguments(context).values.slice(context.args.length - args.length), undefined, arg0);
    publishVariable(child, "BASH_ARGV0", arg0);
    const directory = this.directoryReferences.get(stateMonitor(state)?.raw ?? state);
    if (directory?.path === child.cwd) this.directoryReferences.set(stateMonitor(child)?.raw ?? child, { ...directory, release: directory.lifetime.acquire() });
    io[invocationScope].register(() => this.releaseCwd(child));
    return child;
  }
  async interpreter(context: CommandContext, state: State, io: IO, loadedSource?: { path: string; source: () => Promise<string> }): Promise<number> {
    const args = [...context.args];
    const shoptArguments: string[][] = [];
    let commandString = false;
    let standardInput = false;
    const options = { allexport: false, braceexpand: true, errexit: false, hashall: true, noclobber: false, noexec: false, noglob: false, nounset: false, onecmd: false, physical: false, pipefail: false, posix: false, verbose: false, xtrace: false };
    const flagsByName = { a: "allexport", B: "braceexpand", e: "errexit", h: "hashall", C: "noclobber", n: "noexec", f: "noglob", u: "nounset", P: "physical", t: "onecmd", v: "verbose", x: "xtrace" } as const;
    while (args.length && (args[0]!.startsWith("-") || args[0]!.startsWith("+"))) {
      const option = args.shift()!;
      if (option === "--" || option === "-") break;
      if (option === "--version") {
        await writeDiagnostic(context.stdout, "safe-bash (poe-code)\n");
        return 0;
      }
      if (option === "--posix") {
        options.posix = true;
        continue;
      }
      if (option === "--login" || option === "--norc" || option === "--noprofile") {
        continue;
      }
      const enabled = option[0] === "-";
      if ((option === "-o" || option === "+o") && Object.hasOwn(options, args[0] ?? "")) {
        options[args.shift()! as keyof typeof options] = enabled;
        continue;
      }
      const flags = option.slice(1);
      if (!flags.length || [...flags].some((flag, index) => flag !== "O" && !(flag === "o" && index === flags.length - 1) && !Object.hasOwn(flagsByName, flag) && !(enabled && (flag === "c" || flag === "s" || flag === "l" || flag === "i")))) {
        await writeDiagnostic(context.stderr, `${context.command}: ${option}: unsupported option; supported flags are -c, -s, +/-a, +/-e, +/-h, +/-u, +/-n, +/-B, +/-f, +/-C, +/-P, +/-t, +/-v, +/-O shopt-option and +/-o ${Object.keys(options).join(", ")}\n`);
        return 2;
      }
      for (const flag of flags) {
        if (flag === "c") commandString = true;
        else if (flag === "s") standardInput = true;
        else if (flag === "o") {
          const name = args.shift();
          if (name === undefined || !Object.hasOwn(options, name)) {
            await writeDiagnostic(context.stderr, `${context.command}: ${name ?? "-o"}: invalid option name\n`);
            return 2;
          }
          options[name as keyof typeof options] = enabled;
        }
        else if (flag === "O") {
          const name = args[0];
          shoptArguments.push(name === undefined || name.startsWith("-") || name.startsWith("+")
            ? enabled ? [] : ["-p"]
            : [enabled ? "-s" : "-u", "--", args.shift()!]);
        }
        else if (flag !== "l" && flag !== "i") options[flagsByName[flag as keyof typeof flagsByName]] = enabled;
      }
    }
    const script = !commandString && !standardInput ? args.shift() : undefined;
    const source = commandString ? args.shift() : undefined;
    if (commandString && source === undefined) {
      await writeDiagnostic(context.stderr, `${context.command}: -c: option requires an argument\n`);
      return 2;
    }
    const arg0 = script ?? (commandString && args.length ? getCommandArguments(context).values[context.args.length - args.length]! : (context.argv0 ?? context.command));
    if (commandString) args.shift();
    const child = await this.processState(context, state, io, arg0, args);
    const childOptions = shellOptions(child, true);
    for (const [name, enabled] of Object.entries(options)) childOptions.get(name)!.enabled = enabled;
    for (const args of shoptArguments) {
      if (await this.shoptBuiltin({ ...io, ...context, args }, child)) return 2;
    }
    if (script !== undefined) return this.scriptFile(context, state, io, script, args, false, loadedSource, child);
    child.commandString = commandString;
    child.callerTopLevel = false;
    const references = new PipeDescriptorFrame(io[invocationScope]);
    const childIO = isolateIO({ ...io, ...context, argv0: undefined, execution: { ignoreErrexit: false }, diagnosticLine: 1, diagnosticOffset: 0, assignmentDiagnosticContext: undefined, scriptName: shellValueText(arg0) }, references);
    try {
    if (source !== undefined) {
      this.budget.source(shellValueByteLength(source));
      const exitCode = await this.finishShell(child, childIO, await this.runCommandString(source, child, childIO));
      if ((context as { externalInvocation?: boolean }).externalInvocation) { state.cwd = child.cwd; state.logicalCwd = child.logicalCwd; }
      return exitCode;
    }
    const input = new ShellInput(context.stdin, this.budget, this.signal);
    const descriptors = new Map(childIO.descriptors);
    descriptors.set(0, { ...descriptors.get(0), input });
    const inputIO = { ...childIO, stdin: input, descriptors };
    try {
      return await this.finishShell(child, inputIO, await this.runStandardInput(input, child, inputIO));
    } finally {
      // Hand seekable stdin back at its consumed offset so the next reader
      // validates retained file bytes. Pipes keep their unread cursor buffer.
      if (input.stat?.type === "file" && input.seek) await input.seek(input.position, this.signal);
    }
    } finally { await references.close(); }
  }
  async syntaxFailure(error: ShellSyntaxError, source: string, io: IO, commandString: boolean, includeContext = true): Promise<number> {
    const offset = io.diagnosticOffset ?? 0;
    const line = source.slice(0, error.offset).split("\n").length;
    const prefix = `${io.scriptName ?? "shell"}:${commandString ? " -c:" : ""}`;
    if (error.unclosedQuote) await writeDiagnostic(io.stderr, `${prefix} line ${offset + error.unclosedQuote.line}: unexpected EOF while looking for matching \`${error.unclosedQuote.quote}'\n`);
    else if (error.offset >= source.length && !/Unterminated|nesting|Unsupported/u.test(error.reason)) {
      const context = includeContext && error.incompleteCommand ? ` from \`${error.incompleteCommand.name}' command on line ${offset + error.incompleteCommand.line}` : "";
      await writeDiagnostic(io.stderr, `${prefix} line ${offset + source.split("\n").length + Number(!source.endsWith("\n"))}: syntax error: unexpected end of file${context}\n`);
    } else {
      const token = /^[;&|()<>]|^[^\s;&|()<>]+/u.exec(source.slice(error.offset))?.[0] ?? "newline";
      await writeDiagnostic(io.stderr, `${prefix} line ${offset + line}: syntax error near unexpected token \`${token}'\n${prefix} line ${offset + line}: \`${source.split("\n")[line - 1] ?? ""}'\n`);
    }
    return error.exitCode;
  }
  async echoInput(source: string, start: number, end: number, io: IO, sourceValues?: OwnedShellSource["values"], byteSource = false): Promise<void> {
    // A parser may stop within a line on error; Bash has already read that line.
    const newline = source.indexOf("\n", Math.max(start, end - 1));
    const stop = newline < 0 ? source.length : newline + 1;
    if (start >= stop) return;
    for (const [offset, value] of sourceValues ?? []) {
      if (offset < start) continue;
      if (offset >= stop) break;
      await writeBytes(io.stderr, fastSharedTextEncoder.encode(source.slice(start, offset)), this.signal);
      await writeBytes(io.stderr, shellValueBytes(value), this.signal);
      start = offset + 1;
    }
    const input = source.slice(start, stop);
    if (byteSource) await writeBytes(io.stderr, latin1Bytes(input), this.signal);
    else await writeBytes(io.stderr, fastSharedTextEncoder.encode(input), this.signal);
    if (source[stop - 1] !== "\n") await writeBytes(io.stderr, fastSharedTextEncoder.encode("\n"), this.signal);
  }
  async runCommandString(source: string, state: State, io: IO): Promise<number> {
    let position = 0;
    let status = 0;
    try {
      // Share only complete default-syntax units; later units must observe child changes.
      let firstUnit = (!state.expand_aliases || !state.aliases?.size) && isDefaultShellSyntax(state.extensions?.syntax)
        ? getOrParseEvalUnit(source, byteLocale(state.variables), this.budget.parsing, !!state.extglob) : undefined;
      const lineIndex = firstUnit?.lineIndex ?? (firstUnit ? undefined : new SourceLineIndex(source, this.budget.parsing));
      do {
        this.signal.throwIfAborted();
        const unit = firstUnit ?? parseShellUnit(source, position, byteLocale(state.variables), this.budget.parsing, lineIndex, undefined, false, state.extensions?.syntax, state.expand_aliases ? state.aliases : undefined, !!state.extglob);
        firstUnit = undefined;
        if (state.verbose) await this.echoInput(source, position, unit.next, io);
        for (const warning of unit.script.warnings ?? []) await writeDiagnostic(io.stderr, `${io.scriptName}: warning: ${warning}\n`);
        if (unit.script.lists.length) {
          const result = await this.runUnit(unit.script, state, io);
          status = result.exitCode;
          if (result.terminated) return status;
        }
        position = unit.next;
      } while (position < source.length);
      return status;
    } catch (error) {
      if (!(error instanceof ShellSyntaxError)) throw error;
      if (state.verbose) await this.echoInput(source, position, error.offset + 1, io);
      return this.syntaxFailure(error, source, io, true);
    }
  }
  sourceText(bytes: Uint8Array, name: string): string {
    if (bytes.some(byte => byte < 9 || byte > 10 && byte < 13 || byte > 13 && byte < 32 || byte === 127)) throw new CommandLaunchFailure(name, "cannot execute binary script", 126, "Exec format error");
    try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
    catch { throw new CommandLaunchFailure(name, "cannot execute binary or non-UTF-8 script", 126, "Exec format error"); }
  }
  async runStandardInput(input: ShellInput, state: State, io: IO): Promise<number> {
    let source = "";
    let lineIndex = new SourceLineIndex(source, this.budget.parsing);
    const progress: ShellInputProgress = new Map();
    let offset = 0;
    let status = 0;
    let lines = 0;
    while (true) {
      if (++lines % 32 === 0) await yieldTurn(this.signal);
      this.signal.throwIfAborted();
      const bytes = await input.sourceLine();
      const eof = bytes === undefined;
      if (bytes) {
        const line = this.sourceText(bytes, io.scriptName ?? "shell");
        if (state.verbose) await this.echoInput(line, 0, line.length, io);
        lineIndex.append(line);
        source = lineIndex.source;
      }
      const unitIO = { ...io, diagnosticOffset: offset };
      try {
        const unit = eof ? parseShellUnit(source, 0, byteLocale(state.variables), this.budget.parsing, lineIndex, undefined, false, state.extensions?.syntax, state.expand_aliases ? state.aliases : undefined, !!state.extglob) : parseShellInputUnit(source, byteLocale(state.variables), this.budget.parsing, lineIndex, state.extensions?.syntax, state.expand_aliases ? state.aliases : undefined, !!state.extglob, progress);
        if (unit) {
          progress.clear();
          for (const warning of unit.script.warnings ?? []) await writeDiagnostic(io.stderr, `${io.scriptName}: warning: ${warning}\n`);
          if (unit.script.lists.length) {
            const result = await this.runUnit(unit.script, state, unitIO);
            status = result.exitCode;
            if (result.terminated) return status;
          }
          if (state.onecmd) return status;
          offset += source.slice(0, unit.next).split("\n").length - 1;
          source = source.slice(unit.next);
          lineIndex = new SourceLineIndex(source, this.budget.parsing);
        }
      } catch (error) {
        if (!(error instanceof ShellSyntaxError)) throw error;
        return this.syntaxFailure(error, source, unitIO, false);
      }
      if (eof) return status;
    }
  }
  private async shebangState(context: CommandContext, state: State, scope: InvocationScope): Promise<State> {
    const child = await cloneState(state, this.signal, scope);
    child.cwd = resolvePath("/", context.cwd);
    if (child.cwd !== state.cwd) child.logicalCwd = undefined;
    for (const key of child.exportedFunctions ?? []) {
      const body = child.functions.get(key);
      if (!body || context.env[`BASH_FUNC_${key}%%`] !== exportedFunctionText(body)) child.exportedFunctions?.delete(key);
    }
    if (guestArrays(child) || Object.keys(context.env).some(key => arrayStore(child)?.get(key))) {
      await this.indexedEnvironment(child, context.env);
      this.reconcileGetopts(child, state.variables.OPTIND);
      return child;
    }
    for (const key of child.exported) delete child.variables[key];
    for (const [key, value] of Object.entries(context.env)) {
      if (key.includes("\0") || key.includes("=") || typeof value !== "string" || value.includes("\0")) throw new TypeError("Invalid middleware environment value");
      publishVariable(child, key, getEnvironmentValue(context.env, key)!);
    }
    child.exported = new Set(Object.keys(context.env));
    this.reconcileGetopts(child, state.variables.OPTIND);
    return child;
  }
  private async shebangStage( incoming: CommandContext, state: State, io: IO, terminal: (runtime: Runtime, context: ShellCommandContext, child: State, childIO: IO) => Promise<CommandResult>, prepare?: (runtime: Runtime, context: ShellCommandContext, child: State, childIO: IO) => CommandInvoker, replacementInput?: ByteSource, existingScope?: InvocationScope, ): Promise<number> {
    const scope = existingScope ?? io[invocationScope].child();
    const ownsScope = existingScope === undefined;
    const runtime = new Runtime( this.fs, this.commands, this.middleware, this.budget, combineManagedSignals(this.signal, scope.signal), this.fileWrites, this.outputFiles, this.commandSignal, this.cancellation, this.cancellationState, this.cancellationOwner, this.cancellationDepth, this.cancellationMaxDepth, this.outcomeFrame, );
    let input: ShellInput | undefined;
    try {
      const allocation = this.budget.values.scope();
      scope.register(() => allocation.close());
      const argumentValues = this.admitArguments(getCommandArguments(incoming).values, allocation);
      scope.register(async () => {
        try { await input?.close(); }
        catch (error) { if (!this.signal.aborted || error !== this.signal.reason) throw error; }});
      if (replacementInput !== undefined) input = new ShellInput(replacementInput, this.budget, this.signal);
      const invocationOverride: { current: CommandInvoker | undefined } = { current: undefined };
      const env = Object.create(null) as Record<string, string>;
      for (const key of Object.keys(incoming.env)) setEnvironmentValue(env, key, getEnvironmentValue(incoming.env, key)!);
      const context: ShellCommandContext = {
        ...incoming, args: argumentValues.args, argumentValues, executionScope: this.budget.executionScope, onInternalError: this.budget.onInternalError, env, stdin: input ?? incoming.stdin, stdout: this.budget.sink(incoming.stdout, runtime.signal), stderr: this.budget.sink(incoming.stderr, runtime.signal), signal: toNativeAbortSignal(this.commandSignal), registerCleanup: cleanup => { scope.register(cleanup); }, invoke: (name, args, options) => {
          const invocation = invocationOverride.current ? invocationOverride.current(name, args, options) : runtime.invoke(name, args, options, context, child, scope);
          void invocation.catch(() => undefined);
          return invocation;
        }, };
      Reflect.deleteProperty(context, invocationScope);
      Reflect.deleteProperty(context, valueScope);
      bindCommandIO(context, { ...io, [invocationScope]: scope }, this.budget.limits);
      bindFileOutputBudget(context, sink => this.budget.sink(sink, runtime.signal), (chunk, write) => this.budget.writeCounted(chunk, write, runtime.signal), () => this.budget.limits.maxOutputBytes - this.budget.bytes);
      if (argumentValues.values.every(value => typeof value === "string")) Reflect.deleteProperty(context, "argumentValues");
      const child = await runtime.shebangState(context, state, scope);
      workerRuntimeContexts.set(context, {
        budget: this.budget, umask: child.umask ?? 0o022, ignoredSignals: captureIgnoredTrapSignals(child.extensions), get fs() { return runtime.getContextFsForFast(0, runtime.signal); }, });
      const childIO = { ...io, ...context, [invocationScope]: scope };
      invocationOverride.current = prepare?.(runtime, context, child, childIO);
      const runtimeFrame: RuntimeOutcomeFrame = {};
      const middleware = this.middleware.map<Middleware>(handler => (context, next) => {
        scope.assertOpen();
        this.budget.pathLookup.suspendUntilClosed(scope);
        let downstream: Promise<CommandResult> | undefined;
        const raw = handler(context, () => {
          downstream = next();
          return downstream;});
        return runtime.observeRuntimeReturn(raw, runtimeFrame, () => downstream);});
      const execute = composeMiddleware(middleware, async () => {
        scope.assertOpen();
        const forwardedValues = getCommandArguments(context);
        const admitted = forwardedValues === argumentValues ? argumentValues : runtime.admitArguments(forwardedValues.values, allocation);
        const selected = { ...context, args: admitted.args, argumentValues: admitted };
        const forwarded = await runtime.shebangState(selected, child, scope);
        selected.cwd = forwarded.cwd;
        const raw = terminal(runtime, selected, forwarded, { ...childIO, ...selected });
        return await runtime.observeRuntimeReturn(raw, runtimeFrame);});
      try {
        const result = await interruptible(execute(context), runtime.signal);
        runtime.signal.throwIfAborted();
        return validateExitCode(result.exitCode);
      } catch (error) {
        if (runtimeFrame.report && Object.is(runtimeFrame.report.origin.signal.reason, error) && runtime.outcomeFrame) runtime.outcomeFrame.report = runtimeFrame.report;
        throw error;
      }
    } finally { if (ownsScope) await scope.close(); }
  }
  private shebangTarget(context: CommandContext, state: State, io: IO, command: string, args: readonly string[], options: ShellInvokeOptions, target: string, loadedSource: { path: string; source: () => Promise<string> }): Promise<CommandResult> {
    return this.invokeChild(options, state, io[invocationScope], () => {
      this.signal.throwIfAborted();
      io[invocationScope].assertOpen();
      if (typeof command !== "string" || command.includes("\0") || !Array.isArray(args)
        || args.some(argument => typeof argument !== "string" || argument.includes("\0"))) {
        throw new TypeError("invoke requires a command and literal string arguments without NUL");
      }
      this.budget.tick();
      if (args.length + 1 > this.budget.limits.maxExpansionFields) this.budget.fail("maxExpansionFields");
      for (const argument of [command, ...args]) {
        if (shellValueByteLength(argument) > this.budget.limits.maxExpansionBytes) this.budget.fail("maxExpansionBytes");
      }
    }, (runtime, scope) => runtime.shebangTargetScoped(context, state, io, command, args, options, target, loadedSource, scope));
  }
  private async shebangTargetScoped(context: CommandContext, state: State, io: IO, command: string, args: readonly string[], options: ShellInvokeOptions, target: string, loadedSource: { path: string; source: () => Promise<string> }, scope: InvocationScope): Promise<CommandResult> {
    const reserved = command === "bash" || command === "sh" || command === "zsh";
    const direct = command.includes("/");
    const definition = this.commands.get(command);
    const child = await this.shebangState(context, state, scope);
    child.cwd = resolvePath(context.cwd, options.cwd ?? ".");
    if (child.cwd !== state.cwd) child.logicalCwd = undefined;
    if (!reserved) {
      if (child.depth >= this.budget.limits.maxSubstitutionDepth) this.budget.fail("maxSubstitutionDepth");
      child.depth++;
      child.loopDepth = 0;
      child.functionDepth = 0;
      child.sourceDepth = 0;
      child.locals = [];
    }
    const stdinIsDefault = options.stdin === undefined ? context.stdinIsDefault : options.stdinIsDefault ?? false;
    const argumentValues = getCommandArguments({ args, ...(options.argumentValues ? { argumentValues: options.argumentValues } : {}) });
    const env: Record<string, string> = Object.create(null);
    for (const source of options.replaceEnv ? [options.env] : [context.env, options.env]) {
      if (source) for (const key of Object.keys(source)) setEnvironmentValue(env, key, getEnvironmentValue(source, key)!);
    }
    if (!options.replaceEnv) env.PWD = child.logicalCwd ?? child.cwd;
    const selected: CommandContext = {
      ...context, command, args: argumentValues.args, argumentValues, cwd: child.cwd, ...(options.admittedHandles === undefined ? {} : { admittedHandles: options.admittedHandles }), ...(options.processSignals === undefined ? {} : { processSignals: options.processSignals }), env, stdin: options.stdin ?? context.stdin, stdout: options.stdout ?? context.stdout, stderr: options.stderr ?? context.stderr, ...(stdinIsDefault === undefined ? {} : { stdinIsDefault }), };
    const exitCode = await this.shebangStage(selected, child, io, async (runtime, forwarded, state, childIO) => {
      if (reserved) {
        if (definition) {
          await runtime.diagnostic(childIO, `${target}: unsupported interpreter override: ${command}`);
          return { exitCode: 126 };
        }
        return { exitCode: await runtime.interpreter(forwarded, state, childIO, loadedSource) };
      }
      if (direct) return { exitCode: await runtime.scriptFile(forwarded, state, childIO, command, forwarded.args, true) };
      if (definition) {
        runtime.budget.pathLookup.suspendUntilClosed(childIO[invocationScope]);
        return definition.execute(forwarded);
      }
      await writeDiagnostic(forwarded.stderr, `env: ${command}: command not found\n`);
      return { exitCode: 127 };
    }, undefined, options.stdin !== context.stdin ? options.stdin : undefined, scope);
    return { exitCode };
  }
  private async envShebang(context: CommandContext, state: State, io: IO, optionalArgument: string | undefined, target: string, args: readonly string[], loadedSource: { path: string; source: () => Promise<string> }): Promise<number> {
    const definition = executionCommands(() => { throw new Error("Unreserved shebang invocation"); }, { envSplitLimits: {
      bytes: this.budget.limits.maxEnvSplitBytes, arguments: this.budget.limits.maxEnvSplitArguments,
      expansions: this.budget.limits.maxEnvSplitExpansions, work: this.budget.limits.maxEnvSplitWork,
    } }).find((command: { name: string }) => command.name === "env");
    if (!definition) throw new CommandFailure(`${target}: env interpreter is unavailable`, 126);
    const allocation = this.budget.values.scope();
    io[invocationScope].register(() => allocation.close());
    const incoming = getCommandArguments({ args, ...(context.argumentValues ? { argumentValues: context.argumentValues } : {}) });
    const argumentValues = this.admitArguments([...(optionalArgument === undefined ? [] : [optionalArgument]), target, ...incoming.values], allocation);
    return this.shebangStage({
      ...context, command: "env", args: argumentValues.args, argumentValues, }, state, io, async (runtime, forwarded) => {
      // Built-in env only forwards; middleware and opaque targets suspend their own scopes.
      let failed = false;
      let failure: unknown;
      let failureReport: CancellationReport | undefined;
      const result = await interruptible(Promise.resolve(definition.execute({
        ...forwarded, invoke: (command: string, arguments_: readonly string[], options?: any) => {
          const raw = forwarded.invoke(command, arguments_, options);
          return raw.catch(error => {
            failed = true;
            failure = error;
            failureReport = runtime.cancellationState.consume(raw, error);
            return { exitCode: 1 };});
        }, })), runtime.signal);
      runtime.signal.throwIfAborted();
      if (failed) {
        if (failureReport && runtime.outcomeFrame) runtime.outcomeFrame.report = failureReport;
        throw failure;
      }
      return { exitCode: validateExitCode(result.exitCode) };
    }, (runtime, forwarded, child, childIO) => (command, arguments_, options = {}) =>
      runtime.shebangTarget(forwarded, child, childIO, command, arguments_, options, target, loadedSource));
  }
  private async *readSourceFile(fs: FuseFileSystem, entry: ResolvedFusePath, maxBytes: number): AsyncGenerator<Uint8Array> {
    const ino = entry.ino, signal = this.signal;
    const options = { signal };
    let handle;
    let failed = false;
    try {
      if (entry.attr.type === "file" && fs.openSnapshot) {
        try { handle = await fs.openSnapshot(ino, options); }
        catch (error) {
          signal.throwIfAborted();
          if (errorCode(error) !== "ENOTSUP") throw error;
        }
      }
      signal.throwIfAborted();
      let revision: FuseRevision | undefined;
      if (handle !== undefined) {
        // Only immutable snapshots can reuse bytes after backend validation.
        const cached = this.budget.sourceContent;
        if (cached) {
          let same = false;
          try {
            await fs.getattr(ino, handle, { ...options, expected: cached.revision });
            same = true;
          } catch (error) {
            signal.throwIfAborted();
            if (errorCode(error) !== "EAGAIN" && errorCode(error) !== "ENOTSUP") throw error;
          }
          signal.throwIfAborted();
          if (same) {
            if (cached.byteLength > maxBytes) throw new FsError("EFBIG");
            yield* cached.chunks;
            return;
          }
        }
        this.budget.sourceContent = undefined;
        try { ({ revision } = await fs.getattr(ino, handle, options)); }
        catch (error) {
          signal.throwIfAborted();
          if (errorCode(error) !== "ENOTSUP") throw error;
        }
        signal.throwIfAborted();
      }
      handle ??= await fs.open(ino, { ...options, access: "read", ...(entry.attr.type === "character" ? { special: "character" as const } : {}) });
      let byteLength = 0;
      const chunks: Uint8Array[] = [];
      while (true) {
        signal.throwIfAborted();
        const length = Math.min(65536, maxBytes === Infinity ? Infinity : maxBytes - byteLength + 1);
        const chunk = await fs.read(ino, handle, BigInt(byteLength), length, options);
        signal.throwIfAborted();
        if (!(chunk instanceof Uint8Array) || chunk.byteLength > length) throw new FsError("EIO");
        if (!chunk.byteLength) break;
        byteLength += chunk.byteLength;
        if (byteLength > maxBytes) throw new FsError("EFBIG");
        if (revision !== undefined && byteLength <= 1024 * 1024) chunks.push(chunk);
        else chunks.length = 0;
        yield chunk;
      }
      // Only complete snapshots can be reused, with at most one MiB retained.
      if (revision !== undefined && byteLength <= 1024 * 1024) this.budget.sourceContent = { revision, chunks, byteLength };
    } catch (error) { failed = true; throw error; }
    finally {
      if (handle !== undefined) await fs.release(ino, handle).catch(error => { if (!failed) throw error; });
    }
  }
  async scriptFile(context: CommandContext, state: State, io: IO, target: string, args: readonly string[], direct: boolean, loadedSource?: { path: string; source: () => Promise<string> }, child?: State): Promise<number> {
    let errexit = false;
    if (target === "") {
      if (direct) launchFailures.add(state);
      throw new CommandLaunchFailure(`${context.command}: `, "No such file or directory", 127);
    }
    if (state.depth >= this.budget.limits.maxSubstitutionDepth) this.budget.fail("maxSubstitutionDepth");
    let path = pathOf(state, target);
    let source: string;
    let selected: ResolvedFusePath | undefined;
    let environmentInterpreter: RegExpExecArray | null = null;
    let interpreterCommand: { name: string; argument?: string } | undefined;
    let sourceInput: AsyncGenerator<Uint8Array> | undefined;
    let readSource: (() => Promise<string>) | undefined;
    let interpreterProfile: "bash" | "sh" | undefined;
    let failed = false;
    try {
    try {
      if (loadedSource?.path === path) source = await loadedSource.source();
      else {
        const options = { signal: this.signal };
        const maxBytes = this.budget.limits.maxSourceBytes - this.budget.sourceBytes;
        const descriptor = direct ? undefined : descriptorPath(target);
        let bytes: Uint8Array;
        if (descriptor !== undefined) {
          const entry = io.descriptors?.get(descriptor);
          const input = entry?.closed ? undefined : entry?.input ?? (!io.descriptors && descriptor === 0 ? io.stdin : undefined);
          if (!input || input === closedSource) throw new FsError("ENOENT", { path: target });
          bytes = await collectBytes(input, { ...options, ...(maxBytes === Infinity ? {} : { maxBytes }) });
        } else {
          let readable = false;
          try {
            selected = await resolveFusePath(this.fs, path, options);
          } catch (error) {
            this.signal.throwIfAborted();
            if (direct || target.includes("/") || errorCode(error) !== "ENOENT") throw error;
            for (const candidate of pathTargets(target, child?.variables.PATH ?? defaultCommandPath, this.budget.limits, this.signal, limit => this.budget.fail(limit))) {
              const candidatePath = pathOf(state, candidate);
              try {
                selected = await resolveFusePath(this.fs, candidatePath, options);
                if (selected.attr.type !== "file") {
                  await selected.forget();
                  selected = undefined;
                  continue;
                }
                await interruptible(this.fs.access(selected.ino, ACCESS_MODES.R_OK, options), this.signal);
                readable = true;
                path = candidatePath;
                target = candidate;
                break;
              } catch (error) {
                try { await selected?.forget(); } catch { /* Preserve the load failure. */ }
                selected = undefined;
                this.signal.throwIfAborted();
                if (!["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(errorCode(error) ?? "")) throw error;
              }
            }
            if (!selected) throw error;
          }
          const stat = selected.attr;
          if (stat.type === "directory") throw new CommandLaunchFailure(target, "Is a directory", 126, "Permission denied");
          if (stat.type !== "file" && (direct || (stat.type !== "character" && (stat.type as string) !== "fifo"))) throw new CommandLaunchFailure(target, "not a regular file", 126, "Permission denied");
          if (!readable) await interruptible(this.fs.access(selected.ino, ACCESS_MODES.R_OK | (direct ? ACCESS_MODES.X_OK : 0), options), this.signal);
          if (maxBytes !== Infinity && stat.size > BigInt(maxBytes)) this.budget.fail("maxSourceBytes");
          sourceInput = this.readSourceFile(this.fs, selected, maxBytes);
          const input = sourceInput;
          bytes = await collectBytes(direct ? { async *[Symbol.asyncIterator]() {
            while (true) {
              const chunk = await input.next();
              if (chunk.done) return;
              yield chunk.value;
              if (chunk.value.includes(10)) return;
            }
          } } : input, { ...options, ...(maxBytes === Infinity ? {} : { maxBytes }) });
          if (direct) {
            readSource = async () => {
              const complete = await collectBytes({ async *[Symbol.asyncIterator]() {
                yield bytes;
                yield* input;
              } }, { ...options, ...(maxBytes === Infinity ? {} : { maxBytes }) });
              this.budget.source(complete.byteLength - bytes.byteLength);
              return this.sourceText(complete, target);
            };
          }
          await selected.forget();
          selected = undefined;
        }
        this.budget.source(bytes.byteLength);
        if (direct && bytes[0] === 35 && bytes[1] === 33) {
          const newline = bytes.indexOf(10);
          source = this.sourceText(bytes.subarray(0, newline < 0 ? bytes.length : newline), target);
        } else {
          source = readSource ? await readSource() : this.sourceText(bytes, target);
          readSource = undefined;
        }
      }
      if (direct && source.startsWith("#!")) {
        const interpreter = source.split("\n", 1)[0]!.slice(2).replace(/^[ \t]+|[ \t]+$/gu, "");
        environmentInterpreter = /^\/usr\/bin\/env(?:[ \t]+([^\n]*))?$/u.exec(interpreter);
        if (!environmentInterpreter) {
          const shell = /^\/(?:usr\/)?bin\/(bash|sh|zsh)(?:[ \t]+([-+]e+))?$/u.exec(interpreter);
          if (!shell) {
            const split = Array.from(interpreter).findIndex(character => character === " " || character === "\t");
            const executable = split < 0 ? interpreter : interpreter.slice(0, split);
            const name = executable.slice(executable.lastIndexOf("/") + 1);
            const directory = executable.slice(0, executable.lastIndexOf("/"));
            if ((directory !== "/bin" && directory !== "/usr/bin") || name === "sh" || name === "bash" || name === "zsh" || !this.commands.has(name)) {
              throw new CommandLaunchFailure(target, `unsupported interpreter: ${interpreter}`, 126);
            }
            const argument = split < 0 ? undefined : interpreter.slice(split).trimStart();
            interpreterCommand = { name, ...(argument ? { argument } : {}) };
          } else {
            interpreterProfile = shell[1] === "sh" ? "sh" : "bash";
            if (shell[2]) errexit = shell[2].startsWith("-");
          }
        }
      }
    } catch (error) {
      try { await selected?.forget(); } catch { /* Preserve the load failure. */ }
      this.signal.throwIfAborted();
      if (error instanceof ShellLimitError) throw error;
      if (errorCode(error) === "EFBIG") this.budget.fail("maxSourceBytes");
      if (direct) launchFailures.add(state);
      if (error instanceof CommandFailure) throw error;
      throw new CommandLaunchFailure(target, filesystemDiagnostic(error, undefined, this.budget.onInternalError) ?? message(error, this.budget.onInternalError), errorCode(error) === "ENOENT" ? 127 : 126);
    }
    if (direct && state.execReplacement && !target.startsWith("/")) {
      // Bash makes exec's script absolute, removing only one leading ./.
      target = path = `${state.cwd === "/" ? "" : state.cwd}/${target.startsWith("./") ? target.slice(2) : target}`;
    }
    const scriptSource = { path, source: readSource ?? (async () => source) };
    if (direct && (environmentInterpreter || interpreterCommand)) reportLaunch(state);
    if (direct && environmentInterpreter) return await this.envShebang(context, state, io, environmentInterpreter[1], target, args, scriptSource);
    if (direct && interpreterCommand) {
      const incoming = getCommandArguments({ args, ...(context.argumentValues ? { argumentValues: context.argumentValues } : {}) });
      const allocation = this.budget.values.scope();
      io[invocationScope].register(() => allocation.close());
      const argumentValues = this.admitArguments([...(interpreterCommand.argument ? [interpreterCommand.argument] : []), target, ...incoming.values], allocation);
      return (await this.shebangTarget(context, state, io, interpreterCommand.name, argumentValues.args, { argumentValues }, target, scriptSource)).exitCode;
    }
    try { source = await scriptSource.source(); }
    catch (error) {
      this.signal.throwIfAborted();
      if (error instanceof ShellLimitError) throw error;
      if (errorCode(error) === "EFBIG") this.budget.fail("maxSourceBytes");
      if (direct) launchFailures.add(state);
      if (error instanceof CommandFailure) throw error;
      throw new CommandLaunchFailure(target, filesystemDiagnostic(error, undefined, this.budget.onInternalError) ?? message(error, this.budget.onInternalError), errorCode(error) === "ENOENT" ? 127 : 126);
    }
    const lineIndex = new SourceLineIndex(source, this.budget.parsing);
    if (direct) reportLaunch(state);
    child ??= await this.processState(context, state, io, target, args);
    child.callerTopLevel = true;
    child.sourceNames = [target];
    if (direct) child.errexit = errexit;
    if (direct) child.profile = interpreterProfile ?? state.profile ?? "bash";
    const references = new PipeDescriptorFrame(io[invocationScope]);
    const childIO = isolateIO({ ...io, ...context, execution: { ignoreErrexit: false }, diagnosticLine: 1, diagnosticOffset: 0, assignmentDiagnosticContext: undefined, scriptName: target }, references);
    try {
    let status = 0;
    let position = 0;
    do {
      this.signal.throwIfAborted();
      let unit;
      try {
        unit = parseShellUnit(source, position, byteLocale(child.variables), this.budget.parsing, lineIndex, undefined, false, child.extensions?.syntax, child.expand_aliases ? child.aliases : undefined, !!child.extglob);
      } catch (error) {
        if (!(error instanceof ShellSyntaxError)) throw error;
        if (child.verbose) await this.echoInput(source, position, error.offset + 1, childIO);
        await writeDiagnostic(context.stderr, `${target}: line ${lineIndex.lineAt(error.offset)}: syntax error: ${error.reason}\n`);
        status = error.exitCode;
        break;
      }
      if (child.verbose) await this.echoInput(source, position, unit.next, childIO);
      for (const warning of unit.script.warnings ?? []) await writeDiagnostic(context.stderr, `${target}: warning: ${warning}\n`);
      if (unit.script.lists.length) {
        const result = await this.runUnit(unit.script, child, childIO);
        status = result.exitCode;
        if (result.terminated) break;
      }
      if (child.onecmd) break;
      position = unit.next;
    } while (position < source.length);
    return await this.finishShell(child, childIO, status);
    } finally { await references.close(); }
    } catch (error) { failed = true; throw error; }
    finally {
      await sourceInput?.return(undefined).catch(error => {
        if (!failed) {
          this.signal.throwIfAborted();
          if (direct) launchFailures.add(state);
          throw new CommandLaunchFailure(target, filesystemDiagnostic(error, undefined, this.budget.onInternalError) ?? message(error, this.budget.onInternalError), 126);
        }
      });
    }
  }
  async runCurrentText(source: string, state: State, io: IO, fatalSyntax: boolean, syntaxName?: string, byteSource = false, includeSyntaxContext = true, sourceValues?: OwnedShellSource["values"]): Promise<number> {
    let firstUnit: ParsedEvalUnit | undefined;
    if (!state.verbose && (!state.expand_aliases || !state.aliases?.size) && !sourceValues && !byteSource && isDefaultShellSyntax(state.extensions?.syntax)) {
      try {
        const cachedUnit = getOrParseEvalUnit(source, byteLocale(state.variables), this.budget.parsing, !!state.extglob);
        if (cachedUnit.lineIndex === undefined) {
          const rawSt = stateMonitor(state)?.raw ?? state;
          const pendingEval = (rawSt as { _syncPendingEvalResume?: { script: Script; listIndex: number; pipelineIndex: number } })._syncPendingEvalResume;
          if (pendingEval && pendingEval.script === cachedUnit.script) {
            (rawSt as { _syncPendingEvalResume?: undefined })._syncPendingEvalResume = undefined;
            return await this.inputUnit(cachedUnit.script, state, io, pendingEval.listIndex, pendingEval.pipelineIndex, true);
          }
          if (cachedUnit.script.lists.length) return await this.inputUnit(cachedUnit.script, state, io);
          return 0;
        }
        firstUnit = cachedUnit;
      } catch (error) {
        if (!(error instanceof ShellSyntaxError)) throw error;
        const status = await this.syntaxFailure(error, source, syntaxName === undefined ? io : { ...io, scriptName: syntaxName }, false, includeSyntaxContext);
        if (fatalSyntax) throw new Flow("exit", status);
        return status;
      }
    }
    const lineIndex = firstUnit?.lineIndex ?? new SourceLineIndex(source, this.budget.parsing);
    let position = 0;
    let status = 0;
    let executed = false;
    try {
      do {
        this.signal.throwIfAborted();
        const unit = firstUnit ?? parseShellUnit(source, position, byteLocale(state.variables), this.budget.parsing, lineIndex, sourceValues, byteSource, state.extensions?.syntax, state.expand_aliases ? state.aliases : undefined, !!state.extglob);
        firstUnit = undefined;
        if (state.verbose) await this.echoInput(source, position, unit.next, io, sourceValues, byteSource);
        for (const warning of unit.script.warnings ?? []) await writeDiagnostic(io.stderr, `${io.scriptName ?? "shell"}: warning: ${warning}\n`);
        if (unit.script.lists.length) {
          status = await this.inputUnit(unit.script, state, io);
          executed = true;
        }
        position = unit.next;
      } while (position < source.length);
      return status;
    } catch (error) {
      if (!(error instanceof ShellSyntaxError)) throw error;
      if (state.verbose) await this.echoInput(source, position, error.offset + 1, io, sourceValues, byteSource);
      const status = await this.syntaxFailure(error, source, syntaxName === undefined ? io : { ...io, scriptName: syntaxName }, false, includeSyntaxContext);
      if (fatalSyntax && !executed) throw new Flow("exit", status);
      return status;
    }
  }
  async evalBuiltin(context: CommandContext, state: State, io: IO, special: boolean): Promise<number> {
    const args = [...context.args];
    if (args[0] === "--") args.shift();
    else if (args[0]?.startsWith("-") && args[0] !== "-") {
      await this.diagnostic(io, `eval: -${args[0][1]}: invalid option`);
      await writeDiagnostic(io.stderr, "eval: usage: eval [arg ...]\n");
      if (special) throw new Flow("exit", 2);
      return 2;
    }
    if (!args.length) return 0;
    if (state.depth >= this.budget.limits.maxSubstitutionDepth) this.budget.fail("maxSubstitutionDepth");
    const values = getCommandArguments(context).values.slice(context.args.length - args.length);
    let length = values.length - 1;
    for (const value of values) { this.signal.throwIfAborted(); length += shellValueByteLength(value); }
    this.budget.source(length);
    const allocation = this.budget.values.scope();
    try {
    allocation.reserve(64 + values.length * 32, 0);
    const value = concatShellValues(values.flatMap((entry, index) => index ? [" ", entry] : [entry]), allocation);
    const source = typeof value === "string" ? { text: this.sourceText(fastSharedTextEncoder.encode(value), "eval"), values: undefined } : ownedShellSource(value, this.budget.parsing, allocation);
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(source.text)) throw new CommandFailure("eval: cannot execute binary script", 126);
    const restoration = stateMonitor(state)?.restoration(true);
    const evalDepth = state.evalDepth ?? 0;
    try { state.depth++; state.evalDepth = evalDepth + 1; }
    catch (error) { restoration?.close(); throw error; }
    try {
      return await this.runCurrentText(source.text, state, { ...io, diagnosticOffset: (io.diagnosticLine ?? 1) - 1, assignmentDiagnosticContext: { name: context.command } }, special, `${io.scriptName ?? "shell"}: eval`, false, true, source.values);
    } finally {
      const restore = () => { state.depth--; state.evalDepth = evalDepth; };
      if (restoration) restoration.apply(restore);
      else restore();
    }
    } finally { allocation.close(); }
  }
  async sourceBuiltin(context: CommandContext, state: State, io: IO, special: boolean): Promise<number> {
    const args = [...context.args];
    let searchPath: string | undefined;
    while (args[0]?.startsWith("-") && args[0] !== "-") {
      const option = args.shift()!;
      if (option === "--") break;
      if (option.startsWith("-p")) {
        searchPath = option.length > 2 ? option.slice(2) : args.shift();
        if (searchPath !== undefined) continue;
        await this.diagnostic(io, `${context.command}: -p: option requires an argument`);
      } else {
        await this.diagnostic(io, `${context.command}: ${option}: unsupported option`);
      }
      await writeDiagnostic(io.stderr, `${context.command}: usage: ${context.command} [-p path] filename [arguments]\n`);
      if (special) throw new Flow("exit", 2);
      return 2;
    }
    const filename = args.shift();
    if (filename === undefined) {
      await this.diagnostic(io, `${context.command}: filename argument required`);
      await writeDiagnostic(io.stderr, `${context.command}: usage: ${context.command} [-p path] filename [arguments]\n`);
      if (special) throw new Flow("exit", 2);
      return 2;
    }
    if (state.depth >= this.budget.limits.maxSubstitutionDepth) this.budget.fail("maxSubstitutionDepth");
    let target = filename;
    let source: string;
    let selected: ResolvedFusePath | undefined;
    let relativeSource: { fs: FuseFileSystem; release(): Promise<void> } | undefined;
    try {
      const options = { signal: this.signal };
      const pathList = searchPath ?? (state.sourcepath !== false ? state.variables.PATH : undefined);
      if (filename && !filename.includes("/") && pathList !== undefined) {
        let found = false;
        for (const candidate of pathTargets(filename, pathList, this.budget.limits, this.signal, limit => this.budget.fail(limit))) {
          const path = pathOf(state, candidate);
          try {
            if (!await interruptible(this.budget.pathLookup.isFile(this.budget.pathLookupFileSystem(this.sourceFs), path, this.signal), this.signal)) continue;
            selected = await resolveFusePath(this.fs, path, options);
            await this.fs.access(selected.ino, ACCESS_MODES.R_OK, options);
            target = candidate;
            found = true;
            break;
          } catch (error) {
            await selected?.forget();
            selected = undefined;
            this.signal.throwIfAborted();
            if (!["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(errorCode(error) ?? "")) throw error;
          }
        }
        if (!found && (searchPath !== undefined || state.profile === "sh" || state.posix)) throw new CommandFailure(`${context.command}: ${filename}: file not found`, 1);
      }
      if (!filename) throw new CommandFailure(": No such file or directory", 1);
      const maxBytes = this.budget.limits.maxSourceBytes - this.budget.sourceBytes;
      const descriptor = descriptorPath(target);
      let bytes: Uint8Array;
      if (descriptor !== undefined) {
        const entry = io.descriptors?.get(descriptor);
        const input = entry?.closed ? undefined : entry?.input ?? (!io.descriptors && descriptor === 0 ? io.stdin : undefined);
        if (!input || input === closedSource) throw new FsError("ENOENT", { path: target });
        bytes = await collectBytes(input, { ...options, ...(maxBytes === Infinity ? {} : { maxBytes }) });
      } else {
        const path = pathOf(state, target);
        const validated = selected !== undefined;
        if (!selected) {
          const cwd = this.directoryReferences.get(stateMonitor(state)?.raw ?? state);
          const leaf = target.startsWith("./") ? target.slice(2) : target;
          if (cwd?.path === state.cwd && leaf !== "" && leaf !== "." && leaf !== ".." && !leaf.includes("/")
            && shellValueByteLength(path) <= (this.fs.pathLimits?.maxPathBytes ?? Infinity)
            && path.split("/").filter(Boolean).length <= (this.fs.pathLimits?.maxPathComponents ?? Infinity)) {
            relativeSource = await this.getRedirectFs(state.umask ?? 0o022, io[invocationScope], cwd);
            selected = await resolveFusePath(relativeSource.fs, leaf, { ...options, followFinal: false });
            // Symlinks need the full namespace and its follow authorization.
            if (selected.attr.type === "symlink") {
              await selected.forget();
              selected = undefined;
              await relativeSource.release();
              relativeSource = undefined;
            }
          }
        }
        selected ??= await resolveFusePath(this.fs, path, options);
        const stat = selected.attr;
        if (stat.type === "directory") throw new CommandFailure(`${context.command}: ${target}: is a directory`, 1);
        if (stat.type !== "file" && stat.type !== "character" && (stat.type as string) !== "fifo") throw new CommandFailure(`${target}: not a regular file`, 1);
        const fs = relativeSource?.fs ?? this.fs;
        if (!validated) await fs.access(selected.ino, ACCESS_MODES.R_OK, options);
        if (maxBytes !== Infinity && stat.size > BigInt(maxBytes)) this.budget.fail("maxSourceBytes");
        bytes = await collectBytes(this.readSourceFile(fs, selected, maxBytes), { signal: this.signal, ...(maxBytes === Infinity ? {} : { maxBytes }) });
      }
      this.budget.source(bytes.byteLength);
      source = this.sourceText(bytes, target);
      await selected?.forget();
      selected = undefined;
    } catch (error) {
      try { await selected?.forget(); } catch { /* Preserve the load failure. */ }
      this.signal.throwIfAborted();
      if (error instanceof ShellLimitError) throw error;
      if (errorCode(error) === "EFBIG") this.budget.fail("maxSourceBytes");
      const diagnostic = error instanceof CommandFailure ? error.message : filesystemDiagnostic(error, target, this.budget.onInternalError) ?? `${target}: ${message(error, this.budget.onInternalError)}`;
      if (special) throw new FatalCommandFailure(diagnostic, 1);
      throw new CommandFailure(diagnostic, error instanceof CommandFailure ? error.status : 1);
    } finally { if (relativeSource) await relativeSource.release(); }
    const monitor = stateMonitor(state);
    const positional = (monitor?.raw ?? state).positional;
    const positionalOffset = state.positionalOffset ?? 0;
    const sourceDepth = state.sourceDepth ?? 0;
    const restoration = monitor?.restoration(true);
    let savedPositionals: ValueStore | undefined;
    let argumentMetadata: Admission | undefined;
    try {
      if (args.length) savedPositionals = monitor!.positionals.clone();
      const owner = arrayStore(state)?.owner;
      if (owner) {
        argumentMetadata = owner.reserve({ metadata: 64 + args.length * 32, allocatedSlots: args.length, work: args.length + 4 });
        monitor!.prepareCollection(args, "positional");
      }
      const entry = () => {
        if (args.length) this.replacePositionals(state, getCommandArguments(context).values.slice(context.args.length - args.length), () => { state.positional = args; });
        state.positionalSetVersion = 0;
        const raw = stateMonitor(state)?.raw ?? state;
        (raw.callerFrames ??= []).unshift(captureCallerFrame(raw, io, "source"));
        (raw.sourceNames ??= []).unshift(target);
        state.sourceDepth = (state.sourceDepth ?? 0) + 1;
        state.depth++;};
      if (owner) {
        const tickets = owner.reserve({ epoch: true, work: 8 });
        monitor!.publish(tickets, undefined, entry);
        tickets.release();
      } else entry();
    } catch (error) { argumentMetadata?.release(); savedPositionals?.close(); restoration?.close(); throw error; }
    let primaryFailure = false;
    let outcome: CapturedCancellationOutcome<number>;
    let leaveFailure: { reason: unknown } | undefined;
    try {
      let status: number;
      let previous: number | undefined;
      try {
        await this.extensionEvent("source-enter", state, io, state.status);
        status = await this.runCurrentText(source, state, { ...io, scriptName: target, diagnosticOffset: 0, diagnosticLine: 1, assignmentDiagnosticContext: undefined }, special);
      } catch (error) {
        if (!(error instanceof Flow) || error.kind !== "return") throw error;
        status = error.status;
        previous = error.previousStatus;
      }
      // RETURN runs after the file's return scope ends, but still sees its arguments.
      state.sourceDepth = sourceDepth;
      outcome = { kind: "return", value: await this.finishReturn("source-return", state, io, status, previous) };
    } catch (error) {
      primaryFailure = !(error instanceof Flow) || error instanceof NounsetDiagnosticFailure;
      outcome = { kind: "throw", reason: error instanceof Flow ? error : new NounsetDiagnosticFailure(error) };
    } finally {
      const scope = io[invocationScope];
      try { if (!this.signal.aborted) await this.extensionEvent("source-leave", state, io, state.status); }
      catch (reason) {
        if (primaryFailure) scope.failures.push(reason);
        else leaveFailure = { reason };
      }
      const restore = () => {
        state.depth--;
        state.sourceDepth = sourceDepth;
        (stateMonitor(state)?.raw ?? state).callerFrames?.shift();
        (stateMonitor(state)?.raw ?? state).sourceNames?.shift();
        if (savedPositionals && (state.functionDepth > 0 || (state.positionalSetVersion ?? 0) === 0)) {
          monitor!.positionals.restore(savedPositionals, () => {
            state.positional = positional; state.positionalOffset = positionalOffset;});
        }
        // A source with arguments consumes its set -- marker, even when retaining the new values.
        if (savedPositionals) state.positionalSetVersion = 0;};
      try {
        if (restoration) restoration.apply(restore);
        else restore();
      } catch (error) { scope.failures.push(error); }
      try { savedPositionals?.close(); }
      catch (error) { scope.failures.push(error); }
      try { restoration?.close(); }
      catch (error) { scope.failures.push(error); }
      try { argumentMetadata?.release(); }
      catch (error) { scope.failures.push(error); }
    }
    if (leaveFailure) {
      this.signal.throwIfAborted();
      throw leaveFailure.reason instanceof Flow ? leaveFailure.reason : new NounsetDiagnosticFailure(leaveFailure.reason);
    }
    if (outcome.kind === "throw") throw outcome.reason;
    return outcome.value;
  }
  invoke(name: string, args: readonly string[], options: ShellInvokeOptions = {}, context: ShellCommandContext, state: State, parent: InvocationScope): Promise<{ exitCode: number }> {
    const fast = this.tryFastExternalInvoke?.(name, args, options, context, state, parent);
    if (fast) return fast;
    return this.invokeChild(options, state, parent, () => {
      if (typeof name !== "string" || name.includes("\0") || !Array.isArray(args)
        || args.some((arg) => typeof arg !== "string" || arg.includes("\0"))) {
        throw new TypeError("invoke requires a command and literal string arguments without NUL");
      }
      if (options.argv0 !== undefined && (typeof options.argv0 !== "string" || options.argv0.includes("\0"))) throw new TypeError("invoke argv0 must be a string without NUL");
      if (state.depth >= this.budget.limits.maxSubstitutionDepth) this.budget.fail("maxSubstitutionDepth");
    }, (runtime, scope) => runtime.invokeScoped(name, args, options, context, state, scope));
  }
  private async invokeScoped(name: string, args: readonly string[], options: ShellInvokeOptions, context: ShellCommandContext, state: State, scope: InvocationScope): Promise<CommandResult> {
    this.signal.throwIfAborted();
    const allocation = this.budget.values.scope();
    scope.register(() => allocation.close());
    const carrier = this.admitArguments(getCommandArguments({ args, ...(options.argumentValues ? { argumentValues: options.argumentValues } : {}) }).values, allocation);
    const child = await cloneState(state, this.signal, scope, false);
    child.extensions = forkExtensions(state.extensions, "invocation");
    child.cwd = resolvePath(context.cwd, options.cwd ?? ".");
    if (child.cwd !== state.cwd) child.logicalCwd = undefined;
    const env: Record<string, string> = Object.create(null);
    for (const source of options.replaceEnv ? [options.env] : [context.env, options.env]) {
      if (source) for (const key of Object.keys(source)) setEnvironmentValue(env, key, getEnvironmentValue(source, key)!);
    }
    if (!options.replaceEnv) env.PWD = child.logicalCwd ?? child.cwd;
    if (guestArrays(child) || Object.keys(env).some(key => arrayStore(child)?.get(key))) await this.indexedEnvironment(child, env);
    else {
    for (const key of child.exported) delete child.variables[key];
    for (const [key, value] of Object.entries(env)) {
      if (key.includes("\0") || key.includes("=") || typeof value !== "string" || value.includes("\0")) throw new TypeError("Invalid invoke environment entry");
      publishVariable(child, key, getEnvironmentValue(env, key)!);
    }
    child.exported = new Set(Object.keys(env));
    }
    for (const key of child.exportedFunctions ?? []) {
      const body = child.functions.get(key);
      if (!body || env[`BASH_FUNC_${key}%%`] !== exportedFunctionText(body)) child.exportedFunctions?.delete(key);
    }
    if (options.onLaunchFailure) launchFailureHandlers.set(child, options.onLaunchFailure);
    if (options.onLaunch) launchHandlers.set(child, options.onLaunch);
    child.externalInvocation = options.externalInvocation === true;
    child.execReplacement = child.externalInvocation && context.command === "exec";
    if (child.externalInvocation) for (const key of child.functions.keys()) if (!child.exportedFunctions?.has(key)) writableFunctions(child).delete(key);
    this.reconcileGetopts(child, state.variables.OPTIND);
    child.depth++;
    child.loopDepth = 0;
    child.functionDepth = 0;
    child.sourceDepth = 0;
    child.locals = [];
    const input = options.stdin === undefined ? undefined : new ShellInput(options.stdin, this.budget, this.signal);
    const stdinIsDefault = options.stdin === undefined ? context.stdinIsDefault : (options.stdinIsDefault ?? false);
    const references = new PipeDescriptorFrame(scope);
    const io = isolateIO({
      ...context, argv0: options.argv0, ...(options.admittedHandles === undefined ? {} : { admittedHandles: options.admittedHandles }), ...(options.processSignals === undefined ? {} : { processSignals: options.processSignals }), [invocationScope]: scope, stdin: input ?? context.stdin, ...(stdinIsDefault === undefined ? {} : { stdinIsDefault }), stdout: options.stdout ? this.budget.sink(options.stdout, this.signal) : context.stdout, stderr: options.stderr ? this.budget.sink(options.stderr, this.signal) : context.stderr, }, references);
    const command: Command = {
      kind: "simple", redirects: [], words: [name, ...carrier.values].map((value) => {
        const part: WordPart = { kind: "text", value: shellValueText(value), quoted: true };
        if (typeof value !== "string") invokedValues.set(part, value);
        return { offset: 0, parts: [part] };
      }), };
    try {
      const exitCode = await this.runCommandIsolated(command, child, io);
      return { exitCode, ...(launchFailures.has(child) ? { launchFailure: true } : {}) };
    }
    finally {
      try { await this.releaseExtensions(child); }
      finally {
        try { stateMonitor(child)?.closeValues(); await input?.close(); }
        finally { await references.close(); }
      }
    }
  }
  private async setOptions(context: CommandContext & IO, state: State): Promise<number> {
    const { args, stdout, stderr } = context;
    let index = 0;
    let positionals = false;
    while (index < args.length) {
      this.signal.throwIfAborted();
      const option = args[index]!;
      if (option === "--") { index++; positionals = true; break; }
      if (option === "-") { index++; positionals = index < args.length; break; }
      if (option[0] !== "-" && option[0] !== "+") { positionals = true; break; }
      const enabled = option[0] === "-";
      let valid = option.length > 1;
      for (let position = 1; valid && position < option.length; position++) {
        const flag = option[position]!;
        if (Object.hasOwn(setOptionFlags, flag)) state[setOptionFlags[flag as keyof typeof setOptionFlags]] = enabled;
        else if ([...state.extensions?.options.values() ?? []].some(option => option.flag === flag)) {
          for (const option of state.extensions!.options.values()) if (option.flag === flag) option.enabled = enabled;
        }
        else if (flag === "o" && position === option.length - 1) {
          const name = args[index + 1];
          if (name === undefined) {
            const output = this.bufferedFileOutput(context);
            try {
              for (const [name, option] of shellOptions(state, true)) await writeText(output ?? stdout, enabled ? `${name}\t${option.enabled ? "on" : "off"}\n` : `set ${option.enabled ? "-" : "+"}o ${name}\n`);
            } finally {
              if (!this.signal.aborted) await output?.flush();
            }
          } else {
            const named = shellOptions(state, true).get(name);
            if (named) named.enabled = enabled;
            else if (!compatibilitySetOptionNames.has(name)) {
              await this.diagnostic(context, `set: ${name}: invalid option name`);
              return 2;
            }
            index++;
          }
        } else if (!"vmbkptHET".includes(flag!)) valid = false;
      }
      if (!valid) {
        await writeDiagnostic(stderr, "set: unsupported shell option; supported forms are +/- a/e/h/u/f/n/B/C/P/x/v/m/b/k/p/t/H/E/T clusters, -- arguments and terminal o with standard shell option names\n");
        return 1;
      }
      index++;
    }
    if (positionals) { this.replacePositionals(state, getCommandArguments(context).values.slice(index)); state.positionalSetVersion = (state.positionalSetVersion ?? 0) + 1; }
    if (state.noexec) throw new Flow("discard", 0);
    return 0;
  }
  private async letBuiltin(context: Pick<CommandContext, "command" | "args"> & IO, state: State, assignments: Map<string, SavedVariable>): Promise<number> {
    this.signal.throwIfAborted();
    const { maxExpansionBytes: bytes, maxExpansionFields: fields } = this.budget.limits;
    const admit = (value: unknown): void => {
      if (typeof value !== "string" || value.includes("\0")) throw new CommandFailure("let: arguments must be strings without NUL", 2);
      if (value.length > bytes || shellValueByteLength(value) > bytes) this.budget.fail("maxExpansionBytes");};
    const checkpoint = async (): Promise<void> => {
      this.signal.throwIfAborted();
      await yieldTurn(this.signal);
      this.signal.throwIfAborted();};
    const { args } = context;
    if (!Array.isArray(args)) throw new CommandFailure("let: argument array required", 2);
    if (args.length + 1 > fields) this.budget.fail("maxExpansionFields");
    admit(context.command);
    for (let index = 0; index < args.length; index++) {
      this.signal.throwIfAborted();
      admit(args[index]);
      if ((index + 1) % 128 === 0) await checkpoint();
    }
    if (args[0] === "--help") throw new CommandFailure("let: --help: unsupported option", 2);
    const offset = args[0] === "--" ? 1 : 0;
    if (args.length === offset) throw new CommandFailure("let: expression expected", 1);
    const variables = new Proxy(this.arithmeticVariables(state, context.diagnosticLine), { get: (target, key) => {
      this.signal.throwIfAborted();
      const value: unknown = Reflect.get(target, key);
      if (typeof value === "string" && (value.length > bytes || shellValueByteLength(value) > bytes)) this.budget.fail("maxExpansionBytes");
      return value;
    } });
    let value = 0n;
    let previousProgram: ArithmeticProgram | undefined;
    let previousParseUnits = 0;
    for (let index = offset; index < args.length; index++) {
      this.signal.throwIfAborted();
      try {
        let program: ArithmeticProgram;
        if (previousProgram && previousProgram.source === args[index]) {
          this.budget.parsing.admit(previousParseUnits);
          program = previousProgram;
        } else {
          const startUnits = this.budget.parsing.admittedUnits;
          program = prepareArithmetic(args[index]!, this.budget.parsing);
          previousParseUnits = this.budget.parsing.admittedUnits - startUnits;
          previousProgram = program;
        }
        // Retain only the unexpanded operand; expansion and evaluation run every time.
        if (program.error) {
          const word = parseArithmeticExpansion(args[index]!, this.budget.parsing, byteLocale(state.variables), state.depth + (context.parameterDepth ?? 0), context.diagnosticLine ?? 1, state.extensions?.syntax, !!state.extglob);
          const operandIO = this.parameterOperandIO(word, state, context);
          const fields = await this.valueWord(word, state, operandIO, false, false, true);
          const source = shellValueText(concatShellValues(fields, context[valueScope]));
          this.signal.throwIfAborted();
          program = prepareArithmetic(source, this.budget.parsing);
        }
        value = await this.shellArithmetic(program, state, context, variables, assignments);
      }
      catch (error) {
        this.rethrowArithmeticControl(error);
        throw new PublicDiagnostic(`let: ${message(error, this.budget.onInternalError)}`);
      }
      if ((index - offset + 1) % 128 === 0) await checkpoint();
    }
    this.signal.throwIfAborted();
    return Number(value === 0n);
  }
  private async getoptsBuiltin(context: CommandContext & IO, state: State, assignments: Map<string, SavedVariable>): Promise<number> {
    this.signal.throwIfAborted();
    const { maxExpansionBytes: bytes, maxExpansionFields: fields } = this.budget.limits;
    const admit = (value: unknown): void => {
      if (typeof value !== "string") throw new CommandFailure("getopts: arguments must be strings without NUL", 2);
      if (value.length > bytes || shellValueByteLength(value) > bytes) this.budget.fail("maxExpansionBytes");
      if (value.includes("\0")) throw new CommandFailure("getopts: arguments must be strings without NUL", 2);};
    const checkpoint = async (steps = 128): Promise<void> => {
      this.signal.throwIfAborted();
      this.budget.getoptsPendingSteps += steps;
      // Cached scans flush only a few steps; share their turn budget across calls.
      if (this.budget.getoptsPendingSteps < 128 && !hasYieldCheckpoint(this.signal)) {
        runInternalYieldCheckpoint(this.signal);
        this.signal.throwIfAborted();
        return;
      }
      this.budget.getoptsPendingSteps = 0;
      await yieldTurn(this.signal);
      this.signal.throwIfAborted();};
    if (!Array.isArray(context.args)) throw new CommandFailure("getopts: argument array required", 2);
    if (context.args.length + 1 > fields) this.budget.fail("maxExpansionFields");
    const offset = context.args[0] === "--" ? 1 : 0;
    const explicit = context.args.length > offset + 2;
    const monitor = stateMonitor(state);
    const carrier = getCommandArguments(context);
    // Expansion still runs on every call; only equal admitted strings share validation.
    const cached = explicit ? monitor?.explicitGetoptsInput : undefined;
    let unchanged = cached?.args.length === context.args.length - offset - 2;
    let stringBytes = 0;
    let allStrings = true;
    admit(context.command);
    for (let index = 0; index < context.args.length; index++) {
      this.signal.throwIfAborted();
      const value = carrier.values[index]!;
      if (index < offset + 2 || !cached || cached.args[index - offset - 2] !== value) {
        admit(context.args[index]);
        if (index >= offset + 2) unchanged = false;
      }
      if (index >= offset + 2) {
        if (typeof value === "string") stringBytes += value.length * 2;
        else allStrings = false;
      }
      if ((index + 1) % 128 === 0) await checkpoint();
    }
    if (context.args[0] === "--help") {
      await writeText(context.stdout, [
        "getopts: getopts optstring name [arg ...]",
        "    Parse option arguments.",
        "    ",
        "    Getopts is used by shell procedures to parse positional parameters",
        "    as options.",
        "    ",
        "    OPTSTRING contains the option letters to be recognized; if a letter",
        "    is followed by a colon, the option is expected to have an argument,",
        "    which should be separated from it by white space.",
        "    ",
        "    Each time it is invoked, getopts will place the next option in the",
        "    shell variable $name, initializing name if it does not exist, and",
        "    the index of the next argument to be processed into the shell",
        "    variable OPTIND.  OPTIND is initialized to 1 each time the shell or",
        "    a shell script is invoked.  When an option requires an argument,",
        "    getopts places that argument into the shell variable OPTARG.",
        "    ",
        "    getopts reports errors in one of two ways.  If the first character",
        "    of OPTSTRING is a colon, getopts uses silent error reporting.  In",
        "    this mode, no error messages are printed.  If an invalid option is",
        "    seen, getopts places the option character found into OPTARG.  If a",
        "    required argument is not found, getopts places a ':' into NAME and",
        "    sets OPTARG to the option character found.  If getopts is not in",
        "    silent mode, and an invalid option is seen, getopts places '?' into",
        "    NAME and unsets OPTARG.  If a required argument is not found, a '?'",
        "    is placed in NAME, OPTARG is unset, and a diagnostic message is",
        "    printed.",
        "    ",
        "    If the shell variable OPTERR has the value 0, getopts disables the",
        "    printing of error messages, even if the first character of",
        "    OPTSTRING is not a colon.  OPTERR has the value 1 by default.",
        "    ",
        "    Getopts normally parses the positional parameters, but if arguments",
        "    are supplied as ARG values, they are parsed instead.",
        "    ",
        "    Exit Status:",
        "    Returns success if an option is found; fails if the end of options is",
        "    encountered or an error occurs.",
        "",
      ].join("\n"));
      return 2;
    }
    if (!offset && context.args[0]?.startsWith("-") && context.args[0] !== "-") {
      await this.diagnostic(context, `getopts: -${context.args[0][1]}: invalid option`);
      await writeDiagnostic(context.stderr, "getopts: usage: getopts optstring name [arg ...]\n");
      return 2;
    }
    if (context.args.length - offset < 2) {
      await writeDiagnostic(context.stderr, "getopts: usage: getopts optstring name [arg ...]\n");
      return 2;
    }
    const optstring = carrier.values[offset]!;
    const name = context.args[offset + 1]!;
    const revision = explicit ? undefined : monitor?.positionalRevision;
    const positionalOffset = explicit ? 0 : state.positionalOffset ?? 0;
    const supplied = explicit ? context.args : state.positional;
    const length = supplied.length - (explicit ? offset + 2 : positionalOffset);
    if (length > fields) this.budget.fail("maxExpansionFields");
    const maxBytes = saturatedProduct(bytes, saturatedSum(length, 1));
    const maxSteps = saturatedSum(saturatedProduct(maxBytes, 2), saturatedSum(length, 2));
    const work = { maxArguments: length, maxBytes, maxSteps, yieldEvery: 128, signal: this.signal, checkpoint };
    let input = explicit ? unchanged ? cached : undefined : monitor?.getoptsInput;
    if (explicit && !input) monitor?.replaceExplicitGetoptsInput(undefined);
    let allocation: ValueScope | undefined;
    let result;
    try {
      const objectPositionals = !explicit && monitor?.positionals.hasObjectValues();
      const values = input?.args ?? (explicit ? carrier.values : objectPositionals ? this.positionalValues(state) : supplied);
      const valueOffset = explicit ? offset + 2 : objectPositionals ? 0 : positionalOffset;
      // Explicit snapshots retain extra payload across commands. Keep capped executions
      // on the offset path so the cache cannot crowd out OPTARG or subsequent work.
      if (!input && monitor && (!explicit || allStrings && bytes === Infinity && fields === Infinity)) {
        const size = getoptsInputAllocationSize(length);
        const arena = this.budget.values;
        const usage = arena.usage;
        const payload = explicit ? stringBytes : 0;
        if (size.bytes + payload + 64 <= arena.maximumBytes - usage.bytes && size.slots + 1 <= arena.maximumSlots - usage.slots) {
          allocation = arena.scope();
          if (payload) allocation.reserveBytes(payload);
          input = await createGetoptsInput(values, allocation, work, valueOffset);
        } else if (!explicit && !objectPositionals) {
          const metadata = getoptsInputAllocationSize(0);
          if (metadata.bytes + 64 <= arena.maximumBytes - usage.bytes && metadata.slots + 1 <= arena.maximumSlots - usage.slots) {
            allocation = arena.scope();
            input = borrowGetoptsInput(supplied, allocation, positionalOffset);
          }
        }
      }
      const args = input?.args ?? values;
      const argumentOffset = input ? input.offset ?? 0 : valueOffset;
      if (!explicit && (!input || allocation)) for (let index = argumentOffset; index < args.length; index++) {
        this.signal.throwIfAborted();
        admit(shellValueText(args[index]!));
        if ((index + 1) % 128 === 0) await checkpoint();
      }
      state.getopts ??= cloneGetoptsBinding(state);
      try {
        result = await scanGetopts(state.getopts.cursor, optstring, input ?? args, {
          argumentOffset,
          reportErrors: state.variables.OPTERR === undefined || state.variables.OPTERR === "" || decimalIndex(state.variables.OPTERR) !== 0, work, });
      } catch (error) {
        this.signal.throwIfAborted();
        if (error instanceof GetoptsError && error.code === "INVALID_INPUT") throw new CommandFailure(`getopts: ${error.message}`, 2);
        throw error;
      }
      this.signal.throwIfAborted();
      if (!explicit && monitor && monitor.positionalRevision !== revision) throw new CommandFailure("getopts: positional arguments changed during validation", 2);
      if (allocation) {
        if (explicit) {
          monitor!.replaceExplicitGetoptsInput({ input: input!, allocation });
          allocation = undefined;
        } else if (monitor!.retainGetoptsInput(revision!, input!, allocation)) allocation = undefined;
      }
    } finally { allocation?.close(); }
    this.signal.throwIfAborted();
    let argument: ShellValue | undefined;
    if (result.argument.kind === "set") {
      argument = result.argument.value;
      if (result.argumentSource) {
        const { index, offset: start } = result.argumentSource;
        const original = explicit ? carrier.values[offset + 2 + index]!
          : stateMonitor(state)?.positionals.get(String(index + positionalOffset), supplied[index + positionalOffset]!) ?? supplied[index + positionalOffset]!;
        argument = start === 0 ? original
          : shellValueFromBytes(shellValueBytes(original, context[valueScope]).subarray(start), context[valueScope]);
      } else if (argument.charCodeAt(0) > 127) {
        argument = shellValueFromBytes(Uint8Array.of(argument.charCodeAt(0)), context[valueScope]);
      }
    }
    state.getopts.cursor = result.state;
    if (result.diagnostic) {
      const explanation = result.diagnostic.kind === "unknown-option" ? "illegal option" : "option requires an argument";
      const prefix = `${state.arg0 ?? context.scriptName ?? "shell"}: ${explanation} -- `;
      if (result.diagnostic.option.charCodeAt(0) > 127) {
        await writeDiagnostic(context.stderr, prefix);
        await writeBytes(context.stderr, Uint8Array.of(result.diagnostic.option.charCodeAt(0), 10));
      } else await writeDiagnostic(context.stderr, `${prefix}${result.diagnostic.option}\n`);
    }
    this.signal.throwIfAborted();
    try { await this.assignVariable(state, "OPTIND", String(result.optind), context, "getopts"); }
    catch (error) {
      if (!(error instanceof PublicDiagnostic)) throw error;
      await this.diagnostic(context, error.message);
    }
    const savedIndex = assignments.get("OPTIND");
    if (savedIndex) {
      // getopts publishes its index beyond its own temporary assignment.
      savedIndex.heldValue?.release();
      delete savedIndex.heldValue;
      savedIndex.value = state.variables.OPTIND;
      savedIndex.getopts = cloneGetoptsBinding(state);
    }
    const publishArgument = async (): Promise<void> => {
      this.signal.throwIfAborted();
      try {
        if (argument !== undefined) await this.assignVariable(state, "OPTARG", argument, context, "getopts");
        else if (result.kind === "option") {
          const target = this.referenceName(state, "OPTARG");
          if (state.readonlyVariables?.has(target)) throw new PublicDiagnostic(`${target}: readonly variable`);
          // A successful flag clears the value but retains its variable attributes.
          // Integer bindings convert the absent argument to zero.
          if (state.variableAttributes?.get(target)?.includes("i")) await this.writeVariable(state, target, "", context, "getopts", false);
          else if (arrayStore(state)?.get(target)) await this.arrayZero(state, target, context, async () => undefined, false, false, "getopts");
          else delete state.variables[target];
        } else {
          // EOF and verbose option errors remove OPTARG itself, even readonly or nameref bindings.
          state.readonlyVariables?.delete("OPTARG");
          if (arrayStore(state)?.get("OPTARG")) await this.unsetIndexed(state, "OPTARG");
          this.unsetVariable(state, "OPTARG", true, false);
          // Removing a function prefix exposes its caller binding immediately.
          // An explicit local still shadows any prefix beneath it.
          for (let index = state.locals.length - 1; index >= 0; index--) {
            const frame = state.locals[index]!;
            const saved = frame.get("OPTARG");
            if (!saved) continue;
            if (saved.functionPrefix) {
              frame.delete("OPTARG");
              await restoreVariable(state, "OPTARG", saved);
            }
            break;
          }
        }
      } catch (error) {
        if (!(error instanceof PublicDiagnostic)) throw error;
        await this.diagnostic(context, error.message);
      }
      const savedArgument = assignments.get("OPTARG");
      if (savedArgument) {
        // Preserve both assigned arguments and unsets when the prefix is restored.
        const current = saveVariable(state, "OPTARG");
        savedArgument.heldValue?.release();
        delete savedArgument.heldValue;
        savedArgument.value = current.value;
        if (current.heldValue) savedArgument.heldValue = current.heldValue;
      }
    };
    // Bash writes the destination before OPTARG only for option errors.
    const optionError = result.kind === "unknown-option" || result.kind === "missing-argument";
    if (!optionError) await publishArgument();
    try {
      if (!/^[a-zA-Z_][a-zA-Z_0-9]*$/u.test(name)) throw new PublicDiagnostic(`getopts: \`${name}': not a valid identifier`);
      const option = result.option.charCodeAt(0) > 127
        ? shellValueFromBytes(Uint8Array.of(result.option.charCodeAt(0)), context[valueScope]) : result.option;
      try { await this.assignVariable(state, name, option, context, "getopts"); }
      catch (error) {
        this.signal.throwIfAborted();
        if (error instanceof ExpansionFailure) throw new ExecutionFailure(error, context,
          concatShellValues(["getopts: ", error.diagnostic ?? error.message], context[valueScope]));
        if (error instanceof PublicDiagnostic && result.status === 0) throw new CommandFailure(error.message, 2);
        throw error;
      }
      const savedResult = assignments.get(name);
      if (savedResult) {
        const typed = typedSavedVariables.get(savedResult);
        if (typed?.binding) {
          // The prefix hides the array; publish the option into its saved first
          // element so restoring the caller retains the untouched tail.
          let binding: IndexedBinding | undefined = await typed.binding.copy(this.signal);
          try {
            const index = binding.associative ? (await binding.keyIndex("0", typed.owner, this.signal, true))! : 0;
            const token = await textToken(binding.owner, option, this.signal);
            try { binding.insert(index, token); } catch (error) { token.release(); throw error; }
            typedSavedVariables.set(savedResult, { ...typed, binding });
            binding = undefined;
            await typed.binding.release();
          } finally { await binding?.release(); }
        }
        const current = saveVariable(state, name);
        savedResult.heldValue?.release();
        delete savedResult.heldValue;
        savedResult.value = current.value;
        if (current.heldValue) savedResult.heldValue = current.heldValue;
        if (name === "OPTIND") savedResult.getopts = cloneGetoptsBinding(state);
      }
    } finally {
      if (optionError) await publishArgument();
    }
    return result.status;
  }
  private async changeDirectory(context: CommandContext & IO, state: State, args: readonly string[], diagnose?: (error: unknown, diagnostic: string) => void, stackHooks?: { name: string; onCwdPublished(): void; emit(text: string): Promise<void> }, assignments?: Map<string, SavedVariable>): Promise<number> {
    const name = stackHooks?.name ?? "cd";
    this.signal.throwIfAborted();
    const directory = this.directoryReferences.get(stateMonitor(state)?.raw ?? state);
    const lookup = new CdLookup(this.signal, this.budget.limits, this.budget.pathLookup,
      directory?.physical && directory.path === state.cwd ? { path: directory.path, entry: directory.entry, fs: this.sourceFs, charge: this.budget.chargeFs } : undefined);
    let offset = 0;
    let physical = !!state.physical;
    if (!stackHooks) for (; offset < args.length; offset++) {
      await lookup.charge(1);
      const option = args[offset]!;
      if (option === "--help") {
        await writeText(context.stdout, [
          "cd: cd [-L|[-P [-e]]] [-@] [dir]",
          "    Change the shell working directory.",
          "    ",
          "    Change the current directory to DIR.  The default DIR is the value of the",
          '    HOME shell variable. If DIR is "-", it is converted to $OLDPWD.',
          "    ",
          "    The variable CDPATH defines the search path for the directory containing",
          "    DIR.  Alternative directory names in CDPATH are separated by a colon (:).",
          "    A null directory name is the same as the current directory.  If DIR begins",
          "    with a slash (/), then CDPATH is not used.",
          "    ",
          "    If the directory is not found, and the shell option `cdable_vars' is set,",
          "    the word is assumed to be  a variable name.  If that variable has a value,",
          "    its value is used for DIR.",
          "    ",
          "    Options:",
          "      -L\tforce symbolic links to be followed: resolve symbolic",
          "    \t\tlinks in DIR after processing instances of `..'",
          "      -P\tuse the physical directory structure without following",
          "    \t\tsymbolic links: resolve symbolic links in DIR before",
          "    \t\tprocessing instances of `..'",
          "      -e\tif the -P option is supplied, and the current working",
          "    \t\tdirectory cannot be determined successfully, exit with",
          "    \t\ta non-zero status",
          "      -@\ton systems that support it, present a file with extended",
          "    \t\tattributes as a directory containing the file attributes",
          "    ",
          "    The default is to follow symbolic links, as if `-L' were specified.",
          "    `..' is processed by removing the immediately previous pathname component",
          "    back to a slash or the beginning of DIR.",
          "    ",
          "    Exit Status:",
          "    Returns 0 if the directory is changed, and if $PWD is set successfully when",
          "    -P is used; non-zero otherwise.",
          "",
        ].join("\n"));
        return 2;
      }
      if (option === "--") { offset++; break; }
      if (!option.startsWith("-") || option === "-") break;
      for (let index = 1; index < option.length; index++) {
        await lookup.charge(1);
        const flag = option[index]!;
        if (flag === "L" || flag === "P") physical = flag === "P";
        // CdLookup already requires physical path resolution to succeed (-e).
        else if (flag !== "e") {
          await this.diagnostic(context, `cd: -${flag}: invalid option`);
          await writeDiagnostic(context.stderr, "cd: usage: cd [-L|[-P [-e]]] [-@] [dir]\n");
          return 2;
        }
      }
    }
    if (args.length - offset > 1) { await writeDiagnostic(context.stderr, `${name}: too many arguments\n`); return 1; }
    const operand = args[offset];
    if (!stackHooks && operand === "") { await this.diagnostic(context, "cd: null directory"); return 1; }
    const target = operand === "-" ? state.variables.OLDPWD : (operand ?? state.variables.HOME);
    if (target === undefined) { await writeDiagnostic(context.stderr, `${name}: ${operand === "-" ? "OLDPWD" : "HOME"} not set\n`); return 1; }
    let diagnosticTarget = target;
    let selected: Awaited<ReturnType<CdLookup["find"]>>;
    try {
      if (!stackHooks && operand !== undefined && operand !== "-") {
        const value = getCommandArguments(context).values[offset]!;
        if (typeof value !== "string") {
          const length = shellValueByteLength(value);
          if (length > this.budget.limits.maxCdPathBytes) throw new PublicDiagnostic("cd: path byte limit exceeded");
          await lookup.charge(length);
          const bytes = shellValueBytes(value, context[valueScope]);
          try { fatalUtf8Decoder.decode(bytes); }
          catch {
            const allocation = context[valueScope] ?? this.budget.values.scope();
            try { diagnosticTarget = shellValueText(diagnosticCommandName(value, byteLocale(state.variables), allocation)); }
            finally { if (!context[valueScope]) allocation.close(); }
            throw new FsError("ENOENT", { path: target });
          }
        }
      }
      const cwd = physical ? state.cwd : state.logicalCwd ?? state.cwd;
      try {
        const revision = this.budget.pathLookup.revision;
        try {
          selected = await lookup.find(this.fs, cwd, target, state.variables.CDPATH, physical);
        } catch (error) {
          if (!(error instanceof FsError) || error.code !== "ENOENT" || cwd === state.cwd || target.startsWith("/")) throw error;
          selected = await lookup.find(this.fs, state.cwd, target, state.variables.CDPATH, true, revision);
        }
      } catch (error) {
        this.signal.throwIfAborted();
        if (!state.cdable_vars || !(error instanceof FsError) || !["ENOENT", "ENOTDIR", "EACCES"].includes(error.code) || !isShellIdentifier(target)) throw error;
        const value = this.variable(state, target);
        if (value === undefined) throw error;
        try {
          selected = await lookup.find(this.fs, cwd, value || ".", undefined, physical);
        } catch (error) {
          if (!(error instanceof FsError) || error.code !== "ENOENT" || cwd === state.cwd || value.startsWith("/")) throw error;
          selected = await lookup.find(this.fs, state.cwd, value || ".", undefined, true);
        }
        selected.print = value;
      }
    } catch (error) {
      this.signal.throwIfAborted();
      const description = filesystemDiagnostic(error, "", this.budget.onInternalError);
      const text = description ? "" : message(error, this.budget.onInternalError);
      diagnose?.(error, cdDiagnostic(description ? [name, ": ", diagnosticTarget, description]
        : stackHooks && text.startsWith("cd: ") ? [name, text.slice(2)] : [text], this.budget.limits.maxDirectoryDiagnosticBytes));
      throw error;
    }
    try {
      this.signal.throwIfAborted();
      await this.releaseCwd(state);
      this.signal.throwIfAborted();
      // Middleware dispatch closes command-scoped lookups before the next command.
      if (this.sourceFs.getpath && !this.fsScope) {
        const entry = selected.entry;
        const lifetime = new DescriptorLifetime(() => entry.forget());
        // The execution filesystem owns the lookup; cwd metadata stays uncharged.
        this.directoryReferences.set(stateMonitor(state)?.raw ?? state, {
          path: selected.physicalPath, physical: false, entry, fs: this.sourceFs, lifetime, release: lifetime.release.bind(lifetime),
        });
      } else await selected.entry.forget();
    } catch (error) {
      await selected.entry.forget().catch(() => {});
      throw error;
    }
    const { path } = selected;
    const previousPwd = state.variables.PWD;
    state.cwd = selected.physicalPath;
    state.logicalCwd = path;
    stackHooks?.onCwdPublished();
    let status = 0;
    for (const variable of ["OLDPWD", "PWD"]) {
      try {
        if (variable === "PWD") await this.writeVariable(state, variable, path, context);
        else if (previousPwd === undefined) {
          if (state.readonlyVariables?.has(variable)) throw new PublicDiagnostic(`${variable}: readonly variable`);
          if (!state.variableAttributes?.has(variable)) writableVariableAttributes(state).set(variable, "");
          delete state.variables[variable];
        }
        else await this.writeVariable(state, variable, stateMonitor(state)?.values.get("PWD", previousPwd) ?? previousPwd, context);
        const saved = assignments?.get(variable);
        if (saved) {
          if (!saved.exported) state.exported.delete(variable);
          await this.discardVariable(saved);
          assignments!.delete(variable);
        }
      } catch (error) {
        this.signal.throwIfAborted();
        if (!(error instanceof PublicDiagnostic)) throw error;
        await this.diagnostic(context, error.message);
        status = 1;
      }
    }
    const printedPath = selected.print ?? (operand === "-" ? target : undefined);
    if (printedPath !== undefined) {
      if (stackHooks) await stackHooks.emit(`${printedPath}\n`);
      else await writeText(context.stdout, `${printedPath}\n`);
    }
    return status;
  }
  private async directoryStackBuiltin(context: CommandContext & IO, state: State, diagnose?: (error: unknown, diagnostic: string) => void): Promise<number> {
    const { command, args } = context;
    const work = new DirectoryStackWork(command, this.signal, context.stdout, this.budget);
    const tail = state.directoryStack ?? { entries: [""], head: 0, bytes: 0 };
    const count = tail.entries.length - 1;
    let noCd = false;
    let clear = false;
    let long = false;
    let lines = false;
    let verbose = false;
    let selected: bigint | undefined;
    let target: string | undefined;
    let targetBytes: number | undefined;
    const boundedIndex = (index: bigint): number => {
      if (index < 0n || index > BigInt(count)) work.fail("directory stack index out of range");
      return Number(index);};
    const field = async (value: string): Promise<number> => {
      await work.charge(1);
      return work.scan(value, "argument");};
    const plan = async (length: number, removed: number | undefined, added: string | undefined, addedBytes: number | undefined, entry: (index: number) => string): Promise<NonNullable<State["directoryStack"]>> => {
      if (length > this.budget.limits.maxDirectoryStackEntries) work.fail("directory stack entry limit exceeded");
      const removedBytes = removed === undefined ? 0 : await work.scan(directoryStackEntry(tail, removed)!, "path");
      const extraBytes = added === undefined ? 0 : addedBytes ?? await work.scan(added, "path");
      const bytes = tail.bytes - removedBytes + extraBytes;
      if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > this.budget.limits.maxDirectoryStackBytes) work.fail("directory stack byte limit exceeded");
      await work.charge(length);
      const entries = new Array<string>(length + 1);
      for (let index = 0; index < length; index++) entries[index] = entry(index);
      entries[length] = "";
      return { entries, head: length, bytes };};
    const publish = async (next: NonNullable<State["directoryStack"]>): Promise<void> => {
      await work.flushWork();
      state.directoryStack = next;};
    const cd = async (path: string): Promise<number> => {
      await work.flushWork();
      return this.changeDirectory(context, state, [path], diagnose, {
        name: command, onCwdPublished() { state.directoryStackCwdPublication = Symbol(); }, async emit(text) { await work.emit(text); await work.flushOutput(); }, });};
    const display = async (index?: number): Promise<void> => {
      await work.display(state.logicalCwd ?? state.cwd, state.directoryStack, { long, lines, verbose, ...(index !== undefined ? { index } : {}) }, state.variables.HOME);};
    try {
      for (let offset = 0; offset < args.length; offset++) {
        const token = args[offset]!;
        const bytes = await field(token);
        if (token === "--") {
          if (command === "pushd" && selected === undefined && offset + 1 < args.length) {
            target = args[offset + 1]!;
            targetBytes = await field(target);
            if (!noCd && offset + 2 < args.length) work.fail("too many arguments");
          }
          break;
        }
        if (command === "dirs" && ["-c", "-l", "-p", "-v"].includes(token)) {
          if (token === "-c") clear = true;
          if (token === "-l") long = true;
          if (token === "-p") lines = true;
          if (token === "-v") verbose = true;
          continue;
        }
        if (command !== "dirs" && token === "-n") { noCd = true; continue; }
        if ((token.startsWith("+") || token.startsWith("-")) && !(command === "pushd" && token === "-")) {
          const number = await work.number(token);
          selected = token.startsWith("+") ? number : BigInt(count) - number;
          if (command === "pushd") boundedIndex(selected);
          continue;
        }
        if (command === "popd" && token === "") break;
        if (command !== "pushd") work.fail("invalid directory stack argument", 2);
        if (selected === undefined) {
          target = token;
          targetBytes = bytes;
          if (!noCd && offset + 1 < args.length) work.fail("too many arguments");
        }
        break;
      }
      if (command === "dirs") {
        if (clear) await publish({ entries: [""], head: 0, bytes: 0 });
        else await display(selected === undefined ? undefined : boundedIndex(selected));
      } else if (command === "pushd") {
        if (selected !== undefined) {
          const index = boundedIndex(selected);
          if (!(noCd && index === 0)) {
            const cwd = state.logicalCwd ?? state.cwd;
            const selectedPath = index === 0 ? cwd : directoryStackEntry(tail, index - 1)!;
            if (count > this.budget.limits.maxDirectoryStackEntries) work.fail("directory stack entry limit exceeded");
            const removedBytes = index === 0 ? 0 : await work.scan(selectedPath, "path");
            const addedBytes = index === 0 ? 0 : await work.scan(cwd, "path");
            const bytes = tail.bytes - removedBytes + addedBytes;
            if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > this.budget.limits.maxDirectoryStackBytes) work.fail("directory stack byte limit exceeded");
            await work.charge(1);
            const currentEntries = stateMonitor(state)!.raw.directoryStack?.entries ?? tail.entries;
            const entries = sharedDirectoryStackEntries.has(currentEntries) ? [...currentEntries] : currentEntries;
            const head = (tail.head + index) % entries.length;
            // Publish before writing so cancellation or rejected admission
            // leaves the tail intact.
            await publish({ entries, head, bytes });
            if (index !== 0) entries[tail.head] = cwd;
            entries[head] = "";
            if (!noCd) {
              const status = await cd(selectedPath);
              if (status !== 0) return status;
              await display();
            }
          }
        } else if (target !== undefined) {
          const saved = noCd ? target : state.logicalCwd ?? state.cwd;
          const next = await plan(count + 1, undefined, saved, noCd ? targetBytes : undefined, slot => slot === 0 ? saved : directoryStackEntry(tail, slot - 1)!);
          if (!noCd) {
            const status = await cd(target);
            if (status !== 0) return status;
          }
          await publish(next);
          await display();
        } else if (!noCd) {
          if (!count) work.fail("no other directory");
          const cwd = state.logicalCwd ?? state.cwd;
          const next = await plan(count, 0, cwd, undefined, slot => slot === 0 ? cwd : directoryStackEntry(tail, slot)!);
          await publish(next);
          const status = await cd(directoryStackEntry(tail, 0)!);
          if (status !== 0) return status;
          await display();
        }
      } else {
        const index = boundedIndex(selected ?? 0n);
        if (!count) work.fail("directory stack empty");
        const removed = Math.max(0, index - 1);
        const next = await plan(count - 1, removed, undefined, undefined, slot => directoryStackEntry(tail, slot < removed ? slot : slot + 1)!);
        if (index === 0 && !noCd) {
          const status = await cd(directoryStackEntry(tail, 0)!);
          if (status !== 0) return status;
        }
        await publish(next);
        await display();
      }
      return 0;
    } finally {
      await work.flushWork();
    }
  }
  private async shoptBuiltin(context: CommandContext & IO, state: State): Promise<number> {
    let setNamespace = false;
    let print = false;
    let quiet = false;
    let set = false;
    let unset = false;
    let index = 0;
    for (; index < context.args.length; index++) {
      this.signal.throwIfAborted();
      const option = context.args[index]!;
      if (option === "--") { index++; break; }
      if (!option.startsWith("-") || option === "-") break;
      for (const flag of option.slice(1)) {
        this.signal.throwIfAborted();
        if (flag === "p") print = true;
        else if (flag === "q") quiet = true;
        else if (flag === "s") set = true;
        else if (flag === "u") unset = true;
        else if (flag === "o") setNamespace = true;
        else {
          await this.diagnostic(context, `shopt: ${option.startsWith("--") ? option : `-${flag}`}: unsupported option`);
          await writeDiagnostic(context.stderr, "shopt: usage: shopt [-opqsu] [--] [option ...]\n");
          return 2;
        }
      }
    }
    if (set && unset) {
      await this.diagnostic(context, "shopt: cannot set and unset shell options simultaneously");
      return 1;
    }
    const options = shellOptions(state, setNamespace);
    const output = index === context.args.length && !quiet ? this.bufferedFileOutput(context) : undefined;
    const emit = async (name: string, enabled: boolean): Promise<void> => {
      if (!quiet) await writeText(output ?? context.stdout, print ? setNamespace ? `set ${enabled ? "-" : "+"}o ${name}\n` : `shopt -${enabled ? "s" : "u"} ${name}\n` : `${name.padEnd(20)}\t${enabled ? "on" : "off"}\n`);};
    if (index === context.args.length) {
      try {
        for (const [name, option] of options) if ((!set || option.enabled) && (!unset || !option.enabled)) await emit(name, option.enabled);
        return 0;
      } finally {
        if (!this.signal.aborted) await output?.flush();
      }
    }
    let status = 0;
    for (; index < context.args.length; index++) {
      this.signal.throwIfAborted();
      const name = context.args[index]!;
      const option = options.get(name);
      if (!option) {
        await this.diagnostic(context, `shopt: ${name}: unsupported shell option name (supported: ${[...options.keys()].join(", ")})`);
        status = 1;
      } else if (set || unset) option.enabled = set;
      else {
        await emit(name, option.enabled);
        if (!option.enabled) status = 1;
      }
    }
    return status;
  }
  private bufferedFileOutput(io: IO, descriptor: 1 | 2 = 1): (ByteSink & { flush(): Promise<void> }) | undefined {
    const sink = descriptor === 1 ? io.stdout : io.stderr;
    const ownership = budgetedSinks.get(sink);
    if (ownership?.budget !== this.budget || ownership.write !== sink.write
      || !ownership.file || io.descriptors?.get(descriptor)?.file?.attr.type !== "file") return undefined;
    const capacity = 16384;
    const buffered = createBufferedOutput(sink, this.signal, capacity);
    let pending = 0;
    const flush = async (): Promise<void> => {
      await buffered.flush();
      pending = 0;
    };
    return {
      write: async bytes => {
        // Preserve admission of each original fragment, including the file prefix
        // when the next fragment exceeds the shared output budget.
        if (bytes.length > this.budget.limits.maxOutputBytes - this.budget.bytes - pending) {
          await flush();
          await sink.write(bytes);
          return;
        }
        await buffered.write(bytes);
        pending = (pending + bytes.length) % capacity;
      },
      flush,
    };
  }
  private async printDeclarationValue(value: ShellValue, state: State, stdout: ByteSink & { flush?(): Promise<void> }, quoteStyle: "single" | "double" | "key" = "double"): Promise<void> {
    const allocation = this.budget.values.scope();
    try {
      allocation.hold(value);
      const maximumBytes = this.budget.limits.maxOutputBytes;
      // Quoting can reject an oversized value before it reaches write().
      if (shellValueByteLength(value) * 4 + 3 > maximumBytes) await stdout.flush?.();
      const work: StringWork = { remaining: Math.min(Number.MAX_SAFE_INTEGER, maximumBytes * 8 + 1024), signal: this.signal, exhausted: (): never => this.budget.fail("maxOutputBytes") };
      this.signal.throwIfAborted();
      // ASCII alphanumerics need only surrounding quotes, with no intermediate values.
      if (quoteStyle === "double" && typeof value === "string") {
        if (value.length > maximumBytes) work.exhausted();
        let plain = true;
        for (let offset = 0; plain && offset < value.length;) {
          const start = offset;
          const end = Math.min(value.length, start + 4096);
          for (; offset < end; offset++) {
            const code = value.charCodeAt(offset);
            if (!(code >= 48 && code <= 57 || code >= 65 && code <= 90 || code >= 97 && code <= 122)) {
              plain = false;
              break;
            }
          }
          const pending = stringCheckpoint(work, offset - start);
          if (pending) await pending;
        }
        if (plain) {
          const size = value.length + 2;
          if (size > maximumBytes) work.exhausted();
          allocation.reserve(size + 64, 1);
          const quoted = new Uint8Array(size);
          quoted[0] = quoted[size - 1] = 34;
          fastSharedTextEncoder.encodeInto(value, quoted.subarray(1, size - 1));
          this.signal.throwIfAborted();
          await stdout.write(quoted);
          return;
        }
      }
      const quoted = shellValueBytes(await transformParameter(value, "Q", {
        quoteStyle, maximumBytes, byteLocale: byteLocale(state.variables), allocation,
        work,
      }), allocation);
      await stdout.write(quoted);
    } finally { allocation.close(); }
  }
  private async printShellState(context: CommandContext & IO, state: State): Promise<number> {
    const output = this.bufferedFileOutput(context);
    const stdout = output ?? context.stdout;
    try {
      const store = arrayStore(state);
      const varNames = [...new Set([...Object.keys(state.variables), ...store?.bindings.keys() ?? []])].sort();
      for (const name of varNames) {
        this.signal.throwIfAborted();
        const binding = store?.get(name);
        if (binding) {
          if (!binding.assigned) continue;
          binding.retain();
          try {
            await writeText(stdout, `${name}=(`);
            let first = true;
            for (const idx of [...binding.values.keys()].sort((left, right) => left < right ? -1 : left > right ? 1 : 0)) {
              await writeText(stdout, first ? "[" : " [");
              if (binding.associative) await this.printDeclarationValue(binding.keys.get(binding.keyByIndex.get(idx)!)!.text.shellValue, state, stdout, "key");
              else await writeText(stdout, String(idx));
              await writeText(stdout, "]=");
              if (binding.getValue(idx) !== undefined) await this.printDeclarationValue(binding.getValue(idx)!, state, stdout);
              first = false;
            }
            await writeText(stdout, binding.associative && !first ? " )\n" : ")\n");
          } finally { await binding.release(); }
        } else if (Object.hasOwn(state.variables, name)) {
          const val = stateMonitor(state)?.values.get(name, state.variables[name]!) ?? state.variables[name]!;
          if (typeof val === "string" && /^[a-zA-Z0-9_./:@%+=,-]*$/u.test(val)) {
            await writeText(stdout, `${name}=${val}\n`);
          } else {
            await writeText(stdout, `${name}=`);
            await this.printDeclarationValue(val, state, stdout, "single");
            await writeText(stdout, "\n");
          }
        }
      }
      for (const name of [...state.functions.keys()].sort()) {
        this.signal.throwIfAborted();
        const body = state.functions.get(name);
        if (body) await writeText(stdout, functionDisplay(name, body));
      }
      return 0;
    } finally { if (!this.signal.aborted) await output?.flush(); }
  }
  private async printfBuiltin(context: CommandContext & IO, state: State, assignments: Map<string, SavedVariable>, limits: PrintfLimits): Promise<number> {
    const incoming = getCommandArguments(context);
    let offset = 0;
    let name = "";
    let index: ReturnType<typeof literalIndex> | undefined;
    while (incoming.args[offset]?.startsWith("-v")) {
      const option = incoming.args[offset++]!;
      const target = option.slice(2) || incoming.args[offset++];
      if (target === undefined) {
        await this.diagnostic(context, "printf: -v: option requires an argument");
        break;
      }
      const bracket = target.indexOf("[");
      name = bracket < 0 ? target : target.slice(0, bracket);
      if (!/^[a-zA-Z_][a-zA-Z_0-9]*$/u.test(name) || bracket >= 0 && (!target.endsWith("]") || bracket + 2 === target.length)) {
        await this.diagnostic(context, `printf: \`${target}': not a valid identifier`);
        return 2;
      }
      index = undefined;
      if (bracket >= 0) {
        const original = incoming.values[offset - 1]!;
        const byteSource = typeof original !== "string";
        // The validated name is ASCII, so the bracket offset also indexes the original bytes.
        const source = byteSource
          ? latin1Text(shellValueBytes(original, context[valueScope]).subarray(bracket + 1 + (option.length > 2 ? 2 : 0), shellValueByteLength(original) - 1))
          : target.slice(bracket + 1, -1);
        try {
          const locale = byteLocale(state.variables);
          const syntax = state.extensions?.syntax;
          const extglob = !!state.extglob;
          const cached = Runtime.printfSubscripts.get(this.budget.parsing);
          if (cached && cached.index.source === source && cached.byteSource === byteSource && cached.byteLocale === locale && cached.depth === state.depth
            && cached.syntax === syntax && cached.extglob === extglob) {
            this.budget.parsing.admit(cached.unitsCharged);
            index = cached.index;
          } else {
            const before = this.budget.parsing.admittedUnits;
            index = stringIndex(source, this.budget.parsing,
              parseArraySubscript(source, this.budget.parsing, locale, state.depth, byteSource, syntax, extglob));
            // Command runtimes share one entry per parse budget, never an evaluated key.
            Runtime.printfSubscripts.set(this.budget.parsing, { index, byteSource, byteLocale: locale, depth: state.depth, syntax, extglob,
              unitsCharged: this.budget.parsing.admittedUnits - before });
          }
        }
        catch (error) {
          this.signal.throwIfAborted();
          if (!(error instanceof ShellSyntaxError)) throw error;
          await writeDiagnostic(context.stderr, `printf: '${target}': unsupported indexed-array subscript\n`);
          return 2;
        }
      }
    }
    if (incoming.args[offset] === "--help") {
      await writeText(context.stdout, [
        "printf: printf [-v var] format [arguments]",
        "    Formats and prints ARGUMENTS under control of the FORMAT.",
        "    ",
        "    Options:",
        "      -v var\tassign the output to shell variable VAR rather than",
        "    \t\tdisplay it on the standard output",
        "    ",
        "    FORMAT is a character string which contains three types of objects: plain",
        "    characters, which are simply copied to standard output; character escape",
        "    sequences, which are converted and copied to the standard output; and",
        "    format specifications, each of which causes printing of the next successive",
        "    argument.",
        "    ",
        "    In addition to the standard format characters csndiouxXeEfFgGaA described",
        "    in printf(3), printf interprets:",
        "    ",
        "      %b\texpand backslash escape sequences in the corresponding argument",
        "      %q\tquote the argument in a way that can be reused as shell input",
        "      %Q\tlike %q, but apply any precision to the unquoted argument before",
        "    \t\tquoting",
        "      %(fmt)T\toutput the date-time string resulting from using FMT as a format",
        "    \t        string for strftime(3)",
        "    ",
        "    The format is re-used as necessary to consume all of the arguments.  If",
        "    there are fewer arguments than the format requires,  extra format",
        "    specifications behave as if a zero value or null string, as appropriate,",
        "    had been supplied.",
        "    ",
        "    Exit Status:",
        "    Returns success unless an invalid option is given or a write or assignment",
        "    error occurs.",
        "",
      ].join("\n"));
      return 2;
    }
    const arguments_ = incoming.slice(offset);
    const format = arguments_.args[0] === "--" ? arguments_.args[1] : arguments_.args[0];
    if (format === undefined || arguments_.args[0] !== "--" && format.startsWith("-") && format !== "-") {
      if (format !== undefined) await this.diagnostic(context, `printf: ${format.slice(0, 2)}: invalid option`);
      await writeDiagnostic(context.stderr, "printf: usage: printf [-v var] format [arguments]\n");
      return 2;
    }
    const allocation = this.budget.values.scope();
    let closed = false;
    const close = (): void => {
      if (closed) return;
      closed = true;
      allocation.close();
    };
    context[invocationScope].register(close);
    const chunks: ShellValue[] = [];
    let length = 0;
    let terminated = false;
    const stdout: ByteSink = { write: async chunk => {
      this.budget.cpuCheckpoint();
      if (chunk.byteLength > this.budget.limits.maxExpansionBytes - length) this.budget.fail("maxExpansionBytes");
      length += chunk.byteLength;
      if (terminated || !chunk.byteLength) return;
      const nul = chunk.indexOf(0);
      const bytes = nul < 0 ? chunk : chunk.subarray(0, nul);
      if (bytes.byteLength) { if (bytes.every(b => b < 128)) { allocation.reserve(bytes.byteLength * 2 + 32, 1); const str = latin1Text(bytes); if (typeof chunks[chunks.length - 1] === "string") chunks[chunks.length - 1] = (chunks[chunks.length - 1] as string) + str; else chunks.push(str); } else chunks.push(shellValueFromBytes(bytes, allocation)); }
      terminated = nul >= 0;
    } };
    try {
      let status: number;
      try { status = (await formatPrintf({ ...context, args: arguments_.args, argumentValues: arguments_, stdout: name ? stdout : context.stdout }, state.shellStartedAt ??= Date.now(), async (target, count) => {
        if (!isShellIdentifier(target)) throw new UsageError(`'${target}': not a valid identifier`);
        const suppliedName = target;
        target = this.referenceName(state, target);
        const resolved = variableTarget(target)!;
        if (state.readonlyVariables?.has(resolved.name)) {
          const binding = arrayStore(state)?.get(resolved.name);
          if (resolved.subscript !== undefined && !binding?.associative) await this.arrayIndex(binding, { decimal: resolved.subscript, source: resolved.subscript }, state, context, requireArrays(state).owner, true, binding?.maximum ?? (state.variables[resolved.name] === undefined ? -1 : 0));
          await writeDiagnostic(context.stderr, `printf: ${resolved.name}: readonly variable\n`);
          return;
        }
        if (protectedReadArrays.has(target)) return;
        await this.assignVariable(state, target, String(count), context);
        const previous = assignments.get(target);
        if (previous && suppliedName === target) {
          if (!previous.exported) state.exported.delete(target);
          await this.discardVariable(previous);
          assignments.delete(target);
        }
      }, limits)).exitCode; }
      catch (error) {
        this.signal.throwIfAborted();
        if (!(error instanceof UsageError)) throw error;
        await writeDiagnostic(context.stderr, `printf: ${error.message}\n`);
        status = 1;
      }
      if (!name) return status;
      const destination = name;
      const value = concatShellValues(chunks, allocation);
      this.signal.throwIfAborted();
      const suppliedName = name;
      const reference = this.findReferenceName(state, name);
      if (reference === undefined) return 1;
      name = reference;
      // An element nameref cannot accept another subscript.
      if (index && name.includes("[")) {
        await this.diagnostic(context, `printf: \`${name}': not a valid identifier`);
        return 1;
      }
      let previous = assignments.get(name);
      const restoreTemporary = suppliedName !== name && previous && !previous.superseded;
      try {
      const resolved = variableTarget(name)!;
      const binding = arrayStore(state)?.get(resolved.name);
      if (!binding?.associative && (index?.source === "@" || index?.source === "*")) {
        await this.diagnostic(context, `${destination}[${index.source}]: bad array subscript`);
        return 1;
      }
      if (state.readonlyVariables?.has(resolved.name)) {
        // Bash evaluates indexed destinations even when the write is refused.
        const readonlyIndex = index ?? (resolved.subscript === undefined ? undefined : { decimal: resolved.subscript, source: resolved.subscript });
        if (readonlyIndex && !binding?.associative) await this.arrayIndex(binding, readonlyIndex, state, context, requireArrays(state).owner, true, binding?.maximum ?? (state.variables[resolved.name] === undefined ? -1 : 0));
        await writeDiagnostic(context.stderr, `printf: ${resolved.name}: readonly variable\n`);
        return 1;
      }
      // Shell-maintained arrays reject -v writes silently, unlike %n writes.
      if (protectedReadArrays.has(name)) return 1;
      try {
        const savedArray = previous && !previous.superseded && suppliedName === name
          ? typedSavedVariables.get(previous)?.binding : undefined;
        if (!index && !savedArray && previous && !previous.superseded && suppliedName === name && previous.attributes !== undefined) {
          // The prefix scalar supplies the value, but the caller owns its attributes.
          writableVariableAttributes(state).set(name, previous.attributes);
        }
        if (savedArray && (!index || !savedArray.associative)) {
          // Resolve against the temporary scalar, then write through the caller's
          // binding so only the destination element changes, retaining attributes.
          if (index) index = { decimal: String(await this.arrayIndex(binding, index, state, context, requireArrays(state).owner, true, binding?.maximum ?? 0)) };
          await restoreVariable(state, name, previous!);
          assignments.delete(name);
          previous = undefined;
        }
        if (index) await this.arrayAssignment({ kind: "element", name, index, append: false, value: { offset: 0, parts: [{ kind: "text", value: shellValueText(value), quoted: true, ...(typeof value === "string" ? {} : { byteValue: value }) }] } }, state, context, undefined, "printf");
        else await this.assignVariable(state, suppliedName, value, context);
      } catch (error) {
        this.signal.throwIfAborted();
        if (!index || !(error instanceof ArrayFailure) || (error.message !== "indexed array: index outside 0..9223372036854775807" && error.message !== "indexed array: empty associative subscript")) throw error;
        await this.diagnostic(context, `${destination}[${index.source ?? index.decimal}]: bad array subscript`);
        return 1;
      }
      if (previous && suppliedName === name) {
        if (!previous.exported) state.exported.delete(name);
        await this.discardVariable(previous);
        assignments.delete(name);
      }
      return status;
      } finally {
        // Indexed publication must not discard a temporary binding reached through a nameref.
        if (restoreTemporary && previous) delete previous.superseded;
      }
    } catch (error) {
      this.signal.throwIfAborted();
      // Destination arithmetic errors terminate the script; ArrayFailure remains recoverable.
      if (index && error instanceof PublicDiagnostic) throw new ExpansionFailure(error.message, context.diagnosticLine);
      throw error;
    } finally { close(); }
  }
  private async mapfileBuiltin(context: CommandContext & IO, state: State, assignments: Map<string, SavedVariable>): Promise<number> {
    const allocation = this.budget.values.scope();
    const work = { remaining: this.budget.limits.maxExpansionBytes * 8, signal: this.signal, exhausted: (): never => this.budget.fail("maxExpansionBytes") };
    let pinned: IndexedBinding | undefined;
    let releaseHolding: (() => void) | undefined;
    let temporaryDestination: SavedVariable | undefined;
    try {
      const selectDescriptor = (number: number) => {
        const descriptor = context.descriptors?.get(number);
        const source = descriptor?.closed ? undefined : descriptor?.input ?? (descriptor?.output ? toByteSource("") : number === 0 && !context.descriptors ? context.stdin : undefined);
        if (!source || source === closedSource) throw new MapfileUsageError(`${number}: invalid file descriptor: Bad file descriptor`, 1);
        return source;
      };
      const options = await mapfileOptions(context, work, allocation, selectDescriptor);
      if (options === "help") {
        await writeText(context.stdout, mapfileHelp(context.command));
        return 2;
      }
      const source = selectDescriptor(options.descriptor);
      const destinationName = options.name;
      options.name = this.referenceName(state, options.name);
      if (!isShellIdentifier(options.name)) throw new MapfileUsageError(`\`${options.name}': not a valid identifier`, 1);
      if (arrayStore(state)?.get(options.name)?.associative) throw new MapfileUsageError(`${options.name}: not an indexed array`, 1);
      if (state.readonlyVariables?.has(options.name)) throw new MapfileUsageError(`${options.name}: readonly variable`, 1);
      if (protectedReadArrays.has(options.name)) return 1;
      if (controlNames.has(options.name)) throw new ArrayFailure("control binding cannot be indexed");
      const previous = assignments.get(options.name);
      if (previous && !previous.superseded) temporaryDestination = previous;
      const store = requireArrays(state);
      const holding = store.owner.hold();
      releaseHolding = () => holding.release();
      if (!options.preserve || !store.get(options.name)) await this.arrayAssignment({ kind: "compound", name: options.name, append: options.preserve, entries: [] }, state, context);
      let entry = store.bindings.get(options.name)!;
      allocation.reserve(128 + shellValueByteLength(options.name) * 2, 0);
      pinned = entry.binding.retain();
      const input = source instanceof ShellInput ? source : new ShellInput(source, this.budget, this.signal);
      let pendingFlow: Flow | undefined;
      let observersPrepared = false;
      let inputIO: IO = context;
      await collectMapfile(options, () => {
        if (options.callback === undefined) return input;
        inputIO = this.persistentIO(state, inputIO);
        if (!inputIO.descriptors) return input;
        const current = inputIO.descriptors.get(options.descriptor);
        if (current?.closed || !current?.input || current.input === closedSource) return undefined;
        return current.input instanceof ShellInput ? current.input : input;
      }, {
        allocation: () => this.budget.values.scope(), loop: () => this.budget.loop(), tryWriteSync: (index, value) => {
          if (pendingFlow || pinned !== entry.binding) return false;
          if (state.variableAttributes?.get(options.name)) return false;
          const current = pinned!;
          const attached = store.bindings.get(options.name) === entry;
          const mon = stateMonitor(state);
          if ( !mon || current.associative || current.references > (attached ? 2 : 1) || state.locals.length > 0 || mon.hasAnyOverlays() || store.watches.size > 0) {
            return false;
          }
          const fastToken = tryTextTokenSync(current.owner, value, this.signal);
          if (!fastToken) return false;
          try {
            const tickets = current.owner.ledger.charge({ generation: true, version: true, epoch: true, metadata: 128, work: 14 });
            if (attached) {
              mon.publish(tickets, options.name, () => {
                current.insert(index, fastToken);
                store.revise(options.name, current, tickets);});
            } else current.insert(index, fastToken);
            return true;
          } catch (error) {
            fastToken.release();
            throw error;
          }
        }, write: async (index, value) => {
          if (state.readonlyVariables?.has(options.name)) throw new MapfileUsageError(`${options.name}: readonly variable`, 1);
          if (state.variableAttributes?.get(options.name)) {
            observersPrepared = false;
            value = await this.attributeValue(state, options.name, value, context);
          }
          if (pinned !== entry.binding) { const previous = pinned!; pinned = entry.binding.retain(); await previous.release(); }
          const operation = ArrayOwner.create(store.owner.ledger, store.owner);
          let staged: IndexedBinding | undefined;
          try {
            const current = pinned!;
            const attached = store.bindings.get(options.name) === entry;
            const watch = attached ? await store.watch(options.name, operation, this.signal) : undefined;
            const supersede = attached ? await stateMonitor(state)!.prepareTypedPublication(options.name, operation, this.signal) : undefined;
            if (attached && !observersPrepared) {
              await this.prepareArrayObservers(state, operation);
              observersPrepared = true;
            }
            const tickets = operation.reserve({ generation: true, version: true, epoch: true, work: 8 });
            staged = current.references > (attached ? 2 : 1) ? await current.copy(this.signal) : current.retain();
            const token = await valueToken(staged.owner, value, this.signal);
            try {
              this.signal.throwIfAborted();
              if (watch && !watch.valid()) throw new ArrayFailure("stale binding");
              staged.insert(index, token);
            } catch (error) { token.release(); throw error; }
            if (attached) {
              let released: Promise<void> | undefined;
              stateMonitor(state)!.publish(tickets, options.name, () => {
                supersede!();
                released = store.publish(options.name, staged!, tickets);});
              staged = undefined;
              await released;
            } else {
              const previous = pinned!;
              pinned = staged;
              entry.binding = staged;
              staged = undefined;
              await previous.release();
            }
          } finally { try { await staged?.release(); } finally { await operation.close(); } }
        }, callback: async (source, index, value) => {
          if (pendingFlow) return;
          // Shell evaluation can add saved locals or restore shadowed bindings.
          observersPrepared = false;
          const callbackAllocation = this.budget.values.scope();
          const nested = mapfileCallbackStates.has(state);
          try {
            const callbackIndex = String(index | 0);
            let prepared: Script | undefined;
            // Keep source-sensitive behavior and finite quote/parse accounting on the eval path.
            if (callbackIndex.length <= 10 && isShellIdentifier(source)
              && state.functions.has(source) && !state.verbose && !state.xtrace && !hasActiveExtensions(state)
              && (!state.expand_aliases || !state.aliases?.size) && isDefaultShellSyntax(state.extensions?.syntax)
              && this.budget.limits.maxSourceBytes === Infinity && this.budget.limits.maxParseUnits === Infinity
              && this.budget.limits.maxExpansionBytes === Infinity && this.budget.limits.maxExpansionFields === Infinity) {
              let template: Script | undefined;
              try { template = getOrParseEvalUnit(`${source} '' ''`, byteLocale(state.variables), this.budget.parsing, !!state.extglob).script; }
              catch (error) { if (!(error instanceof ShellSyntaxError)) throw error; }
              const list = template?.lists[0];
              const pipeline = list?.pipelines[0];
              const command = pipeline?.commands[0];
              // A function name may also be shell syntax, such as time or coproc.
              if (template?.lists.length === 1 && list?.pipelines.length === 1 && !list.terminator
                && pipeline?.commands.length === 1 && !pipeline.negate && !pipeline.timing
                && command?.kind === "simple" && command.words.length === 3 && command.words[0]?.plain === source) {
                callbackAllocation.reserve(512, 0);
                const words: Word[] = [command.words[0], ...[callbackIndex, value].map(value => ({
                  offset: source.length + 1, parts: [{ kind: "text" as const, value: shellValueText(value), quoted: true, ...(typeof value === "string" ? {} : { byteValue: value }) }],
                }))];
                prepared = { lists: [{ pipelines: [{ negate: false, commands: [{ kind: "simple", words, redirects: [], line: 1 }] }], operators: [] }] };
              }
            }
            mapfileCallbackStates.add(state);
            // Bash evaluates callback errors independently of mapfile's surrounding condition.
            const callbackIO = { ...context, execution: { ...context.execution, ignoreErrexit: false as const } };
            if (prepared) {
              if (state.depth >= this.budget.limits.maxSubstitutionDepth) this.budget.fail("maxSubstitutionDepth");
              const restoration = stateMonitor(state)?.restoration(true);
              const evalDepth = state.evalDepth ?? 0;
              try { state.depth++; state.evalDepth = evalDepth + 1; }
              catch (error) { restoration?.close(); throw error; }
              try {
                await this.inputUnit(prepared, state, { ...callbackIO, diagnosticOffset: (context.diagnosticLine ?? 1) - 1, assignmentDiagnosticContext: { name: context.command } });
              } finally {
                const restore = () => { state.depth--; state.evalDepth = evalDepth; };
                if (restoration) restoration.apply(restore);
                else restore();
              }
            } else {
              let quoted = shellValueText(await transformParameter(value, "Q", { maximumBytes: this.budget.limits.maxExpansionBytes, byteLocale: byteLocale(state.variables), work, allocation: callbackAllocation }));
              // Bash reserves ten index characters, truncating the closing quote for longer signed indexes.
              if (callbackIndex.length > 10) quoted = quoted.slice(0, -1);
              if (shellValueByteLength(source) + shellValueByteLength(quoted) + callbackIndex.length + 2 > this.budget.limits.maxExpansionBytes) this.budget.fail("maxExpansionBytes");
              const argumentValues = createCommandArguments([source, callbackIndex, quoted], callbackAllocation);
              await this.evalBuiltin({ ...context, args: argumentValues.args, argumentValues }, state, callbackIO, false);
            }
            const destination = this.referenceName(state, destinationName);
            const restored = store.bindings.get(destination);
            // Callbacks can recreate the destination or restore a shadowed local.
            if (restored && !restored.binding.associative) {
              options.name = destination;
              entry = restored;
            }
            if (pinned !== entry.binding) {
              const previous = pinned!;
              pinned = entry.binding.retain();
              await previous.release();
            }
          } catch (error) {
            if (error instanceof Flow && (error.kind === "break" || error.kind === "continue")) pendingFlow = error;
            else throw error;
          } finally {
            if (!nested) mapfileCallbackStates.delete(state);
            callbackAllocation.close();
          }
        }, });
      if (pendingFlow) throw pendingFlow;
      return 0;
    } catch (error) {
      this.signal.throwIfAborted();
      if (!(error instanceof MapfileUsageError)) throw error;
      await this.diagnostic(context, `${context.command}: ${error.message}`);
      if (error.status === 2) await writeDiagnostic(context.stderr, `${context.command}: usage: ${context.command} [-d delim] [-n count] [-O origin] [-s count] [-t] [-u fd] [-C callback] [-c quantum] [array]\n`);
      return error.status;
    } finally {
      // Array publication must not turn a temporary destination into a permanent binding.
      if (temporaryDestination) delete temporaryDestination.superseded;
      try { await pinned?.release(); } finally { try { releaseHolding?.(); } finally { allocation.close(); } }
    }
  }
  async builtin(context: CommandContext & IO, state: State, assignments: Map<string, SavedVariable>, diagnose?: (error: unknown, diagnostic: string) => void, suppressSpecial = false): Promise<number | undefined> {
    const { args, stdout, stderr } = context;
    const command = context.command === "typeset" ? "declare" : context.command;
    if (command === ":" || command === "true") return 0;
    if (command === "false") return 1;
    if (command === "umask") return umaskBuiltin(context, state);
    if (command === "compgen") return compgenBuiltin(this, context, state, assignments);
    if (command === "hash") {
      if (state.hashall === false) {
        await this.diagnostic(context, "hash: hashing disabled");
        return 1;
      }
      const hashArgs = [...args];
      let reset = false;
      let listMode = false;
      let deleteMode = false;
      let printTarget = false;
      let customPath: string | undefined;
      while (hashArgs[0]?.startsWith("-") && hashArgs[0] !== "-") {
        const option = hashArgs.shift()!;
        if (option === "--") break;
        for (let i = 1; i < option.length; i++) {
          const flag = option[i]!;
          if (flag === "r") reset = true;
          else if (flag === "l") listMode = true;
          else if (flag === "d") deleteMode = true;
          else if (flag === "t") printTarget = true;
          else if (flag === "p") {
            const inline = option.slice(i + 1);
            customPath = inline.length > 0 ? inline : hashArgs.shift();
            if (customPath === undefined) {
              await this.diagnostic(context, "hash: -p: option requires an argument");
              return 2;
            }
            break;
          } else {
            await this.diagnostic(context, `hash: -${flag}: invalid option`);
            await writeDiagnostic(stderr, "hash: usage: hash [-lr] [-p pathname] [-dt] [name ...]\n");
            return 2;
          }
        }
      }
      if (reset) delete state.hashedCommands;
      if (printTarget && hashArgs.length === 0) {
        await this.diagnostic(context, "hash: -t: option requires arguments");
        return 1;
      }
      const output = printTarget || hashArgs.length === 0 ? this.bufferedFileOutput(context) : undefined;
      const stdout = output ?? context.stdout;
      try {
        if (hashArgs.length === 0) {
          if (!reset && state.hashedCommands?.size) {
            if (!listMode) await writeText(stdout, "hits\tcommand\n");
            for (const [name, target] of state.hashedCommands) {
              this.signal.throwIfAborted();
              await writeText(stdout, listMode ? `builtin hash -p '${target.path.replaceAll("'", "'\\''")}' '${name.replaceAll("'", "'\\''")}'\n` : `${String(target.hits).padStart(4)}\t${target.path}\n`);
            }
          } else if (!reset && !listMode && !deleteMode) {
            await writeText(stdout, "hash: hash table empty\n");
          }
          return 0;
        }
        let status = 0;
        const checkedTargets = printTarget && hashArgs.length > 1 ? new Map<string, number>() : undefined;
        for (const name of hashArgs) {
          this.signal.throwIfAborted();
          if (deleteMode) {
            if (!state.hashedCommands?.has(name)) {
              await output?.flush();
              await this.diagnostic(context, `hash: ${name}: not found`);
              status = 1;
            } else writableCommandHash(state).delete(name);
            continue;
          }
          if (customPath !== undefined) {
            writableCommandHash(state).set(name, { path: customPath, hits: 0 });
            continue;
          }
          if (printTarget) {
            const existing = await this.cachedCommandPath(name, state, checkedTargets);
            if (existing === undefined) {
              await output?.flush();
              await this.diagnostic(context, `hash: ${name}: not found`);
              status = 1;
            } else {
              await writeText(stdout, hashArgs.length > 1 ? `${name}\t${existing.path}\n` : `${existing.path}\n`);
            }
            continue;
          }
          const [resolved] = await this.searchPaths(name, state, false, true, false);
          if (resolved !== undefined) writableCommandHash(state).set(name, { path: resolved, hits: 0, checkDot: this.pathSearchChecksCwd(name, resolved, state) }); else if (!shellBuiltinNames.has(name) && !this.commands.has(name) && name !== "bash" && name !== "sh" && name !== "zsh") {
            await this.diagnostic(context, `hash: ${name}: not found`);
            status = 1;
          }
        }
        return status;
      } finally { if (!this.signal.aborted) await output?.flush(); }
    }
    if (command === "shopt") return this.shoptBuiltin(context, state);
    if (command === "enable") {
      const maxBuiltins = 4096;
      const checkpoint = () => { context.signal.throwIfAborted(); context.checkBudget?.(); };
      checkpoint();
      const extensions = state.extensions?.builtins;
      let count = extensions?.size ?? 0;
      if (count > maxBuiltins) throw new RangeError("enable builtin limit exceeded");
      // Count the union by probing only the fixed shell inventory, before copying.
      for (const name of shellBuiltinNames) {
        checkpoint();
        if (!extensions?.has(name)) count++;
        if (count > maxBuiltins) throw new RangeError("enable builtin limit exceeded");
      }
      let builtins = shellBuiltinNames;
      // The Set owns reference slots and bookkeeping; the names remain borrowed.
      const release = count > shellBuiltinNames.size ? context.memoryBudget?.reserve(64 + count * 32) : undefined;
      try {
        if (count > shellBuiltinNames.size) {
          builtins = new Set(shellBuiltinNames);
          for (const name of extensions!.keys()) {
            checkpoint();
            builtins.add(name);
          }
        }
        return (await createEnableCommand({
          builtins,
          disabled: state.disabledBuiltins ??= new Set(),
          limits: { maxBuiltins, maxArgumentBytes: this.budget.limits.maxExpansionBytes, maxOutputBytes: this.budget.limits.maxOutputBytes },
        }).execute(context)).exitCode;
      } finally { release?.(); }
    }
    if (command === "caller") {
      const frames = state.callerFrames?.length ? state.callerFrames
        : state.callerTopLevel ? [{ line: 0, file: "NULL" }] : [];
      return (await createCallerCommand({ frames, limits: {
        maxArgumentBytes: this.budget.limits.maxExpansionBytes, maxOutputBytes: this.budget.limits.maxExpansionBytes,
      } }).execute(context)).exitCode;
    }
    if (command === "print") {
      let noNewline = false;
      let i = 0;
      while (i < args.length && args[i]!.startsWith("-") && args[i] !== "-") {
        const opt = args[i]!;
        if (opt === "--") { i++; break; }
        for (const ch of opt.slice(1)) {
          if (ch === "n") noNewline = true;
        }
        i++;
      }
      await writeText(stdout, args.slice(i).join(" ") + (noNewline ? "" : "\n"));
      return 0;
    }
    if (command === "functions") {
      for (const [fnName, fnBody] of [...state.functions.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
        await writeText(stdout, functionDisplay(fnName, fnBody));
      }
      return 0;
    }
    if (command === "setopt" || command === "unsetopt") {
      return 0;
    }
    if (command === "alias" || command === "unalias") {
      if (command === "alias" && context.args[0] === "-L") {
        context = { ...context, args: ["-p", ...context.args.slice(1)] };
      }
      const table = (stateMonitor(state)?.raw ?? state).aliases;
      if (!table || sharedAliases.has(table)) state.aliases = new Map(table);
      const aliases = state.aliases!;
      const limits = { maxArgumentBytes: this.budget.limits.maxExpansionBytes, maxAliasBytes: this.budget.limits.maxExpansionBytes };
      const definition = command === "alias" ? createAliasCommand({ aliases, limits, posix: !!state.posix }) : createUnaliasCommand({ aliases, limits });
      return (await definition.execute(context)).exitCode;
    }
    if (command === "let") return this.letBuiltin(context, state, assignments);
    if (command === "mapfile" || command === "readarray") return this.mapfileBuiltin(context, state, assignments);
    if (command === "getopts") return this.getoptsBuiltin(context, state, assignments);
    if (command === "pushd" || command === "dirs" || command === "popd") return this.directoryStackBuiltin(context, state, diagnose);
    if (command === "pwd") {
      let physical = !!state.physical;
      for (const arg of args) {
        if (arg === "--" || !arg.startsWith("-") || arg === "-") break;
        if (arg === "--help") { await writeText(stdout, pwdBuiltinHelp); return 2; }
        for (const flag of arg.slice(1)) {
          if (flag !== "L" && flag !== "P") {
            await this.diagnostic(context, `pwd: -${flag}: invalid option`);
            await writeDiagnostic(stderr, "pwd: usage: pwd [-LP]\n");
            return 2;
          }
          physical = flag === "P";
        }
      }
      let path = state.logicalCwd ?? state.cwd;
      if (physical) {
        try {
          const directory = this.directoryReferences.get(stateMonitor(state)?.raw ?? state);
          path = directory?.physical && directory.path === state.cwd
            ? state.cwd
            : await realpathFusePath(this.fs, state.cwd, { signal: this.signal });
        }
        catch (error) {
          this.signal.throwIfAborted();
          if (!(error instanceof FsError) || error.code !== "ENOENT") throw error;
          await writeDiagnostic(stderr, "pwd: error retrieving current directory: getcwd: cannot access parent directories: No such file or directory\n", this.signal);
          return 1;
        }
      }
      await writeText(stdout, `${path}\n`);
      return 0;
    }
    if (command === "cd") return this.changeDirectory(context, state, args, diagnose, undefined, assignments);
    if (command === "set") {
      if (state.profile === "bash" && args.length) {
        const special = state.posix && !suppressSpecial && !context.execution?.ignoreErrexit;
        const status = await this.setOptions(context, state);
        // Enabling or disabling POSIX mode in this call does not make its error fatal.
        if (special && state.posix && status === 2) throw new Flow("exit", status);
        return status;
      }
      let index = 0;
      let positionals = false;
      while (index < args.length) {
        const option = args[index]!;
        if (option === "--") { index++; positionals = true; break; }
        if (option === "-") { index++; positionals = index < args.length; break; }
        const flags = /^[-+]([eu]*o|[eu]+)$/u.exec(option)?.[1];
        const named = flags?.endsWith("o");
        const name = named ? args[index + 1] : undefined;
        if (flags && (!named || name === "pipefail" || name === "errexit" || name === "nounset")) {
          const enabled = option.startsWith("-");
          for (const flag of flags) {
            if (flag === "e" || flag === "o" && name === "errexit") state.errexit = enabled;
            else if (flag === "u" || flag === "o" && name === "nounset") state.nounset = enabled;
            else if (flag === "o" && name === "pipefail") state.pipefail = enabled;
          }
          index += named ? 2 : 1;
          continue;
        }
        if (/^[+-]/u.test(option)) {
          await writeDiagnostic(stderr, "set: unsupported shell option; supported forms are +/- e/u clusters, -- arguments and terminal o with pipefail, errexit, nounset or xtrace\n");
          if (state.profile === "sh" && suppressSpecial) return 2;
          throw new Flow("exit", 2);
        }
        positionals = true;
        break;
      }
      if (positionals) { this.replacePositionals(state, getCommandArguments(context).values.slice(index)); state.positionalSetVersion = (state.positionalSetVersion ?? 0) + 1; }
      if (args.length) return 0;
      return this.printShellState(context, state);
    }
    if (command === "shift") {
      if (args[0] === "--help") {
        await writeText(stdout, [
          "shift: shift [n]",
          "    Shift positional parameters.",
          "    ",
          "    Rename the positional parameters $N+1,$N+2 ... to $1,$2 ...  If N is",
          "    not given, it is assumed to be 1.",
          "    ",
          "    Exit Status:",
          "    Returns success unless N is negative or greater than $#.",
          "",
        ].join("\n"));
        return 2;
      }
      const offset = args[0] === "--" ? 1 : 0;
      const operand = args[offset];
      const value = operand === undefined ? 1n : await signedLong(operand, this.budget, this.signal);
      if (value === undefined || value === "overflow") {
        await writeDiagnostic(stderr, `${context.scriptName ?? "shell"}: line ${context.diagnosticLine ?? 1}: shift: ${operand}: numeric argument required\n`);
        if (!suppressSpecial && !context.execution?.ignoreErrexit
          && (state.profile === "sh" || state.variables.POSIXLY_CORRECT !== undefined)) throw completedExit(2);
        return 2;
      }
      const count = Number(value);
      if (args.length - offset > 1) {
        await writeDiagnostic(stderr, `${context.scriptName ?? "shell"}: line ${context.diagnosticLine ?? 1}: shift: too many arguments\n`);
        throw completedExit(1);
      }
      if (count < 0) {
        await writeDiagnostic(stderr, `${context.scriptName ?? "shell"}: line ${context.diagnosticLine ?? 1}: shift: ${operand}: shift count out of range\n`);
        return 1;
      }
      if (count > state.positional.length - (state.positionalOffset ?? 0)) {
        if (state.shift_verbose) await writeDiagnostic(stderr, `${context.scriptName ?? "shell"}: line ${context.diagnosticLine ?? 1}: shift: ${operand === undefined ? "" : `${operand}: `}shift count out of range\n`);
        return 1;
      }
      if (count === 0) return 0;
      const consumed = (state.positionalOffset ?? 0) + count;
      // Geometric compaction bounds total copying across repeated shifts by O(n).
      // Retain the old vector and its accounting until replacement succeeds.
      if (consumed * 2 >= state.positional.length) this.replacePositionals(state, this.positionalValues(state, count));
      else state.positionalOffset = consumed;
      return 0;
    }
    if (command === "export" || command === "local" || command === "readonly" || command === "declare") {
      let associativeDeclaration = false;
      const enabled = new Set<string>();
      const disabled = new Set<string>();
      const declarationArgs = [...args];
      let indexedLocal = false;
      let namerefDeclaration = false;
      const readonlySyntax = state.extensions?.syntax.indexedDeclarations?.includes("readonly") === true
        || command === "readonly" && args.some(arg => arg.startsWith("-") && (arg.includes("a") || arg.includes("A")));
      let indexedReadonly = false;
      let functionReadonly = false;
      if (command === "export") {
        while (declarationArgs[0]?.startsWith("-") && declarationArgs[0] !== "-") {
          const option = declarationArgs.shift()!;
          if (option === "--") break;
          for (const flag of option.slice(1)) {
            if (!"fnp".includes(flag)) {
              await this.diagnostic(context, `export: -${flag}: invalid option`);
              await writeText(stderr, "export: usage: export [-fn] [name[=value] ...] or export -p\n");
              return 2;
            }
            enabled.add(flag);
          }
        }
        if (enabled.has("f")) {
          let status = 0;
          if (!declarationArgs.length) {
            const output = this.bufferedFileOutput(context);
            try {
              for (const name of [...state.exportedFunctions ?? []].sort()) {
                this.signal.throwIfAborted();
                const body = state.functions.get(name);
                if (!body) continue;
                await writeText(output ?? stdout, functionDisplay(name, body));
                await writeText(output ?? stdout, `declare -fx ${name}\n`);
              }
            } finally {
              if (!this.signal.aborted) await output?.flush();
            }
          }
          for (const name of declarationArgs) {
            if (!state.functions.has(name)) {
              await this.diagnostic(context, `export: ${name}: not a function`);
              status = 1;
            } else if (enabled.has("n")) state.exportedFunctions?.delete(name);
            else (state.exportedFunctions ??= new Set()).add(name);
          }
          return status;
        }
      }
      if (command === "declare" || command === "local") {
        while (declarationArgs[0]?.startsWith("-") || declarationArgs[0]?.startsWith("+")) {
          if (command === "local" && declarationArgs[0] === "-") break;
          const option = declarationArgs.shift()!;
          if (option === "--") break;
          for (const flag of option.slice(1)) {
            if (!(command === "local" ? "AailunxrtIp" : "AailunxrgIfFtp").includes(flag)) { await this.diagnostic(context, `${context.command}: ${option}: invalid option`); return 2; }
            (option[0] === "-" ? enabled : disabled).add(flag);
          }
        }
        associativeDeclaration = enabled.has("A");
        indexedLocal = associativeDeclaration || enabled.has("a");
        namerefDeclaration = enabled.has("n");
        if (enabled.has("f") || enabled.has("F")) {
          const output = this.bufferedFileOutput(context);
          try {
            let status = 0;
            const names = declarationArgs.length ? declarationArgs : [...state.functions.keys()].sort();
            for (const name of names) {
              this.signal.throwIfAborted();
              const body = state.functions.get(name);
              if (!body) { status = 1; continue; }
              if (declarationArgs.length && (enabled.has("t") || disabled.has("t"))) {
                if (disabled.has("t")) state.tracedFunctions?.delete(name);
                else (state.tracedFunctions ??= new Set()).add(name);
                continue;
              }
              await writeText(output ?? stdout, enabled.has("F") ? `${name}\n` : functionDisplay(name, body));
            }
            return status;
          } finally {
            if (!this.signal.aborted) await output?.flush();
          }
        }
      }
      if (command === "local") {
        if (enabled.has("n") && (enabled.has("i") || indexedLocal)) {
          await this.diagnostic(context, "local: combined nameref attributes are unsupported");
          return 2;
        }
      }
      if (command === "readonly") {
        while (declarationArgs[0]?.startsWith("-")) {
          const option = declarationArgs.shift()!;
          if (option === "--") break;
          if (!readonlySyntax && [...option.slice(1)].some(flag => flag !== "f" && flag !== "p")) {
            await writeDiagnostic(stderr, `readonly: ${option}: unsupported option\n`);
            return 2;
          }
          if (option === "-") { declarationArgs.unshift(option); break; }
          for (const flag of option.slice(1)) {
            if (flag === "f") functionReadonly = true;
            else if (flag === "p") continue;
            else if ((flag === "a" || flag === "A") && readonlySyntax) {
              indexedReadonly = true;
              if (flag === "A") associativeDeclaration = true;
            }
            else {
              await this.diagnostic(context, `readonly: -${flag}: invalid option`);
              await writeText(stderr, "readonly: usage: readonly [-aAf] [name[=value] ...] or readonly -p\n");
              return 2;
            }
          }
        }
        if (functionReadonly) {
          const output = !declarationArgs.length ? this.bufferedFileOutput(context) : undefined;
          try {
            let status = 0;
            const names = declarationArgs.length ? declarationArgs : [...state.readonlyFunctions ?? []].sort();
            for (const name of names) {
              this.signal.throwIfAborted();
              const body = state.functions.get(name);
              if (!body) {
                await this.diagnostic(context, `readonly: ${name}: not a function`);
                status = 1;
                continue;
              }
              if (!declarationArgs.length) {
                await writeText(output ?? stdout, functionDisplay(name, body));
                await writeText(output ?? stdout, `declare -fr ${name}\n`);
              } else {
                state.readonlyFunctions ??= new Set();
                state.readonlyFunctions.add(name);
              }
            }
            return status;
          } finally {
            if (!this.signal.aborted) await output?.flush();
          }
        }
      }
      const inheritLocal = enabled.has("I") || !!state.localvar_inherit;
      const locals = command === "declare" && enabled.has("g") ? undefined : state.locals.at(-1);
      const localDeclaration = command === "local" || command === "declare" && locals !== undefined;
      if (command === "local" && !locals) { await writeDiagnostic(stderr, "local: not in a function\n"); return 1; }
      const attributeListing = !declarationArgs.length && (command === "readonly" || command === "export");
      const exportNamesOnly = state.profile === "zsh" && context.command === "typeset"
        && !declarationArgs.length && !enabled.size && disabled.size === 1 && disabled.has("x");
      const filters = [...enabled].filter(flag => "inrtxlu".includes(flag));
      if ((command === "declare" || command === "local") && (enabled.has("p") || disabled.has("p") || !declarationArgs.length && (command === "local" || indexedLocal || filters.length > 0)) || attributeListing || exportNamesOnly) {
        const allocation = this.budget.values.scope();
        const output = this.bufferedFileOutput(context);
        const stdout = output ?? context.stdout;
        try {
          let status = 0;
          const selected = command === "readonly" ? state.readonlyVariables : state.exported;
          if (attributeListing || exportNamesOnly) allocation.reserve((selected?.size ?? 0) * 32, selected?.size ?? 0);
          let names: string[];
          if (attributeListing || exportNamesOnly) names = [...selected ?? []];
          else if (declarationArgs.length) names = declarationArgs;
          else if (command === "local") names = [...locals!.keys()];
          else if (indexedLocal) {
            names = [];
            for (const [name, { binding }] of arrayStore(state)?.bindings ?? []) {
              if (enabled.has("a") && binding.associative || enabled.has("A") && !binding.associative) continue;
              names.push(name);
            }
          } else names = [...new Set([...Object.keys(state.variables), ...state.variableAttributes?.keys() ?? [], ...state.exported, ...state.readonlyVariables ?? [], ...arrayStore(state)?.bindings.keys() ?? []])];
          for (const name of declarationArgs.length ? names : names.sort()) {
            this.signal.throwIfAborted();
            if (exportNamesOnly) {
              await writeText(stdout, `${name}\n`);
              continue;
            }
            const binding = arrayStore(state)?.get(name);
            if (!binding && !Object.hasOwn(state.variables, name) && !(command === "local" ? locals?.has(name) : state.locals.some(frame => frame.has(name))) && !state.variableAttributes?.has(name) && !state.exported.has(name) && !state.readonlyVariables?.has(name)) {
              await output?.flush();
              await this.diagnostic(context, `${context.command}: ${name}: not found`);
              status = 1;
              continue;
            }
            const attributes = state.variableAttributes?.get(name) ?? "";
            const flags = [..."aAinrtxlu"].filter(flag => flag === "a" ? binding && !binding.associative : flag === "A" ? binding?.associative : flag === "r" ? state.readonlyVariables?.has(name) : flag === "x" ? state.exported.has(name) : attributes.includes(flag)).join("");
            if (!declarationArgs.length && (indexedReadonly && (!binding || binding.associative !== associativeDeclaration)
              || !attributeListing && command !== "local" && (enabled.has("a") && !flags.includes("a") || enabled.has("A") && !flags.includes("A")
                || filters.length > 0 && !filters.some(flag => flags.includes(flag))))) continue;
            const header = attributeListing && state.profile === "sh"
              ? `${command}${binding ? binding.associative ? " -A" : " -a" : ""}`
              : `declare ${flags ? `-${flags}` : "--"}`;
            await writeText(stdout, `${header} ${name}`);
            if (binding?.assigned) {
              if (attributeListing) allocation.reserve(binding.values.size * 16, binding.values.size);
              binding.retain();
              try {
                await writeText(stdout, "=(");
                let first = true;
                for (const index of [...binding.values.keys()].sort((left, right) => left < right ? -1 : left > right ? 1 : 0)) {
                  await writeText(stdout, first ? "[" : " [");
                  if (binding.associative) await this.printDeclarationValue(binding.keys.get(binding.keyByIndex.get(index)!)!.text.shellValue, state, stdout, "key");
                  else await writeText(stdout, String(index));
                  await writeText(stdout, "]=");
                  if (binding.getValue(index) !== undefined) await this.printDeclarationValue(binding.getValue(index)!, state, stdout);
                  first = false;
                }
                await writeText(stdout, binding.associative && !first ? " )" : ")");
              } finally { await binding.release(); }
            } else if (!binding && Object.hasOwn(state.variables, name)) {
              await writeText(stdout, "=");
              await this.printDeclarationValue(stateMonitor(state)?.values.get(name, state.variables[name]!) ?? state.variables[name]!, state, stdout);
            }
            await writeText(stdout, "\n");
          }
          return status;
        } finally {
          try { if (!this.signal.aborted) await output?.flush(); }
          finally { allocation.close(); }
        }
      }
      if (!declarationArgs.length) return this.printShellState(context, state);
      let status = 0;
      const declarationValues = getCommandArguments(context).values;
      const declarationOffset = args.length - declarationArgs.length;
      for (let declarationIndex = 0; declarationIndex < declarationArgs.length; declarationIndex++) {
        const arg = declarationArgs[declarationIndex]!;
        if (command === "local" && arg === "-") {
          state.localSetOptions = new Map([
            ...[...shellOptions(state, true)].map(([name, option]): [string, boolean] => [name, option.enabled]),
            // Bash local - also saves these flags, but not other shopt options.
            ["inherit_errexit", !!state.inherit_errexit],
            ["expand_aliases", !!state.expand_aliases],
          ]);
          continue;
        }
        const match = /^([a-zA-Z_][a-zA-Z_0-9]*)(?:\+?=(.*))?$/su.exec(arg);
        const indexed = !match && (command === "declare" || command === "local")
          ? parseIndexedDeclaration(arg, this.budget.parsing, byteLocale(state.variables), state.depth, state.extensions?.syntax, !!state.extglob) : undefined;
        if (!match && !indexed) { await this.diagnostic(context, `${command}: \`${arg}': not a valid identifier`); status = 1; continue; }
        const name = indexed?.name ?? match![1]!;
        if (localDeclaration && name === "BASH_SOURCE") {
          // Call frames own this stack; rejecting a local must not discard the source line.
          const compound = context[declarationArrays]?.get(declarationOffset + declarationIndex);
          if (compound?.kind === "compound") {
            for (const entry of compound.entries) {
              await this.valueWord(compoundEntryWords.get(entry) ?? entry.value, state, context, true);
            }
            await this.diagnostic(context, `${state.functionNames![0]}: ${name}: variable may not be assigned value`);
          }
          await this.diagnostic(context, `${context.command}: ${name}: variable may not be assigned value`);
          status = 1;
          continue;
        }
        const valueOffset = indexed ? indexed.valueOffset : match![2] === undefined ? undefined : name.length + (arg[name.length] === "+" ? 2 : 1);
        const assignedText = valueOffset === undefined ? undefined : arg.slice(valueOffset);
        const builtinFrame = (command === "export" || command === "readonly") && assignedText !== undefined
          ? builtinAssignmentFrame(state, name) : undefined;
        if (builtinFrame) {
          const saved = builtinFrame.get(name)!;
          builtinFrame.delete(name);
          await restoreVariable(state, name, saved);
        }
        const globalBindings = command === "declare" && enabled.has("g")
          ? new Map<string, { frame: Map<string, SavedVariable>; visible: SavedVariable }>() : undefined;
        let visibleAssignment: ShellValue | undefined;
        let visibleAssignmentName = name;
        const declarationName = name;
        const append = indexed?.append ?? arg[name.length] === "+";
        try {
        if (globalBindings) {
          // Expose the oldest saved binding at every step of a global nameref
          // chain, then restore the visible locals after the declaration.
          const seen = new Set<string>();
          let globalName = declarationName;
          while (!seen.has(globalName)) {
            this.signal.throwIfAborted();
            seen.add(globalName);
            const frame = stateMonitor(state)!.globalVariableFrame(globalName);
            if (frame) {
              const visible = saveVariable(state, globalName);
              await this.prepareVariable(state, globalName, visible);
              globalBindings.set(globalName, { frame, visible });
              const global = frame.get(globalName)!;
              await restoreVariable(state, globalName, global);
              if (global.readOnly) { state.readonlyVariables ??= new Set(); state.readonlyVariables.add(globalName); }
            }
            // Element and compound assignments retain Bash's visible-target rules.
            if (namerefDeclaration || context[declarationArrays]?.has(declarationOffset + declarationIndex)
              || !state.variableAttributes?.get(globalName)?.includes("n")) break;
            const target = variableTarget(state.variables[globalName] ?? "");
            if (!target || target.subscript !== undefined) break;
            globalName = target.name;
          }
        }
        let name = declarationName;
        let removedReference: string | undefined;
        if (localDeclaration && disabled.has("n") && !namerefDeclaration && state.variableAttributes?.get(name)?.includes("n")) {
          const reference = this.findReferenceName(state, name) ?? name;
          if (variableTarget(reference)?.subscript !== undefined && !state.variableAttributes?.has(reference)) {
            let lastReference = name;
            while (state.variableAttributes?.get(state.variables[lastReference] ?? "")?.includes("n")) {
              lastReference = state.variables[lastReference]!;
            }
            // Bash keeps a current-function element nameref and declares a scalar
            // with the literal target spelling, leaving the array entry untouched.
            if (locals!.has(lastReference)) name = reference;
          }
        }
        if (command === "declare" && !localDeclaration && disabled.has("n") && !namerefDeclaration
          && state.variableAttributes?.get(name)?.includes("n") && state.variables[name]) {
          const reference = this.findReferenceName(state, name);
          if (reference === undefined) continue;
          const target = variableTarget(reference)!;
          if (state.readonlyVariables?.has(target.name) && assignedText !== undefined) {
            await this.diagnostic(context, `${context.command}: ${name}: readonly variable`); status = 1; continue;
          }
          // Apply the declaration to the target before removing the last nameref.
          removedReference = name;
          while (state.variableAttributes?.get(state.variables[removedReference] ?? "")?.includes("n")) {
            removedReference = state.variables[removedReference]!;
          }
          if (target.subscript === undefined) name = target.name;
        }
        const binding = arrayStore(state)?.get(name);
        if (binding && disabled.has(binding.associative ? "A" : "a")) {
          await this.diagnostic(context, `${context.command}: ${name}: cannot destroy array variables`);
          status = 1;
          continue;
        }
        const syntax = context[declarationArrays]?.get(declarationOffset + declarationIndex);
        let compound = syntax?.name === declarationName ? { ...syntax, name } : undefined;
        if (indexed && namerefDeclaration) {
          await this.diagnostic(context, `${command}: ${name}[${indexed.index.source ?? indexed.index.decimal}]: reference variable cannot be an array`); status = 1; continue;
        }
        const clearLocal = localDeclaration && !locals!.has(name) && !inheritLocal && !assignments.has(name)
          && !functionPrefixFrames.get((stateMonitor(state)?.raw ?? state).locals)?.some(frame => frame.get(name)?.functionPrefix);
        const reference = namerefDeclaration && assignedText !== undefined && append
          ? (clearLocal ? "" : state.variables[name] ?? "") + assignedText
          : assignedText ?? state.variables[name];
        if (namerefDeclaration && !compound && reference !== undefined && (reference === name || !variableTarget(reference))) {
          await this.diagnostic(context, `${command}: ${reference}: invalid name reference`); status = 1; continue;
        }
        const assignedValue = (): ShellValue => {
          const original = declarationValues[declarationOffset + declarationIndex]!;
          return typeof original === "string" ? assignedText! : shellValueFromBytes(shellValueBytes(original, context[valueScope]).subarray(shellValueByteLength(arg.slice(0, valueOffset!))), context[valueScope]);};
        // A new local may shadow a caller's readonly local, but never a readonly global.
        const callerLocal = state.readonlyVariables?.has(name) && localDeclaration && !locals!.has(name) && state.locals.some(frame => frame.has(name));
        const shadowReadonly = callerLocal && !inheritLocal;
        if (state.readonlyVariables?.has(name) && (assignedText !== undefined || localDeclaration)
          && !shadowReadonly && !(callerLocal && assignedText === undefined)) {
          const provenance = readonlySyntax && (command === "readonly" && indexedReadonly || command === "local" && indexedLocal) ? `${command}: ` : "";
          await this.diagnostic(context, `${provenance}${name}: readonly variable`); status = 1; continue;
        }
        if (disabled.has("r") && !shadowReadonly) {
          const target = namerefDeclaration || disabled.has("n") && !removedReference || localDeclaration && !locals!.has(name)
            ? name : this.findReferenceName(state, name);
          if (target === undefined) continue;
          const targetName = variableTarget(target)!.name;
          if (state.readonlyVariables?.has(targetName)) {
            await this.diagnostic(context, `${context.command}: ${targetName}: readonly variable`); status = 1; continue;
          }
        }
        if (command === "readonly" && readonlySyntax && (indexedReadonly || assignedText?.startsWith("("))) {
          const assigned = assignedText !== undefined ? assignedValue() : undefined;
          const associative = indexedReadonly ? associativeDeclaration : undefined;
          if (assignedText?.startsWith("(")) {
            this.budget.source(shellValueByteLength(assigned!));
            const source = typeof assigned === "string" ? assigned : latin1Text(shellValueBytes(assigned!, context[valueScope]));
            const entries = parseCompoundArrayValue(source, byteLocale(state.variables), typeof assigned !== "string", state.extensions?.syntax, this.budget.parsing, !!state.extglob);
            await this.arrayAssignment({ kind: "compound", name, append, entries }, state, context, "readonly", "declaration", associative);
          } else if (assigned !== undefined) {
            await this.arrayAssignment({ kind: "element", name, append, index: { decimal: "0" }, value: {
              offset: 0, parts: [{ kind: "text", value: shellValueText(assigned), quoted: true, ...(typeof assigned === "string" ? {} : { byteValue: assigned }) }], } }, state, context, "readonly", "declaration", associative);
          } else if (!state.readonlyVariables?.has(name) && (associativeDeclaration || !arrayStore(state)?.get(name) && Object.hasOwn(state.variables, name))) {
            await this.arrayAssignment({ kind: "compound", name, append: true, entries: [] }, state, context, "readonly", "declaration", associative);
          } else {
            state.readonlyVariables ??= new Set();
            state.readonlyVariables.add(name);
          }
          const previous = assignments.get(name);
          if (previous && locals?.get(name) !== previous) previous.heldValue?.release();
          assignments.delete(name);
          continue;
        }
        if ((localDeclaration || command === "declare") && (indexedLocal || compound || indexed)) {
          if (!compound && (!indexed || indexedLocal) && assignedText?.startsWith("(") && assignedText.endsWith(")")) {
            const assigned = assignedValue();
            this.budget.source(shellValueByteLength(assigned));
            const source = typeof assigned === "string" ? assigned : latin1Text(shellValueBytes(assigned, context[valueScope]));
            const entries = parseCompoundArrayValue(source, byteLocale(state.variables), typeof assigned !== "string", state.extensions?.syntax, this.budget.parsing, !!state.extglob);
            compound = { kind: "compound", name, append, entries };
          }
          const referenceName = (!namerefDeclaration || compound) && !disabled.has("n") && (!localDeclaration || locals!.has(name))
            ? this.findReferenceName(state, name) ?? name : name;
          const target = variableTarget(referenceName)!;
          if (target.subscript !== undefined && (syntax || indexed || !indexedLocal)) {
            await this.diagnostic(context, `\`${referenceName}': not a valid identifier`);
            throw completedExit(1);
          }
          // Type declarations promote the base; scalar initializers still select
          // the referenced element. Quoted compound values replace the base.
          const targetName = target.name;
          if (controlNames.has(targetName) && targetName !== "IFS" && targetName !== "OPTIND") throw new ArrayFailure("control binding cannot be indexed");
          const existingLocal = locals?.get(targetName);
          const current = arrayStore(state)?.get(targetName);
          const assignVisibleElement = !compound && globalBindings?.has(targetName)
            && (indexed || indexedLocal && !associativeDeclaration);
          if (indexedLocal && (!locals || existingLocal || inheritLocal) && current && current.associative !== associativeDeclaration) {
            // Inheritance establishes the local even when its requested type is
            // rejected. Retaining the caller makes subsequent writes copy-on-write.
            if (localDeclaration && !existingLocal) {
              const saved = assignments.get(targetName) ?? saveVariable(state, targetName);
              if (!typedSavedVariables.has(saved)) await this.prepareVariable(state, targetName, saved);
              locals!.set(targetName, saved);
              assignments.delete(targetName);
            }
            await this.diagnostic(context, `${context.command}: ${targetName}: indexed array: cannot convert array kind`);
            status = 1;
            continue;
          }
          if (state.readonlyVariables?.has(targetName) && !shadowReadonly) {
            await this.diagnostic(context, compound
              ? `${context.command}: ${name}: readonly variable`
              : `${context.command}: ${targetName}: indexed array: readonly binding`);
            status = 1;
            continue;
          }
          const saved = !locals || existingLocal ? undefined : assignments.get(targetName) ?? saveVariable(state, targetName);
          let operation: ArrayOwner | undefined;
          let holding: ReturnType<ArrayOwner["hold"]> | undefined;
          let shadow: IndexedBinding | undefined;
          let token: OwnedText | undefined;
          let assignedIndex: ArrayIndex | undefined;
          let preparedExisting = false;
          let preparedSaved = false;
          let published = false;
          let primaryPresent = false;
          let primary: unknown;
          try {
            if (existingLocal && !typedSavedVariables.has(existingLocal)) {
              preparedExisting = true;
              await this.prepareVariable(state, targetName, existingLocal, true);
            }
            if (saved && !typedSavedVariables.has(saved)) {
              preparedSaved = true;
              await this.prepareVariable(state, targetName, saved);
            }
            if (saved) {
              if (!inheritLocal) writableVariableAttributes(state).delete(targetName);
              else if (state.variableAttributes?.has(targetName)) writableVariableAttributes(state).set(targetName, state.variableAttributes.get(targetName)!.split("n").join(""));
            }
            // Compound assignment creates the array before the incompatible
            // nameref attribute is rejected. Existing namerefs write their target.
            this.declareAttributes(state, targetName,
              compound && namerefDeclaration ? new Set([...enabled].filter(flag => flag !== "n")) : enabled,
              new Set([...disabled, "n"]));
            if (compound) {
              if (saved) {
                // A prefix snapshot becomes a local snapshot here: restore its
                // readonly flag as well as its value when the function returns.
                const typed = typedSavedVariables.get(saved);
                if (typed?.scalarLegacy) typedSavedVariables.set(saved, { ...typed, scalarLegacy: false });
                locals!.set(targetName, saved);
                if (shadowReadonly) state.readonlyVariables?.delete(targetName);
              }
              const temporary = localDeclaration ? assignments.get(targetName) : undefined;
              // The local now owns the caller snapshot. Array publication must not
              // supersede that snapshot through the declaration's temporary overlay.
              if (temporary) assignments.delete(targetName);
              try {
                await this.arrayAssignment({ ...compound, name: targetName, append: compound.append && (!saved || inheritLocal) }, state, context, !temporary && enabled.has("r") ? "readonly" : undefined, saved && !inheritLocal ? "local" : "declaration", indexedLocal ? associativeDeclaration : undefined);
                // Bash evaluates the compound values in the temporary environment,
                // then leaves an empty typed local when that environment ends.
                if (temporary) await this.arrayAssignment({ kind: "compound", name: targetName, append: false, entries: [] }, state, context, enabled.has("r") ? "readonly" : undefined, "local", indexedLocal ? associativeDeclaration : undefined);
                published = true;
                assignments.delete(targetName);
              } finally {
                if (temporary && temporary !== saved) await this.discardVariable(temporary);
              }
            } else {
              const store = requireArrays(state);
              operation = ArrayOwner.create(store.owner.ledger, store.owner);
              holding = store.owner.hold();
              const watch = await store.watch(targetName, operation, this.signal);
              const tickets = operation.reserve({ generation: true, version: true, epoch: true, work: 8 });
              const prepared = await store.prepareName(targetName, operation, this.signal);
              const associative = indexedLocal ? associativeDeclaration : (!saved || inheritLocal) && current?.associative === true;
              // Indexed global declarations promote the global, then write the visible local.
              const assignElement = assignedText !== undefined && !assignVisibleElement;
              const elementIndex = indexed?.index ?? (assignElement && target.subscript !== undefined
                ? stringIndex(target.subscript, this.budget.parsing, parseArraySubscript(target.subscript, this.budget.parsing, byteLocale(state.variables), state.depth, false, state.extensions?.syntax, !!state.extglob)) : undefined);
              // Reasserting the type or attributes does not change existing elements.
              // BASH_SOURCE remains owned by call frames; an empty declaration must not hide it.
              if (saved || !current && targetName !== "BASH_SOURCE" || assignElement) {
                shadow = (!saved || inheritLocal) && current
                  ? assignElement && associative ? await current.copy(this.signal) : current.retain()
                  : IndexedBinding.create(store.owner, associative);
                if ((elementIndex || append) && assignElement && (!saved || inheritLocal) && !current && Object.hasOwn(state.variables, targetName)) {
                  const initial = stateMonitor(state)?.values.get(targetName, state.variables[targetName]!) ?? state.variables[targetName]!;
                  const index = associative ? (await shadow.keyIndex("0", operation, this.signal, true))! : 0;
                  const token = await textToken(shadow.owner, initial, this.signal);
                  try { shadow.insert(index, token); } catch (error) { token.release(); throw error; }
                }
                let assigned = assignElement ? assignedValue() : (!saved || inheritLocal) && !current && Object.hasOwn(state.variables, targetName) ? stateMonitor(state)?.values.get(targetName, state.variables[targetName]!) ?? state.variables[targetName] : undefined;
                if (assigned !== undefined) {
                  const index = elementIndex && assignElement ? (await this.arrayIndex(shadow, elementIndex, state, context, operation, true))!
                    : associative ? (await shadow.keyIndex("0", operation, this.signal, true))! : 0;
                  if (append && assignElement) {
                    const previous = shadow.getValue(index) ?? "";
                    assigned = state.variableAttributes?.get(targetName)?.includes("i")
                      ? concatShellValues([`(${shellValueText(previous) || "0"})+(`, assigned, ")"], context[valueScope])
                      : concatShellValues([previous, assigned], context[valueScope]);
                  }
                  token = await textToken(operation, !assignElement ? assigned : await this.attributeValue(state, targetName, assigned, context), this.signal);
                  assignedIndex = index;
                  if (shadow === current) {
                    await this.prepareArrayObservers(state, operation);
                    if (!watch.valid()) throw new ArrayFailure("stale binding");
                    // The store and this operation hold two references; preserve any other observers.
                    if (current.references > 2) {
                      shadow = await current.copy(this.signal);
                      await current.release();
                    }
                  }
                }
              }
              this.signal.throwIfAborted();
              if (state.readonlyVariables?.has(targetName) && !shadowReadonly) throw new ArrayFailure("readonly binding");
              if (!watch.valid()) throw new ArrayFailure("stale binding");
              let released: Promise<void> | undefined;
              if (shadow) {
                stateMonitor(state)!.publish(tickets, targetName, () => {
                  if (token) {
                    shadow!.insert(assignedIndex!, token);
                    token = undefined;
                  }
                  if (saved) locals!.set(targetName, saved);
                  if (shadowReadonly) state.readonlyVariables?.delete(targetName);
                  delete state.variables[targetName];
                  released = store.publish(targetName, shadow!, tickets, prepared);});
                shadow = undefined;
              }
              published = true;
              watch.close();
              await released;
              assignments.delete(targetName);
            }
          } catch (error) {
            primaryPresent = true;
            primary = error;
          } finally {
            const cleanup = async (action: () => void | Promise<void>): Promise<void> => {
              try { await action(); }
              catch (error) {
                if (primaryPresent) context[invocationScope].failures.push(error);
                else { primaryPresent = true; primary = error; }
              }};
            if (preparedSaved && saved && !locals!.has(targetName)) await cleanup(() => this.discardVariable(saved));
            if (preparedExisting && existingLocal && !published) await cleanup(() => this.discardVariable(existingLocal));
            await cleanup(() => token?.release());
            await cleanup(() => shadow?.release());
            await cleanup(() => operation?.close());
            await cleanup(() => holding?.release());
          }
          if (primaryPresent) throw primary;
          // Initializers read the caller; only the published local loses the live stack.
          if (localDeclaration && targetName === "DIRSTACK") state.dirstackDisabled = true;
          if (assignVisibleElement && assignedText !== undefined) {
            visibleAssignment = assignedValue();
            visibleAssignmentName = targetName;
          }
          if (targetName === "OPTIND") this.syncGetopts(state);
          if (enabled.has("x")) state.exported.add(targetName);
          if (disabled.has("x")) state.exported.delete(targetName);
          if (enabled.has("r")) { state.readonlyVariables ??= new Set(); state.readonlyVariables.add(targetName); }
          if (removedReference) writableVariableAttributes(state).set(removedReference, state.variableAttributes!.get(removedReference)!.split("n").join(""));
          if (compound && namerefDeclaration && targetName === name) {
            await this.diagnostic(context, `${command}: ${name}: reference variable cannot be an array`);
            status = 1;
          }
          continue;
        }
        if (localDeclaration && !locals!.has(name)) {
          const saved = assignments.get(name) ?? saveVariable(state, name);
          if (name === "PIPESTATUS" && arrayStore(state)?.get(name)) {
            await this.prepareVariable(state, name, saved);
            const store = requireArrays(state);
            const operation = ArrayOwner.create(store.owner.ledger, store.owner);
            const holding = store.owner.hold();
            try {
              const tickets = operation.reserve({ generation: true, version: true, epoch: true, work: 8 });
              const value = assignedText ?? "";
              await textToken(operation, value, this.signal);
              this.signal.throwIfAborted();
              if (state.readonlyVariables?.has(name) && !shadowReadonly) throw new ArrayFailure("readonly binding");
              if (!typedSavedVariables.get(saved)!.watch.valid()) throw new ArrayFailure("stale binding");
              let released: Promise<void> | undefined;
              stateMonitor(state)!.publish(tickets, name, () => {
                locals!.set(name, saved);
                if (shadowReadonly) state.readonlyVariables?.delete(name);
                released = store.remove(name, tickets);
                state.variables[name] = value;});
              await released;
            } finally { try { await operation.close(); } finally { holding.release(); } }
            assignments.delete(name);
            continue;
          }
          if (arrayStore(state)?.get(name)) {
            await this.prepareVariable(state, name, saved);
            const store = requireArrays(state);
            const operation = ArrayOwner.create(store.owner.ledger, store.owner);
            const holding = store.owner.hold();
            let shadow: IndexedBinding | undefined;
            try {
              const tickets = operation.reserve({ generation: true, version: true, epoch: true, work: 8 });
              // Saved locals retain the caller's binding; writes already isolate shared bindings.
              if (inheritLocal) shadow = store.get(name)!.retain();
              this.signal.throwIfAborted();
              if (state.readonlyVariables?.has(name) && !shadowReadonly) throw new ArrayFailure("readonly binding");
              if (!typedSavedVariables.get(saved)!.watch.valid()) throw new ArrayFailure("stale binding");
              let released: Promise<void> | undefined;
              stateMonitor(state)!.publish(tickets, name, () => {
                locals!.set(name, saved);
                if (shadowReadonly) state.readonlyVariables?.delete(name);
                released = shadow ? store.publish(name, shadow, tickets) : store.remove(name, tickets);});
              shadow = undefined;
              await released;
            } finally { try { await shadow?.release(); await operation.close(); } finally { holding.release(); } }
          } else if (guestArrays(state)) await this.prepareVariable(state, name, saved);
          if (locals instanceof LocalVariables && !assignments.has(name) && !typedSavedVariables.has(saved)
            && saved.value === undefined && saved.attributes === undefined && !saved.exported && !saved.readOnly && !saved.getopts && saved.dirstackDisabled === undefined) {
            locals.setUnset(name);
          } else locals!.set(name, saved);
          if (name === "DIRSTACK") state.dirstackDisabled = true;
          if (shadowReadonly) state.readonlyVariables?.delete(name);
          if (!inheritLocal) writableVariableAttributes(state).delete(name);
          else if (state.variableAttributes?.has(name)) writableVariableAttributes(state).set(name, state.variableAttributes.get(name)!.split("n").join(""));
          // Function-call assignments remain visible through nested local declarations.
          if (clearLocal && (assignedText === undefined || append)) {
            if (name === "PIPESTATUS") state.variables[name] = "";
            else {
              delete state.variables[name];
              stateMonitor(state)?.values.invalidate(name);
            }
          }
        }
        if (namerefDeclaration && arrayStore(state)?.get(name)) {
          await this.diagnostic(context, `${command}: ${name}: reference variable cannot be an array`);
          status = 1;
          continue;
        }
        const attributeTarget = namerefDeclaration || disabled.has("n") && !removedReference ? name : this.findReferenceName(state, name);
        if (attributeTarget === undefined) continue;
        const attributeName = localDeclaration && name !== declarationName ? name : variableTarget(attributeTarget)!.name;
        const integerReference = namerefDeclaration && enabled.has("i") && assignedText !== undefined;
        const declared = Object.hasOwn(state.variables, name) || state.variableAttributes?.has(name);
        if (command === "declare" || command === "local") this.declareAttributes(state, attributeName,
          integerReference ? new Set([...enabled].filter(flag => flag !== "n")) : enabled, disabled);
        if (disabled.has("x")) state.exported.delete(attributeName);
        if (integerReference) {
          // Evaluate arithmetic effects, but an integer cannot name a reference target.
          // Keep existing attributes and values without introducing a new nameref.
          await this.attributeValue(state, name, assignedValue(), context, "assignment", append ? state.variables[name] : undefined);
          status = 1;
          if (!declared) { writableVariableAttributes(state).delete(name); continue; }
        } else if (assignedText !== undefined && arrayStore(state)?.get(name)) {
          // Bash applies global attributes here, but scalar-form assignment to a
          // hidden indexed array writes element zero of the visible local.
          if (globalBindings?.has(name) && !arrayStore(state)!.get(name)!.associative) {
            visibleAssignment = assignedValue();
            visibleAssignmentName = name;
          } else await this.arrayZero(state, name, context, async () => assignedValue(), append, command === "readonly");
        } else if (assignedText !== undefined) {
          if ((command === "declare" || command === "local") && enabled.has("n")) {
            let value = assignedValue();
            if (append) value = concatShellValues([stateMonitor(state)?.values.get(name, state.variables[name] ?? "") ?? state.variables[name] ?? "", value], context[valueScope]);
            publishVariable(state, name, enabled.has("u") || enabled.has("l")
              ? await this.transformValue(value, enabled.has("u") ? "U" : "L", state, context) : value);
          } else {
            let value = assignedValue();
            const target = this.referenceName(state, name);
            const element = state.variableAttributes?.has(target) ? { name: target } : variableTarget(target)!;
            if (element.subscript === undefined && arrayStore(state)?.get(target)) {
              if (globalBindings?.has(target) && !arrayStore(state)!.get(target)!.associative) {
                visibleAssignment = value;
                visibleAssignmentName = target;
              } else await this.arrayZero(state, target, context, async () => value, append, command === "readonly");
            } else if (element.subscript !== undefined && append) {
              await this.arrayAssignment({ kind: "element", name: element.name, append: true, index: stringIndex(element.subscript, this.budget.parsing, parseArraySubscript(element.subscript, this.budget.parsing, byteLocale(state.variables), state.depth, false, state.extensions?.syntax, !!state.extglob)), value: { offset: 0, parts: [{ kind: "text", value: shellValueText(value), quoted: true, ...(typeof value === "string" ? {} : { byteValue: value }) }] } }, state, context);
            } else {
              if (append) value = state.variableAttributes?.get(target)?.includes("i")
                ? concatShellValues([`(${state.variables[target] || "0"})+(`, shellValueByteLength(value) ? value : "0", ")"], context[valueScope])
                : concatShellValues([stateMonitor(state)?.values.get(target, state.variables[target] ?? "") ?? state.variables[target] ?? "", value], context[valueScope]);
              await this.assignVariable(state, name, value, context);
              if (command === "declare" && element.name === "BASH_SOURCE") status = 1;
            }
          }
        } else if (command === "local" || command === "declare") {
          if (name === "OPTIND") this.syncGetopts(state);
          if (name === "PATH") delete state.hashedCommands;
        }
        if (removedReference) writableVariableAttributes(state).set(removedReference, state.variableAttributes!.get(removedReference)!.split("n").join(""));
        if (command === "export" && !enabled.has("n") || enabled.has("x")) {
          state.exported.add(attributeName);
        }
        if (command === "export" && enabled.has("n")) {
          state.exported.delete(attributeName);
          // A bare name only unexports the temporary binding; keep the caller snapshot.
          if (assignedText === undefined) continue;
        }
        if (command === "readonly" && attributeTarget !== attributeName) {
          await this.diagnostic(context, `readonly: \`${attributeTarget}': not a valid identifier`);
        } else if (command === "readonly" || enabled.has("r")) {
          state.readonlyVariables ??= new Set();
          state.readonlyVariables.add(attributeName);
        }
        if (command !== "declare" || localDeclaration || enabled.has("x") || enabled.has("r")) {
          const previous = assignments.get(name);
          assignments.delete(name);
          if (previous && locals?.get(name) !== previous) {
            if (typedSavedVariables.get(previous)?.binding && !arrayStore(state)?.get(name)) {
              const monitor = stateMonitor(state)!;
              const value = monitor.values.scope.hold(monitor.values.get(name, state.variables[name] ?? ""));
              const exported = state.exported.has(name);
              const readOnly = state.readonlyVariables?.has(name);
              try {
                // Promote the scalar through the original array, retaining its other elements.
                await restoreVariable(state, name, previous);
                await this.assignVariable(state, name, value.value, context);
                if (exported) state.exported.add(name);
                else state.exported.delete(name);
                if (readOnly) { state.readonlyVariables ??= new Set(); state.readonlyVariables.add(name); }
              } finally { value.release(); }
            } else {
              try {
                if (previous.attributes && !previous.attributes.includes("n") && !arrayStore(state)?.get(name)) {
                  // Promotion keeps the caller's scalar conversion as well as the new value.
                  this.declareAttributes(state, name, new Set(previous.attributes), new Set());
                  const value = stateMonitor(state)?.values.get(name, state.variables[name] ?? "") ?? state.variables[name] ?? "";
                  publishVariable(state, name, await this.attributeValue(state, name, value, context));
                }
              } finally { await this.discardVariable(previous); }
            }
          }
        }
        } finally {
          if (globalBindings) for (const [globalName, { frame, visible }] of [...globalBindings].reverse()) {
            try {
              const global = saveVariable(state, globalName);
              await this.prepareVariable(state, globalName, global);
              frame.set(globalName, global);
            } finally {
              await restoreVariable(state, globalName, visible);
              if (visible.readOnly) { state.readonlyVariables ??= new Set(); state.readonlyVariables.add(globalName); }
            }
          }
          if (visibleAssignment !== undefined) {
            await this.arrayAssignment({ kind: "element", name: visibleAssignmentName, append, index: indexed?.index ?? { decimal: "0" }, value: {
              offset: 0, parts: [{ kind: "text", value: shellValueText(visibleAssignment), quoted: true,
                ...(typeof visibleAssignment === "string" ? {} : { byteValue: visibleAssignment }) }],
            } }, state, context, undefined, "declaration");
          }
        }
      }
      return status;
    }
    if (command === "unset") {
      let variables = false;
      let functions = false;
      let dereference = true;
      let offset = 0;
      let scanned = 0;
      while (args[offset]?.startsWith("-") && args[offset] !== "-") {
        const option = args[offset++]!;
        if (option === "--") break;
        for (let index = 1; index < option.length; index++) {
          if (++scanned % 1024 === 0) { this.budget.cpuCheckpoint(); await yieldTurn(this.signal); }
          const flag = option[index]!;
          if (flag === "v") variables = true;
          else if (flag === "f") functions = true;
          else if (flag === "n") dereference = false;
          else { await writeDiagnostic(stderr, `unset: -${flag}: invalid option\n`); return 2; }
        }
      }
      if (variables && functions) {
        await writeDiagnostic(stderr, "unset: cannot simultaneously unset a function and a variable\n");
        return 1;
      }
      let status = 0;
      for (let argument = offset; argument < args.length; argument++) {
        if ((argument - offset + 1) % 128 === 0) { this.budget.cpuCheckpoint(); await yieldTurn(this.signal); }
        let name = args[argument]!;
        const resolvedName = dereference && !functions ? this.findReferenceName(state, name) ?? name : name;
        const fallbackFunction = !variables && dereference && resolvedName !== "BASH_SOURCE" && hasShellFunction(state, name)
          && !Object.hasOwn(state.variables, resolvedName) && !arrayStore(state)?.get(resolvedName)
          && !state.exported.has(resolvedName) && !state.variableAttributes?.has(resolvedName)
          && !state.readonlyVariables?.has(resolvedName) && !state.locals.some(frame => frame.has(resolvedName));
        if (functions || fallbackFunction) {
          if (state.readonlyFunctions?.has(name)) {
            await this.diagnostic(context, `unset: ${name}: cannot unset: readonly function`);
            status = 1;
          } else {
            writableFunctions(state).delete(name);
            state.exportedFunctions?.delete(name);
            state.tracedFunctions?.delete(name);
          }
          continue;
        }
        name = resolvedName;
        const selected = /^([a-zA-Z_][a-zA-Z_0-9]*)\[(.*)\]$/su.exec(name);
        if (selected) {
          if (!dereference) continue;
          const base = this.referenceName(state, selected[1]!);
          const selector = selected[2]!;
          if (state.readonlyVariables?.has(base)) {
            await this.diagnostic(context, state.extensions?.syntax.indexedDeclarations?.includes("readonly") ? `unset: ${base}: cannot unset: readonly variable` : "indexed array: readonly binding");
            status = 1;
            continue;
          }
          if (base === "BASH_SOURCE") {
            await this.diagnostic(context, `unset: ${base}: cannot unset`);
            status = 1;
            continue;
          }
          const binding = arrayStore(state)?.get(base);
          // Unset locals retain their binding even after their value and attributes are gone.
          const scalar = !binding && (state.variables[base] !== undefined || state.variableAttributes?.has(base)
            || state.locals.some(frame => frame.has(base)));
          // A bare nameref operand has different status rules from an explicit subscript.
          const elementReference = !args[argument]!.includes("[");
          if (binding?.associative) {
            const original = getCommandArguments(context).values[argument]!;
            const raw = typeof original !== "string";
            const source = raw
              ? latin1Text(shellValueBytes(original, context[valueScope]).subarray(args[argument]!.indexOf("[") + 1, shellValueByteLength(original) - 1))
              : selector;
            let word: Word;
            try {
              word = parseArraySubscript(source, this.budget.parsing, byteLocale(state.variables), state.depth, raw, state.extensions?.syntax, !!state.extglob, true);
            } catch (error) {
              if (!(error instanceof ShellSyntaxError) || (!error.unclosedQuote && error.reason !== "Trailing escape")) throw error;
              if (variables) {
                await this.diagnostic(context, concatShellValues(["unset: `", original, "': not a valid identifier"], context[valueScope]));
                status = 1;
              }
              continue;
            }
            const index = await this.arrayIndex(binding, { decimal: selector, word }, state, context, binding.owner);
            if (index !== undefined) await this.unsetIndexed(state, base, index);
            continue;
          } else if (selector === "@" || selector === "*") {
            if (scalar) {
              if (elementReference) continue;
              await this.diagnostic(context, `unset: ${base}: not an array variable`);
              status = 1;
              continue;
            }
            await this.unsetIndexed(state, base, "members");
            continue;
          }
          else {
            if (!binding && !scalar) continue;
            let index: ArrayIndex | undefined;
            try { index = await this.arrayIndex(binding, { decimal: selector, source: selector }, state, context, requireArrays(state).owner); }
            catch (error) {
              this.signal.throwIfAborted();
              if (error instanceof ShellLimitError) throw error;
              if (elementReference && error instanceof NegativeArrayIndexFailure) {
                if (!scalar) await this.diagnostic(context, `unset: [${selector}]: bad array subscript`);
                continue;
              }
              await this.diagnostic(context, scalar && error instanceof NegativeArrayIndexFailure
                ? `unset: ${base}: not an array variable`
                : `unset: ${name}: bad array subscript`);
              status = 1; continue;
            }
            if (scalar && index !== 0) {
              if (elementReference) continue;
              await this.diagnostic(context, `unset: ${base}: not an array variable`);
              status = 1;
              continue;
            }
            if (index === undefined) { await this.diagnostic(context, "indexed array: index outside 0..9223372036854775807"); status = 1; continue; }
            if (!binding && index === 0) name = base;
            else {
              await this.unsetIndexed(state, base, index);
              continue;
            }
          }
        }
        if (!/^[a-zA-Z_][a-zA-Z_0-9]*$/u.test(name)) { await writeDiagnostic(stderr, `unset: ${name}: not a valid identifier\n`); status = 1; continue; }
        const resolved = dereference ? this.findReferenceName(state, name) ?? name : name;
        if (resolved === "BASH_SOURCE") {
          await this.diagnostic(context, `unset: ${args[argument]}: cannot unset`);
          status = 1;
          continue;
        }
        if (!dereference && !state.variableAttributes?.get(name)?.includes("n")) continue;
        if (state.readonlyVariables?.has(resolved)) { await this.diagnostic(context, `unset: ${resolved}: cannot unset: readonly variable`); status = 1; continue; }
        // Eval prefixes are removable environments, below any locals created
        // during eval. Removing one exposes its saved binding immediately.
        let evalFrame: Map<string, SavedVariable> | undefined;
        for (const frame of stateMonitor(state)!.overlayFrames()) {
          const saved = frame.get(resolved);
          if (!saved || saved.superseded) continue;
          if (saved.evalLocalDepth !== undefined && !state.locals.some((local, index) => index >= saved.evalLocalDepth! && local.has(resolved))) evalFrame = frame;
          break;
        }
        if (evalFrame) {
          const saved = evalFrame.get(resolved)!;
          evalFrame.delete(resolved);
          await restoreVariable(state, resolved, saved);
          continue;
        }
        // Unsetting a caller's local removes that binding entirely. A local in
        // the current frame, or any local with localvar_unset, stays hidden until return.
        let enclosingFrame: Map<string, SavedVariable> | undefined;
        if (!state.locals.at(-1)?.has(resolved)) {
          for (let index = state.locals.length - 2; index >= 0; index--) {
            if (state.locals[index]!.has(resolved)) {
              enclosingFrame = state.locals[index];
              break;
            }
          }
        }
        if (enclosingFrame && (!state.localvar_unset || enclosingFrame.get(resolved)!.functionPrefix)) {
          let saved = enclosingFrame.get(resolved)!;
          enclosingFrame.delete(resolved);
          const prefixFrame = state.locals[state.locals.indexOf(enclosingFrame) - 1];
          const prefix = prefixFrame?.get(resolved);
          if (prefix?.functionPrefix) {
            // An explicit local redeclares its function prefix in the same scope.
            prefixFrame!.delete(resolved);
            await this.discardVariable(saved);
            saved = prefix;
          }
          await restoreVariable(state, resolved, saved);
          // Unset rebinds the exposed OPTIND, including its cluster reset at 1.
          if (resolved === "OPTIND") this.syncGetopts(state);
          continue;
        }
        if (resolved === "PATH") state.pathUnset = true;
        if (arrayStore(state)?.get(resolved)) await this.unsetIndexed(state, resolved);
        else this.unsetVariable(state, resolved, false, dereference);
        if (state.profile === "sh") assignments.delete(resolved);
      }
      return status;
    }
    if (command === "read") {
      const names = [...args];
      let raw = false;
      let count: number | undefined;
      let exact = false;
      let delimiter: number | undefined;
      let array: string | undefined;
      let invalid = false;
      while (names[0]?.startsWith("-") && names[0] !== "--" && names[0] !== "-") {
        const option = names.shift()!;
        for (let index = 1; index < option.length; index++) {
          const flag = option[index];
          if (flag === "r") { raw = true; continue; }
          if (flag === "s" || flag === "e") continue;
          if (flag !== "n" && flag !== "N" && flag !== "d" && flag !== "a" && flag !== "p" && flag !== "u" && flag !== "i") { invalid = true; break; }
          if (flag === "N") exact = true;
          const value = option.slice(index + 1) || names.shift();
          if (value === undefined) invalid = true;
          else if (flag === "p" || flag === "i") { /* Consume terminal text without using it on non-terminal input. */ } else if (flag === "u") {
            const descriptor = value.trim();
            const digits = descriptor.startsWith("+") || descriptor.startsWith("-") ? descriptor.slice(1) : descriptor;
            if (!digits.length || [...digits].some(character => character !== "0")) invalid = true;
          } else if (flag === "a") array = value;
          else if (flag === "d") delimiter = new TextEncoder().encode(value)[0] ?? 0;
          else {
            let start = 0;
            let end = value.length;
            while (start < end && " \t\n\r\v\f".includes(value[start]!)) start++;
            while (end > start && " \t\n\r\v\f".includes(value[end - 1]!)) end--;
            if (value[start] === "+" || value[start] === "-") start++;
            let decimal = start < end;
            for (let digit = start; digit < end; digit++) {
              if (value[digit]! < "0" || value[digit]! > "9") { decimal = false; break; }
            }
            const parsed = Number(value);
            if (!decimal || !Number.isSafeInteger(parsed) || parsed < 0 || parsed > 2147483647) {
              if (exact || decimal && parsed > 2147483647) {
                const diagnosticIO: IO = context;
                await writeDiagnostic(stderr, `${diagnosticIO.scriptName ?? "shell"}: line ${diagnosticIO.diagnosticLine ?? 1}: read: ${value}: invalid ${/^[+-]?0[xX]/u.test(value) ? "hex " : ""}number\n`);
                return 1;
              }
              invalid = true;
            } else count = parsed;
          }
          break;
        }
        if (invalid) break;
      }
      if (names[0] === "--") names.shift();
      const invalidName = (array === undefined ? names : names.slice(0, 1)).find(name => !variableTarget(name));
      if (!invalid && invalidName !== undefined && invalidName === names[0]) {
        const diagnosticIO: IO = context;
        await writeDiagnostic(stderr, `${diagnosticIO.scriptName ?? "shell"}: line ${diagnosticIO.diagnosticLine ?? 1}: read: \`${invalidName}': not a valid identifier\n`);
        return 1;
      }
      if (invalid) {
        await writeDiagnostic(stderr, "read: invalid variable name or unsupported option\n");
        return 2;
      }
      const input = context.stdin instanceof ShellInput ? context.stdin : new ShellInput(context.stdin, this.budget, this.signal);
      const line = count === 0 && context.stdin === closedSource ? undefined
        : await input.line(raw, {
          ...(count === undefined ? {} : { count }), ...(delimiter === undefined ? {} : { delimiter }), byteCount: byteLocale(state.variables), exact, trackEscapes: array !== undefined || names.length > 0, });
      try {
      if (array !== undefined) {
        if (!isShellIdentifier(array)) {
          const diagnosticIO: IO = context;
          await writeDiagnostic(stderr, `${diagnosticIO.scriptName ?? "shell"}: line ${diagnosticIO.diagnosticLine ?? 1}: read: \`${array}': not a valid identifier\n`);
          return 1;
        }
        array = this.referenceName(state, array);
        if (!isShellIdentifier(array)) {
          await this.diagnostic(context, `read: \`${array}': not a valid identifier`);
          return 1;
        }
        if (protectedReadArrays.has(array)) return 1;
        if (state.readonlyVariables?.has(array)) { await this.diagnostic(context, `${array}: readonly variable`); return 1; }
        if (arrayStore(state)?.get(array)?.associative) {
          await this.diagnostic(context, `read: ${array}: not an indexed array`);
          return 1;
        }
        const writer = await this.incrementalIndexed(state, context, array, true);
        try {
          const separators = exact ? "" : stateMonitor(state)?.values.get("IFS", this.ifs(state) ?? " \t\n") ?? this.ifs(state) ?? " \t\n";
          const fields = await line?.fields(separators) ?? [];
          const ledger = requireArrays(state).owner.ledger;
          for (let index = 0; index < fields.length; index++) {
            const value = fields[index]!.value;
            if (!writer.trySetSync(index, value)) await writer.set(index, value);
            const pending = ledger.checkpoint(this.signal);
            if (pending) await pending;
          }
        } finally { await writer.close(); }
      } else if (!names.length) {
        if (state.readonlyVariables?.has("REPLY")) { await this.diagnostic(context, "REPLY: readonly variable"); return 2; }
        await this.writeVariable(state, "REPLY", line?.shellValue ?? "", context);
      } else {
        const separators = exact ? "" : stateMonitor(state)?.values.get("IFS", this.ifs(state) ?? " \t\n") ?? this.ifs(state) ?? " \t\n";
        const fields = await line?.fields(separators, names.length) ?? [];
        for (let index = 0; index < names.length; index++) {
          if (!variableTarget(names[index]!)) {
            const diagnosticIO: IO = context;
            await writeDiagnostic(stderr, `${diagnosticIO.scriptName ?? "shell"}: line ${diagnosticIO.diagnosticLine ?? 1}: read: \`${names[index]}': not a valid identifier\n`);
            return 1;
          }
          const reference = this.findReferenceName(state, names[index]!);
          if (reference === undefined) return 1;
          const target = variableTarget(reference)!;
          if (state.readonlyVariables?.has(target.name)) {
            const binding = arrayStore(state)?.get(target.name);
            if (target.subscript !== undefined && !binding?.associative) {
              await this.arrayIndex(binding, { decimal: target.subscript, source: target.subscript }, state, context, requireArrays(state).owner, true, binding?.maximum ?? (state.variables[target.name] === undefined ? -1 : 0));
            }
            await this.diagnostic(context, `${target.name}: readonly variable`);
            return index === names.length - 1 ? 1 : 2;
          }
          if (target.name === "BASH_SOURCE") {
            if (target.subscript !== undefined) {
              await this.arrayIndex(undefined, { decimal: target.subscript, source: target.subscript }, state, context, requireArrays(state).owner, true, (state.sourceNames?.length ?? 0) - 1);
            }
            return 1;
          }
          try {
            await this.assignVariable(state, names[index]!, fields[index]?.value ?? "", context, "read");
          } catch (error) {
            this.signal.throwIfAborted();
            if (!(error instanceof ArrayFailure) || error.message !== "indexed array: empty associative subscript") throw error;
            await this.diagnostic(context, `${target.name}[${target.subscript}]: bad array subscript`);
            return 1;
          }
        }
      }
      return line?.terminated ? 0 : 1;
      } finally { line?.release(); }
    }
    if (command === "exit" || command === "return") {
      const offset = args[0] === "--" ? 1 : 0;
      const operand = args[offset];
      const value = operand === undefined ? BigInt(state.status) : await signedLong(operand, this.budget, this.signal);
      if (value === undefined || value === "overflow") {
        await writeDiagnostic(stderr, `${command}: ${operand}: numeric argument required\n`);
      } else if (args.length - offset > 1) { await writeDiagnostic(stderr, `${command}: too many arguments\n`); throw completedExit(1); }
      if (command === "return" && state.functionDepth === 0 && !state.sourceDepth) { await writeDiagnostic(stderr, "return: can only `return' from a function or sourced script\n"); return 2; }
      if (value === undefined || value === "overflow") throw completedExit(2, command);
      const implicitStatus = command === "return" && state.extensions
        ? trapReturnStatuses.get(state.extensions) ?? state.status
        : command === "exit" && state.extensions?.exiting ? state.extensions.exitStatus ?? state.status : state.status;
      const status = operand === undefined ? implicitStatus : Number((value % 256n + 256n) % 256n);
      // Successful exit/return transfer control without replacing the preceding PIPESTATUS.
      throw new Flow(command, status, 1, state.status);
    }
    if (command === "break" || command === "continue") {
      if (args[0] === "--help") {
        await writeText(stdout, [
          `${command}: ${command} [n]`,
          ...(command === "break" ? [
            "    Exit for, while, or until loops.",
            "    ",
            "    Exit a FOR, WHILE or UNTIL loop.  If N is specified, break N enclosing",
            "    loops.",
          ] : [
            "    Resume for, while, or until loops.",
            "    ",
            "    Resumes the next iteration of the enclosing FOR, WHILE or UNTIL loop.",
            "    If N is specified, resumes the Nth enclosing loop.",
          ]),
          "    ",
          "    Exit Status:",
          "    The exit status is 0 unless N is not greater than or equal to 1.",
          "",
        ].join("\n"));
        return 2;
      }
      if (!state.loopDepth) {
        if ((state as { _subshellInLoop?: boolean })._subshellInLoop) throw completedExit(0, command, 1);
        await this.diagnostic(context, `${command}: only meaningful in a \`for', \`while', or \`until' loop`);
        return 0;
      }
      const offset = args[0] === "--" ? 1 : 0;
      const operand = args[offset];
      const count = operand === undefined ? 1n : await signedLong(operand, this.budget, this.signal);
      if (count === undefined || count === "overflow") {
        await writeDiagnostic(stderr, `${command}: ${operand}: numeric argument required\n`);
        throw completedExit(2, "exit");
      }
      const levels = Number(count);
      if (args.length - offset > 1) {
        await writeDiagnostic(stderr, `${context.scriptName ?? "shell"}: line ${context.diagnosticLine ?? 1}: ${command}: too many arguments\n`);
        throw completedExit(1);
      }
      if (levels < 1) {
        await this.diagnostic(context, `${command}: ${operand}: loop count out of range`);
        throw completedExit(1, "break", state.loopDepth);
      }
      throw completedExit(0, command, Math.min(levels, state.loopDepth));
    }
    return undefined;
  }
  async words(words: readonly Word[], state: State, io: IO, declaration = false): Promise<string[]> {
    return (await this.valueWords(words, state, io, declaration)).map(shellValueText);
  }
  private fastValueWords(_words: readonly Word[], _state: State, _io: IO, _declaration = false, _indexedDeclaration = false, _overrideDiagnosticLine?: number): ShellValue[] | undefined { return undefined; }
  private async valueWords(words: readonly Word[], state: State, io: IO, declaration = false, indexedDeclaration = false, compounds?: Map<number, ArrayAssignment>, argumentOffset = 1): Promise<ShellValue[]> {
    const fields: ShellValue[] = [];
    let directories: GlobDirectoryCache | undefined;
    const discardDirectories = (): void => {
      if (!directories) return;
      for (const entries of directories.entries.values()) entries?.[Symbol.dispose]();
      directories.scope.close();
      directories = undefined;
    };
    try {
    for (const word of words) {
      const assignment = indexedDeclaration ? getArrayAssignment(word) : undefined;
      const literal = !assignment && word.parts.every(part => part.kind === "text");
      // Substitutions and assignments can change the filesystem before the next glob.
      if (!literal) discardDirectories();
      if (assignment) {
        if (compounds) {
          let associative: boolean | undefined;
          let inheritLocal = !!state.localvar_inherit;
          let global = false;
          for (let index = argumentOffset; index < fields.length; index++) {
            const option = shellValueText(fields[index]!);
            if ((!option.startsWith("-") && !option.startsWith("+")) || option === "--") break;
            if (option.startsWith("+")) continue;
            if (option.includes("I")) inheritLocal = true;
            if (option.includes("g")) global = true;
            if (option.includes("A")) associative = true;
            else if (option.includes("a") && associative === undefined) associative = false;
          }
          const name = this.findReferenceName(state, assignment.name) ?? assignment.name;
          const current = arrayStore(state)?.get(name);
          // Direct compound initializers fail during expansion, before any
          // declaration operands run. Function declarations remain recoverable.
          if (state.functionDepth === 0 && associative !== undefined && current && current.associative !== associative) {
            throw new FatalCommandFailure(`${name}: cannot convert ${current.associative ? "associative to indexed" : "indexed to associative"} array`, 1);
          }
          if (fields[argumentOffset - 1] === "local" && state.locals.length === 0) {
            // Without a function frame, compound writes happen during expansion
            // before local rejects the call; ordinary scalar operands stay unpublished.
            if (variableTarget(name)!.subscript !== undefined) throw new ExpansionFailure(`\`${name}': not a valid identifier`);
            await this.arrayAssignment({ ...assignment, name }, state, io, undefined, "declaration", associative);
          } else if (assignment.kind === "compound") {
            // Expand in operand order, before scalar declarations publish values.
            // Retain fields as literal words so publication cannot split or replay them.
            const operation = this.arrayExpansionOwner(state, io);
            const locals = global ? undefined : state.locals.at(-1);
            const newLocal = locals && !locals.has(name) && !inheritLocal;
            const pairs = (associative ?? (!newLocal && current?.associative)) && assignment.entries.length > 0 && !assignment.entries[0]!.index;
            const expanded = await this.expandCompoundEntries(assignment, state, io, operation, !!pairs);
            const entries: import("./arrays/syntax.js").ArrayEntry[] = [];
            for (const { entry, fields } of expanded) {
              for (const value of entry.index ? [concatShellValues(fields, io[valueScope])] : fields) {
                operation.reserve({ metadata: 160, slots: 4, work: 4 });
                entries.push({ ...entry, value: { offset: entry.value.offset, parts: [{
                  kind: "text", value: shellValueText(value), quoted: true,
                  ...(typeof value === "string" ? {} : { byteValue: value }),
                }] } });
              }
            }
            compounds.set(fields.length - argumentOffset, { ...assignment, entries });
          } else compounds.set(fields.length - argumentOffset, assignment);
        } else {
          let associative: boolean | undefined;
          if (fields[argumentOffset - 1] === "readonly") {
            for (const field of fields.slice(argumentOffset)) {
              const option = shellValueText(field);
              if (!option.startsWith("-") || option === "--") break;
              if (option.includes("A")) associative = true;
              else if (option.includes("a") && associative === undefined) associative = false;
            }
          }
          await this.arrayAssignment(assignment, state, io, undefined, "declaration", associative);
        }
        fields.push(assignment.name);
      } else {
        const scalarAssignment = declaration || state.profile !== "sh" ? this.assignment(word) : undefined;
        // Indexed declaration operands are assignment words before expansion;
        // splitting here can turn part of their value into another declaration.
        const indexedAssignment = indexedDeclaration && word.spelling !== undefined
          ? parseIndexedDeclaration(word.spelling, this.budget.parsing, byteLocale(state.variables), state.depth, state.extensions?.syntax, !!state.extglob) : undefined;
        const split = !(declaration && scalarAssignment || indexedAssignment?.valueOffset !== undefined);
        const assignmentStart = scalarAssignment ? scalarAssignment.name.length + (scalarAssignment.append ? 2 : 1) : undefined;
        const fast = this.fastValueWord(word, state, io, split, false, false, true, assignmentStart);
        if (fast !== undefined) {
          if (1 > this.budget.limits.maxExpansionFields - fields.length) this.budget.fail("maxExpansionFields");
          fields.push(fast);
          continue;
        }
        if (split && state.braceexpand !== false) {
          const valScope = io[valueScope];
          const fastBrace = await tryFastExpandBraceRange(word, this.budget, valScope ? b => valScope.reserveBytes(b) : undefined, this.signal);
          if (fastBrace !== undefined) {
            if (fastBrace.length > this.budget.limits.maxExpansionFields - fields.length) this.budget.fail("maxExpansionFields");
            if (fields.length === 0 && words.length === 1) return fastBrace;
            for (let i = 0; i < fastBrace.length; i++) fields.push(fastBrace[i]!);
            continue;
          }
        }
        if (literal && split && !state.noglob) directories ??= {
          entries: new Map(), remainingBytes: Math.min(64 * 1024, this.budget.limits.maxExpansionBytes), scope: this.budget.values.scope(),
        };
        const values = await this.valueWord(word, state, io, split, false, false, false, undefined, false, true, assignmentStart, true, directories);
        if (values.length > this.budget.limits.maxExpansionFields - fields.length) this.budget.fail("maxExpansionFields");
        for (const value of values) fields.push(value);
      }
      if (fields.length > this.budget.limits.maxExpansionFields) this.budget.fail("maxExpansionFields");
    }
    return fields;
    } finally { discardDirectories(); }
  }
  async part(part: Exclude<WordPart, { kind: "text" }>, state: State, io: IO, hereString = false): Promise<string> {
    return shellValueText(await this.valuePart(part, state, io, hereString));
  }
  async *prefixNames(prefix: string, state: State): AsyncGenerator<string> {
    const allocation = this.budget.values.scope();
    const store = arrayStore(state);
    const holding = store?.owner.hold();
    const work: StringWork = { remaining: Math.min(Number.MAX_SAFE_INTEGER, this.budget.limits.maxExpansionBytes * 4 + 1024), signal: this.signal, exhausted: (): never => this.budget.fail("maxExpansionBytes") };
    try {
      allocation.reserveBytes(128);
      const names: string[] = [];
      const seen = new Set<string>();
      let bytes = 0;
      const collect = async (name: string): Promise<void> => {
        const scanned = await scanString(name, work);
        for (let index = 0; index < name.length; index++) {
          const pending = stringCheckpoint(work);
          if (pending) await pending;
          const code = name.charCodeAt(index);
          if (!(code === 95 || code >= 65 && code <= 90 || code >= 97 && code <= 122 || index > 0 && code >= 48 && code <= 57)) return;
        }
        if (names.length >= this.budget.limits.maxExpansionFields) this.budget.fail("maxExpansionFields");
        if (scanned.bytes > this.budget.limits.maxExpansionBytes - bytes) this.budget.fail("maxExpansionBytes");
        bytes += scanned.bytes;
        allocation.reserveBytes(name.length * 2 + 64);
        seen.add(name);
        names.push(name);
      };
      const consider = (name: string, assigned: boolean): Promise<void> | undefined => {
        const pending = stringCheckpoint(work, name.length + 1);
        if (!assigned || !name.startsWith(prefix) || seen.has(name)) return pending;
        return pending ? pending.then(() => collect(name)) : collect(name);
      };
      await consider("DIRSTACK", !state.dirstackDisabled);
      if (state.functionNames?.length) await consider("FUNCNAME", true);
      await consider("BASH_SOURCE", true);
      await consider("BASH_LINENO", true);
      for (const name of activeDynamicVariableNames(state)) await consider(name, true);
      for (const name of ["BASHPID", "BASH_SUBSHELL", "LINENO"]) await consider(name, true);
      for (const name in state.variables) if (Object.hasOwn(state.variables, name)) {
        const pending = consider(name, state.variables[name] !== undefined);
        if (pending) await pending;
      }
      if (store) for (const [name, entry] of store.bindings) {
        const pending = consider(name, entry.binding.assigned);
        if (pending) await pending;
      }
      for (const frame of state.locals) for (const [name, saved] of frame) {
        const pending = consider(name, saved.value !== undefined || typedSavedVariables.get(saved)?.binding?.assigned === true);
        if (pending) await pending;
      }
      await sortExpansionStrings(names, work);
      for (const name of names) {
        const pending = stringCheckpoint(work);
        if (pending) await pending;
        yield name;
      }
    } finally { allocation.close(); holding?.release(); }
  }
  private parameterSubscript(part: WordPart, source: string, state: State): LiteralIndex {
    const locale = byteLocale(state.variables);
    const syntax = state.extensions?.syntax;
    const extglob = !!state.extglob;
    const cached = this.parameterSubscripts.get(part);
    if (cached && cached.index.source === source && cached.byteLocale === locale && cached.depth === state.depth
      && cached.syntax === syntax && cached.extglob === extglob) {
      this.budget.parsing.admit(cached.unitsCharged);
      return cached.index;
    }
    const before = this.budget.parsing.admittedUnits;
    const index = stringIndex(source, this.budget.parsing,
      parseArraySubscript(source, this.budget.parsing, locale, state.depth, false, syntax, extglob));
    // Retain only the last syntax at each expansion site, never its evaluated index.
    this.parameterSubscripts.set(part, { index, byteLocale: locale, depth: state.depth, syntax, extglob,
      unitsCharged: this.budget.parsing.admittedUnits - before });
    return index;
  }
  private async resolveParameter<T extends WordPart>(part: T, state: State, io: IO): Promise<T> {
    const original = part;
    if (part.kind === "variable" && part.indirect && state.variableAttributes?.get(part.name)?.includes("n")) {
      const reference = this.findReferenceName(state, part.name);
      if (reference === undefined) throw new ExpansionFailure(`${part.name}: invalid indirect expansion`, io.diagnosticLine ?? part.line);
      // Bash transforms an element nameref's value, but keeps its name for bare/default expansions.
      if (!(part.substring || part.transform || memberPatternOperators.includes(part.operator ?? "")) ||
          variableTarget(reference)?.subscript === undefined) return part;
      const resolved = { ...part, indirect: false };
      copyArraySelector(part, resolved);
      part = resolved;
    }
    if (part.kind === "variable" && part.indirect) {
      const referencePart: Extract<WordPart, { kind: "variable" }> = { kind: "variable", name: part.name, quoted: true, ...(part.line === undefined ? {} : { line: part.line }) };
      copyArraySelector(part, referencePart);
      const reference = await this.valuePart(referencePart, state, io);
      if (shellValueByteLength(reference) > this.budget.limits.maxExpansionBytes) this.budget.fail("maxExpansionBytes");
      const name = shellValueText(reference);
      const target = variableTarget(name);
      if (target && target.subscript !== undefined && target.subscript.length > 0) {
        const resolved = { ...part, name: target.name, nounsetName: `!${part.name}`, indirect: false, [indirectArrayTarget]: name };
        if (target.subscript === "@" || target.subscript === "*") {
          setArraySelector(resolved, { kind: "members", separator: target.subscript });
        } else {
          setArraySelector(resolved, { kind: "element", index: this.parameterSubscript(original, target.subscript, state) });
        }
        part = resolved;
      } else if (/^(?:[a-zA-Z_][a-zA-Z_0-9]*|[0-9]+|[?@*#$!_-])$/u.test(name)) {
        part = { ...part, name, indirect: false };
      } else {
        throw new ExpansionFailure(`${name || part.name}: invalid variable name`, io.diagnosticLine ?? part.line);
      }
    }
    if (part.kind === "variable" && !part.indirect && !part.prefixNames && !part.specialParameter && state.variableAttributes?.get(part.name)?.includes("n")) {
      const reference = this.findReferenceName(state, part.name);
      if (reference === undefined) return part;
      const target = state.variableAttributes?.has(reference) ? { name: reference } : variableTarget(reference)!;
      const selector = getArraySelector(part);
      // A further subscript looks up the element reference as an unset array name.
      const resolved = target.subscript !== undefined && selector
        ? { ...part, name: reference, [indirectArrayTarget]: reference }
        : { ...part, name: target.name };
      copyArraySelector(part, resolved);
      if (!selector && (target.subscript === "@" || target.subscript === "*")) {
        setArraySelector(resolved, { kind: "members", separator: target.subscript });
        if (part.transform && !["a", "A", "K", "k"].includes(part.transform)) {
          Object.assign(resolved, { [scalarNamerefTransform]: true });
        }
      } else if (!selector && target.subscript !== undefined) {
        setArraySelector(resolved, { kind: "element", index: this.parameterSubscript(original, target.subscript, state) });
        Object.assign(resolved, { [elementNameref]: true });
      }
      part = resolved;
    }
    if (part.kind === "variable" && part.name === "DIRSTACK" && !state.dirstackDisabled) {
      const cwd = state.logicalCwd ?? state.cwd;
      const stack = state.directoryStack;
      let binding = arrayStore(state)?.get(part.name);
      const synchronized = binding && synchronizedDirectoryStacks.get(binding);
      // Stack mutations replace the tail; binding versions cover in-place array writes.
      if (!synchronized || synchronized.cwd !== cwd || synchronized.stack !== stack || synchronized.version !== binding!.version) {
        const entries = [cwd, ...stack ? directoryStackEntries(stack) : []];
        if (!binding || binding.values.size !== entries.length || entries.some((entry, index) => binding!.get(index) !== entry)) {
          await this.arrayAssignment({ kind: "compound", name: part.name, append: false, entries: entries.map(value => ({ value: { offset: 0, parts: [{ kind: "text", value, quoted: true }] } })) }, state, io, undefined, "dynamic");
          binding = arrayStore(state)!.get(part.name)!;
        }
        synchronizedDirectoryStacks.set(binding, { cwd, stack, version: binding.version });
      }
    }
    const selector = getArraySelector(part);
    if (part.kind !== "variable" || selector?.kind !== "element" || selector.index.source === undefined) return part;
    const parameterName = `${part.name}[${selector.index.source}]`;
    const store = requireArrays(state);
    const binding = store.get(part.name);
    if (binding?.associative) {
      const word = selector.index.word ?? parseArraySubscript(selector.index.source, this.budget.parsing, byteLocale(state.variables), state.depth, false, state.extensions?.syntax, !!state.extglob);
      const fields = await this.valueWord(word, state, io, false);
      const value = concatShellValues(fields, io[valueScope]);
      const resolved = { ...part, [writtenArrayParameter]: parameterName };
      copyArraySelector(part, resolved);
      setArraySelector(resolved, { kind: "element", index: { decimal: shellValueText(value), word: { offset: word.offset, parts: [{ kind: "text", value: shellValueText(value), quoted: true, ...(typeof value === "string" ? {} : { byteValue: value }) }] } } });
      return resolved;
    }
    const length = binding ? undefined : this.presenceArrayLength(state, part.name);
    const maximum = binding?.maximum ?? (length ?? 0) - 1;
    const resolved = { ...part, [writtenArrayParameter]: parameterName };
    let index: ArrayIndex | undefined;
    try { index = await this.arrayIndex(binding, selector.index, state, io, store.owner, false, maximum); }
    catch (error) {
      if (!(error instanceof NegativeArrayIndexFailure)) throw error;
      if (part.length || state.errexit) throw new ExpansionFailure(`${part.name}: bad array subscript`, io.diagnosticLine ?? part.line);
      await this.diagnostic(io, `${part.name}: bad array subscript`);
      // Scalar reads have no relative indices; assignment can convert the scalar to an array.
      if (!binding && length === undefined) scalarAssignmentIndices.set(resolved, selector.index);
      // Retain a resolved missing index so later reads cannot evaluate it again.
      index = -1;
    }
    copyArraySelector(part, resolved);
    setArraySelector(resolved, { kind: "element", index: { decimal: String(index) } });
    if (binding && (part.operator === "=" || part.operator === ":=")) indexedAssignmentIndices.set(resolved, selector.index);
    return resolved;
  }
  private async valuePart(part: Exclude<WordPart, { kind: "text" }>, state: State, io: IO, hereString = false, split = false, hereDocument = false): Promise<ShellValue> {
    if (io.completionDirectory && (part.kind === "variable" || part.kind === "arithmetic")) io = { ...io, completionDirectory: false };
    part = await this.resolveParameter(part, state, io);
    if (part.kind === "variable" && part.length && (part.name === "@" || part.name === "*")) return String(state.positional.length - (state.positionalOffset ?? 0));
    const memberSelector = getArraySelector(part);
    if (part.kind === "variable" && memberSelector?.kind === "members" && part.operator && defaultParameterOperators.includes(part.operator)) {
      const value = this.arrayDefaultValue(part.name, state);
      const missing = value === undefined || part.operator.startsWith(":") && value === "";
      const operator = part.operator.at(-1)!;
      if (operator === "+" ? !missing : missing) {
        if (operator === "=" && arrayStore(state)?.get(part.name)?.associative) {
          const element = { ...part };
          setArraySelector(element, { kind: "element", index: { decimal: memberSelector.separator } });
          return this.valuePart(element, state, io, hereString, split, hereDocument);
        }
        if (operator === "=" && !(indirectArrayTarget in part)) throw new ExpansionFailure(`indexed array: ${part.name}[${memberSelector.separator}]: bad array subscript`, io.diagnosticLine ?? part.line);
        const alternate = concatShellValues(await this.valueWord(part.alternate!, state, this.parameterOperandIO(part.alternate!, state, io), false, false, hereString, false, undefined, hereDocument || part.quoted), io[valueScope]);
        if (operator === "=" && indirectArrayTarget in part) throw new ExpansionFailure(`${part[indirectArrayTarget]}: invalid variable name`, io.diagnosticLine ?? part.line);
        if (operator === "?") throw new ParameterExpansionFailure(`${part.name}: ${shellValueText(alternate) || "parameter not set"}`, io.diagnosticLine ?? part.line);
        return alternate;
      }
      if (operator === "+") return "";
    }
    if (io.nameExpansionContext === "document" && io.documentExpansion && part.kind === "variable" && !part.length && !["a", "A", "K", "k"].includes(part.transform ?? "")) {
      io.documentExpansion.hasAt ||= part.name === "@" || memberSelector !== undefined && memberSelector.kind !== "element" && memberSelector.separator === "@";
    }
    const element = getArraySelector(part);
    if (part.kind === "variable" && element?.kind === "element") {
      const store = requireArrays(state);
      const binding = store.get(part.name);
      let index = binding?.associative
        ? await this.arrayIndex(binding, element.index, state, io, store.owner)
        : numericIndex(element.index);
      const length = binding ? undefined : this.presenceArrayLength(state, part.name);
      const scalar = !binding && length === undefined && index === 0 ? this.variable(state, part.name) : undefined;
      const value = binding ? index === undefined ? undefined : binding.getValue(index)
        : length !== undefined ? (index === undefined ? undefined : this.presenceArrayElement(state, part.name, index))
        : scalar === undefined ? undefined : stateMonitor(state)?.values.get(part.name, scalar) ?? scalar;
      if (part.operator && defaultParameterOperators.includes(part.operator)) {
        const missing = value === undefined || part.operator.startsWith(":") && shellValueByteLength(value) === 0;
        const operator = part.operator.at(-1)!;
        if (operator === "+" ? !missing : missing) {
          const operandIO = this.parameterOperandIO(part.alternate!, state, io);
          if (operator === "=") {
            let assignmentIndex = element.index;
            const scalarIndex = scalarAssignmentIndices.get(part);
            if (scalarIndex) {
              try {
                index = await this.arrayIndex(binding, scalarIndex, state, io, store.owner, true, state.variables[part.name] === undefined ? -1 : 0);
                assignmentIndex = { decimal: String(index) };
              } catch (error) {
                if (!(error instanceof NegativeArrayIndexFailure)) throw error;
              }
            }
            if (index !== undefined && index < 0) throw new ExpansionFailure(`${writtenArrayParameter in part ? String(part[writtenArrayParameter]) : part.name}: bad array subscript`, io.diagnosticLine ?? part.line);
            if (indirectArrayTarget in part) {
              await this.valueWord(part.alternate!, state, operandIO, false, false, hereString, false, undefined, hereDocument || part.quoted);
              throw new ExpansionFailure(`${part[indirectArrayTarget]}: invalid variable name`, io.diagnosticLine ?? part.line);
            }
            let elemAlt = part.quoted ? { ...part.alternate!, parts: part.alternate!.parts.map(p => copyArraySelector(p, { ...p, quoted: true })) } : part.alternate!;
            const indexedIndex = indexedAssignmentIndices.get(part);
            if (indexedIndex) {
              this.assertArrayWritable(state, part.name, "assignment");
              const alternate = concatShellValues(await this.valueWord(elemAlt, state, operandIO, false, false, false, false, undefined, false, false, 0), io[valueScope]);
              // Default assignment evaluates the original subscript again after its operand.
              index = await this.arrayIndex(store.get(part.name), indexedIndex, state, operandIO, store.owner, true);
              assignmentIndex = { decimal: String(index) };
              elemAlt = { offset: elemAlt.offset, parts: [{ kind: "text", value: shellValueText(alternate), quoted: true, ...(typeof alternate === "string" ? {} : { byteValue: alternate }) }] };
            }
            await this.arrayAssignment({ kind: "element", name: part.name, index: assignmentIndex, append: false, value: elemAlt }, state, operandIO);
            const assigned = store.get(part.name)!;
            const assignedIndex = assigned.associative ? await this.arrayIndex(assigned, element.index, state, io, store.owner) : index;
            return assignedIndex === undefined ? "" : assigned.getValue(assignedIndex) ?? "";
          }
          const alternate = concatShellValues(await this.valueWord(part.alternate!, state, operandIO, false, false, hereString, false, undefined, hereDocument || part.quoted), io[valueScope]);
          if (operator === "?") throw new ParameterExpansionFailure(`${part.name}: ${shellValueText(alternate) || (part.operator.startsWith(":") ? "parameter null or not set" : "parameter not set")}`, io.diagnosticLine ?? part.line);
          return alternate;
        }
        return operator === "+" ? "" : value ?? "";
      }
      if (part.length && !binding && length === undefined) this.requireParameter(undefined, `${part.name}[${element.index.decimal}]`, state, io, part.line);
      const parameterName = part.length ? part.name : writtenArrayParameter in part ? String(part[writtenArrayParameter]) : `${part.name}[${element.index.decimal}]`;
      if (!(part.length && binding?.assigned)) this.requireParameter(value === undefined ? undefined : shellValueText(value), parameterName, state, io, part.line);
      if (part.length) return this.valueLength(value ?? "", state, io);
      if (part.substring) return await this.substring(part, value, state, io) ?? "";
      if (part.transform) {
        if (part.transform === "a" || part.transform === "A") {
          const value = await this.variableMetaTransform(part, state, io);
          return Array.isArray(value) ? value.join("") : value;
        }
        return value === undefined ? "" : this.transformValue(value, part.transform, state, io);
      }
      if (part.operator) return this.parameterPattern(part, value ?? "", state, io, hereString);
      return value ?? "";
    }
    if (part.kind === "variable" && (part.transform === "a" || part.transform === "A" || (part.transform === "K" || part.transform === "k") && getArraySelector(part)?.kind === "members")) {
      const value = await this.variableMetaTransform(part, state, io);
      return Array.isArray(value) ? value.join("") : value;
    }
    if (part.kind === "variable" && (part.transform || memberPatternOperators.includes(part.operator ?? ""))) {
      const selector = getArraySelector(part);
      if (selector?.kind === "members" || part.name === "@" || part.name === "*") {
        const members = selector ? await this.arrayMembers(part.name, state, io, part.keys) : this.positionalValues(state);
        // GNU Bash passes assignment flags for replacement/case operators, but not pattern removal or transforms.
        const space = io.nameExpansionContext === "document" || (selector?.kind === "members" ? selector.separator === "@" : part.name === "@") && (this.ifs(state) === "" || !split && !part.quoted && !part.transform && !["#", "##", "%", "%%"].includes(part.operator ?? ""));
        const separator = space ? " " : this.ifsSeparator(state, io);
        if (part.transform && scalarNamerefTransform in part) {
          // A scalar nameref joins its target before applying a value transformation.
          const value = await this.arrayJoin(requireArrays(state).owner, members, separator);
          return members.length ? this.transformValue(value, part.transform, state, io) : "";
        }
        const fragments: ShellValue[] = [];
        let bytes = 0;
        const patternScope = this.budget.values.scope();
        try {
        const applyPattern = !part.transform && members.length ? await this.prepareParameterPattern(part, state, io, hereString, patternScope) : undefined;
        for (const member of members) {
          const value = part.transform ? await this.transformValue(member, part.transform, state, io) : await applyPattern!(member);
          bytes += shellValueByteLength(value) + (fragments.length ? shellValueByteLength(separator) : 0);
          if (bytes > this.budget.limits.maxExpansionBytes) this.budget.fail("maxExpansionBytes");
          io[valueScope]?.reserve(32, 0);
          if (fragments.length) fragments.push(separator);
          fragments.push(value);
        }
        return concatShellValues(fragments, io[valueScope]);
        } finally { patternScope.close(); }
      }
      const binding = arrayStore(state)?.get(part.name);
      if (selector?.kind === "element" && binding?.associative) {
        const holding = binding.owner.hold();
        try {
          const index = await this.arrayIndex(binding, selector.index, state, io, binding.owner);
          const value = index === undefined ? undefined : binding.getValue(index);
          this.requireParameter(index === undefined ? undefined : binding.get(index), part.name, state, io);
          if (value === undefined) return "";
          const owned = shellValueFromBytes(shellValueBytes(value, io[valueScope]), io[valueScope]);
          return part.transform ? this.transformValue(owned, part.transform, state, io) : this.parameterPattern(part, owned, state, io, hereString);
        } finally { holding.release(); }
      }
      const base: Extract<WordPart, { kind: "variable" }> = { ...part };
      delete base.transform;
      if (!part.transform) { delete base.operator; delete base.alternate; }
      copyArraySelector(part, base);
      const existing = part.indirect && state.variableAttributes?.get(part.name)?.includes("n") ? state.variables[part.name]
        : selector?.kind === "element" ? arrayStore(state)?.get(part.name)?.get(numericIndex(selector.index) ?? -1) ?? (numericIndex(selector.index) === 0 ? this.variable(state, part.name) : undefined)
        : /^[a-zA-Z_][a-zA-Z_0-9]*$/u.test(part.name) ? this.variable(state, part.name)
        : /^[1-9][0-9]*$/u.test(part.name) ? state.positional[(state.positionalOffset ?? 0) + Number(part.name) - 1] : "";
      const value = await this.valuePart(base, state, io, hereString, split, hereDocument);
      return existing === undefined ? "" : part.transform ? this.transformValue(value, part.transform, state, io) : this.parameterPattern(part, value, state, io, hereString);
    }
    if (part.kind === "variable" && part.prefixNames) {
      const ifs = this.ifs(state) ?? " ";
      const separator = io.nameExpansionContext === "document" || part.prefixNames === "@" && (io.nameExpansionContext === "conditional" || ifs.length === 0)
        ? " " : ifs.length ? String.fromCodePoint(ifs.codePointAt(0)!) : "";
      const fragments: string[] = [];
      let bytes = 0;
      for await (const name of this.prefixNames(part.name, state)) {
        const join = fragments.length ? separator : "";
        bytes += shellValueByteLength(name) + shellValueByteLength(join);
        if (bytes > this.budget.limits.maxExpansionBytes) this.budget.fail("maxExpansionBytes");
        io[valueScope]?.reserve((name.length + join.length) * 2 + 32, 0);
        fragments.push(join, name);
      }
      io[valueScope]?.reserve(bytes * 2, 0);
      return fragments.join("");
    }
    const binding = part.kind === "variable" ? arrayStore(state)?.get(part.name) : undefined;
    const holding = binding ? requireArrays(state).owner.hold() : undefined;
    const selector = getArraySelector(part);
    if (selector?.kind === "element" && binding?.associative) {
      try {
        const index = await this.arrayIndex(binding, selector.index, state, io, binding.owner);
        const token = index === undefined ? undefined : binding.values.get(index)?.text;
        this.requireParameter(token?.value, part.kind === "variable" ? part.name : "", state, io);
        if (part.kind === "variable" && part.length) return this.valueLength(token?.shellValue ?? "", state, io);
        return token?.shellValue ? shellValueFromBytes(shellValueBytes(token.shellValue, io[valueScope]), io[valueScope]) : token?.value ?? "";
      } finally { holding?.release(); }
    }
    const index = selector?.kind === "element" ? numericIndex(selector.index) : binding?.associative ? binding.keys.get("30")?.index : 0;
    const token = index === undefined || selector && selector.kind !== "element" ? undefined : binding?.values.get(index)?.text;
    token?.retain();
    try {
      if (token && part.kind === "variable" && part.operator && ["#", "##", "%", "%%"].includes(part.operator)) return this.parameterPattern(part, token.shellValue, state, io, hereString);
      if (token?.shellValue && part.kind === "variable" && !part.length && !part.operator && !part.substring) {
        return typeof token.shellValue === "string" ? token.shellValue
          : shellValueFromBytes(shellValueBytes(token.shellValue, io[valueScope]), io[valueScope]);
      }
      const value = await this.partValue(part, state, io, hereString, split, hereDocument);
      if (binding) await textToken(requireArrays(state).owner, value, this.signal);
      return value;
    } finally { token?.release(); holding?.release(); }
  }
  private parameterOperandIO(word: Word, state: State, io: IO): IO {
    this.signal.throwIfAborted();
    const parameterDepth = (io.parameterDepth ?? 0) + 1;
    if (state.depth + parameterDepth > this.budget.limits.maxSyntaxDepth) throw new ShellSyntaxError(`Syntax nesting exceeds ${this.budget.limits.maxSyntaxDepth}`, word.offset);
    return { ...io, parameterDepth, ...(io.completionDirectory ? { completionDirectory: false } : {}) };
  }
  private async variableMetaTransform(part: Extract<WordPart, { kind: "variable" }> & { zshType?: boolean }, state: State, io: IO): Promise<ShellValue | [prefix: string, value: string]> {
    if (part.transform === "A" && (part.name === "@" || part.name === "*")) {
      if (state.positional.length === (state.positionalOffset ?? 0)) return "";
      const quoted = await this.valuePart({ ...part, transform: "Q" }, state, io);
      if (shellValueByteLength(quoted) + 7 > this.budget.limits.maxExpansionBytes) this.budget.fail("maxExpansionBytes");
      return concatShellValues(["set -- ", quoted], io[valueScope]);
    }
    if (state.nounset && !part.zshType && getArraySelector(part)?.kind !== "members") {
      const parameter = { ...part };
      delete parameter.transform;
      copyArraySelector(part, parameter);
      await this.valuePart(parameter, state, io);
    }
    // A scalar element nameref does not inherit its containing array's attributes.
    if (part.transform === "a" && !part.zshType && elementNameref in part) return "";
    const baseName = this.findReferenceName(state, part.name);
    if (baseName === undefined) return "";
    const name = part.indirect ? shellValueText(state.variables[baseName] ?? "") : baseName;
    const binding = arrayStore(state)?.get(name);
    const attributes = state.variableAttributes?.get(name) ?? "";
    const flags = [..."aAinrtxlu"].filter(flag =>
      flag === "a" ? Boolean(binding && !binding.associative)
      : flag === "A" ? Boolean(binding?.associative)
      : flag === "r" ? Boolean(state.readonlyVariables?.has(name))
      : flag === "x" ? Boolean(state.exported.has(name))
      : attributes.includes(flag)
    ).join("");
    const hasBindingOrVar = Boolean(binding) || Object.hasOwn(state.variables, name) || state.variableAttributes?.has(name) || state.exported.has(name) || state.readonlyVariables?.has(name);
    if (part.transform === "a") {
      if (part.zshType) {
        if (!hasBindingOrVar) return "";
        return [binding ? "array" : "scalar", ...(state.exported.has(name) ? ["export"] : []), ...(state.readonlyVariables?.has(name) ? ["readonly"] : [])].join("-");
      }
      const selector = getArraySelector(part);
      if (binding && part.quoted && selector?.kind === "members" && selector.separator === "*") {
        const count = binding.values.size;
        if (!count) return binding.assigned ? "" : flags;
        const separator = this.ifsSeparator(state, io);
        if (count * flags.length + (count - 1) * shellValueByteLength(separator) > this.budget.limits.maxExpansionBytes) this.budget.fail("maxExpansionBytes");
        io[valueScope]?.reserve(count * 32, 0);
        return this.arrayJoin(requireArrays(state).owner, Array<string>(count).fill(flags), separator);
      }
      return hasBindingOrVar ? flags : "";
    }
    if (part.transform === "A") {
      if (!hasBindingOrVar) return "";
      const selector = getArraySelector(part);
      if (binding && selector?.kind === "members") {
        if (!binding.assigned) return [`declare -${flags || "a"} ${name}`, ""];
        const pairs: string[] = [];
        for (const idx of [...binding.values.keys()].sort((l, r) => l < r ? -1 : l > r ? 1 : 0)) {
          const k = binding.associative ? binding.keys.get(binding.keyByIndex.get(idx)!)!.text.shellValue : String(idx);
          const v = binding.getValue(idx) ?? "";
          const qk = binding.associative ? shellValueText(await this.transformValue(k, "Q", state, io, "key")) : k;
          pairs.push(`[${qk}]=${shellValueText(await this.transformValue(v, "Q", state, io, "double"))}`);
        }
        return [`declare -${flags || "a"} ${name}=`, `(${pairs.join(" ")}${binding.associative && pairs.length ? " " : ""})`];
      }
      let rawVal: ShellValue | undefined = state.variables[name];
      if (binding) {
        const index = binding.associative
          ? await this.arrayIndex(binding, selector?.kind === "element" ? selector.index : { decimal: "0" }, state, io, binding.owner)
          : selector?.kind === "element" ? numericIndex(selector.index) : 0;
        rawVal = index === undefined ? undefined : binding.getValue(index);
      } else if (rawVal !== undefined) rawVal = stateMonitor(state)?.values.get(name, rawVal) ?? rawVal;
      if (rawVal === undefined) return flags ? `declare -${flags} ${name}` : "";
      const quoted = shellValueText(await this.transformValue(rawVal, "Q", state, io));
      return `${flags ? `declare -${flags} ` : ""}${name}=${quoted}`;
    }
    if (binding) {
      const pairs: string[] = [];
      let lastValue: ShellValue | undefined;
      let lastQuote = "";
      for (const idx of [...binding.values.keys()].sort((l, r) => l < r ? -1 : l > r ? 1 : 0)) {
        const k = binding.associative ? binding.keys.get(binding.keyByIndex.get(idx)!)!.text.shellValue : String(idx);
        const v = binding.getValue(idx) ?? "";
        if (part.transform === "K") {
          this.signal.throwIfAborted();
          const qk = binding.associative ? shellValueText(await this.transformValue(k, "Q", state, io, "key")) : k;
          if (v !== lastValue) {
            lastQuote = shellValueText(await this.transformValue(v, "Q", state, io, "double"));
            lastValue = v;
          }
          pairs.push(`${qk} ${lastQuote}`);
        } else pairs.push(shellValueText(k), shellValueText(v));
      }
      const selector = getArraySelector(part);
      if (part.transform === "k" && part.quoted && selector?.kind === "members" && selector.separator === "*") {
        return this.arrayJoin(binding.owner, pairs, this.ifsSeparator(state, io));
      }
      return pairs.join(" ") + (part.transform === "K" && binding.associative && pairs.length ? " " : "");
    }
    const rawVal = this.variable(state, name);
    if (rawVal === undefined) return "";
    return this.transformValue(stateMonitor(state)?.values.get(name, rawVal) ?? rawVal, "Q", state, io);
  }
  private async transformValue(value: ShellValue, operator: NonNullable<Extract<WordPart, { kind: "variable" }>["transform"]>, state: State, io: IO, quoteStyle: "single" | "double" | "key" = "single"): Promise<ShellValue> {
    if (operator === "P") {
      const source = shellValueText(value);
      let text = "";
      let start = 0;
      for (let index = source.indexOf("\\"); index !== -1 && index + 1 < source.length; index = source.indexOf("\\", start)) {
        text += source.slice(start, index);
        const escaped = source[index + 1]!;
        // Decode each prompt escape once. Keep dollar quoting for the
        // subsequent expansion parser so escaped substitutions stay literal.
        switch (escaped) {
          case "n": text += "\n"; break;
          case "r": text += "\r"; break;
          case "t": text += "\t"; break;
          case "e": case "E": text += "\x1b"; break;
          case "a": text += "\x07"; break;
          case "\\": text += "\\"; break;
          default: text += "\\" + escaped;
        }
        start = index + 2;
      }
      text = start === 0 ? source : text + source.slice(start);
      const locale = byteLocale(state.variables);
      const depth = state.depth + (io.parameterDepth ?? 0);
      const line = io.diagnosticLine ?? 1;
      const syntax = state.extensions?.syntax;
      const extglob = !!state.extglob;
      let cached = this.promptWord;
      if (cached && cached.source === text && cached.byteLocale === locale && cached.depth === depth
        && cached.line === line && cached.syntax === syntax && cached.extglob === extglob) {
        this.budget.parsing.admit(cached.unitsCharged);
      } else {
        const before = this.budget.parsing.admittedUnits;
        const word = parseArithmeticExpansion(text, this.budget.parsing, locale, depth, line, syntax, extglob);
        cached = this.promptWord = { source: text, byteLocale: locale, depth, line, syntax, extglob, word,
          unitsCharged: this.budget.parsing.admittedUnits - before };
      }
      const word = cached.word;
      const fields = await this.valueWord(word, state, this.parameterOperandIO(word, state, io), false, false, true);
      return concatShellValues(fields, io[valueScope]);
    }
    const allocation = io[valueScope] ?? this.budget.values.scope();
    try {
      return await transformParameter(value, operator === "E" || operator === "U" || operator === "u" || operator === "L" ? operator : "Q", {
        quoteStyle,
        maximumBytes: this.budget.limits.maxExpansionBytes, byteLocale: byteLocale(state.variables), allocation, work: { remaining: Math.min(Number.MAX_SAFE_INTEGER, this.budget.limits.maxExpansionBytes * 8 + 1024), signal: this.signal, exhausted: (): never => this.budget.fail("maxExpansionBytes") }, });
    } finally { if (!io[valueScope]) allocation.close(); }
  }
  private async partValue(part: Exclude<WordPart, { kind: "text" }>, state: State, io: IO, hereString: boolean, split: boolean, hereDocument: boolean): Promise<ShellValue> {
    this.signal.throwIfAborted();
    if (part.kind === "compound-substitution-eof" || part.kind === "quote-substitution-eof") {
      const reason = part.kind === "quote-substitution-eof" ? `unexpected EOF while looking for matching \`${part.quote}'` : "syntax error: unexpected end of file";
      await writeDiagnostic(io.stderr, `${io.scriptName ?? "shell"}: command substitution: line ${io.diagnosticLine ?? part.line}: ${reason}\n`);
      throw completedExit(2);
    }
    if (part.kind === "token-substitution-error") {
      const prefix = `${io.scriptName ?? "shell"}: command substitution: line ${io.diagnosticLine ?? part.line}:`;
      await writeDiagnostic(io.stderr, `${prefix} syntax error near unexpected token \`${part.token}'\n${prefix} \`${part.source}'\n`);
      throw completedExit(2);
    }
    if (part.kind === "failed-parameter") throw new ExpansionFailure(`${part.source}: bad substitution`, io.diagnosticLine ?? part.line);
    if (part.kind === "failed-substitution") {
      if (state.depth >= this.budget.limits.maxSubstitutionDepth) this.budget.fail("maxSubstitutionDepth");
      await writeDiagnostic(io.stderr, part.diagnostic);
      state.status = state.substitutionStatus = 2;
      return "";
    }
    if (part.kind === "arithmetic") {
      try { return String(await this.expandedArithmeticValue(part.expression, state, { ...io, diagnosticLine: io.diagnosticLine ?? part.line })); }
      catch (error) { this.rethrowArithmeticControl(error); throw new ArithmeticExpansionFailure(message(error, this.budget.onInternalError), io.diagnosticLine ?? part.line); }
    }
    if (part.kind === "substitution" || part.kind === "process-substitution") {
      if (io.completionDirectory) {
        const source = substitutionSource(part.script) ?? scriptText(part.script, "");
        return part.kind === "process-substitution" ? `${part.direction}(${source})` : part.form === "backtick" ? `\`${source}\`` : `$(${source})`;
      }
      if (io.completionWordList) io = { ...io, completionWordList: false };
      if (state.depth >= this.budget.limits.maxSubstitutionDepth) this.budget.fail("maxSubstitutionDepth");
      // POSIX mode keeps parse-time aliases except in backticks.
      if (!state.posix || part.kind === "substitution" && part.form === "backtick") {
        const script = refreshSubstitutionAliases(part.script, this.budget.parsing, state.expand_aliases ? state.aliases : undefined);
        if (script !== part.script) part = { ...part, script };
      }
    }
    if (part.kind === "process-substitution") {
      this.signal.throwIfAborted();
      const descriptors = io.descriptors as Map<number, Descriptor>;
      let descriptorNumber = 63;
      while (descriptors.has(descriptorNumber) && descriptorNumber >= 10) descriptorNumber--;
      if (descriptorNumber < 10) throw new PublicDiagnostic("Too many open file descriptors");
      const descriptorPathname = `/dev/fd/${descriptorNumber}`;
      let owner = io[invocationScope];
      if (part.direction === ">") while (owner.parent) owner = owner.parent;
      const retainSubstitution = (descriptor: Descriptor): void => {
        descriptors.set(descriptorNumber, descriptor);
        const release = async (): Promise<void> => {
          if (descriptors.get(descriptorNumber) === descriptor) descriptors.delete(descriptorNumber);
          await descriptor.lifetime!.release();
          // Keep failed cleanup enrolled so the invocation still reports it.
          retire();
        };
        const retire = owner.register(release);
        io.processSubstitutions?.push(release);
      };
      if (part.direction === "<") {
        const controller = createManagedControlController();
        const signal = AbortSignal.any([this.commandSignal, controller.signal, this.budget.executionCleanup.controller.signal]);
        const scope = new InvocationScope(signal);
        const references = new PipeDescriptorFrame(scope);
        const inheritedDescriptors = new PreparedDescriptorFrame(references, this.budget);
        const pipe = createBytePipe({ highWaterMark: this.budget.limits.pipeHighWaterMark, signal, admitWrite: this.budget.pipelineInput });
        const input = new ShellInput(pipe.endpoints!.read.readable, this.budget, this.commandSignal, { provenance: "stream", poll: () => pipe.readiness() });
        let execution: Promise<void> | undefined;
        const inputLifetime = new DescriptorLifetime(async () => {
          await pipe.endpoints!.read.close();
          const closing = scheduleTurn(() => abortManagedController(controller, SHARED_PIPELINE_CLOSED));
          try {
            await input.close();
            await execution;
          } finally { cancelTurn(closing); }
        });
        let child: State | undefined;
        let job: Awaited<ReturnType<Runtime["processSubstitutionJob"]>>;
        try {
          child = await cloneState(state, signal, scope);
          child.isolated = true;
          child.commandString = false;
          child.subshellEnvironment = true;
          child.variables.BASH_SUBSHELL = String(Number(state.variables.BASH_SUBSHELL ?? 0) + 1);
          child.extensions = forkExtensions(state.extensions, "substitution");
          child.depth++;
          const lifetime = new DescriptorLifetime(() => pipe.endpoints!.write.close());
          const childIO = isolateIO({
            ...io, [invocationScope]: scope, stdout: new BudgetedPipeStageSink(this.budget, pipe.endpoints!.write.writable, signal, undefined, 0, controller), processSubstitutions: undefined, }, references);
          Reflect.deleteProperty(childIO, valueScope);
          (childIO.descriptors as Map<number, Descriptor>).set(1, { output: childIO.stdout, lifetime });
          inheritedDescriptors.acquire(childIO.descriptors!);
          const runtime = new Runtime(this.sourceFs, this.commands, this.middleware, this.budget, signal, this.fileWrites, this.outputFiles, signal, this.cancellation, this.cancellationState, this.cancellationOwner, this.cancellationDepth, this.cancellationMaxDepth);
          runtime.fsScope = scope;
          const directory = this.directoryReferences.get(stateMonitor(state)?.raw ?? state);
          if (directory) {
            runtime.directoryReferences.set(stateMonitor(child)?.raw ?? child, { ...directory, release: directory.lifetime.acquire() });
            scope.register(() => runtime.releaseCwd(child!));
          }
          job = await this.processSubstitutionJob(state, io);
          retainSubstitution({ input, stdinIsDefault: false, lifetime: inputLifetime });
          execution = (async () => {
            try {
              const status = await runtime.run(part.script, child!, childIO);
              job?.resolve(status);
            } catch (reason) {
              if (reason instanceof PipelineClosed) job?.resolve(141);
              else {
                job?.reject(reason);
                await pipe.abort(reason);
                throw reason;
              }
            } finally {
              try {
                try { await inheritedDescriptors.close(); }
                finally { await lifetime.release(); }
              } finally {
                await scope.close();
                stateMonitor(child!)?.closeValues();
                throwCleanupFailures(scope.failures);
              }
            }
          })();
          void execution.catch(() => undefined);
          return descriptorPathname;
        } catch (reason) {
          job?.reject(reason);
          await pipe.abort(reason);
          try { await input.close(); }
          finally {
            await pipe.endpoints!.read.close();
            await pipe.endpoints!.write.close();
            await scope.close();
            if (child) stateMonitor(child)?.closeValues();
          }
          throw reason;
        }
      }
      // The consumer and its spool live until the last descriptor closes,
      // independently of the command or function that created them.
      const scope = new InvocationScope(this.commandSignal);
      const storage = scopeFuseFileSystem(this.sourceFs, this.budget.chargeFs, this.commandSignal);
      scope.registerFinalizer(() => storage.destroy());
      const retireScope = this.budget.executionCleanup.register(async () => {
        await scope.close();
        throwCleanupFailures(scope.failures);
      }, true);
      if (!storage.createAnonymous || !storage.write) throw new FsError("ENOTSUP", { syscall: "process substitution" });
      let directory: ResolvedFusePath | undefined;
      if (state.variables.TMPDIR) {
        const requestedDirectory = pathOf(state, state.variables.TMPDIR);
        const directoryPath = requestedDirectory === "/" ? "/tmp" : requestedDirectory;
        try { directory = await resolveFusePath(storage, directoryPath, { signal: this.signal }); }
        catch (error) {
          if (!(error instanceof FsError) || error.code !== "ENOENT") throw error;
          await mkdirFusePath(storage, directoryPath, { recursive: true, signal: this.signal });
          directory = await resolveFusePath(storage, directoryPath, { signal: this.signal });
        }
        if (directory.attr.type !== "directory") throw new FsError("EEXIST");
      } else {
        try { directory = await resolveFusePath(storage, "/tmp", { signal: this.signal }); }
        catch (error) { if (!(error instanceof FsError) || error.code !== "ENOENT") throw error; }
      }
      const file = await storage.createAnonymous(directory?.ino ?? storage.root, 0o600, { signal: this.signal });
      let size = 0n;
      const output = createBufferedOutput({ write: async bytes => {
        for (let offset = 0; offset < bytes.length;) {
          const chunk = bytes.subarray(offset, offset + 16384);
          const count = await storage.write!(file.ino, file.fh, size, chunk, { signal: this.commandSignal });
          if (!Number.isSafeInteger(count) || count <= 0 || count > chunk.length) throw new FsError("EIO", { syscall: "write" });
          offset += count; size += BigInt(count);
        }
      } }, this.commandSignal);
      const child = await cloneState(state, this.signal, scope);
      child.isolated = true;
      child.commandString = false;
      child.subshellEnvironment = true;
      child.variables.BASH_SUBSHELL = String(Number(state.variables.BASH_SUBSHELL ?? 0) + 1);
      child.extensions = forkExtensions(state.extensions, "substitution");
      child.depth++;
      // Exec can retain this substitution after the creating function returns.
      const references = new PipeDescriptorFrame(scope);
      const inheritedIO = isolateIO({
        ...io, [invocationScope]: scope, stdin: closedSource, stdinIsDefault: false, processSubstitutions: undefined, }, references);
      Reflect.deleteProperty(inheritedIO, valueScope);
      const inheritedDescriptors = new PreparedDescriptorFrame(references, this.budget);
      inheritedDescriptors.acquire(inheritedIO.descriptors!);
      const runtime = new Runtime(this.sourceFs, this.commands, this.middleware, this.budget, this.commandSignal, this.fileWrites, this.outputFiles, this.commandSignal, this.cancellation, this.cancellationState, this.cancellationOwner, this.cancellationDepth, this.cancellationMaxDepth, this.outcomeFrame);
      runtime.fsScope = scope;
      const job = await this.processSubstitutionJob(state, io);
      const substitution = new DescriptorLifetime(async () => {
        const signal = this.commandSignal;
        const source = (async function* () {
          for (let position = 0n; position < size;) {
            const maximum = Number(size - position > 16384n ? 16384n : size - position);
            const bytes = await storage.read(file.ino, file.fh, position, maximum, { signal });
            if (!bytes.length || bytes.length > maximum) throw new FsError("EIO", { syscall: "read" });
            position += BigInt(bytes.length);
            yield bytes;
          }
        })();
        const input = new ShellInput(source, this.budget, signal);
        const lifetime = new DescriptorLifetime(() => input.close());
        const childIO = { ...inheritedIO, stdin: input };
        (childIO.descriptors as Map<number, Descriptor>).set(0, { input, stdinIsDefault: false, lifetime });
        try {
          await output.flush();
          const status = await runtime.run(part.script, child, childIO);
          job?.resolve(status);
        } catch (reason) {
          job?.reject(reason);
          throw reason;
        } finally {
          try {
            await inheritedDescriptors.close();
            if (!references.closeSyncIfEmpty()) await references.close();
            if (!lifetime.releaseSyncIfIdle()) await lifetime.release();
          } finally {
            try {
              await scope.close();
              throwCleanupFailures(scope.failures);
            } finally { retireScope(); }
          }
        }});
      retainSubstitution({ output: this.budget.sink(output, this.commandSignal), lifetime: substitution });
      return descriptorPathname;
    }
    if (part.kind === "substitution") {
      this.signal.throwIfAborted();
      if (part.form === "dollar-parenthesis" && state.extensions?.checkpoints.length) await this.extensionCheckpoint("source-input-read", state, io);
      const parameterDepth = io.parameterDepth ?? 0;
      if (parameterDepth > 0 && state.depth + parameterDepth + 1 > this.budget.limits.maxSyntaxDepth) throw new ShellSyntaxError(`Syntax nesting exceeds ${this.budget.limits.maxSyntaxDepth}`, 0);
      const pipeline = part.script.lists.length === 1 && part.script.lists[0]!.pipelines.length === 1 ? part.script.lists[0]!.pipelines[0] : undefined;
      const command = pipeline && !pipeline.negate && pipeline.commands.length === 1 ? pipeline.commands[0] : undefined;
      let fileShortcut = command?.kind === "simple" && command.words.length === 0 && command.redirects.length === 1 && command.redirects[0]!.operator === "<" && command.redirects[0]!.descriptor === 0 ? command : undefined;
      const warningLine = io.substitutionDiagnosticLine ?? io.diagnosticLine ?? part.line;
      if (fileShortcut) {
        // The filename belongs to the caller, including assignments and fatal expansion errors.
        const redirect = fileShortcut.redirects[0]!;
        const targets = await this.valueWord(redirect.target, state, io, !state.posix, false, false, false, undefined, false, true);
        if (targets.length !== 1) {
          await writeDiagnostic(io.stderr, `${io.scriptName ?? "shell"}: line ${warningLine}: Ambiguous redirect\n`);
          state.status = state.substitutionStatus = 1;
          return "";
        }
        const value = targets[0]!;
        fileShortcut = { ...fileShortcut, redirects: [{ ...redirect, target: {
          offset: redirect.target.offset, parts: [{ kind: "text", value: shellValueText(value), quoted: true, ...(typeof value === "string" ? {} : { byteValue: value }) }],
        } }] };
      }
      const capture = new SubstitutionCapture();
      // The target is already expanded. Reading it needs no bindings or restoration
      // records, unless extension hooks can execute shell code in the child.
      const child: State = fileShortcut && !hasActiveExtensions(state)
        ? Object.assign(new RootShellState(state.cwd, Object.create(null), undefined, undefined), {
            depth: state.depth,
            ...(state.profile === undefined ? {} : { profile: state.profile }),
            ...(state.umask === undefined ? {} : { umask: state.umask }),
            ...(state.posix === undefined ? {} : { posix: state.posix }),
            ...(state.errexit === undefined ? {} : { errexit: state.errexit }),
          })
        : await cloneState(state, this.signal);
      child.isolated = true;
      child.commandString = false;
      child.subshellEnvironment = true;
      child.variables.BASH_SUBSHELL = String(Number(state.variables.BASH_SUBSHELL ?? 0) + 1);
      child.extensions = forkExtensions(state.extensions, "substitution");
      if (state.profile !== "sh" && !state.inherit_errexit) child.errexit = false;
      child.depth++;
      child.xtraceDepth = (state.xtraceDepth ?? 0) + 1;
      const printedLines = part.script.printedLines;
      // Resolve only commands that execute; skipped branches share the parsed map.
      const substitutionDiagnosticLineForCommand = printedLines?.size ? (command: Command): number | undefined => {
        const line = printedLines.get(command);
        return line === undefined ? undefined : part.sourceLine === undefined
          ? warningLine + (command.line ?? part.line) - part.line
          : warningLine + line - 1;
      } : undefined;
      const reprintedLines = part.sourceLine === undefined ? undefined : functionReprintedLines(part.script);
      const functionCommandLines = reprintedLines && new Map([...reprintedLines].map(([command, line]) => [command, warningLine + line - 1]));
      const references = new PipeDescriptorFrame(io[invocationScope]);
      const lifetime = new DescriptorLifetime();
      const captureIO = isolateIO({
        ...io, substitutionDiagnosticLineForCommand, diagnosticOffset: (io.diagnosticLine ?? part.line) - (part.sourceLine ?? part.line), functionCommandLines, diagnosticCommandLines: undefined, stdout: this.budget.sink(capture, this.signal), }, references);
      (captureIO.descriptors as Map<number, Descriptor>).set(1, { output: captureIO.stdout, lifetime });
      const directory = this.directoryReferences.get(stateMonitor(state)?.raw ?? state);
      if (directory) this.directoryReferences.set(stateMonitor(child)?.raw ?? child, { ...directory, release: directory.lifetime.acquire() });
      try {
        state.substitutionStatus = fileShortcut
          ? await this.finishShell(child, captureIO, await this.runCommandIsolated(fileShortcut, child, captureIO, true))
          : await this.run(part.script, child, captureIO);
      }
      finally {
        try {
          if (!this.releaseExtensionsSyncIfEmpty(child)) await this.releaseExtensions(child);
        } finally {
          try {
            if (!references.closeSyncIfEmpty()) await references.close();
            if (!lifetime.releaseSyncIfIdle()) await lifetime.release();
          }
          finally {
            try { await io[invocationScope].cleanup(() => this.releaseCwd(child)); }
            finally { stateMonitor(child)?.closeValues(); }
          }
        }
      }
      const pendingCapture = lifetime.settled();
      if (pendingCapture) await pendingCapture;
      state.status = state.substitutionStatus;
      const bytes = capture.takeBytes();
      if (capture.ignoredNull) {
        await writeDiagnostic(io.stderr, `${io.scriptName ?? "shell"}: line ${warningLine}: warning: command substitution: ignored null byte in input\n`);
      }
      if (bytes.length === 0) return "";
      try { return fatalUtf8Decoder.decode(bytes); }
      catch (error) {
        this.signal.throwIfAborted();
        if (!(error instanceof TypeError) || ("code" in error && error.code !== "ERR_ENCODING_INVALID_ENCODED_DATA")) throw error;
        return shellValueFromBytes(bytes, io[valueScope]);
      }
    }
    let specialValue: ShellValue | undefined;
    if (part.specialParameter) {
      const hook = state.extensions?.specialParameters.get(part.specialParameter.name);
      if (!hook) throw new TypeError("Missing captured shell special parameter handler");
      specialValue = hook.lookup(this.extensionContext(state, io));
    }
    const selector = getArraySelector(part);
    if (selector) {
      const store = requireArrays(state);
      const binding = store.get(part.name);
      if (selector.kind === "element") {
        const index = numericIndex(selector.index);
        if (index === undefined) throw new ArrayFailure("index outside 0..9223372036854775807");
        const length = this.presenceArrayLength(state, part.name);
        const value = binding ? binding.getValue(index)
          : length !== undefined ? this.presenceArrayElement(state, part.name, index)
          : index === 0 && state.variables[part.name] !== undefined ? stateMonitor(state)?.values.get(part.name, state.variables[part.name]!) ?? state.variables[part.name] : undefined;
        if (["-", "+", ":-", ":+"].includes(part.operator ?? "")) {
          const missing = value === undefined || part.operator!.startsWith(":") && shellValueByteLength(value) === 0;
          const alternate = part.operator!.endsWith("+") ? !missing : missing;
          if (alternate) return concatShellValues(await this.valueWord(part.alternate!, state, io, false, false, hereString, false, undefined, hereDocument), io[valueScope]);
          return part.operator!.endsWith("+") ? "" : value ?? "";
        }
        this.requireParameter(value === undefined ? undefined : shellValueText(value), `${part.name}[${selector.index}]`, state, io, part.line);
        return part.length ? this.valueLength(value ?? "", state, io) : value ?? "";
      }
      if (part.length) {
        const length = this.presenceArrayLength(state, part.name);
        if (state.nounset && (binding ? !binding.assigned : length === undefined)) throw new NounsetFailure(`${part.name}: unbound variable`, io.diagnosticLine ?? part.line);
        return String(binding?.values.size ?? length ?? (state.variables[part.name] === undefined ? 0 : 1));
      }
      const values = await this.arrayMembers(part.name, state, io, selector.kind === "keys" || part.keys === true, part.substring);
      if (values.length === 0 && selector.kind === "members" && selector.separator === "*" && part.quoted && !part.operator && !part.substring && indirectArrayTarget in part) {
        this.requireParameter(undefined, part.nounsetName ?? part.name, state, io, part.line);
      }
      if (io.nameExpansionContext === "document" && io.documentExpansion && part.substring && selector.separator === "@" && values.length === 1 && shellValueByteLength(values[0]!) === 0) io.documentExpansion.emptySlice = true;
      const space = io.nameExpansionContext === "document" && (selector.kind === "keys" || part.keys === true || !!part.substring)
        || ((selector.kind === "keys" || part.keys === true) ? Boolean(hereDocument || (selector.separator === "@" ? !part.quoted && !split || this.ifs(state) === "" : !part.quoted && split && this.ifs(state) === "")) : (!split && selector.separator === "@" && (io.nameExpansionContext === "document" || !part.substring || !part.quoted || this.ifs(state) === "")));
      return this.arrayJoin(store.owner, values, space ? " " : this.ifsSeparator(state, io));
    }
    if (part.substring && (part.name === "@" || part.name === "*")) {
      const values = await this.positionalSlice(part, state, io);
      if (io.nameExpansionContext === "document" && io.documentExpansion && part.name === "@" && values.length === 1 && shellValueByteLength(values[0]!) === 0) io.documentExpansion.emptySlice = true;
      const separator = io.nameExpansionContext === "document" || part.name === "@" && (this.ifs(state) === "" || !split && !part.quoted) ? " " : this.ifsSeparator(state, io);
      return concatShellValues(values.flatMap((entry, index) => index ? [separator, entry] : [entry]), io[valueScope]);
    }
    let positionalValue: ShellValue | undefined;
    if ((part.name === "@" || part.name === "*") && part.operator !== "+") {
      const separator = io.nameExpansionContext === "document" || part.name === "@" && (!split || hereString) ? " " : this.ifsSeparator(state, io);
      if (typeof separator === "string" && !stateMonitor(state)?.positionals.hasObjectValues()) {
        const offset = state.positionalOffset ?? 0;
        positionalValue = (offset ? state.positional.slice(offset) : state.positional).join(separator);
      } else {
        const values = this.positionalValues(state);
        positionalValue = concatShellValues(values.flatMap((entry, index) => index ? [separator, entry] : [entry]), io[valueScope]);
      }
    }
    const namerefName = part.indirect && state.variableAttributes?.get(part.name)?.includes("n");
    let value = namerefName ? state.variables[part.name] === undefined ? undefined : this.findReferenceName(state, part.name)
      : part.specialParameter ? specialValue === undefined ? undefined : shellValueText(specialValue)
      : part.name === "?" ? String(state.status)
      : part.name === "-" ? shellOptionFlags(state)
      : part.name === "#" ? String(state.positional.length - (state.positionalOffset ?? 0))
      : part.name === "@" || part.name === "*" ? part.operator === "+" ? state.positional.length > (state.positionalOffset ?? 0) ? "set" : undefined : shellValueText(positionalValue!)
      : /^0+$/u.test(part.name) ? state.arg0 ?? "virtual-bash"
      : /^\d+$/u.test(part.name) ? state.positional[(state.positionalOffset ?? 0) + Number(part.name) - 1]
      : part.name === "LINENO" ? (state.extensions ? String(io.diagnosticLine ?? part.line ?? 1) : state.variables.LINENO ?? String(io.diagnosticLine ?? part.line ?? 1)) : this.variable(state, part.name);
    let retained: ShellValue | undefined = part.specialParameter ? specialValue : positionalValue ?? value;
    let lengthName: string | undefined;
    if (value !== undefined && !namerefName) {
      if (/^[a-zA-Z_][a-zA-Z_0-9]*$/u.test(part.name)) {
        const name = this.referenceName(state, part.name);
        const binding = arrayStore(state)?.get(name);
        const index = binding?.associative ? binding.keys.get("30")?.index ?? -1 : 0;
        retained = dynamicVariableNames.has(name) || name === "LINENO" ? value : binding?.getValue(index) ?? stateMonitor(state)?.values.get(name, value) ?? value;
        if (part.length && !part.operator && !part.specialParameter && !binding && !dynamicVariableNames.has(name) && name !== "LINENO") lengthName = name;
      } else if (/^0+$/u.test(part.name)) retained = stateMonitor(state)?.positionals.get(zeroPositionKey, value) ?? value;
      else if (/^[0-9]+$/u.test(part.name)) retained = stateMonitor(state)?.positionals.get(String((state.positionalOffset ?? 0) + Number(part.name) - 1), value) ?? value;
    }
    if (part.substring) {
      this.requireParameter(value, part.name, state, io, part.line);
      return await this.substring(part, retained, state, io) ?? "";
    }
    if (part.operator) {
      if (["#", "##", "%", "%%", "^", "^^", ",", ",,"].includes(part.operator) || part.operator.startsWith("/")) {
        this.requireParameter(value, part.name, state, io, part.line);
        return this.parameterPattern(part, retained ?? "", state, io, hereString);
      }
      const missing = value === undefined || ((part.name === "@" || part.name === "*") && (state.positional.length - (state.positionalOffset ?? 0)) === 0) || (part.operator.startsWith(":") && value === "");
      const operator = part.operator.at(-1)!;
      if ((operator === "+" && !missing) || (operator !== "+" && missing)) {
        const operandIO = this.parameterOperandIO(part.alternate!, state, io);
        const altWord = !hereDocument && !part.quoted && operator === "="
          ? { ...part.alternate!, parts: expandTildes(part.alternate!.parts, state, this.budget) }
          : part.alternate!;
        if (operator === "=" && arrayStore(state)?.get(part.name)) {
          await this.arrayZero(state, part.name, io, async () => {
            return this.arrayJoin(requireArrays(state).owner, await this.valueWord(altWord, state, operandIO, false, false, hereString, false, undefined, hereDocument || part.quoted || operator === "="), "");});
          const assigned = requireArrays(state).get(part.name)!;
          retained = assigned.getValue(assigned.associative ? assigned.keys.get("30")!.index : 0) ?? "";
          return part.length ? this.valueLength(retained, state, io) : retained;
        }
        retained = concatShellValues(await this.valueWord(altWord, state, operandIO, false, false, hereString, false, undefined, hereDocument || part.quoted || operator === "="), io[valueScope]);
        const alternate = shellValueText(retained);
        if (operator === "?") throw new ParameterExpansionFailure(`${part.name}: ${alternate || (part.operator.startsWith(":") ? "parameter null or not set" : "parameter not set")}`, io.diagnosticLine ?? part.line);
        if (operator === "=") {
          if (!/^[a-zA-Z_][a-zA-Z_0-9]*$/u.test(part.name)) throw new PublicDiagnostic("Cannot assign special parameter");
          await this.writeVariable(state, part.name, retained, io);
          retained = stateMonitor(state)?.values.get(part.name, state.variables[part.name] ?? "") ?? state.variables[part.name] ?? "";
        }
        value = alternate;
      } else if (operator === "+") { value = ""; retained = ""; }
    } else this.requireParameter(value, part.nounsetName ?? part.name, state, io, part.line);
    return part.length ? this.valueLength(retained ?? "", state, io, lengthName) : retained ?? "";
  }
  private async valueLength(value: ShellValue, state: State, io: IO, name?: string): Promise<string> {
    this.signal.throwIfAborted();
    const limit = this.budget.limits.maxExpansionBytes;
    const store = name === undefined ? undefined : stateMonitor(state)?.values;
    const cached = store?.lengths?.get(name!);
    if (cached) {
      if (cached.bytes > limit) this.budget.fail("maxExpansionBytes");
      return String(byteLocale(state.variables) ? cached.bytes : cached.count);
    }
    const work = { remaining: Math.min(Number.MAX_SAFE_INTEGER, limit * 4 + 1024), signal: this.signal, exhausted: (): never => this.budget.fail("maxExpansionBytes") };
    let measured: { bytes: number; count: number };
    if (typeof value === "string") {
      measured = await scanString(value, work);
      if (measured.bytes > limit) this.budget.fail("maxExpansionBytes");
    } else {
      if (shellValueByteLength(value) > limit) this.budget.fail("maxExpansionBytes");
      const bytes = shellValueBytes(value, io[valueScope]);
      if (byteLocale(state.variables)) return String(bytes.length);
      let count = 0;
      for (let offset = 0; offset < bytes.length; offset += shellCharacterWidth(bytes, offset, false)) {
        count++;
        const pending = stringCheckpoint(work);
        if (pending) await pending;
      }
      measured = { bytes: bytes.length, count };
    }
    if (store) {
      const reservation = store.scope.reserve(64, 1);
      (store.lengths ??= new Map()).set(name!, { bytes: measured.bytes, count: measured.count, release: reservation.release });
    }
    return String(byteLocale(state.variables) ? measured.bytes : measured.count);
  }
  ifs(state: State): string | undefined {
    // Bash retains array elements but uses no separators while IFS is an array.
    return arrayStore(state)?.get("IFS") ? "" : state.variables.IFS;
  }
  private ifsSeparator(state: State, io: IO): ShellValue {
    // Indexed printf writes retain the cached join character even though IFS
    // array conversion disables ordinary field splitting.
    const text = state.variables.IFS ?? (arrayStore(state)?.get("IFS") ? "" : " ");
    const value = stateMonitor(state)?.values.get("IFS", text) ?? text;
    const byteCount = byteLocale(state.variables);
    if (typeof value === "string" && (!byteCount || !value || value.charCodeAt(0) < 128)) return value ? String.fromCodePoint(value.codePointAt(0)!) : "";
    const bytes = shellValueBytes(value, io[valueScope]);
    return bytes.length ? shellValueFromBytes(bytes.subarray(0, shellCharacterWidth(bytes, 0, byteCount)), io[valueScope]) : "";
  }
  async substring(part: Extract<WordPart, { kind: "variable" }>, value: ShellValue | undefined, state: State, io: IO): Promise<ShellValue | undefined> {
    const owner = arrayStore(state)?.get(part.name) ? requireArrays(state).owner : undefined;
    const expression = part.substring!;
    const line = io.diagnosticLine ?? part.line;
    if (!expression.offset.parts.length && !expression.length) throw new ExpansionFailure(`${expression.source}: bad substitution`, line);
    if (value === undefined) return "";
    const limit = this.budget.limits.maxExpansionBytes;
    if ((typeof value !== "string" || value.length * 3 > limit) && shellValueByteLength(value) > limit) this.budget.fail("maxExpansionBytes");
    const scratch = this.budget.values.scope();
    const work = { remaining: Math.min(Number.MAX_SAFE_INTEGER, limit * 4 + 1024), signal: this.signal, exhausted: (): never => this.budget.fail("maxExpansionBytes") };
    try {
    const variables = new Proxy(this.arithmeticVariables(state, line), { get: (target, key) => {
      this.signal.throwIfAborted();
      const value: unknown = Reflect.get(target, key);
      if (typeof value === "string" && shellValueByteLength(value) > limit) this.budget.fail("maxExpansionBytes");
      return value;
    } });
    const arithmetic = async (word: Word): Promise<{ value: bigint; source: string }> => {
      const operandIO = this.parameterOperandIO(word, state, io);
      let source = "";
      let bytes = 0;
      let retained: ValueReservation | undefined;
      for (const entry of word.parts) {
        this.signal.throwIfAborted();
        const text = entry.kind === "text" ? entry.value : await this.part(entry, state, operandIO);
        const fragmentBytes = shellValueByteLength(text);
        bytes += fragmentBytes;
        if (bytes > limit) this.budget.fail("maxExpansionBytes");
        owner?.reserve({ metadata: 32, payload: fragmentBytes, work: text.length + 4 });
        const pending = stringCheckpoint(work, text.length + 1);
        if (pending) await pending;
        const next = scratch.reserve((source.length + text.length) * 2, 0);
        source += text;
        retained?.release();
        retained = next;
      }
      this.signal.throwIfAborted();
      try { return { value: await this.shellArithmetic(prepareArithmetic(source, this.budget.parsing), state, io, variables), source }; }
      catch (error) {
        this.rethrowArithmeticControl(error);
        throw new ExpansionFailure(`${part.name}: ${message(error, this.budget.onInternalError)}`, line);
      }
      finally { retained?.release(); }};
    const offsetExpression = await arithmetic(expression.offset);
    const byteCount = byteLocale(state.variables);
    if (typeof value === "string" && !byteCount) {
      const text = value;
      let offset = offsetExpression.value;
      if (offset < 0n && !expression.length) {
        let start = text.length;
        while (offset < 0n && start > 0) {
          const pending = stringCheckpoint(work);
          if (pending) await pending;
          start = previousCodePointOffset(text, start);
          offset++;
        }
        if (offset < 0n) return undefined;
        scratch.reserve((text.length - start) * 2, 0);
        return sliceScalarString(text, start);
      }
      let size: bigint | undefined;
      if (offset < 0n) {
        size = BigInt((await scanString(text, work)).count);
        offset += size;
        if (offset < 0n) return undefined;
      }
      const start = await scanString(text, work, 0, text.length, Number(offset));
      // Out-of-range offsets must skip even a side-effecting length operand.
      if (BigInt(start.count) < offset) return undefined;
      let maximum = Infinity;
      if (expression.length) {
        const length = await arithmetic(expression.length);
        let count = length.value;
        if (count < 0n) {
          size ??= offset + BigInt((await scanString(text, work, start.end)).count);
          count += size - offset;
          if (count < 0n) throw new ExpansionFailure(`${length.source}: substring expression < 0`, line);
        }
        maximum = Number(count);
      }
      const finish = (await scanString(text, work, start.end, text.length, maximum)).end;
      if (finish > start.end) scratch.reserve((finish - start.end) * 2, 0);
      return sliceScalarString(text, start.end, finish);
    }
    const bytes = typeof value === "string" ? undefined : shellValueBytes(value, scratch);
    let count = typeof value === "string"
      ? stateMonitor(state)?.values.encodedBytes(value).byteLength ?? shellValueByteLength(value)
      : bytes!.byteLength;
    if (bytes && !byteCount) {
      count = 0;
      for (let position = 0; position < bytes.length; position += shellCharacterWidth(bytes, position, false)) {
        count++;
        const pending = stringCheckpoint(work);
        if (pending) await pending;
      }
    }
    const size = BigInt(count);
    const offset = offsetExpression.value < 0n ? size + offsetExpression.value : offsetExpression.value;
    if (offset < 0n || offset > size) return undefined;
    let end = size;
    if (expression.length) {
      const length = await arithmetic(expression.length);
      end = length.value < 0n ? size + length.value : offset + length.value;
      if (end < offset) throw new ExpansionFailure(`${length.source}: substring expression < 0`, line);
      if (end > size) end = size;
    }
    this.signal.throwIfAborted();
    let start = Number(offset), finish = Number(end);
    if (bytes && !byteCount) {
      start = finish = 0;
      for (let index = 0; index < Number(end); index++) {
        finish += shellCharacterWidth(bytes, finish, false);
        if (index < Number(offset)) start = finish;
        const pending = stringCheckpoint(work);
        if (pending) await pending;
      }
    }
    // Arithmetic can replace the cached input; acquire its bytes after the last await.
    const source = typeof value === "string"
      ? stateMonitor(state)?.values.encodedBytes(value) ?? shellValueBytes(value, scratch)
      : bytes!;
    return shellValueFromBytes(source.subarray(start, finish), io[valueScope]);
    } finally { scratch.close(); }
  }
  private tryFastParameterPatternSync(_part: Extract<WordPart, { kind: "variable" }>, _value: ShellValue, _state: State, _io: IO): string | undefined { return undefined; }
  async parameterPattern(part: Extract<WordPart, { kind: "variable" }>, value: ShellValue, state: State, io: IO, hereString: boolean): Promise<ShellValue> {
    const fastRes = this.tryFastParameterPatternSync(part, value, state, io);
    if (fastRes !== undefined) {
      io[valueScope]?.reserve(fastRes.length * 2 + 32, 0);
      return fastRes;
    }
    const limit = this.budget.limits.maxExpansionBytes;
    if (shellValueByteLength(value) > limit) this.budget.fail("maxExpansionBytes");
    const scratch = this.budget.values.scope();
    try {
      const apply = await this.prepareParameterPattern(part, state, io, hereString, scratch);
      return await apply(value);
    } finally { scratch.close(); }
  }
  private async prepareParameterPattern(part: Extract<WordPart, { kind: "variable" }>, state: State, io: IO, hereString: boolean, patternScope: ValueScope): Promise<(value: ShellValue) => Promise<ShellValue>> {
    const limit = this.budget.limits.maxExpansionBytes;
    const work: StringWork = { remaining: Math.min(Number.MAX_SAFE_INTEGER, limit * 4 + 1024), signal: this.signal, exhausted: (): never => this.budget.fail("maxExpansionBytes"), allocation: patternScope };
    let trimParts: { value: ShellValue; literal: boolean }[] | undefined;
    let pattern = "";
    const replacements: { value: string; quoted: boolean }[] = [];
    const operator = part.operator!;
    if (!part.operator!.startsWith("/")) {
      const parts: { value: ShellValue; literal: boolean }[] = [];
      await this.valueWord(part.alternate!, state, this.parameterOperandIO(part.alternate!, state, io), false, true, hereString, false, (_text, literal, original) => {
        patternScope.reserveBytes(64);
        parts.push({ value: original, literal });});
      trimParts = parts;
    } else {
    // The anchor precedes the lexical pattern, so Bash does not expand a following tilde.
    const anchored = part.operator === "/#" || part.operator === "/%";
    const patternWord: Word = anchored
      ? { ...part.alternate!, parts: [{ kind: "text", value: "", quoted: true }, ...part.alternate!.parts] }
      : part.alternate!;
    const patternFields = await this.word(patternWord, state, this.parameterOperandIO(part.alternate!, state, io), false, true, hereString);
    let patternUnits = 0;
    for (const field of patternFields) {
      const pending = stringCheckpoint(work, field.length + 1);
      if (pending) await pending;
      patternUnits += field.length;
    }
    patternScope.reserve(patternUnits * 2, 0);
    pattern = patternFields.join("");
    patternScope.reserve(64, 0);
    let replacementBytes = 0;
    const replacementIO = part.replacement ? this.parameterOperandIO(part.replacement, state, io) : io;
    for (const [index, entry] of (part.replacement?.parts ?? []).entries()) {
      let value = entry.kind === "text" ? entry.value : await this.part(entry, state, replacementIO, hereString);
      if (index === 0 && entry.kind === "text" && !entry.quoted && value.startsWith("~")) {
        const slash = value.indexOf("/");
        const end = slash === -1 ? value.length : slash;
        patternScope.reserve((end - 1) * 2, 0);
        const home = resolveTildePrefix(value.slice(1, end), state, this.budget);
        if (home !== undefined) {
          patternScope.reserve((home.length + value.length - end) * 2, 0);
          value = home + value.slice(end);
        }
      }
      replacementBytes += shellValueByteLength(value);
      if (replacementBytes > limit) this.budget.fail("maxExpansionBytes");
      const pending = stringCheckpoint(work, value.length + 1);
      if (pending) await pending;
      patternScope.reserve(64 + value.length * 2, 0);
      replacements.push({ value, quoted: entry.quoted });
    }
    }
    const byteMode = byteLocale(state.variables);
    const trim = trimParts ? await prepareParameterTrim(trimParts, operator, byteMode, work, io[valueScope], limit, !!state.extglob) : undefined;
    let memberWorkLimit = Math.min(Number.MAX_SAFE_INTEGER, limit * 4 + 1024);
    let prefixLength: number | undefined;
    let matches: Awaited<ReturnType<typeof compilePattern>> | undefined;
    let boundaries: Awaited<ReturnType<typeof compilePatternBoundaries>> | undefined;
    return async (value) => {
    const fastRes = this.tryFastParameterPatternSync(part, value, state, io);
    if (fastRes !== undefined) {
      io[valueScope]?.reserve(fastRes.length * 2 + 32, 0);
      return fastRes;
    }
    const valueBytes = shellValueByteLength(value);
    if (valueBytes > limit) this.budget.fail("maxExpansionBytes");
    const scratch = this.budget.values.scope();
    // Matchers capture this work object. Members run sequentially, each with
    // its own work allowance and temporary allocations; tokens live in patternScope.
    work.remaining = memberWorkLimit;
    delete work.steps;
    work.allocation = scratch;
    try {
    if (trim) return await trim(value);
    if (!pattern && operator !== "/#" && operator !== "/%") return value;
    // Bash searches an empty value only for a leading star (or a suffix-anchored pattern).
    if (!valueBytes && pattern && operator !== "/%" && !pattern.startsWith("*")) return value;
    if (!matches && !boundaries) {
      work.allocation = patternScope;
      const matchPattern = byteMode && !isWellFormedString(pattern, true)
        ? (await projectParameterBytes(shellValueBytes(pattern, patternScope), work)).bytes : pattern;
      // A literal prefix needs only its character count, not an all-position table.
      if (operator === "/#") {
        prefixLength = 0;
        for (let cursor = 0; cursor < matchPattern.length; cursor = nextCodePointOffset(matchPattern, cursor)) {
          const pending = stringCheckpoint(work);
          if (pending) await pending;
          const character = matchPattern[cursor]!;
          if (character === "\\" && cursor + 1 < matchPattern.length) cursor++;
          else if ("*?[".includes(character) || state.extglob && "+@!".includes(character) && matchPattern[cursor + 1] === "(") {
            prefixLength = undefined;
            break;
          }
          prefixLength++;
        }
      }
      if (prefixLength !== undefined) matches = await compilePattern(matchPattern, work, !!state.nocasematch, !!state.extglob, false, false, !byteMode);
      else boundaries = await compilePatternBoundaries(matchPattern, work, !!state.nocasematch, !!state.extglob, !byteMode);
      // Preserve the preprocessing charge in each member's work allowance.
      memberWorkLimit = work.remaining;
      work.allocation = scratch;
    }
    let text: string;
    let bytes: Uint8Array | undefined;
    let offsets: Int32Array | undefined;
    if (typeof value === "string" && isWellFormedString(value, byteMode)) text = value;
    else {
      bytes = shellValueBytes(value, scratch);
      const subject = await projectParameterBytes(bytes, work);
      text = byteMode ? subject.bytes : subject.text;
      if (!byteMode) {
        scratch.reserve((text.length + 1) * 4, 0);
        offsets = new Int32Array(text.length + 1);
        for (let index = 0; index < subject.offsets.length; index++) {
          const pending = stringCheckpoint(work);
          if (pending) await pending;
          if (subject.offsets[index]! >= 0) offsets[subject.offsets[index]!] = index;
        }
      }
    }
    let prefixEnd: number | undefined;
    if (prefixLength !== undefined) {
      prefixEnd = 0;
      for (let index = 0; index < prefixLength && prefixEnd < text.length; index++) {
        const pending = stringCheckpoint(work);
        if (pending) await pending;
        prefixEnd = nextCodePointOffset(text, prefixEnd);
      }
      if (!await matches!(text, 0, prefixEnd)) return value;
    }
    await scanString(text, work);
    const result: ShellValue[] = [];
    let resultBytes = 0;
    const append = (fragment: string | Uint8Array, start = 0, end = fragment.length, positions?: Int32Array): Promise<void> | undefined => {
      start = positions?.[start] ?? start;
      end = positions?.[end] ?? end;
      if (start === end) return;
      let cursor = start;
      // Most fragments are tiny. Resume only at a work checkpoint, without
      // allocating promises for every gap and replacement in a dense match.
      const scan = (): Promise<void> | undefined => {
        work.signal.throwIfAborted();
        while (cursor < end) {
          let units = 1;
          if (typeof fragment === "string") {
            const point = cursor + 1 < end ? fragment.codePointAt(cursor)! : fragment.charCodeAt(cursor);
            cursor += point > 0xffff ? 2 : 1;
            resultBytes += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
          } else {
            resultBytes += end - start;
            units = end - start + 1;
            cursor = end;
          }
          if (resultBytes > limit) this.budget.fail("maxExpansionBytes");
          const pending = stringCheckpoint(work, units);
          if (pending) return pending.then(scan);
        }
        scratch.reserve(32 + (typeof fragment === "string" ? (end - start) * 2 : 0), 0);
        result.push(typeof fragment === "string" ? fragment.slice(start, end) : shellValueFromBytes(fragment.subarray(start, end), scratch));
      };
      return scan();
    };
    const ends = prefixEnd === undefined
      ? await boundaries!(text, false, operator === "/%")
      : undefined;
    let position = 0;
    search: while (position <= text.length) {
      let found = false;
      for (let start = position; start <= text.length; start = nextCodePointOffset(text, start)) {
        if (operator === "/#" && start !== 0) break;
        let pending = stringCheckpoint(work);
        if (pending) await pending;
        const end = prefixEnd ?? ends![start]!;
        if (end < 0) {
          if (start === text.length) break;
          continue;
        }
        pending = append(bytes ?? text, position, start, offsets);
        if (pending) await pending;
        for (const replacement of replacements) {
          if (replacement.quoted || state.patsub_replacement === false) {
            pending = append(replacement.value);
            if (pending) await pending;
          }
          else {
            let fragment = 0;
            for (let cursor = 0; cursor < replacement.value.length; cursor++) {
              pending = stringCheckpoint(work);
              if (pending) await pending;
              if (replacement.value[cursor] === "\\" && ["&", "\\"].includes(replacement.value[cursor + 1] ?? "")) {
                pending = append(replacement.value, fragment, cursor);
                if (pending) await pending;
                pending = append(replacement.value, cursor + 1, cursor + 2);
                if (pending) await pending;
                cursor++;
                fragment = cursor + 1;
                continue;
              }
              if (replacement.value[cursor] !== "&") continue;
              pending = append(replacement.value, fragment, cursor);
              if (pending) await pending;
              pending = append(bytes ?? text, start, end, offsets);
              if (pending) await pending;
              fragment = cursor + 1;
            }
            pending = append(replacement.value, fragment);
            if (pending) await pending;
          }
        }
        position = end;
        found = true;
        if (operator !== "//" || end === text.length) {
          pending = append(bytes ?? text, end, text.length, offsets);
          if (pending) await pending;
          break search;
        }
        if (end === start) {
          position = nextCodePointOffset(text, end);
          pending = append(bytes ?? text, end, position, offsets);
          if (pending) await pending;
          if (position === text.length) break search;
        }
        break;
      }
      if (!found) {
        if (position === 0) return value;
        const pending = append(bytes ?? text, position, text.length, offsets);
        if (pending) await pending;
        break;
      }
    }
    const output = concatShellValues(result, io[valueScope]);
    if (result.length === 1) io[valueScope]?.hold(output);
    return output;
    } finally { work.allocation = patternScope; scratch.close(); }
    };
  }
  async word(word: Word, state: State, io: IO, split = true, pattern = false, hereString = false, conditionalPattern = false, regexAppend?: (text: string, literal: boolean, value: ShellValue) => void): Promise<string[]> {
    return (await this.valueWord(word, state, io, split, pattern, hereString, conditionalPattern, regexAppend)).map(shellValueText);
  }
  fastValueWord(_word: Word, _state: State, _io: IO, _split: boolean, _pattern: boolean, _hereDocument: boolean, _braces: boolean, _assignmentStart?: number, _overrideDiagnosticLine?: number): ShellValue | undefined { return undefined; }
  isPureArgWord(_word: Word, _rawState: State): boolean { return false; }
  async valueWord(word: Word, state: State, io: IO, split = true, pattern = false, hereString = false, conditionalPattern = false, regexAppend?: (text: string, literal: boolean, value: ShellValue) => void, hereDocument = false, braces = split && !pattern && !hereString && !hereDocument, assignmentStart?: number, skipFast = false, directories?: GlobDirectoryCache, listing?: GlobDirectoryListing, ignore?: GlobIgnoreCache): Promise<ShellValue[]> {
    if (!conditionalPattern && !regexAppend && !skipFast && io.nameExpansionContext !== "case") {
      const fast = this.fastValueWord(word, state, io, split, pattern, hereDocument, braces, assignmentStart);
      if (fast !== undefined) return [fast];
      if (!split && !pattern && word.parts.length === 1 && !hasActiveVariableAttributes(state) && !guestArrays(state)) {
        const part = word.parts[0]!;
        if (part.kind === "arithmetic" || (part.kind === "variable" && !part.indirect && !part.prefixNames && !part.specialParameter && part.name !== "@" && part.name !== "*" && getArraySelector(part) === undefined && !["-", "+", ":-", ":+"].includes(part.operator ?? "") && isShellIdentifier(part.name))) {
          const val = await this.valuePart(part, state, io, hereString, false, hereDocument);
          if (1 > this.budget.limits.maxExpansionFields) this.budget.fail("maxExpansionFields");
          const maxBytes = this.budget.limits.maxExpansionBytes;
          if ((typeof val !== "string" || val.length * 3 > maxBytes) && shellValueByteLength(val) > maxBytes) this.budget.fail("maxExpansionBytes");
          if (typeof val !== "string") io[valueScope]?.hold(val);
          return [val];
        }
      }
    }
    if (braces && state.braceexpand !== false && word.parts.some(part => part.kind === "text" && !part.quoted && part.value.includes("{"))) {
      const fields: ShellValue[] = [];
      let bytes = 0;
      // Only literal alternatives can share listings: substitutions may mutate the filesystem.
      const ownDirectories: GlobDirectoryCache | undefined = !directories && split && word.parts.every(part => part.kind === "text")
        ? { entries: new Map(), remainingBytes: Math.min(64 * 1024, this.budget.limits.maxExpansionBytes), scope: this.budget.values.scope() } : undefined;
      const listing: GlobDirectoryListing | undefined = split && !state.noglob && word.parts.every(part => part.kind === "text")
        ? { path: "" } : undefined;
      const ignore: GlobIgnoreCache = {};
      try {
      for await (const expanded of expandBraces(word, this.budget, this.signal)) {
        const values = await this.valueWord(expanded, state, io, split, pattern, hereString, conditionalPattern, regexAppend, hereDocument, false, assignmentStart, false, directories ?? ownDirectories, listing, ignore);
        if (values.length > this.budget.limits.maxExpansionFields - fields.length) this.budget.fail("maxExpansionFields");
        for (const value of values) {
          const size = shellValueByteLength(value);
          if (size > this.budget.limits.maxExpansionBytes - bytes) this.budget.fail("maxExpansionBytes");
          bytes += size;
          io[valueScope]?.reserve(32 + (typeof value === "string" ? value.length * 2 : 0), 0);
          fields.push(value);
        }
      }
      return fields;
      } finally {
        ignore.prepared?.scope.close();
        listing?.entries?.[Symbol.dispose]();
        if (ownDirectories) {
          for (const entries of ownDirectories.entries.values()) entries?.[Symbol.dispose]();
          ownDirectories.scope.close();
        }
      }
    }
    const arrayOwned = word.parts.some(part => part.kind === "variable" && !part.prefixNames && (getArraySelector(part) !== undefined || arrayStore(state)?.get(part.name) !== undefined || (part.indirect || state.variableAttributes?.get(part.name)?.includes("n")) && state.variables[part.name]?.includes("[") === true));
    const prefixOwned = word.parts.some(part => part.kind === "variable" && (part.prefixNames === "@" || (part.transform || memberPatternOperators.includes(part.operator ?? "")) && part.name === "@"));
    let positionalOwned = split && word.parts.some(part => part.kind === "variable" && part.name === "@" && part.quoted && !part.length && (!part.operator || defaultParameterOperators.includes(part.operator)) && !part.transform);
    const owner = arrayOwned ? this.arrayExpansionOwner(state, io) : undefined;
    const holding = owner?.hold();
    const scratch = !owner && split && this.ifs(state) !== "" && word.parts.some(part => !part.quoted && part.kind !== "text")
      ? this.budget.values.scope() : undefined;
    try {
    if (owner) await this.prepareArrayObservers(state, owner);
    owner?.reserve({ metadata: 128 + word.parts.length * 32, allocatedSlots: word.parts.length + 1, work: word.parts.length + 5 });
    scratch?.reserve(word.parts.length * 32, 0);
    const fields: { fragments: ShellValue[]; bytes: boolean; patterns: string[] | undefined; present: boolean; independentPresence: boolean; quoteGroups?: object[] }[] = [];
    let emptyNameGroups: Set<object> | undefined;
    let quoteGroup: object | undefined;
    let splitBoundary = false;
    const addField = (): void => {
      splitBoundary = false;
      if (fields.length >= this.budget.limits.maxExpansionFields) this.budget.fail("maxExpansionFields");
      scratch?.reserve(32, 0);
      owner?.reserve({ metadata: 32, allocatedSlots: 1, work: 3 });
      fields.push({ fragments: [], bytes: false, patterns: undefined, present: false, independentPresence: false });};
    addField();
    let expansionBytes = 0;
    const append = (value: ShellValue, glob: boolean, present: boolean) => {
      if (splitBoundary && present) addField();
      const text = shellValueText(value);
      const size = shellValueByteLength(value);
      if (size > this.budget.limits.maxExpansionBytes - expansionBytes) this.budget.fail("maxExpansionBytes");
      expansionBytes += size;
      const field = fields.at(-1)!;
      let escapes = 0;
      if (!glob && (split || pattern)) {
        const special = (conditionalPattern || state.extglob) ? "\\*?[]-^()|+!@:" : "\\*?[]-^!:";
        for (const character of text) if (conditionalPattern && state.xtrace || special.includes(character)) escapes++;
      }
      scratch?.reserve(32, 0);
      if (owner) owner.reserve({ payload: size + (escapes ? size + escapes : 0), metadata: 64, work: text.length + 8 });
      if (escapes) {
        scratch?.reserve((field.patterns ? 32 : 32 * (field.fragments.length + 1)) + (text.length + escapes) * 2, 0);
        field.patterns ??= field.fragments.map(shellValueText);
        field.patterns.push(text.replace(conditionalPattern && state.xtrace ? /./gsu : (conditionalPattern || state.extglob) ? /[\\*?[\]\-^()|+!@:]/gu : /[\\*?[\]\-^!:]/gu, "\\$&"));
      } else if (field.patterns) {
        scratch?.reserve(32, 0);
        field.patterns.push(text);
      }
      if (typeof value !== "string" || field.bytes) {
        if (!scratch) io[valueScope]?.reserve(32 * (field.bytes ? 1 : field.fragments.length + 1), field.bytes ? 1 : field.fragments.length + 1);
        if (typeof value !== "string") io[valueScope]?.hold(value);
        field.bytes = true;
      }
      regexAppend?.(text, !glob, value);
      field.fragments.push(value);
      field.present ||= present;
      if (present) {
        if (size > 0 || !quoteGroup) field.independentPresence = true;
        else {
          io[valueScope]?.reserve(32, 0);
          field.quoteGroups ??= [];
          field.quoteGroups.push(quoteGroup);
        }
      }};
    // Lists retain a leading whitespace boundary, so a following delimiter cannot create an empty field there.
    const appendSplit = async (value: ShellValue, list = false, quoted = false): Promise<void> => {
      this.budget.cpuCheckpoint();
      if (shellValueByteLength(value) === 0) return;
      if (arrayStore(state)?.get("IFS")) { append(value, !quoted, true); return; }
      const ifs = this.ifs(state);
      const separators = quoted && ifs === "" ? " \t\n" : ifs ?? " \t\n";
      const retainedSeparators = quoted && ifs === "" ? separators : stateMonitor(state)?.values.get("IFS", separators) ?? separators;
      let byteSeparators = false;
      if (byteLocale(state.variables) && typeof retainedSeparators === "string") {
        const work = this.splitWork ??= { scanned: 0 };
        for (let index = 0; index < retainedSeparators.length; index++) {
          if (retainedSeparators.charCodeAt(index) > 127) { byteSeparators = true; break; }
          if (++work.scanned >= 4096) { work.scanned = 0; await yieldTurn(this.signal); }
        }
      }
      if (typeof value !== "string" || typeof retainedSeparators !== "string" || byteSeparators) {
        for await (const piece of this.splitRawValue(value, retainedSeparators, io, byteLocale(state.variables))) {
          if (piece.separator) {
            if (!piece.whitespace) { fields.at(-1)!.present ||= !splitBoundary; addField(); } else if (fields.at(-1)!.present || list && fields.length === 1) splitBoundary = true;
          } else {
            if (splitBoundary) addField();
            splitBoundary = false;
            append(piece.value, !quoted, true);
          }
        }
        return;
      }
      const separatorScope = this.budget.values.scope();
      try {
      separatorScope.reserve(64, 0);
      const points = new Set<number>();
      const addSeparator = (point: number): void => {
        if (points.has(point)) return;
        separatorScope.reserve(32, 0);
        points.add(point);};
      let asciiSeparators = true;
      const work = this.splitWork ??= { scanned: 0 };
      for (let index = 0; index < separators.length; index++) {
        const unit = separators.charCodeAt(index);
        asciiSeparators &&= unit <= 127;
        addSeparator(unit);
        addSeparator(separators.codePointAt(index)!);
        if (++work.scanned >= 4096) {
          work.scanned = 0;
          await yieldTurn(this.signal);
        }
      }
      for await (const piece of this.splitValue(value, points, asciiSeparators, io, scratch)) {
        const point = typeof piece === "string" ? piece.codePointAt(0) : undefined;
        if (typeof piece === "string" && point !== undefined && piece.length === (point > 0xffff ? 2 : 1) && points.has(point)) {
          if (!" \t\n".includes(piece)) {
            fields.at(-1)!.present ||= !splitBoundary;
            addField();
          } else if (fields.at(-1)!.present || list && fields.length === 1) splitBoundary = true;
        } else {
          if (splitBoundary) addField();
          splitBoundary = false;
          append(piece, !quoted, true);
        }
      }
      } finally { separatorScope.close(); }};
    // Pop parts in source order; selected operands run before pending siblings.
    const parts = (hereDocument ? word.parts : expandTildes(word.parts, state, this.budget, assignmentStart)).map((part) => ({ part, splitText: false, io })).reverse();
    while (parts.length) {
      const entry = parts.pop()!;
      let { part } = entry;
      const { splitText, io: partIO } = entry;
      part = await this.resolveParameter(part, state, partIO);
      quoteGroup = prefixNameQuoteGroups.get(part);
      const selector = getArraySelector(part);
      const defaultMembers = part.kind === "variable" && defaultParameterOperators.includes(part.operator ?? "") && (selector?.kind === "members" || part.name === "@");
      const positionalCount = state.positional.length - (state.positionalOffset ?? 0);
      const defaultValue = defaultMembers && part.kind === "variable" ? selector?.kind === "members" ? this.arrayDefaultValue(part.name, state)
        : positionalCount > 1 ? "set" : positionalCount === 1 ? state.positional[state.positionalOffset ?? 0] : undefined : undefined;
      // An inactive whole-array alternate contributes no field inside its quotes.
      const quotedPresence = part.quoted && !((arrayOwned || prefixOwned || positionalOwned) && isQuoteMarker(part))
        && !(selector?.kind === "members" && selector.separator === "@" && defaultValue === undefined && part.kind === "variable" && (part.operator === "+" || part.operator === ":+"));
      const expandMembers = !(scalarNamerefTransform in part) && (!defaultMembers || defaultValue !== undefined && !(part.kind === "variable" && (part.operator!.endsWith("+") || (part.operator === ":?" || selector?.kind === "members" && part.operator === ":=") && defaultValue === "")));
      if (part.kind === "variable" && ["-", "+", ":-", ":+"].includes(part.operator ?? "") && (part.name === "@" || part.name === "*" && part.operator === "+" || /^\d+$/u.test(part.name) || /^[a-zA-Z_][a-zA-Z_0-9]*$/u.test(part.name))) {
        let value: ShellValue | undefined = part.name === "*" ? positionalCount ? "set" : undefined : /^\d+$/u.test(part.name)
          ? Number(part.name) === 0 ? state.arg0 ?? "virtual-bash" : state.positional[(state.positionalOffset ?? 0) + Number(part.name) - 1]
          : part.indirect && state.variableAttributes?.get(part.name)?.includes("n")
          ? state.variables[part.name] === undefined ? undefined : this.findReferenceName(state, part.name)
          : this.variable(state, part.name);
        if (defaultMembers) {
          value = defaultValue;
        } else if (selector?.kind === "element") {
          const binding = arrayStore(state)?.get(part.name);
          const index = binding?.associative
            ? await this.arrayIndex(binding, selector.index, state, partIO, requireArrays(state).owner)
            : numericIndex(selector.index);
          if (index === undefined && !binding?.associative) throw new ArrayFailure("index outside 0..9223372036854775807");
          const length = binding ? undefined : this.presenceArrayLength(state, part.name);
          value = binding ? index === undefined ? undefined : binding.getValue(index)
            : length !== undefined ? (index === undefined ? undefined : this.presenceArrayElement(state, part.name, index))
            : index === 0 ? value : undefined;
        }
        const missing = value === undefined || (part.operator!.startsWith(":") && shellValueByteLength(value) === 0);
        if (part.operator!.endsWith("+") ? !missing : missing) {
          const operandIO = this.parameterOperandIO(part.alternate!, state, partIO);
          scratch?.reserve(part.alternate!.parts.length * 32, 0);
          const alternate = (part.quoted ? part.alternate!.parts : expandTildes(part.alternate!.parts, state, this.budget)).map((entry) => ({ part: copyArraySelector(entry, { ...entry, quoted: entry.quoted || part.quoted }), splitText: true, io: operandIO }));
          positionalOwned ||= split && alternate.some(({ part }) => part.kind === "variable" && part.name === "@" && part.quoted && !part.length && (!part.operator || defaultParameterOperators.includes(part.operator)) && !part.transform);
          if (!alternate.length && part.quoted) append("", false, true);
          // Array members provide field presence inside the operand's quotes.
          // Keep outer quote markers and explicit empty quotes independent.
          const arrayAlternate = alternate.some(({ part }) => getArraySelector(part) !== undefined);
          for (let index = alternate.length - 1; index >= 0; index--) {
            const entry = alternate[index]!;
            if (!arrayAlternate || !isQuoteMarker(entry.part)) parts.push(entry);
          }
          continue;
        }
      }
      if (part.kind === "variable" && part.prefixNames === "@" && split && (part.quoted || this.ifs(state) === "")) {
        let position = 0;
        for await (const name of this.prefixNames(part.name, state)) {
          if (position++) addField();
          append(name, !part.quoted, true);
        }
        if (position === 0 && quoteGroup) {
          io[valueScope]?.reserve(32, 0);
          emptyNameGroups ??= new Set<object>();
          emptyNameGroups.add(quoteGroup);
        }
      } else if (part.kind === "variable" && (part.transform === "a" || part.transform === "A" || (part.transform === "K" || part.transform === "k") && selector?.kind === "members")) {
        if (part.transform === "k" && selector?.kind === "members" && split && (part.quoted && selector.separator === "@" || !part.quoted)) {
          const name = this.findReferenceName(state, part.name) ?? "";
          const binding = arrayStore(state)?.get(name);
          const tokens: string[] = [];
          if (binding) {
            for (const idx of [...binding.values.keys()].sort((l, r) => l < r ? -1 : l > r ? 1 : 0)) {
              const k = binding.associative ? binding.keys.get(binding.keyByIndex.get(idx)!)!.text.value : String(idx);
              const v = shellValueText(binding.getValue(idx) ?? "");
              tokens.push(k, v);
            }
          } else if (state.variables[name] !== undefined) tokens.push("0", state.variables[name]!);
          for (let pos = 0; pos < tokens.length; pos++) {
            if (pos > 0) addField();
            append(tokens[pos]!, !part.quoted, true);
          }
        } else {
          const transformed = await this.variableMetaTransform(part, state, partIO);
          if (part.transform === "A" && part.quoted && split && selector?.kind === "members" && selector.separator === "@" && Array.isArray(transformed)) {
            // Bash splits the declaration prefix using IFS, but protects the array contents.
            await appendSplit(transformed[0], false, true);
            if (transformed[1]) append(transformed[1], false, true);
          } else {
            const value = Array.isArray(transformed) ? transformed.join("") : transformed;
            let attributeMemberCount: number | undefined;
            if (part.transform === "a" && part.quoted && split && selector?.kind === "members" && selector.separator === "@") {
              const baseName = this.findReferenceName(state, part.name) ?? "";
              const name = part.indirect ? shellValueText(state.variables[baseName] ?? "") : baseName;
              const binding = arrayStore(state)?.get(name);
              attributeMemberCount = binding ? binding.assigned ? binding.values.size : 1
                : this.presenceArrayLength(state, name) ?? (state.variables[name] === undefined ? 0 : 1);
            }
            const emptyMembers = attributeMemberCount === 0 || (part.transform === "A" || part.transform === "K") && split && selector?.kind === "members" && selector.separator === "@" && shellValueByteLength(value) === 0;
            if (emptyMembers && quoteGroup) {
              io[valueScope]?.reserve(32, 0);
              emptyNameGroups ??= new Set<object>();
              emptyNameGroups.add(quoteGroup);
            }
            if (attributeMemberCount !== undefined) {
              for (let position = 0; position < attributeMemberCount; position++) {
                if (position > 0) addField();
                append(value, false, true);
              }
            } else if (part.quoted || !split || this.ifs(state) === "") append(value, !part.quoted, !emptyMembers && (quotedPresence || !split || shellValueByteLength(value) > 0));
            else await appendSplit(value);
          }
        }
      } else if (part.kind === "variable" && (split || io.nameExpansionContext === "case" && part.quoted && selector && selector.kind !== "element" && selector.separator === "@") && expandMembers && (part.quoted || this.ifs(state) === "" || !part.transform && !memberPatternOperators.includes(part.operator ?? "")) && (selector && selector.kind !== "element" && !part.length && (selector.kind === "members" ? !part.quoted || selector.separator === "@" : selector.separator === "@" && (part.quoted || this.ifs(state) === "")) || (part.transform || memberPatternOperators.includes(part.operator ?? "")) && part.name === "@" || (defaultMembers && part.name === "@" || part.substring || memberPatternOperators.includes(part.operator ?? "") || part.transform === "U" || part.transform === "u" || part.transform === "L" || !part.operator && !part.transform && !part.length) && !part.quoted && this.ifs(state) === "" && (part.name === "@" || part.name === "*"))) {
        const members = selector && selector.kind !== "element" ? await this.arrayMembers(part.name, state, io, selector.kind === "keys" || part.keys === true, part.substring) : part.substring ? await this.positionalSlice(part, state, partIO) : this.positionalValues(state);
        if (selector?.kind === "members" && !part.quoted && this.ifs(state) !== "" && !part.transform && (!part.operator || defaultMembers)) {
          // Nested unquoted @ operands join with spaces before field splitting.
          const separator = splitText && selector.separator === "@" ? " " : this.ifsSeparator(state, partIO);
          await appendSplit(await this.arrayJoin(requireArrays(state).owner, members, separator), true);
          continue;
        }
        const patternScope = this.budget.values.scope();
        try {
        const applyPattern = !part.transform && memberPatternOperators.includes(part.operator ?? "") && members.length ? await this.prepareParameterPattern(part, state, partIO, hereString, patternScope) : undefined;
        for (let position = 0; position < members.length; position++) {
          if (position > 0) {
            // Bash joins unquoted trimmed array members with spaces even when IFS is empty.
            if (selector?.kind === "members" && !part.quoted && this.ifs(state) === "" && ["#", "##", "%", "%%"].includes(part.operator ?? "")) append(" ", true, true);
            else addField();
          }
          const original = members[position]!;
          const value = part.transform ? await this.transformValue(original, part.transform, state, partIO) : applyPattern ? await applyPattern(original) : original;
          if (part.quoted || this.ifs(state) === "") append(value, !part.quoted, part.quoted || shellValueByteLength(value) > 0);
          else await appendSplit(value);
        }
        if ((part.transform || memberPatternOperators.includes(part.operator ?? "")) && members.length === 0 && quoteGroup) {
          io[valueScope]?.reserve(32, 0);
          emptyNameGroups ??= new Set<object>();
          emptyNameGroups.add(quoteGroup);
        }
        } finally { patternScope.close(); }
      } else if (part.kind === "text" && !splitText) {
        const value: ShellValue = invokedValues.get(part) ?? part.byteValue ?? part.value;
        append(value, !part.quoted, quotedPresence || shellValueByteLength(value) > 0);
      } else if (part.kind === "variable" && part.name === "@" && (part.quoted || split && splitText && !part.substring && this.ifs(state) && !this.ifs(state)!.startsWith(" ")) && !part.length && (!part.operator || defaultMembers && expandMembers) && !part.transform && (split || io.nameExpansionContext === "case")) {
        const members = part.substring ? await this.positionalSlice(part, state, partIO) : this.positionalValues(state);
        for (let position = 0; position < members.length; position++) {
          // A fallback protects unquoted $@ members when IFS starts with a non-space;
          // only the spaces joining those members are subject to field splitting.
          if (position > 0) { if (part.quoted) addField(); else await appendSplit(" "); }
          append(members[position]!, false, true);
        }
      } else if (hereString && splitText && part.kind === "variable" && part.name === "*" && !part.quoted && !part.length && !part.operator && !part.transform && this.ifs(state) === "") {
        // Unquoted fallback operands retain positional boundaries even with empty IFS.
        const members = part.substring ? await this.positionalSlice(part, state, partIO) : this.positionalValues(state);
        for (let position = 0; position < members.length; position++) {
          if (position > 0) append(" ", true, true);
          append(members[position]!, true, true);
        }
      } else {
        const value = part.kind === "text" ? part.byteValue ?? part.value : await this.valuePart(part, state, partIO, hereString, split, hereDocument);
        if (part.quoted || !split || this.ifs(state) === "") append(value, !part.quoted, quotedPresence || !split || shellValueByteLength(value) > 0);
        else await appendSplit(value, part.kind === "variable" && (selector?.kind === "members" || part.name === "@" || part.name === "*" && !part.substring && !splitText) && !part.length && !part.transform);
      }
      if (fields.length > this.budget.limits.maxExpansionFields) this.budget.fail("maxExpansionFields");
      if (owner) await owner.ledger.checkpoint(this.signal);
    }
    const result: ShellValue[] = [];
    let resultBytes = 0;
    // All substitutions have finished; fields from this word can share listings.
    const ownDirectories: GlobDirectoryCache | undefined = !directories && split && !state.noglob && fields.length > 1
      ? { entries: new Map(), remainingBytes: Math.min(64 * 1024, this.budget.limits.maxExpansionBytes), scope: this.budget.values.scope() } : undefined;
    try {
    for (const field of fields) {
      if (!field.present && split) continue;
      if (split && !field.independentPresence && field.quoteGroups) {
        const work: StringWork = { remaining: this.budget.limits.maxExpansionBytes, signal: this.signal, exhausted: (): never => this.budget.fail("maxExpansionBytes") };
        let empty = true;
        for (const group of field.quoteGroups) {
          const pending = stringCheckpoint(work);
          if (pending) await pending;
          if (!emptyNameGroups?.has(group)) { empty = false; break; }
        }
        if (empty) continue;
      }
      if (scratch && field.fragments.length > 1 && !field.bytes) scratch.reserve(field.fragments.reduce((bytes, value) => bytes + shellValueText(value).length * 2, 0), 0);
      // Bash retains CTLNUL for empty fields in a multi-field case subject.
      const assembled = !pattern && io.nameExpansionContext === "case" && fields.length > 1 && field.fragments.every(value => shellValueByteLength(value) === 0)
        ? "\x7f" : concatShellValues(field.fragments, io[valueScope]);
      const projection = shellValueText(assembled);
      if (field.bytes && field.fragments.length > 1 && !field.patterns) {
        scratch?.reserve(field.fragments.length * 32, 0);
        field.patterns = field.fragments.map(shellValueText);
      }
      if (scratch && field.patterns && field.patterns.length > 1) scratch.reserve(field.patterns.reduce((bytes, text) => bytes + text.length * 2, 0), 0);
      const fieldPattern = field.patterns ? field.patterns.join("") : projection;
      if (listing) {
        // Keep one live listing for consecutive terminal globs in a literal
        // directory; oversized listings never enter the bounded cache.
        const slash = fieldPattern.lastIndexOf("/");
        const prefix = fieldPattern.slice(0, slash + 1);
        const terminal = fieldPattern.slice(slash + 1);
        const plainDirectory = !["\\", "*", "?", "[", "]", "(", ")"].some(character => prefix.includes(character));
        const path = plainDirectory && terminal && !(state.globstar && terminal === "**")
          ? pathOf(state, prefix.slice(0, -1) || (slash === 0 ? "/" : ".")) : "";
        if (listing.path !== path) {
          listing.entries?.[Symbol.dispose]();
          delete listing.entries;
          listing.path = path;
        }
      }
      const expanded = split && !io.completionWordList ? await this.glob(projection, fieldPattern, state, directories ?? ownDirectories, listing, ignore) : [pattern ? fieldPattern : projection];
      for (const text of expanded) {
        if (result.length >= this.budget.limits.maxExpansionFields) this.budget.fail("maxExpansionFields");
        const value = !pattern && expanded.length === 1 && text === projection ? assembled : text;
        const size = shellValueByteLength(value);
        if (size > this.budget.limits.maxExpansionBytes - resultBytes) this.budget.fail("maxExpansionBytes");
        resultBytes += size;
        scratch?.reserve(32, 0);
        owner?.reserve({ metadata: 32, allocatedSlots: 1, work: 3 });
        result.push(value);
      }
      if (result.length > this.budget.limits.maxExpansionFields) this.budget.fail("maxExpansionFields");
    }
    return result;
    } finally {
      if (ownDirectories) {
        for (const entries of ownDirectories.entries.values()) entries?.[Symbol.dispose]();
        ownDirectories.scope.close();
      }
    }
    } finally { scratch?.close(); holding?.release(); }
  }
  private splitWork?: { scanned: number };
  private async *splitValue(value: ShellValue, separators: ReadonlySet<number>, asciiSeparators: boolean, io: IO, scratch?: ValueScope): AsyncGenerator<ShellValue> {
    this.budget.cpuCheckpoint();
    const work = this.splitWork ??= { scanned: 0 };
    let whitespaceRun = false;
    if (typeof value === "string" || !asciiSeparators) {
      const text = shellValueText(value);
      const slice = (start: number, end: number): string => {
        if (start === 0 && end === text.length) return text;
        scratch?.reserve((end - start) * 2, 0);
        return sliceScalarString(text, start, end);};
      let start = 0;
      for (let index = 0; index < text.length;) {
        const point = text.codePointAt(index)!;
        const character = String.fromCodePoint(point);
        const end = index + character.length;
        const separator = separators.has(point);
        const whitespace = separator && (point === 32 || point === 9 || point === 10);
        if (separator) {
          if (start < index) yield slice(start, index);
          if (!whitespace || !whitespaceRun) yield character;
          start = end;
        }
        whitespaceRun = whitespace;
        work.scanned += character.length;
        index = end;
        if (work.scanned >= 4096) {
          work.scanned = 0;
          await yieldTurn(this.signal);
        }
      }
      if (start < text.length) yield slice(start, text.length);
      return;
    }
    const bytes = shellValueBytes(value, io[valueScope]);
    let start = 0;
    for (let index = 0; index < bytes.length; index++) {
      if (++work.scanned >= 4096) {
        work.scanned = 0;
        await yieldTurn(this.signal);
      }
      const byte = bytes[index]!;
      if (byte > 127 || !separators.has(byte)) { whitespaceRun = false; continue; }
      const whitespace = byte === 32 || byte === 9 || byte === 10;
      if (start < index) yield shellValueFromBytes(bytes.subarray(start, index), io[valueScope]);
      if (!whitespace || !whitespaceRun) yield String.fromCharCode(byte);
      whitespaceRun = whitespace;
      start = index + 1;
    }
    if (start < bytes.length) yield start === 0 ? value : shellValueFromBytes(bytes.subarray(start), io[valueScope]);
  }
  private async *splitRawValue(value: ShellValue, separators: ShellValue, io: IO, byteCount: boolean): AsyncGenerator<{ value: ShellValue; separator: boolean; whitespace: boolean }> {
    let whitespaceRun = false;
    const work = this.splitWork ??= { scanned: 0 };
    if (typeof value === "string" && typeof separators === "string" && !byteCount) {
      let start = 0;
      let offset = 0;
      for (const character of value) {
        const separator = separators.includes(character);
        const whitespace = separator && " \t\n".includes(character);
        if (separator) {
          if (start < offset) yield { value: value.slice(start, offset), separator: false, whitespace: false };
          if (!whitespace || !whitespaceRun) yield { value: character, separator, whitespace };
          start = offset + character.length;
        }
        whitespaceRun = whitespace;
        offset += character.length;
        work.scanned += character.length;
        if (work.scanned >= 4096) { work.scanned = 0; await yieldTurn(this.signal); }
      }
      if (start < value.length) yield { value: start === 0 ? value : value.slice(start), separator: false, whitespace: false };
      return;
    }
    const bytes = shellValueBytes(value, io[valueScope]);
    const delimiters = shellValueBytes(separators, io[valueScope]);
    const key = (input: Uint8Array, offset: number, length: number): number => {
      let result = 1;
      for (let index = offset; index < offset + length; index++) result = result * 257 + input[index]!;
      return result;};
    const keys = new Set<number>();
    for (let offset = 0; offset < delimiters.length;) {
      const length = shellCharacterWidth(delimiters, offset, byteCount);
      const token = key(delimiters, offset, length);
      if (!keys.has(token)) { io[valueScope]?.reserve(32, 1); keys.add(token); }
      for (let index = offset; index < offset + length; index++) {
        const byteKey = key(delimiters, index, 1);
        if (!keys.has(byteKey)) { io[valueScope]?.reserve(32, 1); keys.add(byteKey); }
      }
      offset += length;
      work.scanned += length;
      if (work.scanned >= 4096) { work.scanned = 0; await yieldTurn(this.signal); }
    }
    let start = 0;
    for (let offset = 0; offset < bytes.length;) {
      const length = shellCharacterWidth(bytes, offset, byteCount);
      const separator = keys.has(key(bytes, offset, length));
      const whitespace = separator && length === 1 && (bytes[offset] === 32 || bytes[offset] === 9 || bytes[offset] === 10);
      if (separator) {
        if (start < offset) yield { value: shellValueFromBytes(bytes.subarray(start, offset), io[valueScope]), separator: false, whitespace: false };
        if (!whitespace || !whitespaceRun) yield { value: "", separator: true, whitespace };
        start = offset + length;
      }
      whitespaceRun = whitespace;
      offset += length;
      work.scanned += length;
      if (work.scanned >= 4096) { work.scanned = 0; await yieldTurn(this.signal); }
    }
    if (start < bytes.length) yield { value: start === 0 ? value : shellValueFromBytes(bytes.subarray(start), io[valueScope]), separator: false, whitespace: false };
  }
  positionalValues(state: State, start = 0): ShellValue[] {
    const offset = (state.positionalOffset ?? 0) + start;
    const store = stateMonitor(state)?.positionals;
    if (!store?.hasObjectValues()) return state.positional.slice(offset);
    const values: ShellValue[] = [];
    for (let index = offset; index < state.positional.length; index++) values.push(store.get(String(index), state.positional[index]!));
    return values;
  }
  replacePositionals(state: State, values: readonly ShellValue[], action?: () => void, initialArg0?: ShellValue): void {
    const publish = action ?? (() => { state.positional = values.map(shellValueText); });
    const store = stateMonitor(state)?.positionals;
    if (store) {
      const zero = initialArg0 ?? store.get(zeroPositionKey, state.arg0 ?? "virtual-bash");
      let allStrings = typeof zero === "string";
      if (allStrings) {
        for (let i = 0; i < values.length; i++) {
          if (typeof values[i] !== "string") { allStrings = false; break; }
        }
      }
      if (allStrings) {
        store.replaceStrings(values as readonly string[], action ?? (() => { state.positional = values as string[]; }));
      } else {
        const entries: (readonly [string, ShellValue])[] = values.map((value, index) => [String(index), value] as const);
        if (typeof zero !== "string") entries.push([zeroPositionKey, zero]);
        store.replace(entries, publish);
      }
    } else publish();
    state.positionalOffset = 0;
  }
  private admitArguments(values: readonly ShellValue[], allocation: ValueScope): CommandArguments {
    if (!values.some(value => typeof value !== "string")) return createCommandArguments(values);
    if (values.length > this.budget.limits.maxExpansionFields) this.budget.fail("maxExpansionFields");
    for (const value of values) if (typeof value !== "string") allocation.hold(value);
    return createCommandArguments(values, allocation);
  }
  private async positionalSlice(part: Extract<WordPart, { kind: "variable" }>, state: State, io: IO): Promise<ShellValue[]> {
    const evaluate = async (word: Word): Promise<bigint> => {
      const fields = await this.valueWord(word, state, this.parameterOperandIO(word, state, io), false);
      const source = shellValueText(concatShellValues(fields, io[valueScope]));
      try {
        return await this.arithmeticValue(prepareArithmetic(source || "0", this.budget.parsing), state, io);
      } catch (error) {
        this.rethrowArithmeticControl(error);
        throw new ExpansionFailure(message(error, this.budget.onInternalError), io.diagnosticLine ?? part.line);
      }
    };
    let offset = await evaluate(part.substring!.offset);
    if (offset < 0n) offset += BigInt(state.positional.length - (state.positionalOffset ?? 0) + 1);
    if (offset < 0n || offset > BigInt(state.positional.length - (state.positionalOffset ?? 0) + 1)) return [];
    const count = part.substring!.length ? await evaluate(part.substring!.length) : undefined;
    if (count !== undefined && count < 0n) throw new ExpansionFailure("substring expression < 0", io.diagnosticLine ?? part.line);
    if (count === 0n) return [];
    const length = state.positional.length - (state.positionalOffset ?? 0) + 1;
    const end = count === undefined ? length : Number(offset + count > BigInt(length) ? BigInt(length) : offset + count);
    const values: ShellValue[] = [];
    for (let index = Number(offset); index < end; index++) {
      if (values.length >= this.budget.limits.maxExpansionFields) this.budget.fail("maxExpansionFields");
      io[valueScope]?.reserve(32, 0);
      const text = index === 0 ? state.arg0 ?? "virtual-bash" : state.positional[(state.positionalOffset ?? 0) + index - 1]!;
      values.push(stateMonitor(state)?.positionals.get(index === 0 ? zeroPositionKey : String((state.positionalOffset ?? 0) + index - 1), text) ?? text);
      if (values.length % 4096 === 0) await yieldTurn(this.signal);
    }
    return values;
  }
  private arrayDefaultValue(name: string, state: State): string | undefined {
    // Default operators only distinguish unset, one empty member, and set.
    const binding = arrayStore(state)?.get(name);
    if (binding) {
      if (binding.values.size === 0) return undefined;
      if (binding.values.size > 1) return "set";
      return binding.values.values().next().value!.text!.bytes === 0 ? "" : "set";
    }
    const entries = this.presenceArrayEntries(state, name);
    if (entries) return entries.length > 1 ? "set" : entries[0];
    const text = state.variables[name];
    return text === undefined ? undefined : text.length === 0 ? "" : "set";
  }
  private arrayExpansionOwner(state: State, io: IO): ArrayOwner {
    const parent = requireArrays(state).owner;
    const owners = io[arrayExpansionOwners];
    const existing = owners?.find(owner => owner.parent === parent);
    if (existing) return existing;
    const owner = ArrayOwner.create(parent.ledger, parent);
    if (owners) owners.push(owner);
    else io[invocationScope].register(() => owner.close());
    return owner;
  }
  async arrayMembers(name: string, state: State, io: IO, keys = false, substring?: Extract<WordPart, { kind: "variable" }>["substring"]): Promise<ShellValue[]> {
    const store = requireArrays(state);
    const owner = this.arrayExpansionOwner(state, io);
    const holding = owner.hold();
    try {
    const binding = store.get(name);
    if (substring && !keys && !binding && !this.presenceArrayEntries(state, name)) {
      const text = state.variables[name];
      if (text === undefined) return [];
      const value = stateMonitor(state)?.values.get(name, text) ?? text;
      const sliced = await this.substring({ kind: "variable", name, quoted: true, substring }, value, state, io);
      if (sliced === undefined) return [];
      owner.reserve({ metadata: 96, allocatedSlots: 1, work: 6 });
      await textToken(owner, sliced, this.signal);
      return [sliced];
    }
    let offset = 0n;
    let count: bigint | undefined;
    if (substring) {
      // Bash skips both bounds for an empty indexed array, even if they would populate it.
      if (binding && !binding.associative && binding.values.size === 0) return [];
      const evaluate = async (word: Word): Promise<bigint> => {
        const fields = await this.valueWord(word, state, this.parameterOperandIO(word, state, io), false);
        const source = shellValueText(concatShellValues(fields, io[valueScope]));
        try {
          return await this.arithmeticValue(prepareArithmetic(source || "0", this.budget.parsing), state, io);
        } catch (error) {
          this.rethrowArithmeticControl(error);
          throw new ExpansionFailure(message(error, this.budget.onInternalError), io.diagnosticLine);
        }
      };
      offset = await evaluate(substring.offset);
      const maximum = binding?.maximum ?? ((this.presenceArrayLength(state, name) ?? (state.variables[name] === undefined ? 0 : 1)) - 1);
      if (offset < 0n) offset += (BigInt(maximum) + 1n);
      if (offset < 0n || offset > BigInt(maximum)) return [];
      if (substring.length) {
        count = await evaluate(substring.length);
        if (count < 0n) throw new ExpansionFailure("substring expression < 0", io.diagnosticLine);
      }
    }
    owner.reserve({ metadata: 64, work: 3 });
    if (count === 0n) return [];
    if (!binding) {
      const stack = this.presenceArrayEntries(state, name);
      if (stack) {
        const start = Number(offset);
        const end = count === undefined ? stack.length : start + Number(count);
        const sliced = stack.slice(start, end);
        return keys ? sliced.map((_v, idx) => String(start + idx)) : sliced;
      }
      const text = state.variables[name];
      const value = text === undefined ? undefined : keys ? "0" : stateMonitor(state)?.values.get(name, text) ?? text;
      if (value === undefined || offset > 0n) return [];
      owner.reserve({ metadata: 32, allocatedSlots: 1, work: 3 });
      await textToken(owner, value, this.signal);
      return [keys ? "0" : value];
    }
    binding.retain();
    try {
      const indices = await binding.indices(owner, this.signal);
      let start = 0;
      let end = indices.length;
      while (start < end) {
        owner.chargeWork(1);
        const middle = Math.floor((start + end) / 2);
        if (indices[middle]! < offset) start = middle + 1;
        else end = middle;
        const pending = owner.ledger.checkpoint(this.signal);
        if (pending) await pending;
      }
      const values: ShellValue[] = [];
      for (let position = start; position < indices.length; position++) {
        if (count !== undefined && BigInt(values.length) >= count) break;
        const index = indices[position]!;
        owner.reserve({ metadata: 32, allocatedSlots: 1, work: 4 });
        const text = keys ? binding.associative ? binding.keys.get(binding.keyByIndex.get(index)!)!.text : undefined : binding.values.get(index)?.text;
        const value = keys && !binding.associative ? String(index) : text?.shellValue;
        if (value === undefined) continue;
        if (text) {
          // Retain expansion accounting without rescanning an already owned cell.
          const metadata = typeof value === "string" ? 32 : exactSum(32, shellValueRetainedBytes(value) - text.bytes);
          owner.reserve({ payload: text.bytes, metadata, work: 4 });
        } else await textToken(owner, value, this.signal);
        values.push(value);
        await owner.ledger.checkpoint(this.signal);
      }
      return values;
    } finally { await binding.release(); }
    } finally { holding.release(); }
  }
  private async filterGlobIgnore(found: string[], state: State, work: StringWork, cache?: GlobIgnoreCache): Promise<void> {
    const globIgnore = state.globIgnoreActive ? state.variables.GLOBIGNORE : undefined;
    if (!globIgnore || found.length === 0) return;
    const bytes = byteLocale(state.variables);
    const nocaseglob = !!state.nocaseglob;
    const extglob = !!state.extglob;
    let prepared = cache?.prepared;
    if (prepared && (prepared.value !== globIgnore || prepared.nocaseglob !== nocaseglob || prepared.extglob !== extglob || prepared.bytes !== bytes)) {
      prepared.scope.close();
      delete cache!.prepared;
      prepared = undefined;
    }
    const matcherWork: StringWork = prepared?.work ?? { ...work };
    // Compiled matchers retain their work object; each alternative still uses
    // its own work allowance and releases temporary matching allocations.
    matcherWork.remaining = work.remaining;
    matcherWork.steps = work.steps ?? 0;
    const scratch = this.budget.values.scope();
    try {
      if (!prepared) {
        const scope = this.budget.values.scope();
        matcherWork.allocation = scope;
        try {
          scope.reserveBytes(globIgnore.length * 2);
          const ignorePats: string[] = [];
          let start = 0;
          let brackets = 0;
          let parentheses = 0;
          for (let index = 0; index < globIgnore.length; index++) {
            const pending = stringCheckpoint(matcherWork);
            if (pending) await pending;
            const character = globIgnore[index]!;
            if (character === "\\") { index++; continue; }
            if (character === "[") brackets++;
            else if (character === "]" && brackets > 0) brackets--;
            else if (brackets === 0) {
              if (extglob && "?*+@!".includes(character) && globIgnore[index + 1] === "(") { parentheses++; index++; }
              else if (character === "(" && parentheses > 0) parentheses++;
              else if (character === ")" && parentheses > 0) parentheses--;
              else if (character === ":" && parentheses === 0) {
                if (index > start) ignorePats.push(globIgnore.slice(start, index));
                start = index + 1;
              }
            }
          }
          if (start < globIgnore.length) ignorePats.push(globIgnore.slice(start));
          scope.reserveBytes(ignorePats.length * 32);
          const literals = new Set<string>();
          scope.reserveBytes(64);
          const extensions = new Map<string, Awaited<ReturnType<typeof compilePattern>>[]>();
          const matchers = [];
          for (const pattern of ignorePats) {
            const pending = stringCheckpoint(matcherWork, pattern.length + 1);
            if (pending) await pending;
            const text = await patternText(pattern, bytes, matcherWork);
            // Escapes and pattern syntax keep the matcher's existing semantics.
            if (!nocaseglob && !text.includes("\\") && !text.includes("*") && !text.includes("?") && !text.includes("[") && !(extglob && text.includes("("))) {
              scope.reserveBytes(64);
              literals.add(text);
            } else {
              const matches = await compilePattern(text, matcherWork, nocaseglob, extglob, true, false, !bytes);
              // Only a flat, case-sensitive *.extension can use the final dot
              // as an index. Keep every other pattern on the general path.
              let indexed = !nocaseglob && text.startsWith("*.") && text.length > 2;
              for (let index = 2; indexed && index < text.length; index++) {
                if ("*?[]\\/.(){}".includes(text[index]!)) indexed = false;
              }
              if (indexed) {
                const extension = text.slice(1);
                let group = extensions.get(extension);
                if (!group) {
                  scope.reserveBytes(96 + extension.length * 2);
                  group = [];
                  extensions.set(extension, group);
                }
                scope.reserveBytes(8);
                group.push(matches);
              } else matchers.push(matches);
            }
          }
          prepared = { value: globIgnore, nocaseglob, extglob, bytes, scope, work: matcherWork, literals, extensions, matchers };
          if (cache) cache.prepared = prepared;
        } catch (error) { scope.close(); throw error; }
      }
      matcherWork.allocation = scratch;
      let writeIdx = 0;
      for (let fi = 0; fi < found.length; fi++) {
        const cand = found[fi]!;
        const pending = stringCheckpoint(matcherWork, cand.length + 1);
        if (pending) await pending;
        const matchCandidate = await patternText(cand, bytes, matcherWork);
        if (prepared.literals.has(matchCandidate)) continue;
        let ignored = false;
        const extensionMatchers = matchCandidate.includes("/") ? undefined
          : prepared.extensions.get(matchCandidate.slice(matchCandidate.lastIndexOf(".")));
        for (const group of [extensionMatchers, prepared.matchers]) {
          if (!group) continue;
          for (const matches of group) {
            if (await matches(matchCandidate)) { ignored = true; break; }
          }
          if (ignored) break;
        }
        if (!ignored) found[writeIdx++] = cand;
      }
      found.length = writeIdx;
    } finally {
      work.remaining = matcherWork.remaining;
      work.steps = matcherWork.steps ?? 0;
      delete matcherWork.allocation;
      scratch.close();
      if (!cache) prepared?.scope.close();
    }
  }
  private async sortGlob(found: string[], state: State, work: StringWork, sizes?: Map<string, bigint>, cache?: GlobDirectoryCache): Promise<void> {
    const value = state.variables.GLOBSORT ?? "";
    const key = (value.startsWith("-") || value.startsWith("+") ? value.slice(1) : value) || "name";
    const scratch = this.budget.values.scope();
    let directory: ResolvedFusePath | undefined;
    let directoryPath: string | undefined;
    let reusable = false;
    let failed = true;
    try {
      if (key === "size" && found.length > 1) {
        scratch.reserveBytes(192);
        sizes ??= new Map();
        for (const name of found) {
          this.signal.throwIfAborted();
          const cached = cache?.sizes?.get(name);
          if (cached !== undefined && !sizes.has(name)) {
            scratch.reserveBytes(64);
            sizes.set(name, cached);
          }
          if (!sizes.has(name)) {
            scratch.reserveBytes(64);
            const path = pathOf(state, name);
            try {
              const separator = path.lastIndexOf("/");
              const parent = path.slice(0, separator) || "/";
              const child = path.slice(separator + 1);
              let stat;
              if (child && child !== "." && child !== ".."
                && shellValueByteLength(path) <= (this.fs.pathLimits?.maxPathBytes ?? Infinity)
                && path.split("/").filter(Boolean).length <= (this.fs.pathLimits?.maxPathComponents ?? Infinity)) {
                if (parent !== directoryPath) {
                  const previous = directory;
                  directory = undefined;
                  directoryPath = undefined;
                  await previous?.forget();
                  directory = await resolveFusePath(this.fs, new BytePath(new TextEncoder().encode(parent)), { signal: this.signal });
                  directoryPath = parent;
                  reusable = new TextDecoder().decode(directory.canonicalPath.bytes()) === parent;
                }
                // Borrow the parent only for ordinary children. Following a link
                // from that root would change absolute and parent-relative targets.
                if (reusable) stat = await interruptible(statFusePath(this.fs, new BytePath(new TextEncoder().encode(child)), {
                  signal: this.signal, root: directory!.ino, followFinal: false,
                }), this.signal);
              }
              if (!stat || stat.type === "symlink") stat = await interruptible(statFusePath(this.fs, path, { signal: this.signal }), this.signal);
              sizes.set(name, stat.size);
            } catch (error) {
              this.signal.throwIfAborted();
              if (!["ENOENT", "ENOTDIR", "EACCES", "EINVAL"].includes(errorCode(error) ?? "")) {
                if (error instanceof FsError && error.path === undefined) {
                  const annotated = toFsError(error, { path });
                  annotated.message = `${error.message} '${path}'`;
                  throw annotated;
                }
                throw error;
              }
              sizes.set(name, 0n);
              continue;
            }
          }
          if (cache && cached === undefined) {
            // Keep only successful metadata, with a separate bounded allowance
            // so directory listings cannot crowd out overlapping file sizes.
            const bytes = 64 + name.length * 2 + (cache.sizes ? 0 : 64);
            const usage = this.budget.values.usage;
            if (bytes <= Math.min(64 * 1024, this.budget.limits.maxExpansionBytes) - (cache.sizeBytes ?? 0)
              && bytes + 64 <= this.budget.values.maximumBytes - usage.bytes && usage.slots < this.budget.values.maximumSlots) {
              cache.scope.reserveBytes(bytes);
              cache.sizeBytes = (cache.sizeBytes ?? 0) + bytes;
              (cache.sizes ??= new Map()).set(name, sizes.get(name)!);
            }
          }
        }
      }
      await sortExpansionStrings(found, work, true, sizes);
      if (value.startsWith("-") && (key === "name" || key === "size")) found.reverse();
      failed = false;
    } finally {
      try { await directory?.forget().catch(error => { if (!failed) throw error; }); }
      finally { scratch.close(); }
    }
  }
  private async recursiveGlob(value: string, pattern: string, state: State, cache?: GlobDirectoryCache, ignore?: GlobIgnoreCache): Promise<string[]> {
    const failWalk = (message: string): never => {
      const error = new FsError("EFBIG", { syscall: "glob", message });
      this.budget.abort(error);
      throw error;};
    const work: StringWork = { remaining: Math.min(Number.MAX_SAFE_INTEGER, this.budget.limits.maxExpansionBytes * 4 + 1024), signal: this.signal, exhausted: (): never => this.budget.fail("maxExpansionBytes") };
    const scratch = this.budget.values.scope();
    work.allocation = scratch;
    type Candidate = { path: string; bytes: number; descend: boolean; depth: number; parent?: Candidate; name?: string; missingLiteral?: boolean };
    const directories = new Map<Candidate, { entry: ResolvedFusePath; reusable: boolean }>();
    let failed = true;
    try {
      const segments: string[] = [];
      let start = 0;
      for (let end = 0; end <= pattern.length; end++) {
        const pending = stringCheckpoint(work);
        if (pending) await pending;
        if (end !== pattern.length && pattern[end] !== "/") continue;
        if (end > start) {
          const bytes = (await scanString(pattern, work, start, end)).bytes;
          if (++this.budget.globstarStates > this.budget.limits.maxGlobstarStates) failWalk("globstar traversal state limit exceeded");
          scratch.reserveBytes(bytes * 2 + 64);
          segments.push(pattern.slice(start, end));
        }
        start = end + 1;
      }
      const make = (parent: Candidate, suffix: string, bytes: number, descend: boolean, depth: number): Candidate => {
        const separator = parent.path && parent.path !== "/" ? "/" : "";
        const size = parent.bytes + separator.length + bytes;
        if (size > this.budget.limits.maxExpansionBytes) this.budget.fail("maxExpansionBytes");
        if (++this.budget.globstarStates > this.budget.limits.maxGlobstarStates) failWalk("globstar traversal state limit exceeded");
        if (depth > this.budget.limits.maxGlobstarDepth) failWalk("globstar directory depth limit exceeded");
        // Includes the candidate, queue/map/set slots and later segment-array
        // references. Reservations remain cumulative until this glob settles.
        scratch.reserveBytes(size * 2 + 128);
        return { path: parent.path + separator + suffix, bytes: size, descend, depth, parent, name: suffix };};
      const empty: Candidate = { path: "", bytes: 0, descend: true, depth: 0 };
      let candidates = [make(empty, pattern.startsWith("/") ? "/" : "", pattern.startsWith("/") ? 1 : 0, true, 0)];
      const ignored = (error: unknown): boolean => {
        this.signal.throwIfAborted();
        return ["ENOENT", "ENOTDIR", "EACCES", "EINVAL", "ELOOP"].includes(errorCode(error) ?? "");};
      const directoryOf = async (candidate: Candidate) => {
        this.signal.throwIfAborted();
        const cached = directories.get(candidate);
        if (cached) return cached;
        const path = candidate.path ? pathOf(state, candidate.path) : state.cwd;
        const parent = candidate.parent && directories.get(candidate.parent);
        // Only ordinary child names can borrow the parent. Symlink spellings
        // keep the full resolver's follow confirmation and namespace boundary.
        let relative = !!parent?.reusable && !!candidate.name && candidate.name !== "." && candidate.name !== ".."
          && shellValueByteLength(path) <= (this.fs.pathLimits?.maxPathBytes ?? Infinity)
          && path.split("/").filter(Boolean).length <= (this.fs.pathLimits?.maxPathComponents ?? Infinity);
        scratch.reserveBytes(192);
        let entry = await resolveFusePath(this.fs, relative ? candidate.name! : path,
          { signal: this.signal, ...(relative ? { root: parent!.entry.ino, followFinal: false } : {}) });
        if (relative && entry.attr.type === "symlink") {
          await entry.forget();
          relative = false;
          entry = await resolveFusePath(this.fs, path, { signal: this.signal });
        }
        const directory = { entry, reusable: relative || new TextDecoder().decode(entry.canonicalPath.bytes()) === path };
        directories.set(candidate, directory);
        return directory;
      };
      const read = async (candidate: Candidate) => {
        const directory = await directoryOf(candidate);
        const maxEntries = this.budget.limits.maxGlobstarEntries - this.budget.globstarEntries;
        const path = pathOf(state, candidate.path || ".");
        const cached = cache?.entries.get(path);
        if (cached) {
          // Reusing provider data does not bypass per-alternative traversal limits.
          if (cached.length > maxEntries) {
            const error = new FsError("EFBIG", { syscall: "readdir" });
            this.budget.abort(error);
            throw error;
          }
          this.budget.globstarEntries += cached.length;
          return cached;
        }
        let entries;
        const pending = readDirectory(this.fs, directory.reusable ? "." : pathOf(state, candidate.path || "."), {
          signal: this.signal, memoryBudget: this.budget.memoryBudget,
          ...(directory.reusable ? { root: directory.entry.ino } : {}),
          ...(Number.isFinite(maxEntries) ? { maxEntries } : {}),
        });
        try { entries = await interruptible(pending, this.signal); }
        catch (error) {
          void pending.then(entries => entries[Symbol.dispose](), () => {});
          this.signal.throwIfAborted();
          if (errorCode(error) === "EFBIG") this.budget.abort(error);
          throw error;
        }
        this.budget.globstarEntries += entries.length;
        try {
          if (cache) {
            let bytes = 64 + path.length * 2;
            for (const entry of entries) {
              bytes += 64 + entry.name.length * 2;
              if (bytes > cache.remainingBytes) break;
            }
            const usage = this.budget.values.usage;
            if (bytes <= cache.remainingBytes && bytes + 64 <= this.budget.values.maximumBytes - usage.bytes && usage.slots < this.budget.values.maximumSlots) {
              cache.scope.reserveBytes(bytes);
              cache.remainingBytes -= bytes;
              cache.entries.set(path, entries);
            }
          }
          return entries;
        } catch (error) { entries[Symbol.dispose](); throw error; }};
      let wildcardPrefix = false;
      for (let index = 0; index < segments.length; index++) {
        const segment = segments[index]!;
        if (segment === "**" && segments[index + 1] === "**") {
          // Adjacent globstars share one walk, but still form a wildcard prefix:
          // literal/**/** includes "literal", whereas literal/** includes "literal/".
          wildcardPrefix = true;
          continue;
        }
        const terminal = index === segments.length - 1;
        const next = new Map<string, Candidate>();
        const add = (candidate: Candidate): void => {
          const prior = next.get(candidate.path);
          if (!prior || candidate.descend && !prior.descend) next.set(candidate.path, candidate);};
        const matchIndex = segment === "**" ? index + 1 : index;
        const match = segments[matchIndex];
        let matchDirectory: ((candidate: Candidate, listing: Awaited<ReturnType<typeof read>>) => Promise<void>) | undefined;
        if (match !== undefined && match !== "." && match !== ".." && await hasGlobPattern(match, !!state.extglob, work)) {
          const matchSegment = await patternText(match, byteLocale(state.variables), work);
          const matches = await compilePattern(matchSegment, work, !!state.nocaseglob, !!state.extglob, false, false, !byteLocale(state.variables));
          const matchesDot = !state.dotglob || state.globskipdots === false && !state.globIgnoreActive ? await compilePattern(matchSegment, work, !!state.nocaseglob, !!state.extglob, false, true, !byteLocale(state.variables)) : undefined;
          matchDirectory = async (candidate, listing) => {
            if (matchesDot && state.globskipdots === false && !state.globIgnoreActive) {
              for (const name of [".", ".."]) if (await matchesDot(name)) add(make(candidate, name, name.length, true, candidate.depth));
            }
            for (const entry of listing) {
              const pending = stringCheckpoint(work);
              if (pending) await pending;
              if ((matchIndex !== segments.length - 1 || pattern.endsWith("/")) && ["file", "character", "fifo", "socket"].includes(entry.type)) continue;
              if (entry.name !== "." && entry.name !== ".." && await (state.dotglob || !entry.name.startsWith(".") ? matches : matchesDot!)(await patternText(entry.name, byteLocale(state.variables), work))) add(make(candidate, entry.name, (await scanString(entry.name, work)).bytes, true, candidate.depth));
            }
          };
        }
        if (segment === "**") {
          const literal = !matchDirectory && match !== undefined ? match.replace(/\\(.)/gu, "$1") : undefined;
          const visited = new Set<string>();
          for (const root of candidates) {
            this.signal.throwIfAborted();
            try {
              if ((await directoryOf(root)).entry.attr.type !== "directory") continue;
            } catch (error) { if (ignored(error)) continue; throw error; }
            if (!matchDirectory && (!terminal || root.path)) {
              add(terminal && !wildcardPrefix && root.path !== "/" ? make(root, "", 0, root.descend, root.depth) : root);
            }
            const queue = root.descend || matchDirectory ? [root] : [];
            while (queue.length) {
              const directory = queue.pop()!;
              if (visited.has(directory.path)) continue;
              visited.add(directory.path);
              let entries;
              try { entries = await read(directory); }
              catch (error) { if (ignored(error)) continue; throw error; }
              using ignoredListing = cache?.entries.get(pathOf(state, directory.path || ".")) === entries ? undefined : entries;
              const listing = entries;
              // Consume a wildcard suffix while the descent's listing is live.
              // Symlink candidates may match one level but never recurse.
              if (matchDirectory) await matchDirectory(directory, listing);
              if (!directory.descend) continue;
              // Only a complete listing can rule out the following literal.
              // Dot components and unlisted symlinks retain normal resolution.
              directory.missingLiteral = literal !== undefined && literal !== "." && literal !== "..";
              for (const entry of listing) {
                const pending = stringCheckpoint(work);
                if (pending) await pending;
                if (entry.name === literal) directory.missingLiteral = false;
                if (entry.name === "." || entry.name === ".." || !state.dotglob && entry.name.startsWith(".")) continue;
                if (!terminal && entry.type !== "directory" && !(entry.type === "symlink" && root.path !== "")) continue;
                if (terminal && pattern.endsWith("/") && ["file", "character", "fifo", "socket"].includes(entry.type)) continue;
                const bytes = (await scanString(entry.name, work)).bytes;
                const child = make(directory, entry.name, bytes, entry.type === "directory", directory.depth + (entry.type === "directory" ? 1 : 0));
                if (!matchDirectory && (terminal || entry.type === "directory" || entry.type === "symlink" && root.path !== "")) add(child);
                if (entry.type === "directory" || matchDirectory && entry.type === "symlink" && root.path !== "") queue.push(child);
              }
            }
          }
          if (matchDirectory) index++;
          wildcardPrefix = true;
        } else if (!matchDirectory) {
          const literal = segment.replace(/\\(.)/gu, "$1");
          const bytes = (await scanString(literal, work)).bytes;
          for (const candidate of candidates) if (!candidate.missingLiteral) add(make(candidate, literal, bytes, true, candidate.depth));
        } else {
          for (const candidate of candidates) {
            let entries;
            try { entries = await read(candidate); }
            catch (error) { if (ignored(error)) continue; throw error; }
            using ignoredListing = cache?.entries.get(pathOf(state, candidate.path || ".")) === entries ? undefined : entries;
            await matchDirectory(candidate, entries);
          }
          wildcardPrefix = true;
        }
        candidates = [...next.values()];
      }
      const found: string[] = [];
      const sortBySize = candidates.length > 1 && ["size", "+size", "-size"].includes(state.variables.GLOBSORT ?? "");
      let sizes: Map<string, bigint> | undefined;
      const wantDir = value.endsWith("/");
      const terminalGlobstar = segments.at(-1) === "**";
      let outputBytes = 0;
      for (const candidate of candidates) {
        this.signal.throwIfAborted();
        try {
          // Terminal globstar candidates are verified roots or enumerated entries.
          if (!terminalGlobstar || wantDir) {
            const path = pathOf(state, candidate.path);
            const stat = await interruptible(wantDir ? statFusePath(this.fs, path, { signal: this.signal }) : statFusePath(this.fs, path, { signal: this.signal, followFinal: false }), this.signal);
            if (wantDir && stat.type !== "directory") continue;
            if (sortBySize && stat.type === "file") {
              scratch.reserveBytes(sizes ? 64 : 128);
              (sizes ??= new Map()).set(candidate.path, stat.size);
            }
          }
          const slash = wantDir && !candidate.path.endsWith("/") ? "/" : "";
          if (found.length >= this.budget.limits.maxExpansionFields) this.budget.fail("maxExpansionFields");
          outputBytes += candidate.bytes + slash.length;
          if (outputBytes > this.budget.limits.maxExpansionBytes) this.budget.fail("maxExpansionBytes");
          scratch.reserveBytes(candidate.bytes * 2 + slash.length + 8);
          found.push(candidate.path + slash);
        } catch (error) { if (!ignored(error)) throw error; }
      }
      await this.filterGlobIgnore(found, state, work, ignore);
      await this.sortGlob(found, state, work, sizes, cache);
      if (!found.length && state.failglob) throw new FailglobFailure(`no match: ${value}`);
      failed = false;
      return found.length ? found : state.nullglob ? [] : [value];
    } finally {
      try {
        const results = await Promise.allSettled([...directories.values()].map(directory => directory.entry.forget()));
        const failure = results.find(result => result.status === "rejected");
        if (!failed && failure?.status === "rejected") throwCleanupFailures([failure.reason]);
      } finally { scratch.close(); }
    }
  }
  async glob(value: string, pattern: string, state: State, directories?: GlobDirectoryCache, listing?: GlobDirectoryListing, ignore?: GlobIgnoreCache): Promise<string[]> {
    if (state.noglob) return [value];
    const work: StringWork = { remaining: Math.min(Number.MAX_SAFE_INTEGER, this.budget.limits.maxExpansionBytes * 4 + 1024), signal: this.signal, exhausted: (): never => this.budget.fail("maxExpansionBytes") };
    if (!await hasGlobPattern(pattern, !!state.extglob, work)) return [value];
    if (state.globstar) {
      const work: StringWork = { remaining: Math.min(Number.MAX_SAFE_INTEGER, this.budget.limits.maxExpansionBytes * 4 + 1024), signal: this.signal, exhausted: (): never => this.budget.fail("maxExpansionBytes") };
      let start = 0;
      for (let end = 0; end <= pattern.length; end++) {
        const pending = stringCheckpoint(work);
        if (pending) await pending;
        if (end !== pattern.length && pattern[end] !== "/") continue;
        if (end - start === 2 && pattern[start] === "*" && pattern[start + 1] === "*") return this.recursiveGlob(value, pattern, state, directories, ignore);
        start = end + 1;
      }
    }
    const wantDir = value.endsWith("/");
    const knownDirectories = new Set<string>();
    let candidates = [{ path: "", bytes: 0 }];
    let separator = "";
    let wildcardPrefix = false;
    let terminalWildcard = false;
    const segments = pattern.split("/");
    const retained = this.budget.values.scope();
    const resolved = new Map<ResolvedFusePath["ino"], {
      directory: ResolvedFusePath;
      entries: Awaited<ReturnType<typeof readDirectory>>;
      owned: boolean;
    }>();
    let expansionFailed = true;
    try {
    for (let index = 0; index < segments.length; index++) {
      const segment = segments[index]!;
      if (!segment) {
        if (!wildcardPrefix) separator += "/";
        continue;
      }
      knownDirectories.clear();
      const wildcard = await hasGlobPattern(segment, !!state.extglob, work);
      const next: typeof candidates = [];
      let candidateBytes = 0;
      const addCandidate = (path: string, size: number): void => {
        if (size > this.budget.limits.maxExpansionBytes - candidateBytes) this.budget.fail("maxExpansionBytes");
        candidateBytes += size;
        next.push({ path, bytes: size });
        if (next.length > this.budget.limits.maxExpansionFields) this.budget.fail("maxExpansionFields");};
      if (segment === "." || segment === ".." || !wildcard) {
        const literal = segment.replace(/\\(.)/gu, "$1");
        const appendedBytes = separator.length + shellValueByteLength(literal);
        for (const candidate of candidates) addCandidate(`${candidate.path}${separator}${literal}`, candidate.bytes + appendedBytes);
      } else {
        const scratch = this.budget.values.scope();
        work.allocation = scratch;
        const matched = new Map<Awaited<ReturnType<typeof readDirectory>>, Awaited<ReturnType<typeof readDirectory>>[number][]>();
        const matchKey = directories ? JSON.stringify([segment, byteLocale(state.variables), !!state.nocaseglob, !!state.extglob,
          !!state.dotglob, state.globskipdots === false, !!state.globIgnoreActive, index < segments.length - 1]) : undefined;
        let parent: ResolvedFusePath | undefined;
        let parentPath: string | undefined;
        let reusable = false;
        let failed = true;
        try {
          const matchSegment = await patternText(segment, byteLocale(state.variables), work);
          const matches = await compilePattern(matchSegment, work, !!state.nocaseglob, !!state.extglob, false, false, !byteLocale(state.variables));
          const matchesDot = !state.dotglob || state.globskipdots === false && !state.globIgnoreActive ? await compilePattern(matchSegment, work, !!state.nocaseglob, !!state.extglob, false, true, !byteLocale(state.variables)) : undefined;
          for (const { path: candidate, bytes } of candidates) {
            let entries;
            let cached = false;
            let transientTerminal = false;
            let directory: ResolvedFusePath | undefined;
            let readFailed = true;
            const path = pathOf(state, candidate || (separator ? "/" : "."));
            try {
              try {
                this.signal.throwIfAborted();
                entries = listing?.path === path && listing.entries ? listing.entries : directories?.entries.get(path);
                cached = entries !== undefined;
                if (entries === null) continue;
                const split = path.lastIndexOf("/");
                const name = path.slice(split + 1);
                if (candidates.length > 1 && name && name !== "." && name !== ".."
                  && shellValueByteLength(path) <= (this.fs.pathLimits?.maxPathBytes ?? Infinity)
                  && path.split("/").filter(Boolean).length <= (this.fs.pathLimits?.maxPathComponents ?? Infinity)) {
                  try {
                    const prefix = path.slice(0, split) || "/";
                    if (prefix !== parentPath) {
                      if (!parentPath) scratch.reserveBytes(384);
                      const previous = parent;
                      parent = undefined;
                      parentPath = undefined;
                      await previous?.forget();
                      parent = await resolveFusePath(this.fs, new BytePath(new TextEncoder().encode(prefix)), { signal: this.signal });
                      parentPath = prefix;
                      reusable = new TextDecoder().decode(parent.canonicalPath.bytes()) === prefix;
                    }
                    if (reusable) directory = await resolveFusePath(this.fs, new BytePath(new TextEncoder().encode(name)), {
                      signal: this.signal, root: parent!.ino, followFinal: false,
                    });
                  } catch (error) {
                    this.signal.throwIfAborted();
                    if (error instanceof FsError && error.path === undefined) {
                      const annotated = toFsError(error, { path });
                      annotated.message = `${error.message} '${path}'`;
                      throw annotated;
                    }
                    throw error;
                  }
                }
                // Resolve symlinks and '..' in the full namespace before
                // sharing a listing; textual normalization changes their meaning.
                if (directory && directory.attr.type !== "directory") {
                  const previous = directory;
                  directory = undefined;
                  await previous.forget();
                }
                directory ??= await resolveFusePath(this.fs, path, { signal: this.signal });
                if (directory.attr.type !== "directory") continue;
                const shared = resolved.get(directory.ino);
                if (shared) { entries = shared.entries; cached = true; }
                if (!entries) {
                  const options = { signal: this.signal, memoryBudget: this.budget.memoryBudget, root: directory.ino };
                  const pending = readDirectory(this.fs, ".", options);
                  try { entries = stateMonitor(state)?.store ? await interruptible(pending, this.signal) : await pending; }
                  catch (error) { void pending.then(entries => entries[Symbol.dispose](), () => {}); throw error; }
                }
              }
              catch (error) {
                this.signal.throwIfAborted();
                // A confirmed miss is stable for the same expansion as a listing.
                if (errorCode(error) === "ENOENT") entries = null;
                else if (["ENOTDIR", "EACCES", "EINVAL", "ELOOP"].includes(errorCode(error) ?? "")) continue;
                else throw error;
              }
              if (directories && !cached) {
                let bytes = 64 + path.length * 2;
                for (const entry of entries ?? []) {
                  bytes += 64 + entry.name.length * 2;
                  if (bytes > directories.remainingBytes) break;
                }
                const usage = this.budget.values.usage;
                if (bytes <= directories.remainingBytes && bytes + 64 <= this.budget.values.maximumBytes - usage.bytes && usage.slots < this.budget.values.maximumSlots) {
                  directories.scope.reserveBytes(bytes);
                  directories.remainingBytes -= bytes;
                  directories.entries.set(path, entries);
                  cached = true;
                }
              }
              if (entries === null) continue;
              if (!cached && listing?.path === path) {
                listing.entries = entries;
                cached = true;
              }
              // The inode identity stays valid only while its lookup is retained.
              if (directory && !resolved.has(directory.ino)) {
                retained.reserveBytes(192);
                transientTerminal = !cached && index === segments.length - 1;
                resolved.set(directory.ino, { directory, entries, owned: !cached });
                directory = undefined;
                cached = true;
              }
              if (matchesDot && state.globskipdots === false && !state.globIgnoreActive) {
                for (const name of [".", ".."]) if (await matchesDot(name)) addCandidate(`${candidate}${separator}${name}`, bytes + separator.length + name.length);
              }
              const sharedMatches = directories?.matches?.get(entries);
              let selected = matched.get(entries) ?? (matchKey === undefined ? undefined : sharedMatches?.get(matchKey));
              if (!selected) {
                scratch.reserveBytes(64);
                selected = [];
                for (const entry of entries) {
                  if (index < segments.length - 1 && ["file", "character", "fifo", "socket"].includes(entry.type)) continue;
                  if (entry.name !== "." && entry.name !== ".." && await (state.dotglob || !entry.name.startsWith(".") ? matches : matchesDot!)(await patternText(entry.name, byteLocale(state.variables), work))) {
                    scratch.reserveBytes(8);
                    selected.push(entry);
                  }
                }
                matched.set(entries, selected);
                // Only retain matches whose listing belongs to this expansion's
                // bounded cache. Transient listings may be disposed after this glob.
                if (directories && matchKey !== undefined && directories.entries.get(path) === entries) {
                  const bytes = 64 + matchKey.length * 2 + selected.length * 8 + (sharedMatches ? 0 : 64) + (directories.matches ? 0 : 64);
                  const usage = this.budget.values.usage;
                  if (bytes <= directories.remainingBytes && bytes + 64 <= this.budget.values.maximumBytes - usage.bytes && usage.slots < this.budget.values.maximumSlots) {
                    directories.scope.reserveBytes(bytes);
                    directories.remainingBytes -= bytes;
                    const matches = sharedMatches ?? new Map();
                    matches.set(matchKey, selected);
                    (directories.matches ??= new Map()).set(entries, matches);
                  }
                }
                // Matches retain their own records. Keep the empty listing's identity
                // for aliases and its reservations until the existing cleanup runs.
                if (transientTerminal) entries.length = 0;
              }
              for (const entry of selected) {
                const pending = stringCheckpoint(work);
                if (pending) await pending;
                const path = `${candidate}${separator}${entry.name}`;
                addCandidate(path, bytes + separator.length + shellValueByteLength(entry.name));
                if (wantDir && entry.type === "directory") knownDirectories.add(path);
              }
              readFailed = false;
            } finally {
              try { if (!cached) entries?.[Symbol.dispose](); }
              finally { await directory?.forget().catch(error => { if (!readFailed) throw error; }); }
            }
          }
          failed = false;
        } finally {
          try { await parent?.forget().catch(error => { if (!failed) throw error; }); }
          finally { scratch.close(); }
        }
      }
      candidates = next;
      if (!candidates.length) break;
      terminalWildcard = wildcard;
      wildcardPrefix ||= wildcard;
      separator = "/";
    }
    const scratch = this.budget.values.scope();
    try {
      const found = candidates.map(candidate => candidate.path + (wantDir ? "/" : ""));
      // Exclude rendered paths before probing literal suffixes or symlink targets.
      await this.filterGlobIgnore(found, state, work, ignore);
      const sortBySize = found.length > 1 && ["size", "+size", "-size"].includes(state.variables.GLOBSORT ?? "");
      let sizes: Map<string, bigint> | undefined;
      let writeIdx = 0;
      for (let ci = 0; ci < found.length; ci++) {
        const rendered = found[ci]!;
        const candidate = wantDir ? rendered.slice(0, -1) : rendered;
        this.signal.throwIfAborted();
        if (terminalWildcard && (!wantDir || knownDirectories.has(candidate))) {
          found[writeIdx++] = rendered;
          continue;
        }
        try {
          const path = pathOf(state, candidate);
          const slash = path.lastIndexOf("/");
          const name = path.slice(slash + 1);
          // Only complete listings can prove a literal child absent. Dot
          // components and present symlinks still need normal path resolution.
          if (directories && name && name !== "." && name !== "..") {
            const parent = path.slice(0, slash) || "/";
            const entries = directories.entries.get(parent);
            if (entries) {
              let names = directories.names?.get(parent);
              if (!names) {
                const bytes = 64 + entries.length * 32 + (directories.names ? 0 : 64);
                const usage = this.budget.values.usage;
                if (bytes <= directories.remainingBytes && bytes + 64 <= this.budget.values.maximumBytes - usage.bytes && usage.slots < this.budget.values.maximumSlots) {
                  directories.scope.reserveBytes(bytes);
                  directories.remainingBytes -= bytes;
                  names = new Set();
                  for (const entry of entries) {
                    const pending = stringCheckpoint(work);
                    if (pending) await pending;
                    names.add(entry.name);
                  }
                  (directories.names ??= new Map()).set(parent, names);
                }
              }
              if (names && !names.has(name)) continue;
            }
          }
          const pending = wantDir ? statFusePath(this.fs, path, { signal: this.signal }) : statFusePath(this.fs, path, { signal: this.signal, followFinal: false });
          const stat = stateMonitor(state)?.store ? await interruptible(pending, this.signal) : await pending;
          if (!wantDir || stat.type === "directory") found[writeIdx++] = rendered;
          // Only regular-file metadata agrees with the sort's final-link following.
          if (sortBySize && !wantDir && stat.type === "file") {
            scratch.reserveBytes(sizes ? 64 : 128);
            (sizes ??= new Map()).set(rendered, stat.size);
          }
        } catch (error) {
          this.signal.throwIfAborted();
          if (!["ENOENT", "ENOTDIR", "EACCES", "EINVAL", "ELOOP"].includes(errorCode(error) ?? "")) throw error;
        }
      }
      found.length = writeIdx;
      const sortingWork: StringWork = {
        remaining: Math.min(Number.MAX_SAFE_INTEGER, this.budget.limits.maxExpansionBytes * 4 * (Math.ceil(Math.log2(found.length + 1)) + 1) + 1024), signal: this.signal, exhausted: (): never => this.budget.fail("maxExpansionBytes"), };
      await this.sortGlob(found, state, sortingWork, sizes, directories);
      if (!found.length && state.failglob) throw new FailglobFailure(`no match: ${value}`);
      expansionFailed = false;
      return found.length ? found : state.nullglob ? [] : [value];
    } finally { scratch.close(); }
    } finally {
      try {
        const results = await Promise.allSettled([...resolved.values()].map(async directory => {
          try { if (directory.owned) directory.entries[Symbol.dispose](); }
          finally { await directory.directory.forget(); }
        }));
        const failure = results.find(result => result.status === "rejected");
        if (!expansionFailed && failure?.status === "rejected") throwCleanupFailures([failure.reason]);
      } finally { retained.close(); }
    }
  }
}
Object.assign(Budget.prototype, {
  hasInfiniteFsOps: true, canRedirect1: true, maxSourceBytesSmi: 0x3fffffff, maxPipelineStagesSmi: 0x3fffffff, canSyncPurePipe: true, });
Object.assign(Runtime.prototype, {
  outcomeFrame: undefined, _fs: undefined, _contextFsMask: -1, _contextFsSignal: undefined, _contextFs: undefined, _redirectFsMask: -1, _redirectFsRoot: undefined, _redirectFs: undefined, _fileWrites: undefined, _outputFiles: undefined, _syncArithState: undefined, _syncArithRawVars: undefined, _syncArithLine: undefined, _syncArithRawWriteOnly: false, _syncArithTouched: undefined, _syncArithRefs: undefined, });
export class RootShellState implements State {
  declare disabledBuiltins?: Set<string>;
  shellStartedAt = Date.now();
  declare expand_aliases?: boolean;
  declare aliases?: Map<string, string>;
  declare extglob?: boolean;
  declare shift_verbose: boolean;
  declare umask: number;
  declare extensions: ShellExtensionState | undefined;
  cwd = "/";
  declare logicalCwd: string | undefined;
  declare variables: Record<string, string>;
  declare readonlyVariables?: Set<string>;
  declare variableAttributes: VariableAttributes;
  declare _functions: Map<string, Command> | undefined;
  declare getopts: GetoptsBinding | undefined;
  declare directoryStack: DirectoryStack | undefined;
  declare dotglob: boolean;
  declare globstar: boolean;
  declare status: number;
  declare substitutionStatus: number;
  declare lastArgument: string;
  declare depth: number;
  declare loopDepth: number;
  declare functionDepth: number;
  declare _exported: Set<string> | undefined;
  declare _positional: string[] | undefined;
  declare _locals: Map<string, SavedVariable>[] | undefined;
  declare pipefail: boolean;
  declare profile: "bash";
  declare secondsOrigin: number;
  constructor( cwd: string, variables: Record<string, string>, exported: Set<string> | undefined, extensions: ShellExtensionState | undefined, parentPid?: string, ) {
    this.cwd = cwd;
    this.logicalCwd = cwd;
    this.variables = createScalarVariables(variables);
    this.variableAttributes = new VariableAttributes([["OPTIND", "i"]]);
    this._exported = exported;
    // A state clone inherits bindings; only a new interpreter initializes them.
    if (parentPid !== undefined) {
      variables.UID ??= "1000";
      variables.EUID ??= variables.UID;
      variables.PPID = parentPid;
      variables.OSTYPE ??= "linux-gnu";
      variables.HOSTTYPE ??= "x86_64";
      variables.MACHTYPE ??= "x86_64-pc-linux-gnu";
      variables.HOSTNAME ??= "sandbox";
      const level = variables.SHLVL?.trim() ?? "";
      const inheritedLevel = /^[+-]?\d+$/u.test(level) ? Number(level) : 0;
      variables.SHLVL = String(Number.isSafeInteger(inheritedLevel) ? Math.max(0, inheritedLevel + 1) : 1);
      this.readonlyVariables = new Set(["UID", "EUID", "PPID"]);
      for (const name of this.readonlyVariables) this.variableAttributes.set(name, "i");
      this.exported.add("SHLVL");
    }
    this.shift_verbose = variables.POSIXLY_CORRECT !== undefined;
    this.extensions = extensions;
    this.status = 0;
    this.substitutionStatus = 0;
    this.lastArgument = "";
    this.secondsOrigin = Date.now();
  }
  get exported(): Set<string> {
    const raw = stateMonitor(this)?.raw as RootShellState | undefined;
    const target = raw ?? this;
    if (target._exported === undefined) {
      target._exported = new ExportedVariables(["PWD"]);
    }
    if (!(target._exported instanceof ExportedVariables)) target._exported = new ExportedVariables(target._exported);
    return target._exported;
  }
  set exported(value: Set<string>) {
    const raw = stateMonitor(this)?.raw as RootShellState | undefined;
    (raw ?? this)._exported = value;
  }
  get positional(): string[] {
    const raw = stateMonitor(this)?.raw as RootShellState | undefined;
    return (raw ?? this)._positional ??= [];
  }
  set positional(value: string[]) {
    const raw = stateMonitor(this)?.raw as RootShellState | undefined;
    (raw ?? this)._positional = value;
  }
  get locals(): Map<string, SavedVariable>[] {
    const raw = stateMonitor(this)?.raw as RootShellState | undefined;
    return (raw ?? this)._locals ??= [];
  }
  set locals(value: Map<string, SavedVariable>[]) {
    const raw = stateMonitor(this)?.raw as RootShellState | undefined;
    (raw ?? this)._locals = value;
  }
  get functions(): Map<string, Command> {
    const raw = stateMonitor(this)?.raw as RootShellState | undefined;
    return (raw ?? this)._functions ??= new Map();
  }
  set functions(value: Map<string, Command>) {
    this._functions = value;
  }
}
Object.assign(RootShellState.prototype, {
  umask: 0o022, extensions: undefined, cwd: "/", variables: undefined, _exported: undefined, _positional: undefined, _locals: undefined, _functions: undefined, getopts: undefined, directoryStack: undefined, dotglob: false, globstar: false, status: 0, substitutionStatus: 0, depth: 0, loopDepth: 0, functionDepth: 0, pipefail: false, profile: "bash", });
export function hasShellFunction(state: State, name: string): boolean {
  if (state instanceof RootShellState) return state._functions !== undefined && state._functions.has(name);
  return state.functions.has(name);
}

Object.assign(Runtime.prototype, {
  _syncReturnDepth: 0,
  _activeSyncLoopHasFileMutations: false,
  _inSyncLoopPreflight: false,
  _syncLoopHasStaticInvSub: false,
  _activePrintfInductionName: undefined,
  _inPrintfIndFnCheck: false,
  _syncTouchedPositionals: false,
  _syncStdoutBatch: "",
  _syncLoopAction: undefined,
  _syncLoopFnCheckDepth: 0,
});
