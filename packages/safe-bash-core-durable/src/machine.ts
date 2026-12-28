import { sourceInput } from './source-input.js';
import { PredicateCheck, filePredicateOperators, type PredicateCheckBinding, type PredicateCheckCheckpoint, type PredicateCheckRecovery } from './predicate-check.js';
import type { DirectoryChangeState } from './directory-change.js';
import { DirectoryCheck, type DirectoryCheckBinding, type DirectoryCheckCheckpoint, type DirectoryCheckRecovery } from './directory-check.js';
import { promptTime } from './prompt-time.js';
import { cataloguePaths, catalogueTranslation, type TranslationLocale } from './locale.js';
import type { Translation } from './parse.js';
import { callerContext } from './caller.js';
import { environmentEntries, invocationEnvironments } from './environment.js';
import { selectValue, selectMenu } from './select.js';
import { getoptsIndex, scanGetopts, type GetoptsState, type GetoptsResult } from './getopts.js';
import { createDeviceFuseFileSystem, scopeFuseFileSystem, type FuseDescriptorSource } from '@poe-code/safe-fs/core';
import { creationUmask } from 'safe-bash-contracts/runtime-control';
import { aliasName, parseAlias, type Alias, type AliasOptions } from './alias.js';
import { parseEnable, specialBuiltinNames, type EnableOptions } from './enable.js';
import { builtinNames, hostedBuiltinNames, keywordNames, parseResolution, type LookupOptions } from './command-resolution.js';
import { parseUmask } from './umask.js';
import { parseJobs, type JobsOptions } from './jobs.js';
import { parseWait, waitPid, stoppedWaitResult } from './wait.js';
import { parseSet, optionFlags, type SetAction } from './set.js';
import { parseExec, type ExecOptions } from './exec.js';
import { descriptorPath, descriptorReferences, taskDescriptorReferences, pipeEndpoints, subshellReplacesCommand, subshellTailScope, subshellInvertsBody, processReplacesCommand, processTailEnvironment, processTrapsAllowReplacement, functionReplacesCommand } from './descriptors.js';
import { formatTime } from './time-format.js';
import { parseShopt, setOptionNames, shoptNames, localOptionNames, type ShoptOptions, type ShellOption } from './shopt.js';
import { compileEreBytes } from 'safe-bash-regex-engine/ere/syntax';
import { matchEreBytes } from 'safe-bash-regex-engine/ere/matcher';
import { EreLedger } from 'safe-bash-regex-engine/ere/limits';
import { EreSyntaxError, EreUnsupportedError } from 'safe-bash-regex-engine/ere/errors';
import { selectBrace } from './brace.js';
import { decimalInteger, variableKey, variableSpelling, isArrayVariable, sampleDynamic, removeElement, orderedElements, readElement, writeElement, readVariable, writeVariable, type Variable, type Variables } from './variable.js';
import { BytePath } from '@poe-code/safe-fs/contracts';
import { ACCESS_MODES, compareFuseInodes, FsError, isErrnoCode, openFuseFile, resolveFusePath, resolveFusePublicationTarget, resolvePath, validatePath } from '@poe-code/safe-fs/runtime-core';
import { valueBytes, valueFromBytes, valueString, joinValues, valueCharacters, sliceValue, indexValue, equalValues, compareValues, quoteLiteral, type Value } from './value.js';
import { createCommandArguments, setEnvironmentValue, shellValueBytes, shellValueFromBytes, type ShellValue, type CommandContext, type CommandDefinition, type CommandRegistry } from "safe-bash-contracts";
import { expand, identifier, parse, IncompleteSource, GrammarError, wordAt, parameterPart, arrayElements, type Expansion, type ExpansionMode, type Script } from "./parse.js";
import { readSnapshot } from "./snapshot.js";
import { killOptions, killNumber, killListing } from './kill.js';
import { signalName, signalNumbers, signalNames, isStopSignal, stopDescription, type StopSignal, trapOptions, type Signal } from "./signals.js";
import { hasPattern, matchPattern, removePattern, modifyCase, replacePattern } from "./pattern.js";
import { caseAttributes, expandedElement, formatDeclaration, formatAssignmentTransform, formatArrayTransform, type CaseAttribute } from './declaration.js';
import { formatShell } from './display.js';
import { transformParameter } from './transform.js';
import { advanceGlob, finishGlobDescent, globIgnorePatterns, type GlobState } from "./glob.js";
import { consumeRead, readOptions, readTimeout, readValues, type ReadOptions, type ReadProgress } from "./read.js";
import { advanceArithmetic, createArithmetic, type ArithmeticState, type ArithmeticReference } from "./arithmetic.js";
import { createPipe, readPipe, releasePipe, retainPipe, writePipe, type Pipe } from './pipe.js';
import { Invocation, type InvocationCheckpoint, type InvocationContinuation, type InvocationHandleState } from './invocation.js';
import { DescriptorResolution, type DescriptorResolutionBinding, type DescriptorResolutionCheckpoint, type DescriptorResolutionRecovery } from './descriptor-resolution.js';
import { GlobStat, type GlobStatBinding, type GlobStatCheckpoint, type GlobStatRecovery, type GlobStatResult } from './glob-stat.js';
import { DirectoryOpen, type DirectoryOpenBinding, type DirectoryOpenCheckpoint, type DirectoryOpenRecovery } from './directory-open.js';
import { DirectoryClose, type DirectoryCloseRecovery } from './directory-close.js';
import { DirectoryRead, type DirectoryBinding, type DirectoryState, type DirectoryReadRecovery } from './directory-read.js';
import { sourcePaths } from './source-paths.js';
import { FileClose, type FileCloseRecovery } from './file-close.js';
import { FileOpen, type FileOpenBinding, type FileOpenCheckpoint, type FileOpenRecovery } from './file-open.js';
import { FileProbe, type FileProbeCheckpoint, type FileProbeRecovery, type FileProbeResult } from './file-probe.js';
import { FileWrite, type FileWriteCheckpoint, type FileWriteRecovery } from './file-write.js';
import { FileRead, type FileReadCheckpoint, type FileReadRecovery } from './file-read.js';
import { mapfileOptions, type MapfileOptions } from './mapfile.js';
import { advancePrintf, printfCommandLimits, type PrintfState, type PrintfLimits } from 'safe-bash-command-printf';
import { UsageError } from 'safe-bash-contracts/diagnostics';

const byteArrayType = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag)!.get!;

export interface Limits {
  maxCommands?: number;
  maxOutputBytes?: number;
  maxSyntaxDepth?: number;
  maxLoopIterations?: number;
  maxCallDepth?: number;
  maxInputBytes?: number;
  maxPipelineBytes?: number;
  maxHereDocumentBytes?: number;
  maxPatternSteps?: number;
  maxReadBytes?: number;
  maxArithmeticSteps?: number;
  maxArithmeticDepth?: number;
  maxGlobEntries?: number;
  maxGlobBytes?: number;
  maxTasks?: number;
  maxJobs?: number;
  maxPendingBytes?: number;
  maxPendingOperations?: number;
}
export interface FileBinding { fs: CommandContext["fs"]; file: Pick<Awaited<ReturnType<typeof openFuseFile>>, "ino" | "fh" | "attr" | "release"> }
export interface InvocationBinding { fs: CommandContext['fs']; command: CommandDefinition; invocation: Invocation; controller: AbortController; fds: Record<string, string> }
export interface TrapDefinition { source: Value; script: number; list: number; command: number }
type StreamStat = { created: number; uid: number | null; gid: number | null };
export type Description = ({ kind: "empty" | "stdout" | "stderr" }
  | { kind: "capture"; bytes: number[] }
  | { kind: "document"; bytes: number[]; position: number }
  | { kind: "input"; bytes: number[]; position: number }
  | { kind: "pipe"; pipe: string; mode: "r" | "w" | "rw" }) & { stat: StreamStat }
  | { kind: "file"; mode: "r" | "w" | "a" | "rw"; position: string | null; bytes: number[]; cursor: number; read?: FileReadCheckpoint; write?: FileWriteCheckpoint; probe?: FileProbeCheckpoint; close?: 'started' | 'done' };
export interface ExecutionOptions {
  commands: CommandRegistry;
  fs: CommandContext["fs"];
  env?: Readonly<Record<string, string>>;
  argv0?: string;
  stdin?: string | Uint8Array | FileBinding;
  cwd?: string;
  predicateIdentity?: { readonly effectiveUid?: number; readonly effectiveGid?: number };
  signal?: AbortSignal;
  limits?: Limits;
  files?: Map<string, FileBinding>;
  directories?: Map<string, DirectoryBinding>;
  directoryReadRecoveries?: ReadonlyMap<string, DirectoryReadRecovery>;
  invocations?: Map<string, InvocationBinding>;
  recoveries?: ReadonlyMap<string, InvocationContinuation>;
  fileReadRecoveries?: ReadonlyMap<string, FileReadRecovery>;
  fileWriteRecoveries?: ReadonlyMap<string, FileWriteRecovery>;
  fileProbeRecoveries?: ReadonlyMap<string, FileProbeRecovery>;
  predicateChecks?: Map<string, PredicateCheckBinding>;
  predicateCheckRecoveries?: ReadonlyMap<string, PredicateCheckRecovery>;
  directoryChecks?: Map<string, DirectoryCheckBinding>;
  directoryCheckRecoveries?: ReadonlyMap<string, DirectoryCheckRecovery>;
  descriptorResolutions?: Map<string, DescriptorResolutionBinding>;
  descriptorResolutionRecoveries?: ReadonlyMap<string, DescriptorResolutionRecovery>;
  globStats?: Map<string, GlobStatBinding>;
  globStatRecoveries?: ReadonlyMap<string, GlobStatRecovery>;
  fileCloseRecoveries?: ReadonlyMap<string, FileCloseRecovery>;
  directoryCloseRecoveries?: ReadonlyMap<string, DirectoryCloseRecovery>;
  directoryOpenings?: Map<string, DirectoryOpenBinding>;
  directoryOpenRecoveries?: ReadonlyMap<string, DirectoryOpenRecovery>;
  fileOpenings?: Map<string, FileOpenBinding>;
  fileOpenRecoveries?: ReadonlyMap<string, FileOpenRecovery>;
}
type Environment = Pick<Snapshot, "random" | "seconds" | "argv0" | "diagnosticName" | "currentCommand" | "processId" | "subshellLevel" | "aliases" | "expand_aliases" | "disabledBuiltins" | "namerefs" | "readonlyVariables" | "tracedVariables" | "caseAttributes" | "integers" | "getopts" | "umask" | "jobs" | "inheritedJobs" | "currentJob" | "previousJob" | "lastBackground" | "variables" | "globalWrites" | "inheritedEnvironment" | "exported" | "functions" | "positional" | "cwd" | "directoryStack" | "fds" | "closeOnExec" | "traps" | "inheritedTraps" | "exitTrapFired" | "functrace" | "errtrace" | "errexit" | "pipefail" | "nounset" | "noglob" | "braceexpand" | "nocasematch" | "patsub_replacement" | "nullglob" | "dotglob" | "nocaseglob" | "globskipdots" | "globignore" | "failglob" | "globstar" | "noclobber" | "varredir_close" | "execfail" | "extdebug" | "extglob" | "lastpipe" | "localvar_inherit" | "localvar_unset" | "promptvars" | "arithmeticExpanded" | "assoc_expand_once" | "noexpand_translation" | "messageLanguage" | "physical" | "allexport" | "inherit_errexit" | "monitor" | "notify" | "jobControl" | "signals" | "shellSignals" | "childSignals">;
type TaskState = Environment & Pick<Snapshot, "frames" | "status" | "signals" | "writes" | "boundary" | "stopped">;
type ChildTask = TaskState & { kind: 'pipeline' | 'background'; parent: string; scope: number; endpoints: string[] };
type WordFrame = { script: number; list: number; command: number; word: number; part: number; prefix: boolean; mode: ExpansionMode; redirect: boolean; element?: number; reference?: number; variant?: number } & Expansion;
type CatalogueLoad = { descriptor: string; bytes: number[]; phase: 'input' | 'release' };

export type Frame = (
  | DirectoryChangeState
  | { kind: 'prompt'; opening?: { id: string }; script: number; list: number; command: number; phase: 'decode' | 'read' | 'expand' | 'value'; cursor: number; now: number | null; identity: { passwd?: Value | null; hostname?: Value | null }; reading?: '/etc/passwd' | '/etc/hostname'; loading?: { descriptor: string; bytes: number[]; phase: 'input' | 'release'; unavailable?: true }; values: Value[]; source: Value | null; reference?: number; value: Value; status: number; pipelineStatus: Variable | null }

  | { kind: 'alias'; script: number; list: number; command: number; phase: 'list' | 'apply' | 'finish'; args: Value[]; options: AliasOptions; rows: Alias[]; index: number; status: number }
  | { kind: 'enable'; script: number; list: number; command: number; phase: 'apply' | 'finish'; args: Value[]; options: EnableOptions; names: { name: string; disabled: boolean }[] | null; index: number; status: number }
  | { kind: 'printf'; script: number; list: number; command: number; phase: 'format' | 'assign' | 'write' | 'finish'; prefix: true;
      args: Value[]; assignments: Variables; env: Record<string, Value>; limits: PrintfLimits; cursor: PrintfState;
      destination: Value | null; output: number[]; bytes: number; terminated: boolean; target: { name: Value; value: Value; count: boolean } | null; status: number }
  | { kind: 'integer-value'; addend?: string; script: number; list: number; command: number; phase: 'enter' | 'evaluate' | 'finish' | 'error'; prefix: true; evaluation: ArithmeticState | null }
  | { kind: 'getopts'; script: number; list: number; command: number; phase: 'scan' | 'index' | 'argument' | 'destination' | 'finish'; spec: Value; name: Value; input: Value[]; report: boolean; reset: boolean; argv0?: Value; start: GetoptsState | null; result: GetoptsResult | null; status: number }
  | { kind: 'lookup'; script: number; list: number; command: number; args: Value[]; options: LookupOptions; index: number; status: number; failed: boolean }
  | { kind: 'umask'; script: number; list: number; command: number; args: Value[] }
  | { kind: 'coproc'; script: number; list: number; command: number; phase: 'expand' | 'name' | 'start' | 'array' | 'read' | 'write' | 'pid' | 'finish'; name: Value; child: string | null }
  | { kind: 'coproc-cleanup'; script: number; list: number; command: number; child: string; phase: 'fds' | 'array' | 'pid' | 'finish' }
  | { kind: 'process-start'; script: number; list: number; command: number; body: number; mode: 'r' | 'w' }
  | { kind: 'background-start'; script: number; list: number; command: number }
  | { kind: 'background'; group: string; foreground?: true; processes?: { fd: number; descriptor: string; closing?: true }[]; coprocess?: true; substitution?: { body: number; pipe: string; mode: 'r' | 'w' }; script: number; list: number; command: number; phase: 'body' | 'leave' | 'close'; saved: Environment; locals: Record<string, { value: Variable | null; exported: boolean; declared?: true; getopts?: GetoptsState; integer: boolean; readonly: boolean; traced: boolean; caseAttribute: CaseAttribute | null; nameref: boolean }>; localOptions?: Pick<Snapshot, typeof localOptionNames[number]> }
  | { kind: 'bg'; script: number; list: number; command: number; phase: 'select' | 'resume' | 'finish'; args: Value[]; index: number; selected: string | null; status: number }
  | { kind: 'foreground-wait'; script: number; list: number; command: number; phase: 'wait' | 'leave' | 'finish'; selected: string; status: number; statuses: number[] | null; cancelling?: true | 'KILL' }
  | { kind: 'fg'; script: number; list: number; command: number; phase: 'select' | 'resume' | 'wait' | 'leave' | 'finish'; args: Value[]; index: number; selected: string | null; status: number; background: boolean; resume: boolean; cancelling?: true | 'KILL' }
  | { kind: 'jobs'; script: number; list: number; command: number; phase: 'enter' | 'apply' | 'finish'; args: Value[]; options: JobsOptions; index: number; selected: string[]; transformed: Value[]; assignments: Variables; word: number; status: number }
  | { kind: 'wait'; completed?: string; script: number; list: number; command: number; phase: 'clear' | 'select' | 'wait' | 'publish' | 'publish-target' | 'finish'; args: Value[]; index: number; selected: string[]; status: number; next: boolean; force: boolean; all: boolean; variable: Value | null; result: (Snapshot['inheritedJobs'][number] & { inherited?: true; pid?: string }) | null }

  | { kind: 'descriptor-binding'; script: number; list: number; command: number; phase: 'bind'; fd: number }
  | { kind: 'read-target' | 'descriptor-target' | 'wait-target'; script: number; list: number; command: number; phase: 'expand' | 'subscript' | 'evaluate' | 'write' | 'error';
      reference: number; name: string; prefix: boolean; fd?: number | null; readReference?: Value; descriptorInteger?: true; descriptorReference?: Value; descriptorError?: Value; descriptorCircular?: true | 'warn'; expression: Value; key: Value | null; arrayKind: 'indexed' | 'associative' | null; evaluation: ArithmeticState | null }
  | { kind: 'arithmetic-reference' | 'indirect-reference' | 'binding-reference'; readRoot?: string; rootWarnings?: string[]; initializeRoot?: true; rejectedRoot?: Value | null; arithmeticTruncated?: true; local?: number; origin?: string; script: number; list: number; command: number; phase: 'expand' | 'subscript' | 'evaluate' | 'warning' | 'error' | 'finish';
      reference: number; name: string; subscript: Value; prefix: boolean; expression: Value; key: Value | null; arrayKind: 'indexed' | 'associative' | null; unreadable: boolean; evaluation: ArithmeticState | null }
  | { kind: 'unset'; script: number; list: number; command: number; phase: 'next' | 'subscript' | 'evaluate' | 'remove' | 'error' | 'finish';
      args: Value[]; index: number; mode: 'v' | 'f' | 'n' | null; options: boolean; target?: Value; assignments: Variables; status: number;
      reference: number | null; name: string | null; key: Value | null; expression: Value; evaluation: ArithmeticState | null }
  | { kind: 'export'; compound?: number; pending?: Variables; retaining?: { value: Value; remaining: number }; script: number; list: number; command: number; phase: 'apply' | 'compound' | 'compound-error' | 'listing' | 'finish';
      indexedSet?: true; args: Value[]; index: number; remove: boolean; functions: boolean; arrayKind: 'indexed' | 'associative' | null; names: Value[] | null; assignments: Variables; status: number }
  | { kind: 'kill'; script: number; list: number; command: number; phase: 'select' | 'deliver' | 'finish'; args: Value[]; index: number; selected: string[]; cursor: number; status: number }
  | { kind: 'signal-list'; script: number; list: number; command: number; phase: 'write' | 'finish'; args: Value[]; index: number; status: number }
  | { kind: 'trap-command'; script: number; list: number; command: number; phase: 'apply' | 'finish';
      args: Value[]; index: number; action: Value | null; names: (Signal | 'EXIT' | 'ERR' | 'RETURN' | 'DEBUG')[] | null; status: number }
  | { kind: 'declaration'; compound?: number; reference?: number; script: number; list: number; command: number; phase: 'next' | 'apply' | 'function' | 'array' | 'compound' | 'compound-error' | 'error' | 'listing' | 'finish';
      indexedSet?: true; indexedUnset?: true; associativeUnset?: true;
      visible?: { name: string; base: Value | null; local?: number };
      args: Value[]; emptyArrays?: number[]; arrays: { argument: number; word: number; key: Value | null; value: Value | null; expanded?: true; append?: boolean }[]; index: number; word: number; arrayKind: 'indexed' | 'associative' | null;
      retaining?: { value: Value; remaining: number }; namerefRemoval?: { name: string; applied: boolean }; local: boolean; global: boolean; inherit: boolean; caseSet: number; caseUnset: number; traceSet: boolean; traceUnset: boolean; exportSet: boolean; exportUnset: boolean; integerSet: boolean; integerUnset: boolean; readonlySet: boolean; readonlyUnset: boolean; namerefSet: boolean; namerefUnset: boolean; options: boolean; listing: boolean; functionMode: 'body' | 'names' | null; functionUnset: boolean; names: { name: Value; format: 'declaration' | 'assignment' | 'function' | 'function-attributes' | 'function-name' | 'function-declaration' }[] | null; assignments: Variables; pending: Variables; status: number }
  | { kind: 'declaration-operand'; script: number; list: number; command: number; word: number;
      phase: 'key' | 'value' | 'finish'; key: Value | null; value: Value }
  | { kind: 'array-assignment'; reference?: number; script: number; list: number; command: number; word: number;
      phase: 'target-error' | 'nameref-error' | 'values' | 'value' | 'expand-key' | 'key-warning' | 'retype' | 'reset' | 'key' | 'subscript' | 'evaluate' | 'write' | 'warning' | 'conversion' | 'error' | 'invalid' | 'finish';
      entry?: { key: Value | null; value: Value; append: boolean }; pending?: Variables;
      arrayKind: 'indexed' | 'associative' | null; scope?: 'local' | 'visible' | 'global'; conversion?: 'indexed' | 'associative'; braceexpand?: boolean;
      values: Value[][]; keys: (Value | null)[]; index: number; field: number; next: string; key: Value | null; expression: Value; evaluation: ArithmeticState | null }
  | { kind: 'conditional'; predicate?: string; script: number; list: number; command: number; phase: 'enter' | 'walk' | 'operand' | 'expand' | 'test' | 'reference' | 'numeric' | 'captures' | 'error' | 'result';
      variable?: Value; regex?: { value: Value; quoted: boolean }[]; captures?: Value[];
      stack: { node: number; phase: 'enter' | 'left' | 'right' }[]; word: number; operands: Value[]; numbers: string[]; evaluation: ArithmeticState | null; status: number }
  | { kind: 'set'; script: number; list: number; command: number; phase: 'apply' | 'finish'; args: Value[]; actions: SetAction[]; index: number; status: number }
  | { kind: 'shopt'; script: number; list: number; command: number; phase: 'apply' | 'finish'; args: Value[]; options: ShoptOptions; index: number; status: number }
  | { kind: "directory-stack"; script: number; list: number; command: number; phase: "apply" | "change" | "finish"; name: "pushd" | "popd" | "dirs"; args: Value[]; assignments: Variables; change?: { stack: string[] | null } }
  | (ReadOptions & ReadProgress & { kind: "read"; script: number; list: number; command: number; phase: "input" | "assign" | "target" | "array-clear" | "array-write"; probe?: { descriptor: string; id: string; readiness?: FileProbeResult }; deadline?: number; values?: Value[]; index?: number; ifs: Value; assignments: Variables; status: number })
  | (MapfileOptions & { kind: 'mapfile'; script: number; list: number; command: number; phase: 'enter' | 'clear' | 'input' | 'callback' | 'callback-body' | 'assign' | 'next' | 'finish';
      bytes: number[]; present: boolean; truncated: boolean; eof: boolean; detached: boolean; skipped: number; written: number; assignments: Variables; locals: Record<string, { value: Variable | null; exported: boolean; declared?: true; getopts?: GetoptsState; integer: boolean; readonly: boolean; traced: boolean; caseAttribute: CaseAttribute | null; nameref: boolean }>; status: number })
  | { kind: 'let'; script: number; list: number; command: number; phase: 'evaluate' | 'error' | 'next'; args: Value[]; index: number; prefix: true; assignments: Variables; evaluation: ArithmeticState | null; status: number }
  | { kind: "script"; compoundKind?: 'indexed' | 'associative'; warning?: { index: number; announced: boolean }; loopFlow?: { script: number; list: number; command: number; breaks: number; continues: number; admitted: boolean }; opening?: { id: string }; script: number; list: number; origin?: number; reading?: true; translating?: number; catalogue?: CatalogueLoad }
  | { kind: "and-or"; errorTrapped?: boolean; deferredSignals?: Signal[]; debugFlow?: { script: number; list: number; command: number; action: "break" | "continue"; target: number }; invertedErrexit?: true; script: number; list: number; command: number; processes?: { fd: number; descriptor: string; closing?: true }[] }
  | { kind: "function"; script: number; list: number; command: number }
  | { kind: "call"; replacement?: true; debugTrap?: TrapDefinition | null; traced: boolean; returning?: { status: number; prior: number; handled: boolean }; returnTrap?: TrapDefinition | null; errorTrap?: TrapDefinition | null; stacked?: true; argumentCount?: number; script: number; list: number; command: number; phase: "enter" | "start" | "body" | "finish"; name: Value; body: number; args: Value[]; assignments: Variables; positional: Value[]; locals: Record<string, { value: Variable | null; exported: boolean; declared?: true; getopts?: GetoptsState; integer: boolean; readonly: boolean; traced: boolean; caseAttribute: CaseAttribute | null; nameref: boolean }>; localOptions?: Pick<Snapshot, typeof localOptionNames[number]> }
  | { kind: "eval"; currentCommand: Value; script: number; list: number; command: number; phase: "enter" | "body" | "finish"; source: Value; body: number | null; assignments: Variables; locals: Record<string, { value: Variable | null; exported: boolean; declared?: true; getopts?: GetoptsState; integer: boolean; readonly: boolean; traced: boolean; caseAttribute: CaseAttribute | null; nameref: boolean }>; callback?: true }
  | { kind: "source"; descriptorResolution?: string; opening?: { id: string }; search?: { value: Value | null; index: number }; debugTrap?: TrapDefinition | null; emptyStatus?: number; returning?: { status: number; prior: number; handled: boolean }; name: Value; stacked?: true; argumentCount?: number; argumentRebased?: true; script: number; list: number; command: number; phase: "read" | "load" | "close" | "release" | "enter" | "start" | "input" | "parse" | "body" | "finish"; loading?: { descriptor: string; bytes: number[]; error?: string }; stream?: { descriptor: string; bytes: number[]; eof: boolean; offset: number; origin: number | null; byteLocale: boolean | null; extglob: boolean | null; disabledBuiltins: string[] | null; aliases: Alias[] | null; translation: (TranslationLocale & Translation) | null; translationRequest?: { message: Value; offset: number; index: number; catalogue?: CatalogueLoad } }; path: Value; source: Value | null; body: number | null; args: Value[]; assignments: Variables; positional: Value[] | null; locals: Record<string, { value: Variable | null; exported: boolean; declared?: true; getopts?: GetoptsState; integer: boolean; readonly: boolean; traced: boolean; caseAttribute: CaseAttribute | null; nameref: boolean }> }
  | (TrapDefinition & { kind: "trap"; deferredSignals?: Signal[]; signal: Signal | "EXIT" | "ERR" | "RETURN" | "DEBUG"; phase: "enter" | "body" | "finish"; body: number | null; status: number; pipelineStatus: Variable | null; failure?: { script: number; list: number; command: number; redirectFailure: boolean; status?: number | null; statuses?: number[] } })
  | { kind: "signal"; shell: boolean; script: number; list: number; command: number; signal: Signal; phase: "dispatch" | "finish"; status: number; handler: TrapDefinition | null; children?: { remaining: number; pipelineStatus: Variable | null } }
  | ({ kind: "word"; phase: 'brace' | 'expand' | 'glob' | 'finish' | 'error'; diagnostic?: true; brace?: { fields: Value[] }; appendUnset?: true } & WordFrame)
  | (GlobState & { kind: 'glob'; script: number; list: number; command: number })
  | ({ kind: "parameter"; path: number[]; phase: "subscript" | "index" | "index-warning" | "index-error" | "enter" | "reference" | "expand" | "finish" | "assign" | "error" | "invalid" | "match" | "transform" | "prompt" | "slice" | "removed" | "unbound"; destination?: { value: Value; selected: boolean }; key?: Value; arrayMode?: 'scalar' | '@' | '*'; arrayIndices?: string[]; indexEvaluation?: ArithmeticState | null; target?: Value | null; nameref?: Value | null; namerefInvalid?: true; namerefLocal?: Variable; indirect?: { reference: number; key: Value | null; unreadable: boolean; pass: 1 | 2; kind: 'indexed' | 'associative' | null }; unicode?: boolean; operands?: Value[]; arrayTransform?: { kind: 'indexed' | 'associative'; keys: Value[] }; declaration?: { attributes: string; vector: boolean; keys?: Value[] }; start?: number; search?: Value } & WordFrame)
  | ({ kind: "arithmetic-subscript"; path: number[]; phase: "expand" } & WordFrame)
  | ({ kind: "arithmetic"; path: number[]; phase: "expand" | "evaluate" | "error" | "finish"; evaluation: ArithmeticState | null } & WordFrame)
  | { kind: "arithmetic-command"; script: number; list: number; command: number; phase: "enter" | "body"; status: number }
  | { kind: "arithmetic-for"; script: number; list: number; command: number; phase: "enter" | "header" | "expand" | "evaluate" | "iterate" | "admit" | "body" | "finish"; word: number; index: number; status: number }
  | { kind: "unbound"; script: number; list: number; command: number; name: string }
  | { kind: 'bad-substitution'; script: number; list: number; command: number; reference?: number; source: Value; diagnostic?: Value; errexitStatus?: 2 }
  | { kind: "redirect"; descriptorResolution?: string; script: number; list: number; command: number; phase: "targets" | "apply" | "variable" | "body" | "leave" | "close" | "release"; index: number; target: Value | null; selected?: number; opening?: { id: string; fd: number; occupied?: number }; admitted: boolean; resources: string[]; saved: Record<string, string>; savedCloseOnExec: number[]; undo: { fd: number; backup: number | null; closeOnExec: boolean; execRestore: boolean }[]; close?: string }
  | { kind: "substitution"; removedLocals?: { index: number; name: string; binding: { value: Variable | null; exported: boolean; declared?: true; getopts?: GetoptsState; integer: boolean; readonly: boolean; traced: boolean; caseAttribute: CaseAttribute | null; nameref: boolean } }[]; script: number; list: number; command: number; phase: "enter" | "body" | "finish"; body: number; capture: string; saved: Environment; locals: Record<string, { value: Variable | null; exported: boolean; declared?: true; getopts?: GetoptsState; integer: boolean; readonly: boolean; traced: boolean; caseAttribute: CaseAttribute | null; nameref: boolean }>; localOptions?: Pick<Snapshot, typeof localOptionNames[number]> }
  | { kind: "subshell-body"; script: number; list: number; command: number; phase: "start" | "body" }
  | { kind: "subshell"; removedLocals?: { index: number; name: string; binding: { value: Variable | null; exported: boolean; declared?: true; getopts?: GetoptsState; integer: boolean; readonly: boolean; traced: boolean; caseAttribute: CaseAttribute | null; nameref: boolean } }[]; script: number; list: number; command: number; phase: "enter" | "start" | "body" | "finish"; redirectionOnly?: true; externalRedirection?: true; replacement?: true; redirectFailure?: true; redirecting?: true; saved: Environment | null; locals: Record<string, { value: Variable | null; exported: boolean; declared?: true; getopts?: GetoptsState; integer: boolean; readonly: boolean; traced: boolean; caseAttribute: CaseAttribute | null; nameref: boolean }>; localOptions?: Pick<Snapshot, typeof localOptionNames[number]> }
  | { kind: "pipeline-join"; script: number; list: number; command: number; phase: "enter" | "start" | "body"; index: number; status: number; pipefail: boolean | null; stages: { id: string; status: number | null }[]; pipes: string[]; last: { phase: 'pending' | 'body' | 'leave' | 'done'; stdin: string | null; status: number | null } | null; cancelling?: true | 'KILL'; close?: string }
  | { kind: "pipeline"; expanding?: true; group: string; script: number; list: number; command: number; phase: "body" | "leave" | "close"; index: number; input: string | null; output: string | null; saved: Environment; locals: Record<string, { value: Variable | null; exported: boolean; declared?: true; getopts?: GetoptsState; integer: boolean; readonly: boolean; traced: boolean; caseAttribute: CaseAttribute | null; nameref: boolean }>; localOptions?: Pick<Snapshot, typeof localOptionNames[number]> }
  | { kind: "time"; suppressed?: true; script: number; list: number; command: number; phase: "enter" | "start" | "body" | "report" | "finish"; startedAt: number | null; elapsed: number | null; status: number | null }
  | { kind: "group"; script: number; list: number; command: number; phase: "enter" | "body" | "finish" }
  | { kind: "select"; script: number; list: number; command: number; phase: "expand" | "words" | "prompt-value" | "columns" | "next" | "menu" | "menu-write" | "prompt" | "input-start" | "input" | "reply" | "choose" | "assign" | "body" | "eof" | "finish"; values: Value[]; word: number; index: number; menu: number; rows: Value[]; showMenu: boolean; status: number; reply: Value; prompt: Value; selected: Value | null }
  | { kind: "for"; script: number; list: number; command: number; phase: "expand" | "words" | "iterate" | "assign" | "body"; values: Value[]; index: number; status: number; word: number }
  | { kind: "if"; script: number; list: number; command: number; phase: "test" | "condition" | "body"; branch: number }
  | { kind: "case"; script: number; list: number; command: number; phase: "subject" | "patterns" | "expand" | "match" | "select" | "body" | "finish"; word: number; clause: number; pattern: number; subject: Value; value: Value; status: number }
  | { kind: "while" | "until"; script: number; list: number; command: number; phase: "enter" | "test" | "condition" | "iterate" | "body"; index: number; status: number }
  | { kind: "unwind"; returnStatus?: number; script: number; list: number; command: number; phase: "before" | "pop"; action: "break" | "continue" | "exit" | "return" | "discard"; target: number; status: number; interrupt: Signal | "syntax" | "array" | "parameter" | "errexit" | "nounset" | "nameref" | "arithmetic" | "declaration" | "readonly" | "failglob" | "handler" | "debug" | "let" | null;
      replacement?: true; subshellFailure?: { status: number; invert: boolean }; initialStatus?: number; integerFailure?: true; subscriptFailure?: true; reference?: number; childExit?: true; sourceExit?: true; cleanup?: { phase: 'children' | 'unwind' | 'trap'; debug?: true; fds: Record<string, string>; closeOnExec: number[]; saved: Record<string, string>; savedCloseOnExec: number[]; positional: Value[]; calls?: { kind: 'call'; stacked?: true; name: Value; script: number; list: number; command: number; body: number; args: Value[]; argumentCount?: number }[] } }
  | { kind: "simple"; replacementScope?: number; replacement?: true; script: number; list: number; command: number; phase: "arguments" | "assignments" | "dispatch" | "resolve" | "execute" | "invoke" | "complete"; resolution?: 'command' | 'builtin'; external?: boolean; args: Value[]; assignments: Variables; word: number; substitutionStatus: number | null; emptyArrays?: number[]; arrays?: { argument: number; word: number; key: Value | null; value: Value | null; expanded?: true; append?: boolean }[];
      assignmentTargets?: { word: number; name: string; local?: number }[];
      close?: string;
      exec?: ExecOptions & { traps: Snapshot["traps"]; exitTrapFired: boolean };
      invocation?: { id: string; started: boolean; checkpoint: InvocationCheckpoint; announced: number[]; context: { cwd: string; umask: number; env: { name: Value; value: Value }[]; fds: Record<string, string> } } }) & { debugged?: true; integer?: { source: Value; base?: Value; value: string | null }; binding?: { local?: number; name: string; target: Value; reference: number | null; key: Value | null; arrayKind: 'indexed' | 'associative' | null; ready: boolean; unreadable: boolean } };
export interface Snapshot {
  version: 331;
  currentCommand: Value;
  diagnosticName: Value;
  processId: string;
  subshellLevel: number;
  aliases: Alias[];
  expand_aliases: boolean;
  disabledBuiltins: string[];
  startedAt: number;
  umask: number;
  getopts: GetoptsState;
  integers: string[];
  readonlyVariables: string[];
  tracedVariables: string[];
  caseAttributes: Record<string, CaseAttribute>;
  namerefs: string[];
  random: { seed: number; last: number };
  seconds: { origin: number; initial: string };
  argv0: Value;
  source: Value;
  rootLocale: boolean;
  rootTranslation?: TranslationLocale & Translation;
  sources: ({ compound?: true; file?: true; literal?: true; indexed?: true; prompt?: true; translation?: TranslationLocale & Translation; translatedFrom?: number; lineOffset: number; filename: Value | null; stream?: true; end?: number; script: number; offset: number; byteLocale: boolean; aliasLocale: boolean; extglob: boolean; disabledBuiltins: string[]; aliases: Alias[]; reference?: true; backtick?: number } & ({ source: Value; origin?: never } | { source?: never; origin: number }))[];
  traps: Partial<Record<Signal | "EXIT" | "ERR" | "RETURN" | "DEBUG", TrapDefinition>>;
  inheritedTraps: Snapshot['traps'] | null;
  signals: Signal[];
  shellSignals: Signal[];
  childSignals: number;
  stopped?: StopSignal;
  exitTrapFired: boolean;
  functrace: boolean;
  errtrace: boolean;
  errexit: boolean;
  pipefail: boolean;
  nounset: boolean;
  noglob: boolean;
  braceexpand: boolean;
  nocasematch: boolean;
  patsub_replacement: boolean;
  nullglob: boolean;
  dotglob: boolean;
  nocaseglob: boolean;
  globskipdots: boolean;
  globignore: Value[];
  failglob: boolean;
  globstar: boolean;
  noclobber: boolean;
  varredir_close: boolean;
  execfail: boolean;
  extdebug: boolean;
  extglob: boolean;
  lastpipe: boolean;
  localvar_inherit: boolean;
  localvar_unset: boolean;
  promptvars: boolean;
  arithmeticExpanded: boolean;
  assoc_expand_once: boolean;
  noexpand_translation: boolean;
  messageLanguage: string;
  physical: boolean;
  allexport: boolean;
  inherit_errexit: boolean;
  monitor: boolean;
  notify: boolean;
  jobControl: boolean;
  retained: string[];
  closing: string | null;
  frames: Frame[];
  variables: Variables;
  inheritedEnvironment: Record<string, Value>;
  globalWrites: Record<string, { value: Variable; exported: boolean; integer: boolean; readonly: boolean; traced: boolean; caseAttribute: CaseAttribute | null; nameref: boolean }>;
  exported: string[];
  functions: { name: Value; body: number; exported: boolean; readonly: boolean; traced: boolean; caseAttribute?: CaseAttribute }[];
  positional: Value[];
  cwd: string;
  directoryStack: string[];
  status: number;
  stdout: number[];
  stderr: number[];
  outputBytes: number;
  inputBytes: number;
  patternSteps: number;
  arithmeticSteps: number;
  globEntries: number;
  globBytes: number;
  fds: Record<string, string>;
  closeOnExec: number[];
  descriptions: Record<string, Description>;
  directories: Record<string, DirectoryState>;
  predicateChecks: Record<string, PredicateCheckCheckpoint>;
  directoryChecks: Record<string, DirectoryCheckCheckpoint>;
  descriptorResolutions: Record<string, DescriptorResolutionCheckpoint>;
  globStats: Record<string, GlobStatCheckpoint>;
  directoryOpenings: Record<string, DirectoryOpenCheckpoint>;
  openings: Record<string, FileOpenCheckpoint>;
  closingDirectory: string | null;
  commands: number;
  iterations: number;
  sequence: number;
  limits: Limits;
  tasks: Record<string, ChildTask>;
  pipes: Record<string, Pipe>;
  jobs: { coprocess?: { name: string; read: number; write: number; ready: boolean }; lastpipe?: true; id: string; script: number; list: number; command?: number; substitution?: number; number: number; controlled: boolean; listed: boolean; notified: boolean; status: number | null; completed: number | null; stopped?: { signal: StopSignal; sequence: number }; processes?: { id: string; status: number | null; stopped?: StopSignal; signal?: Exclude<Signal, StopSignal | 'CONT'> }[] }[];
  inheritedJobs: (Snapshot['jobs'][number] & { observation?: 'wait-job' | 'wait-all' })[];
  currentJob: string | null;
  previousJob: string | null;
  lastBackground: string | null;
  detachedPipelines: { owner: string; scope: number; frame: Extract<Frame, { kind: 'pipeline-join' }> }[];
  retainedPipes: string[];
  retainedEndpoints: { owner: string; descriptor: string }[];
  closingEndpoint: number | null;
  nextTask: number;
  nextPipe: number;
  cursor: string;
  pendingBytes: number;
  pendingOperations: number;
  writes: { id?: string; descriptor: string; bytes: number[]; offset: number; announced: boolean; source: Value }[];
  boundary: Boundary | null;
}
type FrameBoundary = (
  | { kind: 'before-time' | 'before-time-report'; sequence: number; offset: number }
  | { kind: 'before-coprocess' | 'before-coprocess-array' | 'before-coprocess-pid' | 'before-coprocess-cleanup'; sequence: number; offset: number; name: Value }
  | { kind: 'before-translation' | 'after-translation'; sequence: number; offset: number; message: Value; path: Value | null }
  | { kind: 'before-source-unit'; sequence: number; offset: number }
  | { kind: 'before-source-warning'; sequence: number; offset: number; message: Value }
  | { kind: 'select-menu' | 'select-prompt' | 'select-choice'; sequence: number; offset: number; index: number; value: Value }
  | { kind: 'select-input'; sequence: number; offset: number; exitCode: number }
  | { kind: 'before-command-resolution'; sequence: number; offset: number; args: readonly Value[] }
  | { kind: 'before-alias-change'; sequence: number; offset: number; action: 'set' | 'remove' | 'clear'; name: Value | null; value: Value | null }
  | { kind: 'before-alias-listing'; sequence: number; offset: number; name: Value; value: Value | null }
  | { kind: 'before-builtin-change'; sequence: number; offset: number; name: Value; enabled: boolean }
  | { kind: 'before-builtin-listing'; sequence: number; offset: number; name: string; enabled: boolean }
  | { kind: 'before-command-lookup'; sequence: number; offset: number; name: Value }
  | { kind: 'before-integer-value' | 'before-integer-write'; sequence: number; offset: number; expression: Value }
  | { kind: 'before-getopts'; sequence: number; offset: number }
  | { kind: 'before-printf-format'; sequence: number; offset: number; position: number; argument: number }
  | { kind: 'before-printf-assignment'; sequence: number; offset: number; name: Value; value: Value }
  | { kind: 'before-getopts-assignment'; sequence: number; offset: number; name: Value; value: Value | null }
  | { kind: 'before-umask'; sequence: number; offset: number; args: readonly Value[] }
  | { kind: 'before-process-substitution' | 'process-substitution-leave'; sequence: number; offset: number }
  | { kind: 'process-substitution-started'; sequence: number; offset: number; child: string; fd: number }
  | { kind: 'before-process-release'; sequence: number; offset: number; fd: number }
  | { kind: 'before-background' | 'background-leave' | 'before-wait' | 'before-jobs' | 'before-bg' | 'before-fg'; sequence: number; offset: number }
  | { kind: 'background-started'; sequence: number; offset: number; child: string }
  | { kind: 'before-descriptor-variable'; sequence: number; offset: number; variable: Value; fd: number | null }
  | { kind: 'before-unset-element'; sequence: number; offset: number; name: Value; key: Value }
  | { kind: 'before-declaration-list'; sequence: number; offset: number; name: string; argument: Value }
  | { kind: 'before-declaration'; sequence: number; offset: number; name: string; argument: Value }
  | { kind: 'before-trap-change'; sequence: number; offset: number; signal: Value; action: Value }
  | { kind: 'before-kill'; sequence: number; offset: number; operand: Value }
  | { kind: 'before-kill-delivery'; sequence: number; offset: number; operand: Value; signal: Signal | 'EXIT'; target: string }
  | { kind: 'before-signal-list'; sequence: number; offset: number; signal: Signal; number: number }
  | { kind: 'before-trap-list'; sequence: number; offset: number; signal: Value }
  | { kind: 'before-array-error'; sequence: number; offset: number; name: Value; message: Value }
  | { kind: 'before-array-assignment'; sequence: number; offset: number; name: Value; key: Value | null; value: Value | null }
  | { kind: 'before-conditional-operand'; sequence: number; offset: number; word: number }
  | { kind: 'before-conditional-test'; sequence: number; offset: number; operator: string; operands: readonly Value[] }
  | { kind: 'before-shell-option'; sequence: number; offset: number; name: Value; action: 'set' | 'unset' | 'query' }
  | { kind: 'before-regex-captures'; sequence: number; offset: number; captures: readonly Value[] }
  | { kind: 'after-conditional-test'; sequence: number; offset: number; exitCode: number }
  | { kind: 'before-read-subscript'; sequence: number; offset: number; destination: Value }
  | { kind: "before-read" | "before-read-assignment"; sequence: number; offset: number; fd: number }
  | { kind: 'before-directory-read' | 'directory-read-started' | 'after-directory-read'; sequence: number; binding: string; operation: string }
  | { kind: 'before-directory-close' | 'directory-close-started' | 'after-directory-close'; sequence: number; binding: string }
  | { kind: 'file-close-started' | 'after-file-close'; sequence: number; binding: string }
  | { kind: 'before-file-open' | 'file-open-started' | 'after-file-open' | 'file-open-cancelled'; sequence: number; operation: string }
  | { kind: 'before-directory-change' | 'before-directory-change-candidate' | 'before-directory-change-commit' | 'after-directory-change'; sequence: number; offset: number }
  | { kind: 'before-directory-assignment'; sequence: number; offset: number; name: 'PWD' | 'OLDPWD' }
  | { kind: 'before-predicate-check' | 'predicate-check-started' | 'after-predicate-check' | 'predicate-check-cancelled'; sequence: number; operation: string }
  | { kind: 'before-directory-check' | 'directory-check-started' | 'after-directory-check' | 'directory-check-cancelled'; sequence: number; operation: string }
  | { kind: 'before-descriptor-resolution' | 'descriptor-resolution-started' | 'after-descriptor-resolution' | 'descriptor-resolution-cancelled'; sequence: number; operation: string }
  | { kind: 'before-glob-inspect' | 'glob-inspect-started' | 'after-glob-inspect' | 'glob-inspect-cancelled'; sequence: number; operation: string }
  | { kind: 'before-directory-open' | 'directory-open-started' | 'after-directory-open' | 'directory-open-cancelled'; sequence: number; operation: string }
  | { kind: 'before-file-probe' | 'file-probe-started' | 'after-file-probe'; sequence: number; binding: string; operation: string }
  | { kind: 'before-file-write' | 'file-write-started' | 'after-file-write'; sequence: number; binding: string; operation: string }
  | { kind: 'before-file-read' | 'file-read-started' | 'after-file-read'; sequence: number; binding: string; operation: string }
  | { kind: 'before-mapfile' | 'before-mapfile-callback' | 'mapfile-callback-leave'; sequence: number; offset: number; name: Value }
  | { kind: "before-directory-stack"; sequence: number; offset: number; name: "pushd" | "popd" | "dirs"; args: readonly Value[] }
  | { kind: "before-command"; sequence: number; offset: number }
  | { kind: "enter-group" | "leave-group"; sequence: number; offset: number }
  | { kind: "loop-iteration"; sequence: number; offset: number; index: number; value: Value }
  | { kind: "before-condition" | "branch-selected"; sequence: number; offset: number; branch: number }
  | { kind: "before-case-pattern"; sequence: number; offset: number; clause: number; pattern: number; subject: Value }
  | { kind: "case-selected"; sequence: number; offset: number; clause: number }
  | { kind: "loop-initialize" | "loop-condition" | "loop-increment" | "loop-body"; sequence: number; offset: number; index: number }
  | { kind: "before-positional-assignment"; sequence: number; offset: number; args: readonly Value[] }
  | { kind: "before-exec"; sequence: number; offset: number; args: readonly Value[] }
  | { kind: "before-dispatch"; sequence: number; offset: number; args: readonly Value[] }
  | { kind: "after-command"; sequence: number; offset: number; exitCode: number }
  | { kind: "function-enter" | "function-leave"; sequence: number; offset: number; name: Value }
  | { kind: "substitution-enter" | "substitution-leave"; sequence: number; offset: number }
  | { kind: "before-brace-word"; sequence: number; offset: number; index: number; count: string }
  | { kind: "before-prompt-read" | "after-prompt-read"; sequence: number; offset: number; path: string }
  | { kind: "prompt-enter" | "prompt-leave"; sequence: number; offset: number; index: number }
  | { kind: "parameter-enter" | "parameter-leave"; sequence: number; offset: number; name: Value }
  | { kind: "parameter-reference"; sequence: number; offset: number; name: Value; target: Value | null }
  | { kind: "before-parameter-match" | "before-parameter-slice" | "before-parameter-transform"; sequence: number; offset: number; name: Value }
  | { kind: "before-unbound-variable"; sequence: number; offset: number; name: Value }
  | { kind: 'before-bad-substitution'; sequence: number; offset: number; expression: Value }
  | { kind: "arithmetic-enter" | "arithmetic-leave"; sequence: number; offset: number }
  | { kind: "before-arithmetic"; sequence: number; offset: number; expression: Value }
  | { kind: 'before-arithmetic-reference'; sequence: number; offset: number; name: Value; subscript: Value | null }
  | { kind: "before-arithmetic-assignment"; sequence: number; offset: number; name: Value; key: Value | null; value: string }
  | { kind: "before-arithmetic-error"; sequence: number; offset: number; message: Value }
  | { kind: 'before-glob-error'; sequence: number; offset: number; pattern: Value }
  | { kind: 'glob-enter' | 'glob-leave'; sequence: number; offset: number }
  | { kind: 'before-glob-directory' | 'after-glob-directory' | 'before-glob-stat' | 'after-glob-stat'; sequence: number; offset: number; path: Value }
  | { kind: "subshell-enter" | "subshell-leave"; sequence: number; offset: number }
  | { kind: "eval-enter" | "eval-leave"; sequence: number; offset: number }
  | { kind: "before-source-read" | "source-enter" | "source-leave"; sequence: number; offset: number; path: Value }
  | { kind: "trap-enter" | "trap-leave"; sequence: number; offset: number; signal: Signal | "EXIT" | "ERR" | "RETURN" | "DEBUG" }
  | { kind: "signal"; sequence: number; signal: Signal; action: "trap" | "ignore" | "exit" | "stop" | "continue" }
  | { kind: "pipeline-stage-enter" | "pipeline-stage-leave"; sequence: number; offset: number; index: number }
  | { kind: 'before-pipe-close'; sequence: number; offset: number; descriptor: string }
  | { kind: 'before-command-read' | 'before-command-write' | 'before-command-open' | 'before-command-close'; sequence: number; offset: number; invocation: string; request: number }
  | { kind: 'after-command-read' | 'after-command-write' | 'after-command-open' | 'after-command-close'; sequence: number; offset: number; invocation: string; request: number }
  | { kind: 'before-invocation' | 'command-started'; sequence: number; offset: number; invocation: string }
  | { kind: 'before-shell-write' | 'after-shell-write'; sequence: number; descriptor: string }
  | { kind: 'before-job-resume'; sequence: number; offset: number; job: string }
  | { kind: 'before-foreground' | 'foreground-started' | 'foreground-enter'; sequence: number; offset: number; job: string }
  | { kind: 'foreground-leave'; sequence: number; offset: number; job: string; exitCode: number }
  | { kind: 'waiting'; sequence: number }
  | { kind: "before-here-document"; sequence: number; offset: number; fd: number; delimiter: Value }
  | { kind: "before-here-string"; sequence: number; offset: number; fd: number }
  | { kind: "before-redirection" | "after-redirection"; sequence: number; offset: number; fd: number; target: Value; variable?: Value }
  | { kind: 'before-redirection-error'; sequence: number; offset: number; fd: number }
  | { kind: "leave-redirections"; sequence: number; offset: number }
  | { kind: "before-close"; sequence: number; offset: number; binding: string }
  | { kind: "before-unwind"; sequence: number; offset: number; action: "break" | "continue" | "exit" | "return" | "discard"; frame: Exclude<Frame["kind"], "unwind"> }
  | { kind: "foreground-finished" | "finished"; sequence: number; exitCode: number }) & { task?: string };
export type Boundary = FrameBoundary & { source: Value };

export interface RunOptions {
  onBoundary?: (event: Boundary) => "pause" | void;
}

export class DurableExecution {
  static readonly #invocationFileSystems = new WeakMap<Invocation, CommandContext['fs']>();
  static readonly #owners = new WeakMap<FileBinding | DirectoryBinding | InvocationBinding | FileOpenBinding | DirectoryOpenBinding | GlobStatBinding | DescriptorResolutionBinding | DirectoryCheckBinding | PredicateCheckBinding, { busy: boolean }>();
  static readonly #invocationHosts = new WeakMap<Invocation, DurableExecution>();
  static readonly #released = new WeakSet<FileBinding | DirectoryBinding | FileOpenBinding | DirectoryOpenBinding | GlobStatBinding | DescriptorResolutionBinding | DirectoryCheckBinding | PredicateCheckBinding>();
  static readonly #fileProbes = new WeakMap<FileBinding, FileProbe>();
  static readonly #fileWrites = new WeakMap<FileBinding, FileWrite>();
  static readonly #fileReads = new WeakMap<FileBinding, FileRead>();
  static readonly #fileHosts = new WeakMap<FileBinding, DurableExecution>();
  static readonly #directoryReads = new WeakMap<DirectoryBinding, DirectoryRead>();
  static readonly #directoryHosts = new WeakMap<DirectoryBinding, DurableExecution>();
  static readonly #directoryAuthorities = new WeakMap<DirectoryBinding, CommandContext['fs']>();
  static readonly #directoryFailures = new WeakMap<DirectoryBinding, unknown>();
  readonly directories: Map<string, DirectoryBinding>;
  readonly #directoryReadRecoveries = new Map<string, DirectoryReadRecovery>();
  readonly #owner = { busy: false };
  readonly #io = new Map<string, Promise<void>>();
  readonly files: Map<string, FileBinding>;
  static readonly #fileCloses = new WeakMap<FileBinding, FileClose>();
  readonly #fileCloseRecoveries = new Map<string, FileCloseRecovery>();
  static readonly #directoryCloses = new WeakMap<DirectoryBinding, DirectoryClose>();
  readonly #directoryCloseRecoveries = new Map<string, DirectoryCloseRecovery>();
  readonly predicateChecks: Map<string, PredicateCheckBinding>;
  static readonly #predicateCheckHosts = new WeakMap<PredicateCheckBinding, DurableExecution>();
  readonly #predicateCheckRecoveries = new Map<string, PredicateCheckRecovery>();
  readonly directoryChecks: Map<string, DirectoryCheckBinding>;
  static readonly #directoryCheckHosts = new WeakMap<DirectoryCheckBinding, DurableExecution>();
  readonly #directoryCheckRecoveries = new Map<string, DirectoryCheckRecovery>();
  readonly descriptorResolutions: Map<string, DescriptorResolutionBinding>;
  static readonly #descriptorResolutionHosts = new WeakMap<DescriptorResolutionBinding, DurableExecution>();
  readonly #descriptorResolutionRecoveries = new Map<string, DescriptorResolutionRecovery>();
  readonly globStats: Map<string, GlobStatBinding>;
  static readonly #globStatHosts = new WeakMap<GlobStatBinding, DurableExecution>();
  readonly #globStatRecoveries = new Map<string, GlobStatRecovery>();
  readonly directoryOpenings: Map<string, DirectoryOpenBinding>;
  static readonly #directoryOpenHosts = new WeakMap<DirectoryOpenBinding, DurableExecution>();
  readonly #directoryOpenRecoveries = new Map<string, DirectoryOpenRecovery>();
  readonly fileOpenings: Map<string, FileOpenBinding>;
  static readonly #fileOpenHosts = new WeakMap<FileOpenBinding, DurableExecution>();
  readonly invocations: Map<string, InvocationBinding>;
  readonly #program: Script[];
  readonly #options: ExecutionOptions;
  #state: Snapshot;
  #task: TaskState;
  #taskId = '0';
  #wakeVersion = 0;
  #wakeResume: (() => void) | undefined;
  readonly #abortWake = (): void => { this.#notify(); };
  #eventSource: Value;
  #running = false;
  #runActive = false;
  #pauseRequest: {
    acknowledged: boolean;
    acknowledgement: Promise<void>;
    acknowledge: () => void;
    reject: (reason: unknown) => void;
    continuation: Promise<void>;
    resume: () => void;
  } | undefined;
  #failure: { reason: unknown } | undefined;
  #transferred = false;
  readonly #recoveries = new Map<string, InvocationContinuation>();
  readonly #fileOpenRecoveries = new Map<string, FileOpenRecovery>();
  readonly #fileProbeRecoveries = new Map<string, FileProbeRecovery>();
  readonly #fileWriteRecoveries = new Map<string, FileWriteRecovery>();
  readonly #fileReadRecoveries = new Map<string, FileReadRecovery>();

  constructor(input: string | Uint8Array, options: ExecutionOptions) {
    if (typeof input !== 'string' && byteArrayType.call(input) !== 'Uint8Array') throw new TypeError('Invalid shell source');
    const stdin = options.stdin;
    const inputFile = stdin !== undefined && typeof stdin !== 'string' && byteArrayType.call(stdin) !== 'Uint8Array' ? stdin as FileBinding : undefined;
    if (inputFile !== undefined) {
      if (!inputFile || inputFile.fs !== options.fs || typeof inputFile.file?.release !== 'function') throw new TypeError('Invalid shell input binding');
      if (DurableExecution.#released.has(inputFile) || DurableExecution.#owners.has(inputFile) || [...options.files?.values() ?? []].includes(inputFile)) throw new Error('Shell input binding is already owned or released');
    }
    const source = typeof input === 'string' ? input : valueFromBytes(input);
    const cwd = options.cwd ?? "/";
    const argv0 = options.argv0 ?? 'safe-bash-core-durable';
    for (const id of Object.values(options.predicateIdentity ?? {})) if (!Number.isSafeInteger(id) || id < 0) throw new TypeError('Conditional caller identity must be a nonnegative safe integer');
    if (typeof argv0 !== 'string' || argv0.includes('\0')) throw new TypeError('Invalid zeroth shell argument');
    validatePath(cwd);
    if (!cwd.startsWith("/")) throw new TypeError("Working directory must be an absolute path");
    this.#options = options;
    this.#eventSource = source;
    this.files = options.files ?? new Map();
    this.fileOpenings = options.fileOpenings ?? new Map();
    this.directoryOpenings = options.directoryOpenings ?? new Map();
    this.globStats = options.globStats ?? new Map();
    this.predicateChecks = options.predicateChecks ?? new Map();
    this.directoryChecks = options.directoryChecks ?? new Map();
    this.descriptorResolutions = options.descriptorResolutions ?? new Map();
    this.directories = options.directories ?? new Map();
    this.invocations = options.invocations ?? new Map();
    const limits = { ...options.limits, maxPipelineBytes: options.limits?.maxPipelineBytes ?? 1048576, maxHereDocumentBytes: options.limits?.maxHereDocumentBytes ?? 1048576, maxPatternSteps: options.limits?.maxPatternSteps ?? 1000000, maxReadBytes: options.limits?.maxReadBytes ?? 1048576, maxArithmeticSteps: options.limits?.maxArithmeticSteps ?? 1000000, maxArithmeticDepth: options.limits?.maxArithmeticDepth ?? 128, maxGlobEntries: options.limits?.maxGlobEntries ?? 10000, maxGlobBytes: options.limits?.maxGlobBytes ?? 1048576,
      maxTasks: options.limits?.maxTasks ?? 128, maxJobs: options.limits?.maxJobs ?? 4096, maxPendingBytes: options.limits?.maxPendingBytes ?? 16777216, maxPendingOperations: options.limits?.maxPendingOperations ?? 4096 };
    for (const [name, value] of Object.entries(limits)) {
      if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`Invalid ${name} limit`);
    }
    const variables: Variables = {}, inheritedEnvironment: Record<string, Value> = {};
    for (const entry of environmentEntries(options.env ?? {})) {
      const name = typeof entry.name === 'string' ? entry.name : valueFromBytes(shellValueBytes(entry.name));
      const value = typeof entry.value === 'string' ? entry.value : valueFromBytes(shellValueBytes(entry.value));
      if (indexValue(name, '\0') >= 0 || indexValue(name, '=') >= 0) throw new TypeError('Invalid environment name');
      Object.defineProperty(identifier(name) ? variables : inheritedEnvironment, variableKey(name), { value, enumerable: true, writable: true, configurable: true });
    }
    const exported = Object.keys(variables).filter(name => name !== 'FUNCNAME' && name !== 'BASH_SOURCE' && name !== 'BASH_LINENO');
    variables.FUNCNAME = { kind: 'indexed', elements: [], unassigned: true, callStack: true };
    variables.BASH_SOURCE = { kind: 'indexed', elements: [], callStack: true };
    variables.BASH_LINENO = { kind: 'indexed', elements: [], callStack: true };
    variables.BASH_ARGC = { kind: 'indexed', elements: [], callStack: true, argumentStack: { count: true, values: null } };
    variables.BASH_ARGV = { kind: 'indexed', elements: [], callStack: true, argumentStack: { count: false, values: null } };
    variables.LINENO = { kind: 'line', value: '1' };
    variables.BASH_COMMAND = { kind: 'command', value: '', current: '' };
    variables.BASH_ARGV0 = { kind: 'shell-name', value: argv0 };
    variables.BASHPID = { kind: 'pid', value: '2', pid: '2' };
    variables.PPID = '1';
    variables.RANDOM = { kind: 'random', value: '' };
    variables.SRANDOM = { kind: 'srandom' };
    variables.EPOCHSECONDS = { kind: 'epoch-seconds' };
    variables.EPOCHREALTIME = { kind: 'epoch-realtime' };
    const seconds = variables.SECONDS;
    variables.SECONDS = { kind: 'seconds', value: '0' };
    variables.BASH_SUBSHELL = { kind: 'subshell', value: '0', level: 0 };
    const locale = variables.LC_ALL || variables.LC_CTYPE || variables.LANG;
    const rootLocale = locale === 'C' || locale === 'POSIX';
    let patternSteps = 0;
    this.#program = parse(source, limits.maxSyntaxDepth, [], false, { offset: 0, byteLocale: rootLocale, work: amount => {
      if (amount > limits.maxPatternSteps - patternSteps) throw new Error('Pattern work limit exceeded');
      patternSteps += amount;
    } });
    this.#state = {
      version: 331, seconds: { origin: Math.floor(Date.now() / 1000), initial: '0' }, random: { seed: crypto.getRandomValues(new Uint32Array(1))[0]!, last: 0 }, currentCommand: '', diagnosticName: argv0, processId: '2', subshellLevel: 0, aliases: [], expand_aliases: false, disabledBuiltins: [], startedAt: Date.now(), rootLocale, namerefs: [], readonlyVariables: ['PPID'], tracedVariables: [], caseAttributes: {}, integers: ['OPTIND', 'BASHPID', 'PPID', 'RANDOM', 'SRANDOM', 'SECONDS'], getopts: { index: 0, active: null }, umask: 0o022, argv0, source, sources: [], traps: {}, inheritedTraps: null, signals: [], shellSignals: [], childSignals: 0, exitTrapFired: false, functrace: false, errtrace: false, errexit: false, pipefail: false, nounset: false, noglob: false, braceexpand: true, nocasematch: false, patsub_replacement: true, nullglob: false, dotglob: false, nocaseglob: false, globskipdots: true, globignore: [], failglob: false, globstar: false, noclobber: false, varredir_close: false, execfail: false, extdebug: false, extglob: false, lastpipe: false, localvar_inherit: false, localvar_unset: false, promptvars: true, arithmeticExpanded: false, assoc_expand_once: false, noexpand_translation: false, messageLanguage: typeof variables.LANGUAGE === 'string' ? variables.LANGUAGE : '', physical: false, allexport: false, inherit_errexit: false, monitor: false, notify: false, jobControl: false, retained: [], closing: null, frames: [{ kind: "script", script: 0, list: 0 }],
      variables, inheritedEnvironment, exported, cwd,
      globalWrites: {}, functions: [], positional: [], directoryStack: [],
      status: 0, stdout: [], stderr: [], outputBytes: 0, inputBytes: 0, patternSteps, arithmeticSteps: 0, globEntries: 0, globBytes: 0,
      fds: { "0": stdin === undefined || inputFile ? "stdin" : "input", "1": "stdout", "2": "stderr" }, closeOnExec: [],
      descriptions: { stdin: { kind: "empty", stat: this.#streamStat() }, stdout: { kind: "stdout", stat: this.#streamStat() }, stderr: { kind: "stderr", stat: this.#streamStat() },
        ...(stdin !== undefined && inputFile === undefined ? { input: { kind: "input" as const, stat: this.#streamStat(), bytes: Array.from(Uint8Array.prototype.values.call(typeof stdin === "string" ? new TextEncoder().encode(stdin) : stdin as Uint8Array)), position: 0 } } : {}) },
      commands: 0, iterations: 0, sequence: 0, limits,
      directories: {}, directoryOpenings: {}, globStats: {}, descriptorResolutions: {}, directoryChecks: {}, predicateChecks: {}, openings: {}, closingDirectory: null, tasks: {}, pipes: {}, jobs: [], inheritedJobs: [], currentJob: null, previousJob: null, lastBackground: null, detachedPipelines: [], retainedPipes: [], retainedEndpoints: [], closingEndpoint: null, nextTask: 3, nextPipe: 1, cursor: '0', pendingBytes: 0, pendingOperations: 0, writes: [], boundary: null,
    };
    this.#task = this.#state;
    if (typeof seconds === 'string' || Array.isArray(seconds)) writeVariable(variables, 'SECONDS', seconds, amount => this.#patternWork(amount), this.#task);
    if (this.#program[0]!.translation) this.#state.rootTranslation = this.#translationLocale();
    this.#state.variables.OPTIND = '1'; this.#state.variables.OPTERR = '1';
    if (inputFile) {
      const id = crypto.randomUUID();
      this.files.set(id, inputFile); DurableExecution.#owners.set(inputFile, this.#owner); DurableExecution.#fileHosts.set(inputFile, this);
      this.#state.descriptions[id] = { kind: 'file', mode: 'r', position: '0', bytes: [], cursor: 0 };
      this.#state.fds['0'] = id; this.#state.retained.push(id);
    }
  }

  static restore(source: string | Uint8Array, snapshot: string, options: ExecutionOptions): DurableExecution {
    if (typeof source !== 'string' && byteArrayType.call(source) !== 'Uint8Array') throw new TypeError('Invalid shell source');
    const restoredOptions = { ...options }; delete restoredOptions.stdin;
    const execution = new DurableExecution('', restoredOptions);
    execution.#state = readSnapshot(typeof source === 'string' ? source : valueFromBytes(source), snapshot, execution.#program, options.limits);
    execution.#task = execution.#state;
    for (const task of [execution.#state, ...Object.values(execution.#state.tasks)]) for (const frame of task.frames.slice(('scope' in task ? task.scope : -1) + 1)) {
      if (frame.kind === 'read' && frame.probe?.readiness !== undefined && options.fileProbeRecoveries?.has(frame.probe.id)) throw new Error(`Incompatible file probe recovery: ${frame.probe.id}`);
    }
    const bindings: FileBinding[] = [];
    for (const [id, description] of Object.entries(execution.#state.descriptions)) {
      if (description.kind !== 'file') continue;
      if (description.close === 'done') {
        if (execution.files.has(id) || options.fileCloseRecoveries?.has(id)) throw new Error(`File binding was released: ${id}`);
        continue;
      }
      const binding = execution.files.get(id);
      if (!binding || binding.fs !== options.fs || typeof binding.file?.release !== "function") throw new Error(`Missing or incompatible file binding: ${id}`);
      if (DurableExecution.#released.has(binding)) throw new Error(`File binding was released: ${id}`);
      if (DurableExecution.#owners.get(binding)?.busy) throw new Error(`File binding is busy: ${id}`);
      const closing = DurableExecution.#fileCloses.get(binding), closeRecovery = options.fileCloseRecoveries?.get(id);
      if (closing && (description.close !== 'started' || closing.id !== id)) throw new Error(`Incompatible file close: ${id}`);
      if (closeRecovery !== undefined) {
        if (closing || typeof closeRecovery !== 'function') throw new Error(`Incompatible file close recovery: ${id}`);
        execution.#fileCloseRecoveries.set(id, closeRecovery);
      } else if (description.close === 'started' && !closing) throw new Error(`Missing file close recovery: ${id}`);
      const read = DurableExecution.#fileReads.get(binding), pending = description.read;
      const recovery = pending && options.fileReadRecoveries?.get(pending.id);
      if (read && (!pending || pending.phase !== 'started' || !read.matches(pending))) throw new Error(`Incompatible file read: ${id}`);
      if (recovery !== undefined) {
        if (read || pending!.phase === 'done' || typeof recovery !== 'function') throw new Error(`Incompatible file read recovery: ${id}`);
        execution.#fileReadRecoveries.set(pending!.id, recovery);
      } else if (pending?.phase === 'started' && !read && !description.close) throw new Error(`Missing file read recovery: ${pending.id}`);
      const write = DurableExecution.#fileWrites.get(binding), writing = description.write;
      const writeRecovery = writing && options.fileWriteRecoveries?.get(writing.id);
      if (write && (!writing || writing.phase !== 'started' || !write.matches(writing))) throw new Error(`Incompatible file write: ${id}`);
      if (writeRecovery !== undefined) {
        if (write || writing!.phase === 'done' || typeof writeRecovery !== 'function') throw new Error(`Incompatible file write recovery: ${id}`);
        execution.#fileWriteRecoveries.set(writing!.id, writeRecovery);
      } else if (writing?.phase === 'started' && !write && !description.close) throw new Error(`Missing file write recovery: ${writing.id}`);
      const probe = DurableExecution.#fileProbes.get(binding), polling = description.probe;
      const probeRecovery = polling && options.fileProbeRecoveries?.get(polling.id);
      if (probe && (!polling || polling.phase !== 'started' || probe.id !== polling.id)) throw new Error(`Incompatible file probe: ${id}`);
      if (probeRecovery !== undefined) {
        if (probe || typeof probeRecovery !== 'function') throw new Error(`Incompatible file probe recovery: ${id}`);
        execution.#fileProbeRecoveries.set(polling!.id, probeRecovery);
      } else if (polling?.phase === 'started' && !probe && !description.close) throw new Error(`Missing file probe recovery: ${polling.id}`);
      bindings.push(binding);
    }
    const openings: FileOpenBinding[] = [];
    for (const [id, pending] of Object.entries(execution.#state.openings)) {
      const binding = execution.fileOpenings.get(id), recovery = options.fileOpenRecoveries?.get(id);
      if (binding) {
        if (binding.fs !== options.fs || DurableExecution.#released.has(binding) || DurableExecution.#owners.get(binding)?.busy ||
          pending.phase !== 'started' || !binding.opening.matches(id, pending)) throw new Error(`Missing or incompatible file opening: ${id}`);
        if (recovery !== undefined) throw new Error(`Incompatible file open recovery: ${id}`);
        openings.push(binding);
      } else if (recovery !== undefined) {
        if (pending.phase === 'done' || typeof recovery !== 'function') throw new Error(`Incompatible file open recovery: ${id}`);
        execution.#fileOpenRecoveries.set(id, recovery);
      } else if (pending.phase === 'started') throw new Error(`Missing file open recovery: ${id}`);
    }
    const predicateChecks: PredicateCheckBinding[] = [];
    for (const [id, pending] of Object.entries(execution.#state.predicateChecks)) {
      const binding = execution.predicateChecks.get(id), recovery = options.predicateCheckRecoveries?.get(id);
      if (binding) {
        if (binding.fs !== options.fs || DurableExecution.#released.has(binding) || DurableExecution.#owners.get(binding)?.busy ||
          pending.phase !== 'started' || !binding.check.matches(id, pending)) throw new Error(`Missing or incompatible predicate check: ${id}`);
        if (recovery !== undefined) throw new Error(`Incompatible predicate check recovery: ${id}`);
        predicateChecks.push(binding);
      } else if (recovery !== undefined) {
        if (pending.phase === 'done' || typeof recovery !== 'function') throw new Error(`Incompatible predicate check recovery: ${id}`);
        execution.#predicateCheckRecoveries.set(id, recovery);
      } else if (pending.phase === 'started') throw new Error(`Missing predicate check recovery: ${id}`);
    }
    const directoryChecks: DirectoryCheckBinding[] = [];
    for (const [id, pending] of Object.entries(execution.#state.directoryChecks)) {
      const binding = execution.directoryChecks.get(id), recovery = options.directoryCheckRecoveries?.get(id);
      if (binding) {
        if (binding.fs !== options.fs || DurableExecution.#released.has(binding) || DurableExecution.#owners.get(binding)?.busy ||
          pending.phase !== 'started' || !binding.check.matches(id, pending)) throw new Error(`Missing or incompatible directory check: ${id}`);
        if (recovery !== undefined) throw new Error(`Incompatible directory check recovery: ${id}`);
        directoryChecks.push(binding);
      } else if (recovery !== undefined) {
        if (pending.phase === 'done' || typeof recovery !== 'function') throw new Error(`Incompatible directory check recovery: ${id}`);
        execution.#directoryCheckRecoveries.set(id, recovery);
      } else if (pending.phase === 'started') throw new Error(`Missing directory check recovery: ${id}`);
    }
    const descriptorResolutions: DescriptorResolutionBinding[] = [];
    for (const [id, pending] of Object.entries(execution.#state.descriptorResolutions)) {
      const binding = execution.descriptorResolutions.get(id), recovery = options.descriptorResolutionRecoveries?.get(id);
      if (binding) {
        if (binding.fs !== options.fs || DurableExecution.#released.has(binding) || DurableExecution.#owners.get(binding)?.busy ||
          pending.phase !== 'started' || !binding.resolution.matches(id, pending)) throw new Error(`Missing or incompatible descriptor resolution: ${id}`);
        if (recovery !== undefined) throw new Error(`Incompatible descriptor resolution recovery: ${id}`);
        descriptorResolutions.push(binding);
      } else if (recovery !== undefined) {
        if (pending.phase === 'done' || typeof recovery !== 'function') throw new Error(`Incompatible descriptor resolution recovery: ${id}`);
        execution.#descriptorResolutionRecoveries.set(id, recovery);
      } else if (pending.phase === 'started') throw new Error(`Missing descriptor resolution recovery: ${id}`);
    }
    const globStats: GlobStatBinding[] = [];
    for (const [id, pending] of Object.entries(execution.#state.globStats)) {
      const binding = execution.globStats.get(id), recovery = options.globStatRecoveries?.get(id);
      if (binding) {
        if (binding.fs !== options.fs || DurableExecution.#released.has(binding) || DurableExecution.#owners.get(binding)?.busy ||
          pending.phase !== 'started' || !binding.observation.matches(id, pending)) throw new Error(`Missing or incompatible pathname inspection: ${id}`);
        if (recovery !== undefined) throw new Error(`Incompatible pathname inspection recovery: ${id}`);
        globStats.push(binding);
      } else if (recovery !== undefined) {
        if (pending.phase === 'done' || typeof recovery !== 'function') throw new Error(`Incompatible pathname inspection recovery: ${id}`);
        execution.#globStatRecoveries.set(id, recovery);
      } else if (pending.phase === 'started') throw new Error(`Missing pathname inspection recovery: ${id}`);
    }
    const directoryOpenings: DirectoryOpenBinding[] = [];
    for (const [id, pending] of Object.entries(execution.#state.directoryOpenings)) {
      const binding = execution.directoryOpenings.get(id), recovery = options.directoryOpenRecoveries?.get(id);
      if (binding) {
        if (binding.fs !== options.fs || DurableExecution.#released.has(binding) || DurableExecution.#owners.get(binding)?.busy ||
          pending.phase !== 'started' || !binding.opening.matches(id, pending)) throw new Error(`Missing or incompatible directory opening: ${id}`);
        if (recovery !== undefined) throw new Error(`Incompatible directory open recovery: ${id}`);
        directoryOpenings.push(binding);
      } else if (recovery !== undefined) {
        if (pending.phase === 'done' || typeof recovery !== 'function') throw new Error(`Incompatible directory open recovery: ${id}`);
        execution.#directoryOpenRecoveries.set(id, recovery);
      } else if (pending.phase === 'started') throw new Error(`Missing directory open recovery: ${id}`);
    }
    const directories: DirectoryBinding[] = [];
    for (const [id, directory] of Object.entries(execution.#state.directories)) {
      if (directory.close === 'done') {
        if (execution.directories.has(id) || options.directoryCloseRecoveries?.has(id)) throw new Error(`Directory binding was released: ${id}`);
        continue;
      }
      const binding = execution.directories.get(id);
      if (!binding || (DurableExecution.#directoryAuthorities.get(binding) ?? binding.fs) !== options.fs || typeof binding.directory?.release !== 'function') throw new Error(`Missing or incompatible directory binding: ${id}`);
      if (DurableExecution.#released.has(binding)) throw new Error(`Directory binding was released: ${id}`);
      if (DurableExecution.#owners.get(binding)?.busy) throw new Error(`Directory binding is busy: ${id}`);
      const closing = DurableExecution.#directoryCloses.get(binding), closeRecovery = options.directoryCloseRecoveries?.get(id);
      if (closing && (directory.close !== 'started' || closing.id !== id)) throw new Error(`Incompatible directory close: ${id}`);
      if (closeRecovery !== undefined) {
        if (closing || typeof closeRecovery !== 'function' || directory.close === undefined && directory.phase !== 'close' && execution.#state.closingDirectory !== id) throw new Error(`Incompatible directory close recovery: ${id}`);
        execution.#directoryCloseRecoveries.set(id, closeRecovery);
      } else if (directory.close === 'started' && !closing) throw new Error(`Missing directory close recovery: ${id}`);
      const read = DurableExecution.#directoryReads.get(binding), pending = directory.read;
      const recovery = pending && options.directoryReadRecoveries?.get(pending.id);
      if (read && (!pending || pending.phase !== 'started' || !read.matches(pending))) throw new Error(`Incompatible directory read: ${id}`);
      if (recovery !== undefined) {
        if (read || pending!.phase === 'done' || typeof recovery !== 'function') throw new Error(`Incompatible directory read recovery: ${id}`);
        execution.#directoryReadRecoveries.set(pending!.id, recovery);
      } else if (pending?.phase === 'started' && !read && !directory.close) throw new Error(`Missing directory read recovery: ${pending.id}`);
      directories.push(binding);
    }
    if (new Set(directories).size !== directories.length) throw new Error('Duplicate directory binding');
    const invocations: InvocationBinding[] = [];
    for (const task of [execution.#state, ...Object.values(execution.#state.tasks)]) for (const frame of task.frames) {
      if (frame.kind === 'printf') {
        const definition = options.commands.get('printf'), limits = definition && printfCommandLimits.get(definition.execute);
        if (!limits || frame.limits.maxWidth > limits.maxWidth || frame.limits.maxPrecision > limits.maxPrecision) throw new Error('Missing or incompatible printf formatter');
      }
      if (frame.kind !== 'simple' || !frame.invocation) continue;
      const binding = execution.invocations.get(frame.invocation.id);
      const recovery = options.recoveries?.get(frame.invocation.id);
      if (recovery !== undefined) {
        if (binding || typeof recovery !== 'function' || !options.commands.get(valueString(frame.args[frame.exec?.index ?? 0]!))) throw new Error(`Incompatible invocation recovery: ${frame.invocation.id}`);
        execution.#recoveries.set(frame.invocation.id, recovery);
        continue;
      }
      if (!frame.invocation.started) {
        if (binding || !options.commands.get(valueString(frame.args[frame.exec?.index ?? 0]!))) throw new Error(`Incompatible prepared invocation: ${frame.invocation.id}`);
        continue;
      }
      if (!binding || binding.fs !== options.fs || binding.command !== options.commands.get(valueString(frame.args[frame.exec?.index ?? 0]!)) ||
        !binding.invocation.matches(frame.invocation.checkpoint)) throw new Error(`Missing or incompatible invocation: ${frame.invocation.id}`);
      if (DurableExecution.#owners.get(binding)?.busy) throw new Error(`Invocation is busy: ${frame.invocation.id}`);
      const checkpoint = binding.invocation.checkpoint();
      const previous = frame.invocation.checkpoint;
      execution.#state.pendingOperations += checkpoint.requests.filter(request => request.kind !== 'close').length - previous.requests.filter(request => request.kind !== 'close').length;
      execution.#state.pendingBytes += checkpoint.requests.reduce((sum, request) => sum + (request.kind === 'write' ? request.bytes.length : 0), 0)
        - previous.requests.reduce((sum, request) => sum + (request.kind === 'write' ? request.bytes.length : 0), 0);
      frame.invocation.checkpoint = checkpoint;
      invocations.push(binding);
    }
    if (execution.#state.pendingOperations > execution.#state.limits.maxPendingOperations! || execution.#state.pendingBytes > execution.#state.limits.maxPendingBytes!) throw new Error('Pending command IO limit exceeded');
    for (const binding of bindings) {
      DurableExecution.#owners.set(binding, execution.#owner);
      const previous = DurableExecution.#fileHosts.get(binding);
      if (previous) previous.#transferred = true;
      DurableExecution.#fileHosts.set(binding, execution);
    }
    for (const binding of openings) {
      const previous = DurableExecution.#fileOpenHosts.get(binding);
      if (previous) previous.#transferred = true;
      DurableExecution.#owners.set(binding, execution.#owner); DurableExecution.#fileOpenHosts.set(binding, execution);
    }
    for (const binding of predicateChecks) {
      const previous = DurableExecution.#predicateCheckHosts.get(binding);
      if (previous) previous.#transferred = true;
      DurableExecution.#owners.set(binding, execution.#owner); DurableExecution.#predicateCheckHosts.set(binding, execution);
    }
    for (const binding of directoryChecks) {
      const previous = DurableExecution.#directoryCheckHosts.get(binding);
      if (previous) previous.#transferred = true;
      DurableExecution.#owners.set(binding, execution.#owner); DurableExecution.#directoryCheckHosts.set(binding, execution);
    }
    for (const binding of descriptorResolutions) {
      const previous = DurableExecution.#descriptorResolutionHosts.get(binding);
      if (previous) previous.#transferred = true;
      DurableExecution.#owners.set(binding, execution.#owner); DurableExecution.#descriptorResolutionHosts.set(binding, execution);
    }
    for (const binding of globStats) {
      const previous = DurableExecution.#globStatHosts.get(binding);
      if (previous) previous.#transferred = true;
      DurableExecution.#owners.set(binding, execution.#owner); DurableExecution.#globStatHosts.set(binding, execution);
    }
    for (const binding of directoryOpenings) {
      const previous = DurableExecution.#directoryOpenHosts.get(binding);
      if (previous) previous.#transferred = true;
      DurableExecution.#owners.set(binding, execution.#owner); DurableExecution.#directoryOpenHosts.set(binding, execution);
    }
    for (const binding of directories) {
      const previous = DurableExecution.#directoryHosts.get(binding);
      if (previous) previous.#transferred = true;
      DurableExecution.#owners.set(binding, execution.#owner);
      DurableExecution.#directoryHosts.set(binding, execution);
    }
    for (const binding of invocations) {
      const previous = DurableExecution.#invocationHosts.get(binding.invocation);
      if (previous) previous.#transferred = true;
      DurableExecution.#owners.set(binding, execution.#owner);
      DurableExecution.#invocationHosts.set(binding.invocation, execution);
    }
    return execution;
  }

  get result(): { exitCode: number; stdout: Uint8Array; stderr: Uint8Array } {
    if (this.#running) throw new Error("Execution is running");
    return { exitCode: this.#state.status, stdout: Uint8Array.from(this.#state.stdout), stderr: Uint8Array.from(this.#state.stderr) };
  }

  get executionState(): "running" | "pausing" | "paused" | "finished" | "failed" {
    if (this.#failure) return "failed";
    if (!this.#state.frames.length && !this.#state.retained.length && !this.#state.retainedEndpoints.length && !Object.keys(this.#state.directories).length && !Object.keys(this.#state.tasks).length) return "finished";
    if (this.#pauseRequest) return this.#pauseRequest.acknowledged ? "paused" : "pausing";
    return this.#running || this.#runActive ? "running" : "paused";
  }

  pause(): Promise<void> {
    if (this.#failure) return Promise.reject(this.#failure.reason);
    if (!this.#state.frames.length && !this.#state.retained.length && !this.#state.retainedEndpoints.length && !Object.keys(this.#state.directories).length && !Object.keys(this.#state.tasks).length) return Promise.reject(new Error("Execution is finished"));
    if (!this.#runActive && !this.#running) return Promise.resolve();
    if (!this.#pauseRequest) {
      let acknowledge!: () => void;
      let reject!: (reason: unknown) => void;
      let resume!: () => void;
      const acknowledgement = new Promise<void>((resolve, fail) => { acknowledge = resolve; reject = fail; });
      const continuation = new Promise<void>(resolve => { resume = resolve; });
      this.#pauseRequest = { acknowledged: !this.#running, acknowledgement, acknowledge, reject, continuation, resume };
      if (!this.#running) acknowledge();
      this.#notify();
    }
    return this.#pauseRequest.acknowledgement;
  }

  resume(): void {
    if (this.#failure) throw this.#failure.reason;
    const request = this.#pauseRequest;
    if (!request) throw new Error("No paused run to resume");
    if (!request.acknowledged) throw new Error("Wait for pause acknowledgement before resuming");
    this.#pauseRequest = undefined;
    request.resume();
  }

  deliverSignal(signal: Signal, taskId = this.#state.cursor): void {
    if (!Object.hasOwn(signalNumbers, signal)) throw new TypeError(`Unsupported host signal: ${signal}`);
    if (this.#failure) throw this.#failure.reason;
    if (!this.#state.frames.length && !Object.keys(this.#state.tasks).length) throw new Error("Execution is finished");
    const task = taskId === '0' ? this.#state : this.#state.tasks[taskId];
    if (!task) throw new Error(`Unknown task: ${taskId}`);
    if (!task.frames.length) throw new Error(`Task is finished: ${taskId}`);
    if (signal === 'CONT') { delete task.stopped; this.#updateJobStopped(taskId); task.signals = task.signals.filter(signal => !isStopSignal(signal)); }
    else if (isStopSignal(signal)) task.signals = task.signals.filter(signal => signal !== 'CONT');
    task.shellSignals = task.shellSignals.filter(entry => entry !== signal && task.signals.includes(entry));
    if (!task.signals.includes(signal)) task.signals.push(signal);
    this.#notify();
  }

  *#processEnvironments(): Generator<{ environment: Environment; task: TaskState; taskId: string }> {
    for (const [taskId, task] of [['0', this.#state], ...Object.entries(this.#state.tasks)] as [string, TaskState][]) {
      if (!task.frames.length) continue;
      yield { environment: task, task, taskId };
      const seen = new Set([task.processId]);
      const scope = taskId === '0' ? -1 : this.#state.tasks[taskId]!.scope;
      for (const frame of task.frames.slice(scope + 1)) {
        if ((frame.kind === 'subshell' || frame.kind === 'substitution') && (frame.phase === 'body' || frame.phase === 'finish') && frame.saved && !seen.has(frame.saved.processId)) {
          seen.add(frame.saved.processId); yield { environment: frame.saved, task, taskId };
        }
      }
    }
  }

  async run(options: RunOptions = {}): Promise<DurableExecution["result"]> {
    if (this.#runActive || this.#running) throw new Error("Execution is already running");
    if (this.#failure) throw this.#failure.reason;
    this.#runActive = true;
    const abort = (): void => { this.#pauseRequest?.resume(); };
    const signal = this.#options.signal;
    signal?.addEventListener("abort", abort, { once: true });
    try {
      while (true) {
        this.#options.signal?.throwIfAborted();
        if (this.#pauseRequest) {
          await this.#pauseRequest.continuation;
          this.#options.signal?.throwIfAborted();
        }
        const event = await this.#advance();
        const action = options.onBoundary?.(structuredClone({ ...event, source: this.#eventSource }));
        if (event.kind === "finished") return this.result;
        if (action === "pause") await this.pause();
        // Give timers and host controls a turn even when every command is synchronous.
        if (event.sequence % 128 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
    } catch (reason) {
      throw await this.#fail(reason);
    } finally {
      this.#runActive = false;
      signal?.removeEventListener("abort", abort);
    }
  }

  snapshot(): string {
    if (this.#running) throw new Error("Execution is running; wait for a boundary");
    if (this.#failure) throw new Error("Execution failed; external effects may be incomplete");
    if (this.#transferred) throw new Error('Execution was transferred');
    for (const task of [this.#state, ...Object.values(this.#state.tasks)]) for (const frame of task.frames) {
      if (frame.kind === 'simple' && frame.invocation?.started && !this.#recoveries.has(frame.invocation.id)) {
        frame.invocation.checkpoint = this.invocations.get(frame.invocation.id)!.invocation.checkpoint();
        frame.invocation.announced = frame.invocation.announced.filter(id => frame.invocation!.checkpoint.requests.some(request => request.id === id));
      }
    }
    return JSON.stringify(this.#state);
  }

  async step(): Promise<Boundary> {
    if (this.#runActive) throw new Error("Execution is already running");
    if (this.#pauseRequest) this.resume();
    return structuredClone({ ...await this.#advance(), source: this.#eventSource });
  }

  async #advance(): Promise<FrameBoundary> {
    if (this.#running) throw new Error("Execution is already running");
    if (this.#failure) throw this.#failure.reason;
    if (this.#transferred) throw new Error('Execution was transferred');
    this.#running = true; this.#owner.busy = true;
    const signal = this.#options.signal;
    signal?.addEventListener('abort', this.#abortWake, { once: true });
    try {
      while (true) {
        this.#options.signal?.throwIfAborted();
        const predicateCheckEvent = this.#finishPredicateCheck();
        if (predicateCheckEvent) return predicateCheckEvent;
        const directoryCheckEvent = this.#finishDirectoryCheck();
        if (directoryCheckEvent) return directoryCheckEvent;
        const resolutionEvent = this.#finishDescriptorResolution();
        if (resolutionEvent) return resolutionEvent;
        const globStatEvent = this.#finishGlobStat();
        if (globStatEvent) return globStatEvent;
        const directoryOpenEvent = this.#finishDirectoryOpen();
        if (directoryOpenEvent) return directoryOpenEvent;
        const openEvent = this.#finishFileOpen();
        if (openEvent) return openEvent;
        const fileCloseEvent = this.#finishFileClose();
        if (fileCloseEvent) return fileCloseEvent;
        const closeEvent = this.#finishDirectoryClose();
        if (closeEvent) return closeEvent;
        const directoryEvent = this.#finishDirectoryRead();
        if (directoryEvent) return directoryEvent;
        const probeEvent = this.#finishFileProbe();
        if (probeEvent) return probeEvent;
        const writeEvent = this.#finishFileWrite();
        if (writeEvent) return writeEvent;
        const fileEvent = this.#finishFileRead();
        if (fileEvent) return fileEvent;
        const generation = this.#wakeVersion;
        const ids = ['0', ...Object.keys(this.#state.tasks)];
        const previous = ids.indexOf(this.#state.cursor);
        for (let offset = 1; offset <= ids.length; offset++) {
          const id = ids[(previous + offset) % ids.length]!;
          const task = id === '0' ? this.#state : this.#state.tasks[id];
          if (!task || id === '0' && task.frames.length === 0 && Object.keys(this.#state.tasks).length) continue;
          this.#taskId = id; this.#task = task;
          let event = await this.#advanceTask();
          if (event?.kind === 'finished' && Object.keys(this.#state.tasks).length) event = { ...event, kind: 'foreground-finished', sequence: ++this.#state.sequence };
          if (event && task.writes.length && !task.boundary) {
            task.boundary = { ...event, source: this.#eventSource };
            task.writes[0]!.announced = true;
            this.#eventSource = task.writes[0]!.source;
            event = { kind: 'before-shell-write', sequence: event.sequence, descriptor: task.writes[0]!.descriptor };
          }
          if (event) {
            if ('name' in event && typeof event.name === 'string' && (this.#literalVariable(event.name) || task.frames.some(frame => frame.binding?.name === event.name))) event.name = variableSpelling(event.name);
            if (event.kind === 'parameter-reference' && typeof event.target === 'string' && this.#literalVariable(event.target)) event.target = variableSpelling(event.target);
            this.#state.cursor = id; return id === '0' ? event : { ...event, task: id };
          }
        }
        if (this.#pauseRequest) return { kind: 'waiting', sequence: ++this.#state.sequence };
        if (generation !== this.#wakeVersion) continue;
        let deadline = Infinity;
        for (const task of [this.#state, ...Object.values(this.#state.tasks)]) {
          const frame = task.frames.at(-1);
          if (!task.stopped && !task.writes.length && frame?.kind === 'read' && frame.phase === 'input' && frame.deadline !== undefined) deadline = Math.min(deadline, frame.deadline);
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await new Promise<void>(resolve => {
            this.#wakeResume = resolve;
            if (deadline !== Infinity) timer = setTimeout(() => this.#notify(), Math.max(0, Math.min(2147483647, deadline - Date.now())));
          });
        } finally { if (timer !== undefined) clearTimeout(timer); }
      }
    } catch (reason) { throw await this.#fail(reason); }
    finally {
      this.#task = this.#state; this.#taskId = '0';
      this.#running = false; this.#owner.busy = false;
      signal?.removeEventListener('abort', this.#abortWake);
      if (this.#pauseRequest && !this.#failure) { this.#pauseRequest.acknowledged = true; this.#pauseRequest.acknowledge(); }
    }
  }

  #notify(): void { this.#wakeVersion++; const resume = this.#wakeResume; this.#wakeResume = undefined; resume?.(); }

  async #advanceTask(): Promise<FrameBoundary | undefined> {
      this.#options.signal?.throwIfAborted();
      const state = this.#task;
      const active = state.frames.at(-1);
      const scope = this.#state.tasks[this.#taskId]?.scope ?? -1;
      const scopes = state.frames.slice(scope + 1);
      const child = scopes.findLast((frame): frame is Extract<Frame, { kind: 'subshell' | 'substitution' }> => (frame.kind === 'subshell' || frame.kind === 'substitution') && (frame.phase === 'body' || frame.phase === 'finish'));
      if (child?.phase === 'body' && scopes.some(frame => (frame.kind === 'subshell' || frame.kind === 'substitution') && frame.saved?.signals.includes('KILL')) &&
        !state.signals.includes('KILL') && !scopes.some(frame => frame.kind === 'signal' && frame.signal === 'KILL' || frame.kind === 'unwind' && frame.interrupt === 'KILL')) state.signals.push('KILL');
      const killed = state.signals.includes('KILL') || active?.kind === 'unwind' && active.interrupt === 'KILL';
      if (killed) { delete state.stopped; this.#updateJobStopped(this.#taskId); }
      else if (state.stopped) return;
      const stop = state.signals.find(signal => signal === 'STOP' || isStopSignal(signal) && !state.traps[signal]);
      if (!killed && isStopSignal(stop)) {
        state.signals = state.signals.filter(signal => signal !== stop); state.shellSignals = state.shellSignals.filter(signal => signal !== stop); state.stopped = stop; this.#updateJobStopped(this.#taskId);
        this.#eventSource = this.#source(active?.script ?? 0);
        return { kind: 'signal', sequence: ++this.#state.sequence, signal: stop, action: 'stop' };
      }
      for (const [id, description] of Object.entries(this.#state.descriptions)) if (description.kind === "file" && description.close !== 'done') this.#file(id);
      if (state.writes.length && killed) {
        for (const write of state.writes) { this.#state.pendingBytes -= write.bytes.length; this.#state.pendingOperations--; }
        state.writes = []; state.boundary = null;
      }
      if (state.writes.length) {
        const write = state.writes[0]!;
        this.#eventSource = write.source;
        if (!write.announced) {
          write.announced = true;
          return { kind: 'before-shell-write', sequence: ++this.#state.sequence, descriptor: write.descriptor };
        }
        const description = this.#state.descriptions[write.descriptor];
        if (description?.kind === 'file' && description.mode !== 'r') {
          const written = this.#writeFile(write.descriptor, write.bytes, write.offset, write.id!);
          if (typeof written !== 'number') return written;
          if (written < 0) return;
          write.offset += written;
          if (write.offset === write.bytes.length) { state.writes.shift(); this.#state.pendingBytes -= write.bytes.length; this.#state.pendingOperations--; }
          return { kind: 'after-shell-write', sequence: ++this.#state.sequence, descriptor: write.descriptor };
        }
        if (description?.kind !== 'pipe' || description.mode === 'r') throw new Error('Invalid shell write descriptor');
        const result = writePipe(this.#state.pipes[description.pipe]!, Uint8Array.from(write.bytes), write.offset);
        if (result.kind === 'blocked') return;
        if (result.kind === 'broken') {
          for (const pending of state.writes) { this.#state.pendingBytes -= pending.bytes.length; this.#state.pendingOperations--; }
          state.writes = []; state.boundary = null;
          if (!state.signals.includes('PIPE')) state.signals.unshift('PIPE');
        } else if (result.kind === 'written') {
          write.offset += result.count;
          if (write.offset === write.bytes.length) {
            state.writes.shift(); this.#state.pendingBytes -= write.bytes.length; this.#state.pendingOperations--;
          }
        }
        this.#notify();
        return { kind: 'after-shell-write', sequence: ++this.#state.sequence, descriptor: write.descriptor };
      }
      if (state.boundary) {
        const event = state.boundary; state.boundary = null;
        this.#eventSource = event.source;
        return { ...event, sequence: ++this.#state.sequence };
      }
      const completedCoprocess = state.jobs.find(job => job.coprocess?.ready && job.status !== null && !state.frames.some(frame => frame.kind === 'coproc-cleanup' && frame.child === job.id));
      if (completedCoprocess) {
        const job = completedCoprocess;
        state.frames.push({ kind: 'coproc-cleanup', script: job.script, list: job.list, command: job.command!, child: job.id, phase: 'fds' });
        this.#eventSource = this.#source(job.script);
        return { kind: 'before-coprocess-cleanup', sequence: ++this.#state.sequence, offset: this.#program[job.script]!.lists[job.list]!.commands[job.command!]!.offset, name: job.coprocess!.name };
      }
      while (state.frames.length) {
        const released = await this.#collectDescriptors(); if (released !== undefined) return released || undefined;
        const active = state.frames.at(-1);
        const invocation = active?.kind === 'simple' && active.invocation?.started ? this.invocations.get(active.invocation.id)?.invocation : undefined;
        if (active?.kind === 'simple' && (invocation?.result || invocation?.failure)) {
          return this.#advanceInvocation(active, this.#program[active.script]!.lists[active.list]!.commands[active.command]!.offset);
        }
        const signalScope = state.frames.findLastIndex(frame => (frame.kind === 'subshell' || frame.kind === 'substitution') &&
          (frame.phase === 'body' || frame.phase === 'finish') || frame.kind === 'pipeline' || frame.kind === 'background');
        const handlerScope = Math.max(signalScope, state.frames.findLastIndex(frame => frame.kind === 'trap'));
        const handler = state.frames[handlerScope];
        const commandSignals = new Set<Signal>(handler?.kind === 'trap' ? handler.deferredSignals : undefined);
        // The list frame survives builtin frame replacement and redirection cleanup.
        for (let index = handlerScope + 1; index < state.frames.length; index++) {
          const owner = state.frames[index]!;
          if (owner.kind !== 'and-or') continue;
          const redirect = state.frames[index + 1];
          const childIndex = index + (redirect?.kind === 'redirect' ? 2 : 1);
          const child = state.frames[childIndex];
          const callback = state.frames[childIndex + 1];
          const command = this.#program[owner.script]!.lists[owner.list]!.commands[owner.command - 1];
          const redirected = redirect?.kind !== 'redirect' || redirect.phase === 'body';
          const returningInput = child?.kind === 'simple' && (child.phase === 'dispatch' || child.phase === 'resolve') && child.args[0] === 'return' &&
            this.#builtin('return') && (child.resolution || !this.#function('return')) &&
            state.frames.slice(handlerScope + 1, childIndex).some(frame => frame.kind === 'eval' || frame.kind === 'source');
          if (!state.frames[index + 1] || child?.kind === 'call' && (child.phase === 'start' || child.phase === 'body') ||
            returningInput ||
            redirected && child && (['time', 'function', 'coproc', 'pipeline-join', 'subshell'].includes(child.kind) ||
              ['group', 'if', 'while', 'until', 'case'].includes(child.kind) && 'phase' in child && (child.phase === 'body' || child.phase === 'condition') &&
              callback?.kind === 'script' && this.#program[callback.script]!.lists.length > 0 ||
              (child.kind === 'for' || child.kind === 'select') && child.phase === 'body' || child.kind === 'arithmetic-for' && child.phase === 'body') ||
            child?.kind === 'mapfile' && child.phase === 'callback-body' && callback?.kind === 'eval' && callback.phase === 'body' ||
            child?.kind === 'eval' && ['body', 'finish'].includes(child.phase) ||
            child?.kind === 'source' && ['start', 'body', 'input', 'parse', 'finish'].includes(child.phase) && (child.stream || child.stacked || child.body !== null || child.source === null || !sourceInput(child.source).empty)) {
            delete owner.deferredSignals; continue;
          }
          const expanding = child?.kind === 'simple' && (child.phase === 'arguments' || child.phase === 'assignments') &&
            (child.phase !== 'arguments' || child.args.length > 0 || state.frames.length > childIndex + 1) ||
            redirect?.kind === 'redirect' && ['targets', 'apply', 'variable'].includes(redirect.phase) &&
            (redirect.phase !== 'targets' || redirect.index > 0 || child !== undefined) && command !== undefined;
          if ((expanding || child?.kind === 'case' && child.phase !== 'body' && child.phase !== 'finish' || child?.kind === 'conditional' || child?.kind === 'arithmetic-command' || child?.kind === 'for' || child?.kind === 'select' || child?.kind === 'arithmetic-for' ||
            child?.kind === 'call' && child.phase === 'finish' && child.returning) && (state.shellSignals.length || state.childSignals)) {
            const pending = [...state.shellSignals, ...(state.childSignals ? ['CHLD' as const] : [])]
              .filter(signal => handler?.kind !== 'trap' || !handler.deferredSignals?.includes(signal));
            if (pending.length) owner.deferredSignals = [...new Set([...owner.deferredSignals ?? [], ...pending])];
          }
          for (const signal of owner.deferredSignals ?? []) commandSignals.add(signal);
        }
        const kill = state.signals.indexOf('KILL');
        const publishingCoprocess = state.frames.some((frame, index) => index > signalScope && (frame.kind === 'coproc' && frame.child !== null || frame.kind === 'coproc-cleanup'));
        const arithmetic = state.frames.some((frame, index) => index > handlerScope && (frame.kind === 'arithmetic-command' ||
          frame.kind === 'arithmetic-for' && (frame.phase === 'header' || frame.phase === 'expand' || frame.phase === 'evaluate' || frame.phase === 'iterate' || frame.phase === 'finish')));
        const assignment = state.frames.some((frame, index) => {
          if (index <= handlerScope) return false;
          if (frame.kind === 'simple') return frame.args.length === 0 && frame.phase !== 'arguments';
          if (frame.kind !== 'redirect') return false;
          const command = this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!;
          return command.kind === 'simple' && command.words.every(word => word.assignment !== null);
        });
        const script = active?.kind === 'script' ? this.#program[active.script]! : undefined;
        const exiting = state.frames.length === 1 && active?.kind === 'script' && script &&
          active.list === script.lists.length + Number(script.error !== undefined) &&
          (script.next === undefined || script.next >= this.#source(active.script).length) && !state.exitTrapFired;
        const deferHandler = publishingCoprocess || state.frames.some(entry => entry.kind === 'conditional' && entry.predicate) || state.frames.some(entry => entry.kind === 'directory-change') || state.frames.some(entry => (entry.kind === 'source' || entry.kind === 'redirect') && entry.descriptorResolution) || state.frames.some(entry => entry.kind === 'glob' && entry.stat) || state.frames.some(entry => (entry.kind === 'redirect' || entry.kind === 'prompt' || entry.kind === 'script' || entry.kind === 'source' || entry.kind === 'glob') && entry.opening || entry.kind === 'source' && entry.search) || active?.kind === 'simple' && active.invocation?.started || (active?.kind === 'fg' || active?.kind === 'foreground-wait') && active.phase === 'wait';
        const closingScope = active && ((active.kind === 'subshell' || active.kind === 'substitution') && active.phase === 'finish' ||
          (active.kind === 'background' || active.kind === 'pipeline') && active.phase !== 'body');
        const redirect = state.frames.at(-2);
        const childCleanup = active?.kind === 'unwind' && active.cleanup?.phase === 'children';
        const childTemporary = childCleanup && redirect?.script === active.script && redirect.list === active.list && 'command' in redirect && redirect.command === active.command &&
          (redirect.kind === 'simple' || redirect.kind === 'redirect' || redirect.kind === 'foreground-wait');
        let childSignal = state.childSignals > 0 && !commandSignals.has('CHLD') && !deferHandler && !arithmetic && !assignment && !closingScope && active?.kind !== 'pipeline-join' && active?.kind !== 'redirect' &&
          !childTemporary &&
          !(redirect?.kind === 'redirect' && redirect.phase === 'body' && (active?.kind === 'simple' && active.phase === 'complete' || active?.kind === 'foreground-wait'));
        const signalIndex = kill >= 0 ? kill : state.signals.findIndex(signal => (handlerScope === signalScope || state.shellSignals.includes(signal)) &&
          !(handler?.kind === 'trap' && handler.deferredSignals?.includes(signal) && state.shellSignals.includes(signal)) &&
          (!state.traps[signal]?.source || !(deferHandler || closingScope || (arithmetic || assignment || exiting || commandSignals.has(signal)) && state.shellSignals.includes(signal))));
        if (childSignal && signalIndex >= 0 && state.shellSignals.includes(state.signals[signalIndex]!) && signalNumbers[state.signals[signalIndex]!] < signalNumbers.CHLD) childSignal = false;
        if ((state.signals.length && signalIndex >= 0 || childSignal) && (kill >= 0 || !state.frames.slice(handlerScope + 1).some(frame => frame.kind === "trap" || frame.kind === "signal" ||
          frame.kind === 'unwind' && !(frame === active && childCleanup && childSignal)))) {
          const children = childSignal && kill < 0 ? { remaining: state.childSignals, pipelineStatus: structuredClone(state.variables.PIPESTATUS ?? null) } : undefined;
          if (children) {
            state.childSignals = 0;
            if (state.traps.CHLD?.source && active?.kind === 'wait' && active.phase === 'wait' && active.next && !active.completed) {
              const completed = state.jobs.filter(job => active.selected.includes(job.id) && job.status !== null && !job.notified && !job.stopped).sort((a, b) => a.completed! - b.completed!)[0];
              if (completed) active.completed = completed.id;
            }
          }
          const signal = children ? 'CHLD' : state.signals.splice(signalIndex, 1)[0]!;
          const shell = Boolean(children) || state.shellSignals.includes(signal);
          if (!children) state.shellSignals = state.shellSignals.filter(entry => entry !== signal);
          const handler = signal === 'KILL' ? null : state.traps[signal] ?? null;
          if (!handler && (signal === 'CHLD' || signal === 'URG' || signal === 'WINCH')) {
            this.#eventSource = this.#source(active?.script ?? 0);
            return { kind: 'signal', sequence: ++this.#state.sequence, signal, action: 'ignore' };
          }
          if (signal === 'CONT' && !handler) {
            this.#eventSource = this.#source(active?.script ?? 0);
            return { kind: 'signal', sequence: ++this.#state.sequence, signal, action: 'continue' };
          }
          if (signal !== 'CHLD' && active?.kind === 'wait' && active.phase === 'wait' && handler?.source) {
            active.status = 128 + signalNumbers[signal]; active.result = null; active.selected = []; active.phase = 'finish'; delete active.completed; state.status = active.status;
          }
          const origin = handler ?? { script: this.#compile(`exit ${128 + signalNumbers[signal]}`), list: 0, command: 0 };
          state.frames.push({ kind: "signal", script: origin.script, list: origin.list, command: origin.command,
            signal, shell, phase: "dispatch", handler, status: state.status, ...(children && handler?.source ? { children } : {}) });
          this.#eventSource = this.#source(origin.script);
          return { kind: "signal", sequence: ++this.#state.sequence, signal, action: handler ? handler.source ? "trap" : "ignore" : "exit" };
        }
        const frame = state.frames.at(-1)!;
        this.#eventSource = this.#source(frame.script);
        // The interrupted command passed its transfer check before the trap.
        // Later command entries are skipped until a loop consumes the transfer.
        const flowOwner = state.frames.slice(state.frames.findLastIndex(entry => entry.kind === 'signal' && !entry.shell) + 1).find((entry): entry is Extract<Frame, { kind: 'script' }> => entry.kind === 'script' && entry.loopFlow !== undefined);
        if (flowOwner?.loopFlow) {
          if (frame.kind === 'script' && frame !== flowOwner) { state.frames.pop(); continue; }
          if (frame === flowOwner && (!flowOwner.loopFlow.admitted || frame.list > 0) ||
            ['for', 'select', 'arithmetic-for', 'while', 'until'].includes(frame.kind) && 'phase' in frame &&
            (frame.phase === 'body' || (frame.kind === 'while' || frame.kind === 'until') && frame.phase === 'condition')) {
            const flow = flowOwner.loopFlow; delete flowOwner.loopFlow;
            const loopScope = Math.max(signalScope, state.frames.findLastIndex(entry => entry.kind === 'call'));
            const target = state.frames.findLastIndex((entry, index) => index > loopScope && ['for', 'select', 'arithmetic-for', 'while', 'until'].includes(entry.kind));
            if (target < 0) {
              const owner = state.frames.slice(0, -1).findLast((entry): entry is Extract<Frame, { kind: 'script' }> => entry.kind === 'script');
              if (owner) owner.loopFlow = { ...flow, admitted: false };
              state.frames.pop(); continue;
            }
            const loop = state.frames[target]!;
            const action = flow.breaks || flow.continues > 1 || (loop.kind === 'while' || loop.kind === 'until') && loop.phase === 'condition' && (state.status === 0) !== (loop.kind === 'while') ? 'break' : 'continue';
            if (flow.breaks) flow.breaks--; else flow.continues--;
            if (flow.breaks || flow.continues) {
              const owner = state.frames.slice(0, target).findLast((entry): entry is Extract<Frame, { kind: 'script' }> => entry.kind === 'script');
              if (owner) owner.loopFlow = { ...flow, admitted: false };
            }
            state.frames.push({ kind: 'unwind', script: flow.script, list: flow.list, command: flow.command, action, target, status: state.status, phase: 'before', interrupt: 'handler' });
            continue;
          }
        }
        if (frame.kind === "signal") {
          if (frame.phase === 'finish' && frame.children) {
            if (--frame.children.remaining) frame.phase = 'dispatch';
            else {
              state.status = frame.status;
              const previous = frame.children.pipelineStatus, current = state.variables.PIPESTATUS;
              if (previous !== null && isArrayVariable(previous) && previous.kind === 'indexed' && !previous.unassigned &&
                (current === undefined || isArrayVariable(current) && current.kind === 'indexed' && !current.unassigned)) state.variables.PIPESTATUS = previous;
            }
          }
          if (frame.phase === "finish" || frame.handler?.source === "") { state.frames.pop(); continue; }
          if (!frame.handler) {
            state.status = 128 + signalNumbers[frame.signal];
            state.frames[state.frames.length - 1] = { kind: "unwind", script: frame.script, list: frame.list, command: frame.command,
              phase: "before", action: "exit", target: state.frames.findLastIndex(entry => (entry.kind === "subshell" || entry.kind === "substitution") && (entry.phase === "body" || entry.phase === "finish") || (entry.kind === "pipeline" || entry.kind === "background")),
              status: state.status, interrupt: frame.signal };
            continue;
          }
          frame.phase = "finish";
          const deferredSignals = [...new Set([...state.shellSignals, ...(state.childSignals ? ['CHLD' as const] : [])])];
          state.frames.push({ ...frame.handler, kind: "trap", signal: frame.signal, phase: "enter", body: null, status: frame.children ? state.status : frame.status, pipelineStatus: structuredClone(state.variables.PIPESTATUS ?? null),
            ...(deferredSignals.length ? { deferredSignals } : {}) });
          const command = this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!;
          return { kind: "trap-enter", sequence: ++this.#state.sequence, offset: command.offset, signal: frame.signal };
        }
        if (frame.kind === "unwind") {
          if (frame.phase === 'before' && ['arithmetic', 'nounset', 'parameter', 'array', 'nameref'].includes(frame.interrupt ?? '')) {
            const owner = state.frames.slice(signalScope + 1, -1).findLast(entry => entry.kind === 'simple');
            if (owner?.kind === 'simple' && owner.args.length === 0) {
              for (const [name, value] of Object.entries(owner.assignments)) this.#writeVariable(state.variables, name, value, amount => this.#patternWork(amount));
              owner.assignments = {};
            }
          }
          const failure = state.frames.at(-2);
          if (frame.phase === 'before' && !frame.integerFailure && !frame.subscriptFailure &&
            (frame.interrupt === 'arithmetic' && failure?.kind === 'arithmetic' || frame.interrupt === 'nounset' && failure?.kind === 'unbound' || frame.interrupt === 'parameter' && (failure?.kind === 'parameter' || failure?.kind === 'bad-substitution'))) {
            const redirect = state.frames.findLastIndex(entry => entry.kind === 'redirect' && entry.phase === 'targets' &&
              entry.script === frame.script && entry.list === frame.list && entry.command === frame.command);
            const body = state.frames[redirect + 1];
            if (redirect > signalScope && body?.kind === 'simple' && this.#externalCommand(body) && state.frames.slice(redirect + 2, -1).some(entry => entry.kind === 'word' && entry.redirect)) {
              frame.target = redirect + 1; frame.action = 'discard';
              state.status = frame.status = frame.interrupt === 'nounset' ? this.#unboundStatus() : frame.status;
            }
          }
          if (frame.phase === 'before' && !frame.integerFailure && !frame.subscriptFailure && (frame.interrupt === 'parameter' || frame.interrupt === 'nounset' && failure?.kind === 'unbound' ||
            frame.interrupt === 'arithmetic' && failure?.kind === 'arithmetic' && failure.evaluation?.error?.name === null)) {
            const prompt = state.frames.findLastIndex(entry => entry.kind === 'prompt');
            if (prompt > signalScope && prompt > frame.target) { frame.target = prompt; frame.action = 'discard'; }
          }
          if (frame.action === 'exit' && frame.interrupt !== 'KILL' && !frame.childExit) {
            const scopes = state.frames.slice(signalScope + 1, -1);
            const batch = scopes.findLast(entry => entry.kind === 'signal' && entry.children);
            if (batch?.kind === 'signal') {
              frame.childExit = true;
              const handler = scopes.findLast(entry => entry.kind === 'trap');
              if (handler?.kind === 'trap' && handler.signal === 'CHLD' && (frame.interrupt !== null && frame.interrupt !== 'handler' || !scopes.some(entry => entry.kind === 'call')))
                state.status = frame.status = batch.status;
            }
          }
          if (frame.reference === undefined && (frame.interrupt === 'arithmetic' || frame.interrupt === 'parameter' || frame.interrupt === 'nounset')) {
            const origin = state.frames.slice(0, -1).findLast(entry => 'reference' in entry && typeof entry.reference === 'number');
            if (origin && 'reference' in origin && typeof origin.reference === 'number') frame.reference = origin.reference;
          }
          const destination = state.frames[frame.target];
          if (frame.subshellFailure === undefined && frame.action === 'exit' && ['arithmetic', 'parameter', 'nounset', 'readonly', 'array', 'failglob'].includes(frame.interrupt ?? '') && destination?.kind === 'subshell') {
            const outer = this.#program[destination.script]!.lists[destination.list]!.commands[destination.command]!;
            if (outer.kind === 'subshell' && subshellInvertsBody(this.#program, state.frames, outer.body)) {
              const invert = !frame.integerFailure && (!state.errexit || frame.interrupt === 'arithmetic' && failure?.kind === 'arithmetic' && failure.evaluation?.error?.name === null);
              frame.subshellFailure = { status: frame.status, invert };
              if (invert) state.status = frame.status = Number(frame.status === 0);
            }
          }
          if (frame.action === 'exit' && frame.interrupt !== 'syntax' && frame.target === -1 && !state.frames.some(entry => entry.kind === 'call') &&
            state.frames.some(entry => entry.kind === 'source' && entry.phase === 'finish')) frame.sourceExit = true;
          const cleanup = frame.cleanup;
          if (cleanup?.phase === 'children' && !childTemporary) { cleanup.phase = 'unwind'; continue; }
          if (cleanup && state.frames.length - 2 === Math.max(0, frame.target)) {
            if (cleanup.phase === 'unwind') {
              cleanup.phase = 'trap';
              state.fds = cleanup.fds; state.closeOnExec = cleanup.closeOnExec;
              state.positional = cleanup.positional;
              const event = frame.interrupt === 'KILL' ? undefined : this.#startExitTrap();
              if (event) return event;
            }
            for (const call of cleanup.calls ?? []) {
              this.#leaveArgumentStack(call);
              this.#leaveCallStack(call);
            }
            if (cleanup.calls) cleanup.calls = [];
            state.fds = cleanup.saved; state.closeOnExec = cleanup.savedCloseOnExec;
            cleanup.fds = cleanup.saved; cleanup.closeOnExec = cleanup.savedCloseOnExec;
          }
          if (!cleanup && !(frame.status === 127 && ['nounset', 'parameter', 'arithmetic'].includes(frame.interrupt ?? '') && frame.target === -1 && state.frames.length > 2) && (!frame.sourceExit || state.frames.length === 2) && !(destination?.kind === 'eval' && destination.callback) && frame.interrupt !== 'KILL' && frame.phase === "before" && (frame.action === "exit" || frame.action === "return" &&
            (destination?.kind === "subshell" || destination?.kind === "substitution" || destination?.kind === "pipeline" || destination?.kind === "background"))) {
            const event = this.#startExitTrap();
            if (event) return event;
          }
          const pending = state.frames.at(-2);
          if (!pending) {
            state.frames.pop();
            state.status = frame.status;
            continue;
          }
          if (pending.kind === "unwind") {
            if (pending.cleanup?.phase === 'children' && (frame.action === 'exit' || frame.action === 'return')) {
              state.frames.splice(-2, 1); continue;
            }
            const task = this.#state.tasks[this.#taskId];
            if (frame.interrupt !== 'KILL' && !(frame.interrupt === 'TERM' && (task?.kind === 'pipeline' || task?.kind === 'background') && frame.target === task.scope)) throw new Error("Invalid nested unwind");
            if (pending.cleanup) frame.cleanup ??= pending.cleanup;
            state.frames.splice(-2, 1); continue;
          }
          if (frame.phase === "before") {
            frame.phase = "pop";
            return { kind: "before-unwind", sequence: ++this.#state.sequence,
              offset: this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!.offset,
              action: frame.action, frame: pending.kind };
          }
          const target = state.frames.length - 2 === frame.target;
          if (pending.kind === 'read' && pending.probe?.readiness !== undefined) { delete pending.probe; this.#state.pendingOperations--; }
          if (pending.kind === 'and-or' || pending.kind === 'background') {
            const event = this.#releaseProcesses(pending); if (event) return event;
          }
          if (pending.kind === 'conditional' && pending.predicate) {
            const event = this.#cancelPredicateCheck(pending); if (event === false) return; if (event) return event;
          }
          if (pending.kind === 'directory-change' && pending.check) {
            const event = this.#cancelDirectoryCheck(pending); if (event === false) return; if (event) return event;
          }
          if (pending.kind === 'source' && pending.descriptorResolution) {
            const event = this.#cancelDescriptorResolution(pending); if (event === false) return; if (event) return event;
          }
          if (pending.kind === 'glob' && pending.stat) {
            const event = this.#cancelGlobStat(pending); if (event === false) return; if (event) return event;
          }
          if (pending.kind === 'glob' && pending.opening) {
            const event = this.#cancelDirectoryOpen(pending); if (event === false) return; if (event) return event;
          }
          if ((pending.kind === 'source' || pending.kind === 'prompt' || pending.kind === 'script') && pending.opening) {
            const event = this.#cancelFileOpen(pending); if (event === false) return; if (event) return event;
          }
          if (pending.kind === "redirect") {
            const event = await this.#closeRedirect(pending);
            if (event === false) return;
            if (event) return event;
          }
          if ((pending.kind === 'fg' || pending.kind === 'foreground-wait') && pending.phase === 'wait' && pending.selected) {
            if (!pending.cancelling || frame.interrupt === 'KILL' && pending.cancelling !== 'KILL') {
              pending.cancelling = frame.interrupt === 'KILL' ? 'KILL' : true;
              for (const id of this.#jobGroup(pending.selected)) {
                const task = this.#state.tasks[id];
                if (!task || task.kind !== 'background') continue;
                for (const entry of task.frames.slice(task.scope + 1)) if (entry.kind === 'simple' && entry.invocation) await this.#cancelInvocation(entry);
                const script = this.#compile(`exit ${frame.status}`);
                delete task.stopped; this.#updateJobStopped(id); task.signals = task.signals.filter(signal => !isStopSignal(signal)); task.shellSignals = task.shellSignals.filter(signal => !isStopSignal(signal)); task.status = frame.status;
                task.frames.push({ kind: 'unwind', script, list: 0, command: 0, phase: 'before', action: 'exit', status: frame.status,
                  target: task.scope, interrupt: pending.cancelling === 'KILL' ? 'KILL' : 'TERM' });
              }
              this.#notify();
            }
            if ([...this.#jobGroup(pending.selected)].some(id => this.#state.tasks[id])) return;
            state.jobs = state.jobs.filter(job => job.id !== pending.selected); this.#resetCurrentJobs(state);
          }
          if (pending.kind === 'pipeline-join') {
            const event = this.#finishLastpipe(pending); if (event) return event;
            const localTransfer = pending.last?.phase === 'done' && (frame.interrupt === null || frame.interrupt === 'errexit');
            if (localTransfer && (frame.action === 'return' || frame.action === 'exit') && pending.stages.some(stage => stage.status === null)) {
              this.#state.detachedPipelines.push({ owner: this.#taskId, scope: state.frames.length - 2, frame: pending });
              state.frames.splice(-2, 1); state.status = frame.status; frame.phase = 'before'; continue;
            }
            if (!localTransfer && (!pending.cancelling || frame.interrupt === 'KILL' && pending.cancelling !== 'KILL')) {
              if (!pending.cancelling) for (const [index, id] of pending.pipes.entries()) {
                if (index >= pending.index) releasePipe(this.#state.pipes[id]!, 'write');
                if (index + 1 >= pending.index) releasePipe(this.#state.pipes[id]!, 'read');
              }
              pending.cancelling = frame.interrupt === 'KILL' ? 'KILL' : true;
              for (const stage of pending.stages) {
                const task = this.#state.tasks[stage.id];
                if (!task) continue;
                for (const entry of task.frames.slice(task.scope + 1)) if (entry.kind === 'simple' && entry.invocation) {
                  await this.#cancelInvocation(entry);
                }
                const script = this.#compile(`exit ${frame.status}`);
                delete task.stopped; this.#updateJobStopped(stage.id);
                task.signals = task.signals.filter(signal => !isStopSignal(signal)); task.shellSignals = task.shellSignals.filter(signal => !isStopSignal(signal));
                task.status = frame.status;
                task.frames.push({ kind: 'unwind', script, list: 0, command: 0, phase: 'before', action: 'exit', status: frame.status, target: task.scope, interrupt: frame.interrupt === 'KILL' ? 'KILL' : 'TERM' });
              }
              this.#notify();
            }
            if (pending.stages.some(stage => stage.status === null)) return;
            this.#state.retainedPipes.push(...pending.pipes);
            if (pending.last) state.jobs = state.jobs.filter(job => job.id !== pending.stages[0]?.id);
          }
          const compound = pending.kind !== "script" && pending.kind !== "and-or" && pending.kind !== "simple" && pending.kind !== "redirect" && pending.kind !== "signal" &&
            pending.kind !== 'read-target' && pending.kind !== 'descriptor-target' && pending.kind !== 'descriptor-binding' && pending.kind !== 'wait-target' && pending.kind !== 'arithmetic-subscript' && pending.kind !== 'arithmetic-reference' && pending.kind !== 'indirect-reference' && pending.kind !== 'binding-reference' && pending.kind !== 'word' && pending.kind !== 'parameter' && pending.kind !== 'arithmetic' && pending.kind !== 'unbound' && pending.kind !== 'bad-substitution' && pending.kind !== 'glob'
            ? this.#program[pending.script]!.lists[pending.list]!.commands[pending.command]! : undefined;
          if (target && frame.action === 'discard' && pending.kind === 'simple') {
            const redirect = state.frames.at(-3);
            if (redirect?.kind !== 'redirect' || redirect.phase !== 'targets') throw new Error('Invalid failed redirection owner');
            if (!redirect.admitted) { this.#admitCommand(); redirect.admitted = true; }
            state.frames.splice(-2, 2); redirect.phase = 'body';
            const list = this.#program[pending.script]!.lists[pending.list]!;
            state.status = list.commands[pending.command]!.negate && !subshellInvertsBody(this.#program, this.#task.frames, pending.script) && !(list.background && list.commands.length === 1) && !this.#redirectedChildCommand(pending) ? 0 : frame.status;
            this.#childChanged(state, state.frames.length - 1);
            return this.#completed(pending, true);
          }
          if (target && frame.action === 'discard' && pending.kind === 'script') {
            const lists = this.#program[pending.script]!.lists;
            // The cursor already passed the active list. Discard its remaining
            // semicolon siblings through the reader's next complete input unit.
            while (pending.list < lists.length && !lists[pending.list - 1]!.newline) pending.list++;
            state.status = frame.status;
            state.frames.pop();
            continue;
          }
          if (target && pending.kind === 'prompt') {
            state.frames.pop(); pending.value = pending.source!; pending.phase = 'value';
            state.status = pending.status;
            return { kind: 'prompt-leave', sequence: ++this.#state.sequence, offset: compound!.offset, index: pending.values.length };
          }
          if (pending.kind === 'trap' && (frame.action === 'break' || frame.action === 'continue')) {
            const batch = state.frames.at(-3), observed = state.frames.at(-4), parent = state.frames.at(-5);
            if (batch?.kind === 'signal' && batch.shell) {
              const body = observed?.kind === 'script' ? this.#program[observed.script]! : undefined;
              if (observed?.kind === 'script' && observed.list === 0 && parent && 'phase' in parent &&
                (parent.phase === 'body' && ['for', 'select', 'arithmetic-for', 'group', 'case', 'if', 'while', 'until'].includes(parent.kind) ||
                  parent.phase === 'condition' && ['if', 'while', 'until'].includes(parent.kind)) && body?.lists.length === 1 && body.lists[0]!.commands.length === 1 && !body.lists[0]!.background) {
                const levels = state.frames.slice(frame.target, -4).filter(entry => ['for', 'select', 'arithmetic-for', 'while', 'until'].includes(entry.kind)).length;
                observed.loopFlow = { script: frame.script, list: frame.list, command: frame.command, admitted: true,
                  breaks: frame.action === 'break' ? levels : 0, continues: frame.action === 'continue' ? levels : 0 };
                state.frames.pop(); pending.phase = 'finish';
                this.#eventSource = this.#source(pending.script);
                return { kind: 'trap-leave', sequence: ++this.#state.sequence, offset: compound!.offset, signal: pending.signal };
              }
              const target = state.frames[frame.target];
              if (frame.action === 'continue' && (target?.kind === 'while' || target?.kind === 'until') && target.phase === 'condition' &&
                (pending.status === 0) !== (target.kind === 'while')) frame.action = 'break';
            }
          }
          if (pending.kind === 'trap' && pending.signal === 'DEBUG' && (frame.action === 'break' || frame.action === 'continue')) {
            const observed = state.frames.at(-3);
            if (observed && ['simple', 'conditional', 'arithmetic-command'].includes(observed.kind)) {
              const owner = state.frames.slice(0, -3).findLast(entry => entry.kind === 'and-or');
              if (owner?.kind !== 'and-or') throw new Error('Invalid DEBUG transfer owner');
              owner.debugFlow = { script: frame.script, list: frame.list, command: frame.command, action: frame.action, target: frame.target };
              state.frames.pop(); pending.phase = 'finish';
              this.#eventSource = this.#source(pending.script);
              return { kind: 'trap-leave', sequence: ++this.#state.sequence, offset: compound!.offset, signal: 'DEBUG' };
            }
          }
          if (target && pending.kind === "trap") {
            state.frames.pop();
            if (frame.interrupt !== "nounset" && frame.interrupt !== "parameter" && frame.interrupt !== "arithmetic" && frame.interrupt !== "declaration" && frame.interrupt !== "array" && frame.interrupt !== "let" && !((frame.interrupt === "failglob" || frame.interrupt === "readonly") && !state.errexit)) pending.status = frame.status;
            pending.phase = "finish";
            this.#eventSource = this.#source(pending.script);
            return { kind: "trap-leave", sequence: ++this.#state.sequence, offset: compound!.offset, signal: pending.signal };
          }
          if (target && (pending.kind === "substitution" || pending.kind === "subshell")) {
            state.frames.pop();
            state.status = frame.status;
            if (pending.kind === 'subshell') delete pending.redirectFailure;
            pending.phase = "finish";
            this.#eventSource = this.#source(pending.script);
            return { kind: pending.kind === "subshell" ? "subshell-leave" : "substitution-leave", sequence: ++this.#state.sequence, offset: compound!.offset };
          }
          if (target && (pending.kind === "pipeline" || pending.kind === "background")) {
            state.frames.pop();
            state.status = frame.status;
            const signal = frame.interrupt && Object.hasOwn(signalNumbers, frame.interrupt) ? frame.interrupt as Signal : undefined;
            if (pending.kind === 'pipeline' && signal && !isStopSignal(signal) && signal !== 'CONT' && frame.status === 128 + signalNumbers[signal]) {
              const task = this.#state.tasks[this.#taskId]!;
              const process = (this.#ownedJob(this.#taskId) ?? this.#ownedJob(task.parent))?.job.processes?.find(process => process.id === this.#taskId);
              if (process) process.signal = signal;
            }
            if (pending.kind === 'pipeline') delete pending.expanding;
            pending.phase = "leave";
            this.#eventSource = this.#source(pending.script);
            return pending.kind === "background" ? { kind: pending.substitution ? "process-substitution-leave" : "background-leave", sequence: ++this.#state.sequence, offset: compound!.offset }
              : { kind: "pipeline-stage-leave", sequence: ++this.#state.sequence, offset: compound!.offset, index: pending.index };
          }
          if (target && frame.action === "return" && pending.kind === "call") {
            state.frames.pop();
            state.status = frame.status;
            pending.phase = "finish";
            pending.returning = { status: frame.status, prior: frame.returnStatus ?? frame.status, handled: false };
            this.#eventSource = this.#source(pending.script);
            return { kind: "function-leave", sequence: ++this.#state.sequence, offset: compound!.offset, name: pending.name };
          }
          if (target && frame.action === "return" && pending.kind === "source") {
            state.frames.pop();
            state.status = frame.status;
            pending.phase = "finish";
            pending.returning = { status: frame.status, prior: frame.returnStatus ?? frame.status, handled: false };
            this.#eventSource = this.#source(pending.script);
            return { kind: "source-leave", sequence: ++this.#state.sequence, offset: compound!.offset, path: pending.path };
          }
          if (frame.action === "break" || frame.action === "continue") {
            if (pending.kind === "trap") frame.status = pending.status;
            // A transfer inside a condition does not replace the loop's last body status.
            if ((pending.kind === "while" || pending.kind === "until") && pending.phase === "condition") frame.status = pending.status;
            if (target && frame.action === "continue" && (pending.kind === "for" || pending.kind === "select" || pending.kind === "arithmetic-for" || pending.kind === "while" || pending.kind === "until")) {
              pending.status = frame.status;
              if (pending.kind === 'for' && pending.phase === 'assign') pending.index++;
              if (pending.kind === 'for') delete pending.debugged;
              if (pending.kind === 'arithmetic-for') { pending.phase = 'header'; pending.word = 2; }
              else if (pending.kind === "select") pending.phase = "body";
              else pending.phase = pending.kind === "for" ? "iterate" : "test";
              state.status = frame.status;
              state.frames.pop();
              continue;
            }
            if (pending.kind !== "trap" && compound?.negate && !subshellInvertsBody(this.#program, this.#task.frames, pending.script)) frame.status = Number(frame.status === 0);
          }
          if (pending.kind === 'time' && !pending.suppressed && frame.action !== 'return' && (frame.interrupt === null || !Object.hasOwn(signalNumbers, frame.interrupt))) {
            if (pending.phase === 'body') {
              pending.elapsed = Math.max(0, Date.now() - pending.startedAt!); pending.status = frame.status; pending.phase = 'report';
              this.#eventSource = this.#source(pending.script);
              return { kind: 'before-time-report', sequence: ++this.#state.sequence, offset: compound!.offset };
            }
            if (pending.phase === 'report') { await this.#reportTime(pending); continue; }
          }
          if (pending.kind === 'call' && pending.localOptions && frame.action !== 'exit') {
            if (state.monitor !== pending.localOptions.monitor) state.jobControl = pending.localOptions.monitor;
            for (const name of localOptionNames) state[name] = pending.localOptions[name];
          }
          if (pending.kind === 'script' && pending.loopFlow) {
            const owner = state.frames.slice(0, -2).findLast((entry): entry is Extract<Frame, { kind: 'script' }> => entry.kind === 'script');
            if (owner) owner.loopFlow = { ...pending.loopFlow, admitted: false };
          }
          if (pending.kind === 'source' && pending.phase === 'finish' && frame.action === 'return' && (destination?.kind === 'call' || destination?.kind === 'source')) {
            for (const [name, saved] of Object.entries(pending.locals)) if (!Object.hasOwn(destination.locals, name)) {
              Object.defineProperty(destination.locals, name, { value: saved, enumerable: true, writable: true, configurable: true });
            }
            pending.locals = {}; pending.positional = null;
          }
          if (pending.kind === 'call' && pending.stacked && cleanup?.calls) {
            // EXIT sees these identities after local bindings have unwound.
            const { name, script, list, command, body, args, argumentCount } = pending;
            cleanup.calls.push({ kind: 'call', stacked: true, name, script, list, command, body, args, ...(argumentCount === undefined ? {} : { argumentCount }) });
            delete pending.stacked; delete pending.argumentCount;
          }
          if (pending.kind === "call" || pending.kind === "eval" || pending.kind === "source" || pending.kind === 'mapfile') this.#leaveCall(pending);
          if (pending.kind === 'simple' && pending.invocation) await this.#cancelInvocation(pending);
          if (pending.kind === "substitution") delete this.#state.descriptions[pending.capture];
          if ((pending.kind === 'subshell' || pending.kind === 'substitution') && pending.saved) { this.#restoreRemovedLocals(pending); Object.assign(state, pending.saved); }
          if (pending.kind === "pipeline") {
            if (pending.input) delete this.#state.descriptions[pending.input];
            if (pending.output) delete this.#state.descriptions[pending.output];
          }
          if (pending.kind === 'coproc' && pending.child !== null) {
            const job = state.jobs.find(job => job.id === pending.child);
            if (job?.coprocess) job.coprocess.ready = true;
          }
          if (pending.kind === 'integer-value') {
            const owner = state.frames.at(-3)!;
            delete owner.integer;
            if ('retaining' in owner) delete owner.retaining;
          }
          if (pending.kind === 'binding-reference') delete state.frames.at(-3)!.binding;
          if (pending.kind === 'indirect-reference') delete (state.frames.at(-3) as Extract<Frame, { kind: 'parameter' }>).indirect;
          state.frames.splice(-2, 1);
          state.status = frame.status;
          if (target) {
            state.frames.pop();
            this.#eventSource = this.#source(pending.script);
            if (pending.kind === 'eval' && pending.callback) return { kind: 'mapfile-callback-leave', sequence: ++this.#state.sequence, offset: compound!.offset, name: (state.frames.at(-1) as Extract<Frame, { kind: 'mapfile' }>).name };
            return { kind: "after-command", sequence: ++this.#state.sequence, offset: compound!.offset, exitCode: state.status };
          }
          frame.phase = "before";
          continue;
        }
        if (frame.kind === "script") {
          const script = this.#program[frame.script]!;
          if (script.translation) return this.#translateUnit(frame);
          if (frame.compoundKind) {
            state.frames.pop();
            const parent = state.frames.at(-1)!;
            if (parent.kind !== 'declaration' && parent.kind !== 'export') throw new Error('Invalid compound translation owner');
            parent.compound = frame.script;
            const event = this.#startCompound(parent, frame.compoundKind);
            if (event) return event; continue;
          }
          if (script.warnings && (frame.warning?.index ?? 0) < script.warnings.length) {
            const progress = frame.warning ??= { index: 0, announced: false };
            const warning = script.warnings[progress.index]!;
            if (!progress.announced) {
              progress.announced = true;
              return { kind: 'before-source-warning', sequence: ++this.#state.sequence, offset: warning.offset, message: warning.message };
            }
            progress.index++; progress.announced = false;
            await this.#diagnostic(warning.message); continue;
          }
          if (script.error && frame.list === 0) {
            frame.list = 1;
            const owner = state.frames.at(-2);
            if (owner?.kind === 'source') delete owner.emptyStatus;
            this.#syntaxFailure(owner?.kind === 'source' && script.grammarError === true, owner?.kind === 'source' || owner?.kind === 'eval' ? owner : undefined);
            await this.#diagnostic(joinValues([script.error, '\n']));
            continue;
          }
          if (frame.list === script.lists.length + Number(script.error !== undefined)) {
            const next = this.#program[frame.script]!.next;
            const backtick = this.#state.sources.find(entry => entry.script === frame.script)?.backtick;
            const end = backtick === undefined ? this.#eventSource.length : this.#program[backtick]!.backtick!.offsets.at(-1)!;
            if (next !== undefined && next < end) {
              if (!frame.reading) {
                frame.reading = true;
                return { kind: 'before-source-unit', sequence: ++this.#state.sequence, offset: backtick === undefined ? next : this.#program[backtick]!.backtick!.locations?.find(([offset]) => offset === next)?.[1] ?? next };
              }
              this.#cleanupJobs();
              const origin = frame.origin ?? frame.script;
              frame.script = this.#compile(this.#eventSource, false, next, backtick, undefined, this.#state.sources.find(entry => entry.script === frame.script)?.lineOffset);
              frame.origin = origin; frame.list = 0; delete frame.reading; delete frame.warning;
              continue;
            }
            if (state.frames.length === 1) {
              const event = this.#startExitTrap();
              if (event) return event;
            }
            if (subshellInvertsBody(this.#program, this.#task.frames, frame.script)) state.status = Number(state.status === 0);
            state.frames.pop(); continue;
          }
          const list = frame.list++;
          if (this.#program[frame.script]!.lists[list]!.background) {
            state.frames.push({ kind: 'background-start', script: frame.script, list, command: 0 });
            return { kind: 'before-background', sequence: ++this.#state.sequence, offset: this.#program[frame.script]!.lists[list]!.commands[0]!.offset };
          }
          state.frames.push({ kind: "and-or", script: frame.script, list, command: 0 });
          continue;
        }
        if (frame.kind === 'background-start') {
          const list = this.#program[frame.script]!.lists[frame.list]!;
          if (list.commands.length === 1 && list.commands[0]!.kind === 'simple') { const event = this.#startDebugTrap(frame); if (event) return event; }
          const child = this.#forkJob(frame);
          state.frames.pop(); state.status = 0;
          return { kind: 'background-started', sequence: ++this.#state.sequence, offset: this.#program[frame.script]!.lists[frame.list]!.commands[0]!.offset, child };
        }
        if (frame.kind === 'process-start') {
          const parent = state.frames.at(-2)!;
          if (parent.kind !== 'word' && parent.kind !== 'parameter' && parent.kind !== 'arithmetic' && parent.kind !== 'arithmetic-subscript') throw new Error('Invalid process substitution owner');
          const { child, fd } = this.#forkProcess(frame);
          expand({ kind: 'value', value: '/dev/fd/' + fd, quoted: true }, state.variables, state.status, state.positional, parent.mode, parent, this.#task.argv0, amount => this.#patternWork(amount), [], state.namerefs, this.#task);
          parent.part++; state.frames.pop();
          return { kind: 'process-substitution-started', sequence: ++this.#state.sequence, offset: this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!.offset, child, fd };
        }
        if (frame.kind === "and-or") {
          const event = this.#releaseProcesses(frame); if (event) return event;
          if (frame.debugFlow) {
            const flow = frame.debugFlow; delete frame.debugFlow;
            state.frames.push({ ...flow, kind: 'unwind', phase: 'before', status: state.status, interrupt: 'handler' });
            continue;
          }
          const list = this.#program[frame.script]!.lists[frame.list]!;
          if (frame.command === list.commands.length) { state.frames.pop(); continue; }
          delete frame.invertedErrexit;
          const index = frame.command++;
          frame.errorTrapped = !!state.traps.ERR?.source.length;
          const operator = list.operators[index - 1];
          if (operator === "&&" && state.status !== 0 || operator === "||" && state.status === 0) continue;
          const command = list.commands[index]!;
          if (command.negate && !subshellInvertsBody(this.#program, this.#task.frames, frame.script) && state.errexit) frame.invertedErrexit = true;
          if (command.redirects.length && command.kind !== "subshell") {
            state.frames.push({ kind: "redirect", script: frame.script, list: frame.list, command: index,
              phase: "targets", index: 0, target: null, admitted: false, resources: [], saved: state.fds, savedCloseOnExec: state.closeOnExec, undo: [] });
            state.fds = { ...state.fds };
          }
          const firstArgument = command.kind === 'simple' ? command.words.findIndex(word => word.assignment === null) : -1;
          state.frames.push(command.kind === "simple"
            ? { kind: "simple", script: frame.script, list: frame.list, command: index, phase: "arguments", args: [], assignments: {}, word: firstArgument < 0 ? command.words.length : firstArgument, substitutionStatus: null }
            : command.kind === 'coproc'
              ? { kind: 'coproc', script: frame.script, list: frame.list, command: index, phase: 'expand', name: 'COPROC', child: null }
            : command.kind === 'conditional'
              ? { kind: 'conditional', script: frame.script, list: frame.list, command: index, phase: 'enter', stack: [{ node: command.root, phase: 'enter' }], word: 0, operands: [], numbers: [], evaluation: null, status: 0 }
            : command.kind === 'arithmetic-command'
              ? { kind: 'arithmetic-command', script: frame.script, list: frame.list, command: index, phase: 'enter', status: 0 }
            : command.kind === 'arithmetic-for'
              ? { kind: 'arithmetic-for', script: frame.script, list: frame.list, command: index, phase: 'enter', word: 0, index: 0, status: 0 }
            : command.kind === 'time'
              ? { kind: 'time', script: frame.script, list: frame.list, command: index, phase: 'enter', startedAt: null, elapsed: null, status: null }
            : command.kind === "group"
              ? { kind: "group", script: frame.script, list: frame.list, command: index, phase: "enter" }
              : command.kind === "subshell"
                ? { kind: "subshell", script: frame.script, list: frame.list, command: index, phase: "enter", saved: null, locals: {} }
                : command.kind === "pipeline"
                  ? { kind: "pipeline-join", script: frame.script, list: frame.list, command: index, phase: "enter", index: 0, status: state.status, pipefail: null, stages: [], pipes: [], last: null }
              : command.kind === "select"
                ? { kind: "select", script: frame.script, list: frame.list, command: index, phase: "expand", values: [], word: 0, index: 0, menu: 0, rows: [], showMenu: true, status: 0, reply: "", prompt: "", selected: null }
              : command.kind === "for"
                ? { kind: "for", script: frame.script, list: frame.list, command: index, phase: "expand", values: [], index: 0, status: 0, word: 0 }
                : command.kind === "if"
                  ? { kind: "if", script: frame.script, list: frame.list, command: index, phase: "test", branch: 0 }
                  : command.kind === "case"
                    ? { kind: "case", script: frame.script, list: frame.list, command: index, phase: "subject", word: 0, clause: 0, pattern: 0, subject: "", value: "", status: 0 }
                  : command.kind === "function"
                    ? { kind: "function", script: frame.script, list: frame.list, command: index }
                    : { kind: command.kind, script: frame.script, list: frame.list, command: index, phase: "enter", index: 0, status: 0 });
          return { kind: "before-command", sequence: ++this.#state.sequence, offset: list.commands[index]!.offset };
        }
        const command = this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!;
        const list = this.#program[frame.script]!.lists[frame.list]!;
        let line = command.line;
        const expansionOwner = this.#arithmeticOwner(frame.kind === 'substitution' ? state.frames.at(-2)! : frame);
        if (command.kind === 'simple' && expansionOwner.kind === 'simple' && expansionOwner.phase === 'arguments' && this.#builtin(expansionOwner.args[0] ?? '') &&
          ['local', 'export', 'readonly', 'declare', 'typeset'].some(name => name === expansionOwner.args[0])) {
          const head = command.words.findIndex(word => word.assignment === null);
          line = command.words.slice(head + 1).find(word => word.assignment !== null)?.endLine ?? line;
        }
        if (frame.kind === 'simple' && frame.phase === 'dispatch') {
          const task = this.#state.tasks[this.#taskId], scope = task?.frames[task.scope];
          const pipeline = scope?.kind === 'pipeline' ? this.#program[scope.script]!.lists[scope.list]!.commands[scope.command] : undefined;
          if (scope?.kind === 'pipeline' && scope.expanding && pipeline?.kind === 'pipeline' && pipeline.stages[scope.index] === frame.script && frame.list === 0 && frame.command === 0) {
            // Bash expands a foreground external command's redirects before
            // entering its child shell; builtins/functions enter before redirects.
            let args = frame.args, functions = !frame.resolution;
            while (args[0] === 'command' && this.#builtin('command') && !(functions && this.#function('command'))) {
              const options = parseResolution(args, amount => this.#patternWork(amount));
              if ('error' in options || 'mode' in options || options.index === args.length) break;
              args = args.slice(options.index); functions = false;
            }
            const redirect = state.frames.at(-2);
            if (redirect?.kind !== 'redirect' || redirect.phase === 'body' || !args.length || this.#builtin(args[0]!) || functions && this.#function(args[0]!)) {
              if (args.length || !command.redirects.length) state.subshellLevel = (state.subshellLevel + 1) | 0; delete scope.expanding;
            }
          }
        }
        this.#argumentStack();
        const shellName = state.variables.BASH_ARGV0;
        if (shellName !== undefined && typeof shellName === 'object' && !Array.isArray(shellName) && shellName.kind === 'shell-name') state.variables.BASH_ARGV0 = { ...shellName, value: state.argv0 };
        const process = state.variables.BASHPID;
        if (process !== undefined && typeof process === 'object' && !Array.isArray(process) && process.kind === 'pid') state.variables.BASHPID = { ...process, pid: state.processId };
        const subshell = state.variables.BASH_SUBSHELL;
        if (subshell !== undefined && typeof subshell === 'object' && !Array.isArray(subshell) && subshell.kind === 'subshell') state.variables.BASH_SUBSHELL = { ...subshell, level: state.subshellLevel };
        const currentCommand = state.variables.BASH_COMMAND;
        if (currentCommand !== undefined && typeof currentCommand === 'object' && !Array.isArray(currentCommand) && currentCommand.kind === 'command') currentCommand.current = state.currentCommand;
        const lineNumber = state.variables.LINENO;
        if (lineNumber !== undefined && typeof lineNumber === 'object' && !Array.isArray(lineNumber) && lineNumber.kind === 'line') lineNumber.value = String(line);
        if (frame.kind === 'simple' && frame.phase === 'arguments' || frame.kind === 'conditional' && frame.phase === 'enter' ||
          frame.kind === 'arithmetic-command' && frame.phase === 'enter' || frame.kind === 'case' && frame.phase === 'subject' ||
          frame.kind === 'select' && frame.phase === 'expand' || frame.kind === 'for' && frame.phase === 'assign' || frame.kind === 'arithmetic-for' && frame.phase === 'expand') {
          const event = this.#startDebugTrap(frame); if (event) return event;
        }
        const negate = command.negate && !subshellInvertsBody(this.#program, this.#task.frames, frame.script) && command.kind !== "select" && !(list.background && list.commands.length === 1) && !this.#redirectedChildCommand(frame);
        if (frame.kind === 'coproc-cleanup') {
          const job = state.jobs.find(job => job.id === frame.child)!, coprocess = job.coprocess!;
          if (frame.phase === 'fds') {
            this.#bindDescriptor(coprocess.read, undefined); this.#bindDescriptor(coprocess.write, undefined);
            frame.phase = 'array';
            return { kind: 'before-coprocess-array', sequence: ++this.#state.sequence, offset: command.offset, name: coprocess.name };
          }
          if (frame.phase === 'array') {
            const name = await this.#resolveNameref(coprocess.name, state.variables);
            frame.phase = 'pid';
            if (typeof name === 'string' && identifier(name)) {
              if (state.readonlyVariables.includes(name)) await this.#diagnostic(joinValues([variableSpelling(name), ': cannot unset: readonly variable\n']));
              else { await this.#resolveNameref(coprocess.name, state.variables); await this.#unset(['-v', name], {}); }
            }
            return { kind: 'before-coprocess-pid', sequence: ++this.#state.sequence, offset: command.offset, name: coprocess.name + '_PID' };
          }
          if (frame.phase === 'pid') {
            const name = coprocess.name + '_PID';
            state.readonlyVariables = state.readonlyVariables.filter(entry => entry !== name);
            await this.#unset(['-v', name], {}); frame.phase = 'finish';
          }
          delete job.coprocess; state.frames.pop(); continue;
        }
        if (frame.kind === 'coproc' && command.kind === 'coproc') {
          if (frame.phase === 'expand') {
            this.#admitCommand(); frame.phase = 'name';
            if (command.words.length) {
              state.frames.push({ kind: 'word', phase: 'expand', script: frame.script, list: frame.list, command: frame.command, word: 0,
                part: 0, prefix: false, mode: 'scalar', redirect: false, fields: [], patterns: [], pattern: '', value: '', present: false, whitespace: false });
              continue;
            }
          }
          if (frame.phase === 'name') {
            if (typeof frame.name !== 'string' || !identifier(frame.name)) {
              await this.#diagnostic(joinValues(['`', frame.name, "': not a valid identifier\n"]));
              state.frames.pop(); state.status = negate ? 0 : 1; return this.#completed(frame, true);
            }
            frame.phase = 'start';
            return { kind: 'before-coprocess', sequence: ++this.#state.sequence, offset: command.offset, name: frame.name };
          }
          if (frame.phase === 'start') {
            const previous = [...state.jobs, ...state.inheritedJobs].find(job => job.coprocess);
            if (previous) await this.#diagnostic(`warning: execute_coproc: coproc [${previous.id}:${previous.coprocess!.name}] still exists\n`);
            frame.child = this.#forkCoprocess(frame); frame.phase = 'array';
            return { kind: 'before-coprocess-array', sequence: ++this.#state.sequence, offset: command.offset, name: frame.name };
          }
          const job = state.jobs.find(job => job.id === frame.child)!, coprocess = job.coprocess!;
          if (frame.phase === 'array' || frame.phase === 'read' || frame.phase === 'write') {
            const phase = frame.phase, target = await this.#resolveNameref(coprocess.name, state.variables, false, false, true);
            frame.phase = phase === 'array' ? 'read' : phase === 'read' ? 'write' : 'pid';
            if (typeof target !== 'string' || !identifier(target)) {
              await this.#diagnostic(joinValues(['`', target ?? coprocess.name, "': not a valid identifier\n"])); frame.phase = 'finish';
            } else {
              const global = state.namerefs.includes(target) && readVariable(state.variables, target, amount => this.#patternWork(amount), [], this.#task) !== undefined;
              if (this.#readonlyAttribute(target, global)) {
                await this.#diagnostic(`${target}: readonly variable\n`); frame.phase = 'finish';
              } else {
                if (phase === 'array' && !global && state.namerefs.includes(target)) {
                  this.#setNameref(target, false);
                  await this.#diagnostic(`warning: ${target}: removing nameref attribute\n`);
                }
                const variables = global ? this.#globalVariables() : state.variables;
                if (phase === 'array') this.#writeVariable(variables, target, { kind: 'indexed', elements: [] }, amount => this.#patternWork(amount));
                else this.#writeElement(variables, target, phase === 'read' ? '0' : '1', String(phase === 'read' ? coprocess.read : coprocess.write), 'indexed', amount => this.#patternWork(amount));
                if (global) this.#writeGlobal(target, variables[target]!);
              }
            }
            return { kind: frame.phase === 'read' || frame.phase === 'write' ? 'before-coprocess-array' : 'before-coprocess-pid', sequence: ++this.#state.sequence, offset: command.offset, name: frame.phase === 'read' || frame.phase === 'write' ? coprocess.name : coprocess.name + '_PID' };
          }
          if (frame.phase === 'pid') {
            const binding = await this.#binding(frame, coprocess.name + '_PID', state.variables);
            if (binding && 'sequence' in binding) return binding;
            frame.phase = 'finish';
            if (binding?.unreadable) continue;
            if (!binding) await this.#diagnostic(`${coprocess.name}_PID: invalid variable reference\n`);
            else if (this.#readonlyAttribute(binding.name, false, binding.local)) await this.#diagnostic(`${binding.name}: readonly variable\n`);
            else if (binding.key !== null) {
              const local = binding.local === undefined ? undefined : state.frames[binding.local];
              const variables = local && 'locals' in local ? { [binding.name]: local.locals[binding.name]!.value ?? { kind: 'unset' as const } } : state.variables;
              this.#writeElement(variables, binding.name, binding.key, frame.child!, binding.arrayKind!, amount => this.#patternWork(amount));
              this.#writeVariable(state.variables, binding.name, variables[binding.name]!, amount => this.#patternWork(amount));
            } else this.#writeVariable(state.variables, binding.name, frame.child!, amount => this.#patternWork(amount));
          }
          coprocess.ready = true; state.frames.pop(); state.status = negate ? 1 : 0;
          return this.#completed(frame);
        }
        if (frame.kind === 'descriptor-binding') {
          const wrapper = state.frames.at(-3);
          if (wrapper?.kind !== 'redirect' || wrapper.phase !== 'variable') throw new Error('Invalid descriptor binding owner');
          const variable = command.redirects[wrapper.index]!.variable as string;
          const binding = await this.#binding(frame, variable, state.variables);
          if (binding && 'sequence' in binding) return binding;
          const destination = binding ? state.variables[binding.name] : undefined;
          const readonly = binding && !binding.unreadable && this.#readonlyAttribute(binding.name, false, binding.local);
          const changed = !readonly && binding && !binding.unreadable && binding.arrayKind !== null && isArrayVariable(destination) && destination.kind !== binding.arrayKind;
          const unassigned = binding && binding.local === undefined && state.namerefs.includes(binding.name);
          if (!binding || binding.unreadable || readonly || unassigned || changed) {
            if (changed) await this.#diagnostic(joinValues([binding.target, ': cannot convert ', destination.kind, ' to ', binding.arrayKind!, ' array\n']));
            else if (readonly) await this.#diagnostic(`${binding.name}: readonly variable\n`);
            else if (unassigned) {
              const body = state.frames.at(-2);
              await this.#diagnostic(joinValues([body?.kind === 'simple' && body.args.length ? joinValues([body.args[0]!, ': ']) : '', '`', String(frame.fd), "': not a valid identifier\n"]));
            }
            if (!changed && (binding?.unreadable || readonly) && state.errexit) {
              state.status = 1;
              const target = state.frames.findLastIndex(entry => (entry.kind === 'substitution' || entry.kind === 'subshell') && (entry.phase === 'body' || entry.phase === 'finish') || entry.kind === 'pipeline' || entry.kind === 'background' || entry.kind === 'trap' && entry.signal === 'EXIT');
              state.frames.push({ kind: 'unwind', script: frame.script, list: frame.list, command: frame.command, phase: 'before', action: 'exit', status: 1, target, interrupt: readonly ? 'readonly' : 'arithmetic', ...(binding!.reference !== null ? { reference: binding!.reference } : {}) });
              continue;
            }
            this.#bindDescriptor(frame.fd, undefined); delete wrapper.selected;
            await this.#diagnostic(`${variable}: cannot assign fd to variable\n`);
            state.frames.pop(); const body = state.frames.pop();
            wrapper.phase = 'body'; state.status = negate ? 0 : 1;
            const child = state.frames.at(-2);
            if (body?.kind === 'subshell-body' && child?.kind === 'subshell') { child.redirectFailure = true; continue; }
            if (body?.kind === 'simple' && this.#externalCommand(body)) this.#childChanged(state, state.frames.length - 1);
            return this.#completed(frame, true);
          }
          if (binding.key !== null) this.#writeElement(state.variables, binding.name, binding.key, String(frame.fd), binding.arrayKind!, amount => this.#patternWork(amount));
          else this.#writeVariable(state.variables, binding.name, String(frame.fd), amount => this.#patternWork(amount));
          this.#autoexport(binding.name);
          const target = wrapper.target!;
          state.frames.pop(); wrapper.index++; wrapper.target = null; wrapper.phase = 'targets'; delete wrapper.selected;
          return { kind: 'after-redirection', sequence: ++this.#state.sequence, offset: command.offset, fd: frame.fd, target };
        }
        if (frame.kind === 'arithmetic-reference'  || frame.kind === 'indirect-reference' || frame.kind === 'binding-reference') {
          const referenceParent = state.frames.at(-2)!;
          const arithmetic = referenceParent.kind === 'parameter' ? referenceParent.indexEvaluation : 'evaluation' in referenceParent ? referenceParent.evaluation : null;
          const writing = arithmetic?.frames.at(-1)?.phase === 'write-select';
          const namedBinding = frame.kind === 'binding-reference' && referenceParent.binding &&
            (['export', 'declaration', 'read', 'getopts', 'coproc', 'descriptor-binding'].includes(referenceParent.kind) || referenceParent.kind === 'select' && referenceParent.phase === 'assign' || referenceParent.kind === 'printf' && referenceParent.target && !equalValues(referenceParent.target.name, referenceParent.binding.target));
          const referenceName = namedBinding ? referenceParent.binding!.target : frame.kind === 'arithmetic-reference' && (frame.subscript === '@' || frame.subscript === '*' || writing && (frame.rejectedRoot !== undefined || frame.origin !== undefined)) ? joinValues([frame.name, '[', frame.subscript, ']']) : frame.name;
          if (frame.phase === 'expand') {
            if (frame.kind === 'binding-reference' && (referenceParent.kind === 'descriptor-binding' || referenceParent.kind === 'conditional')) {
              const variable = referenceParent.kind === 'conditional' ? typeof referenceParent.variable === 'string' ? state.variables[referenceParent.variable] : undefined : state.variables[frame.name];
              frame.arrayKind = isArrayVariable(variable) && variable.kind === 'associative' ? 'associative' : 'indexed';
              if (frame.arrayKind === 'indexed') {
                const selected = this.#compileReference(referenceParent.binding!.target, false, true);
                if (!selected) throw new Error('Invalid indexed descriptor source');
                frame.reference = selected.reference; referenceParent.binding!.reference = selected.reference;
              }
            }
            const parsed = this.#program[frame.reference]!.lists[0]!.commands[0]!;
            if (parsed.kind !== 'simple') throw new Error('Invalid arithmetic subscript source');
            const element = parsed.words[0]!.array!.elements[0]!.subscript!;
            frame.phase = 'subscript';
            state.frames.push({ kind: 'word', phase: 'expand', script: frame.script, list: frame.list, command: frame.command,
              reference: frame.reference, word: 0, element, part: 0, prefix: frame.prefix, mode: 'scalar', redirect: false,
              fields: [], patterns: [], pattern: '', value: '', present: false, whitespace: false });
            continue;
          }
          if (frame.phase === 'error') {
            await this.#diagnostic(joinValues([frame.evaluation!.error!.message, '\n']));
            state.status = frame.evaluation!.error!.name === null ? 1 : this.#unboundStatus();
            const target = state.frames.findLastIndex(entry => (entry.kind === 'substitution' || entry.kind === 'subshell') && (entry.phase === 'body' || entry.phase === 'finish') || entry.kind === 'pipeline' || entry.kind === 'background' || entry.kind === 'trap' && entry.signal === 'EXIT');
            state.frames.push({ kind: 'unwind', script: frame.script, list: frame.list, command: frame.command, phase: 'before', action: 'exit', status: state.status, target, interrupt: 'arithmetic', reference: frame.reference });
            continue;
          }
          if (frame.phase === 'warning') {
            await this.#diagnostic(joinValues([referenceName, ': bad array subscript\n']));
            frame.phase = 'finish';
          }
          if (frame.phase === 'finish') {
            state.frames.pop();
            const parent = state.frames.at(-1)!;
            if (frame.kind === 'binding-reference') {
              if (!parent.binding || parent.binding.reference !== frame.reference) throw new Error('Invalid binding reference owner');
              let replacedReadRoot = false;
              if (frame.readRoot !== undefined && !frame.unreadable) {
                const selected = await this.#resolveNameref(frame.readRoot, state.variables, false, false, true);
                if (typeof selected === 'string' && identifier(selected)) {
                  const target = joinValues([selected, '[', frame.subscript, ']']), reference = this.#compileReference(target);
                  if (!reference) throw new Error('Invalid selected read root');
                  Object.assign(parent.binding, reference, { target }); delete parent.binding.local;
                  const local = state.namerefs.includes(selected) ? state.frames.findIndex(entry => 'locals' in entry && Object.hasOwn(entry.locals, selected) && !entry.locals[selected]!.nameref) : -1;
                  if (local >= 0) parent.binding.local = local;
                  delete frame.rejectedRoot;
                } else {
                  replacedReadRoot = selected !== null && (frame.rejectedRoot === undefined || frame.rejectedRoot === null || !equalValues(frame.rejectedRoot, selected));
                  frame.rejectedRoot = selected;
                }
              }
              if (!frame.unreadable && frame.rejectedRoot !== undefined && frame.rejectedRoot !== null) {
                const builtin = parent.kind === 'declaration' ? parent.args[0]! : !replacedReadRoot && ['export', 'read', 'printf', 'getopts'].includes(parent.kind) ? parent.kind : '';
                await this.#diagnostic(joinValues([builtin ? builtin + ': ' : '', '`', frame.rejectedRoot, "': not a valid identifier\n"]));
                if (parent.kind === 'export') await this.#diagnostic(joinValues(['export: `', parent.binding.target, "': not a valid identifier\n"]));
              }
              parent.binding.key = frame.key; parent.binding.arrayKind = frame.arrayKind; parent.binding.unreadable = frame.unreadable || frame.rejectedRoot !== undefined; parent.binding.ready = true;
              continue;
            }
            if (frame.kind === 'indirect-reference') {
              if (parent.kind !== 'parameter' || !parent.indirect) throw new Error('Invalid indirect reference owner');
              parent.indirect.key = frame.key!; parent.indirect.unreadable = frame.unreadable; parent.indirect.kind = frame.arrayKind!;
              return { kind: 'parameter-reference', sequence: ++this.#state.sequence, offset: command.offset, name: frame.name, target: frame.key! };
            }
            const evaluation = parent.kind === 'parameter' ? parent.indexEvaluation : 'evaluation' in parent ? parent.evaluation : null;
            if (!evaluation) throw new Error('Invalid arithmetic reference owner');
            const pending = evaluation.frames.at(-1)!;
            if (pending.kind !== 'node') throw new Error('Invalid arithmetic selection');
            if (frame.evaluation?.error) {
              evaluation.error = frame.evaluation.error;
              if ((parent.kind === 'arithmetic' || parent.kind === 'parameter') && evaluation.error.name === null &&
                state.frames.findLastIndex(entry => entry.kind === 'prompt') > signalScope &&
                !frame.evaluation.error.syntax) {
                evaluation.error = { ...evaluation.error, message: joinValues([evaluation.error.message, '\n: recursion stack underflow (error token is "")']) };
              }
            }
            else if (frame.unreadable && (frame.key === '@' || frame.key === '*')) {
              if (pending.phase === 'write-select') pending.phase = 'written';
              else {
                pending.selected = { name: frame.name, key: frame.key, arrayKind: frame.arrayKind!, unreadable: true, ...(frame.origin ? { origin: frame.origin } : {}), ...(frame.local === undefined ? {} : { local: frame.local }) };
                pending.phase = 'selected';
              }
            } else if (frame.unreadable && frame.origin !== undefined && pending.phase === 'write-select') pending.phase = 'written';
            else if (frame.rejectedRoot !== undefined) {
              if (pending.phase === 'write-select') {
                if (!frame.unreadable) for (const name of frame.rootWarnings ?? []) await this.#diagnostic(`warning: ${name}: circular name reference\n`);
                if (!frame.unreadable && frame.rejectedRoot !== null) await this.#diagnostic(joinValues([parent.kind === 'let' ? 'let' : '((', ": `", frame.rejectedRoot, "': not a valid identifier\n"]));
                if (!frame.unreadable && frame.initializeRoot) {
                  this.#setNameref(frame.name, false, true); this.#setReadonly(frame.name, false, true); this.#setInteger(frame.name, false, true);
                  this.#setTraced(frame.name, false, true); this.#setCase(frame.name, null, true);
                  this.#writeGlobal(frame.name, { kind: 'indexed', elements: [] }, false);
                  const local = state.frames.findIndex(entry => 'locals' in entry && Object.hasOwn(entry.locals, frame.name));
                  pending.selected = { name: frame.name, key: frame.key!, arrayKind: 'indexed', origin: frame.origin!, ...(local >= 0 ? { local } : {}) };
                } else pending.phase = 'written';
              } else if (state.nounset) evaluation.error = { message: `${frame.name}: unbound variable`, name: frame.name };
              else { pending.left = '0'; pending.phase = 'variable'; }
            } else {
              pending.selected = { ...(frame.origin ? { origin: frame.origin } : {}), ...(frame.local === undefined ? {} : { local: frame.local }), name: frame.name, key: frame.key!, arrayKind: frame.arrayKind!, ...(frame.unreadable ? { unreadable: true as const } : {}) };
              if (pending.phase === 'select') pending.phase = 'selected';
            }
            continue;
          }
          if (frame.phase !== 'evaluate') throw new Error('Invalid arithmetic reference continuation');
          const owner = this.#arithmeticOwner(frame);
          const variables = frame.prefix && (owner.kind === 'simple' || owner.kind === 'declaration' || owner.kind === 'export' || owner.kind === 'read' || owner.kind === 'printf' || owner.kind === 'let')
            ? { ...state.variables, ...owner.assignments, ...(owner.kind === 'declaration' ? owner.pending : {}) } : state.variables;
          const localIndex = frame.local ?? (frame.kind === 'binding-reference' ? referenceParent.binding?.local : undefined);
          const local = localIndex === undefined ? undefined : state.frames[localIndex];
          const variable = frame.rejectedRoot !== undefined ? undefined : frame.kind === 'binding-reference' && referenceParent.kind === 'conditional' ? typeof referenceParent.variable === 'string' ? variables[referenceParent.variable] : undefined
            : local && 'locals' in local ? Object.hasOwn(state.globalWrites, frame.name) ? state.globalWrites[frame.name]!.value : local.locals[frame.name]!.value ?? undefined : Object.hasOwn(variables, frame.name) ? variables[frame.name] : undefined;
          frame.arrayKind ??= isArrayVariable(variable) && variable.kind === 'associative' ? 'associative' : 'indexed';
          const associative = frame.arrayKind === 'associative';
          let key: Value = frame.expression;
          if (frame.kind === 'arithmetic-reference' && (!associative || frame.origin !== undefined && writing) && (frame.subscript === '@' || frame.subscript === '*')) {
            frame.key = key; frame.unreadable = true; frame.phase = 'warning';
            return { kind: 'before-arithmetic-error', sequence: ++this.#state.sequence, offset: command.offset, message: joinValues([referenceName, ': bad array subscript']) };
          }
          if (frame.kind === 'binding-reference' && owner.kind === 'printf' && !associative && (key === '@' || key === '*')) {
            frame.key = key; frame.unreadable = true; frame.phase = 'warning';
            return { kind: 'before-arithmetic-error', sequence: ++this.#state.sequence, offset: command.offset, message: `${frame.name}[${key}]: bad array subscript` };
          }
          if (frame.kind === 'binding-reference' && (namedBinding && (owner.kind === 'read' || owner.kind === 'getopts' || owner.kind === 'printf' || owner.kind === 'coproc' || owner.kind === 'descriptor-binding' || owner.kind === 'select' && owner.phase === 'assign') || owner.kind === 'export' && (owner.arrayKind !== 'associative' || owner.indexedSet) || owner.kind === 'declaration' &&
            (owner.args[0] === 'readonly' ? owner.arrayKind !== 'associative' || owner.indexedSet : !associative)) && (frame.subscript === '@' || frame.subscript === '*')) {
            frame.key = key; frame.unreadable = true; frame.phase = 'warning';
            return { kind: 'before-arithmetic-error', sequence: ++this.#state.sequence, offset: command.offset, message: joinValues([owner.binding!.target, ': bad array subscript']) };
          }
          if (!associative) {
            if (!frame.evaluation) {
              frame.evaluation = this.#createArithmetic(frame.expression);
            }
            const event = await this.#advanceArithmetic(frame, frame.evaluation);
            if (event.kind === 'write') return { kind: 'before-arithmetic-assignment', sequence: ++this.#state.sequence, offset: command.offset, name: event.name, key: event.key, value: event.value };
            if (event.kind === 'select') return { kind: 'before-arithmetic-reference', sequence: ++this.#state.sequence, offset: command.offset, name: event.name, subscript: event.subscript };
            if (event.kind === 'error' && !(frame.kind === 'arithmetic-reference' && state.frames.findLastIndex(entry => entry.kind === 'prompt') > signalScope)) {
              frame.phase = 'error';
              return frame.evaluation.error!.name === null
                ? { kind: 'before-arithmetic-error', sequence: ++this.#state.sequence, offset: command.offset, message: frame.evaluation.error!.message }
                : { kind: 'before-unbound-variable', sequence: ++this.#state.sequence, offset: command.offset, name: frame.evaluation.error!.name };
            }
            if (event.kind === 'done') {
              let index = BigInt(frame.evaluation.value);
              if (index < 0n) {
                const evaluation = referenceParent.kind === 'parameter' ? referenceParent.indexEvaluation : 'evaluation' in referenceParent ? referenceParent.evaluation : null;
                const pending = evaluation?.frames.at(-1);
                const scalar = frame.kind === 'binding-reference' && referenceParent.kind !== 'conditional' && referenceParent.kind !== 'redirect' && referenceParent.kind !== 'simple' && (referenceParent.kind !== 'select' || referenceParent.phase === 'assign') ||
                  frame.kind === 'arithmetic-reference' && frame.origin !== undefined && pending?.kind === 'node' && pending.phase === 'write-select';
                frame.unreadable = scalar ? variable === undefined : !isArrayVariable(variable);
                const elements = owner.kind === 'descriptor-binding' && isArrayVariable(variable) && variable.kind !== frame.arrayKind ? [] : orderedElements(variable, amount => this.#patternWork(amount), this.#task);
                index += elements.length ? BigInt(elements.at(-1)![0] as string) + 1n : scalar && variable !== undefined && !isArrayVariable(variable) ? 1n : 0n;
              }
              frame.unreadable ||= index < 0n;
              key = String(index);
            }
          }
          frame.key = key; frame.arrayKind = associative ? 'associative' : 'indexed'; frame.unreadable ||= key.length === 0;
          frame.phase = 'finish';
          const parent = state.frames.at(-2)!;
          const evaluation = parent.kind === 'parameter' ? parent.indexEvaluation : 'evaluation' in parent ? parent.evaluation : null;
          const pending = evaluation?.frames.at(-1);
          if ((frame.kind !== 'arithmetic-reference' || pending?.kind === 'node' && pending.phase === 'select' || frame.rejectedRoot !== undefined || writing && frame.origin !== undefined) && frame.unreadable && (!state.nounset || variable !== undefined || namedBinding || writing && (frame.rejectedRoot !== undefined || frame.origin !== undefined)) && !frame.evaluation?.error) {
            frame.phase = 'warning';
            return { kind: 'before-arithmetic-error', sequence: ++this.#state.sequence, offset: command.offset, message: joinValues([referenceName, ': bad array subscript']) };
          }
          continue;
        }
        if (frame.kind === 'integer-value') {
          const parent = state.frames.at(-2)!, integer = parent.integer!;
          const source = frame.addend === undefined ? integer.base ?? integer.source : integer.source;
          if (frame.phase === 'enter') { frame.phase = 'evaluate'; return { kind: 'before-integer-value', sequence: ++this.#state.sequence, offset: command.offset, expression: source }; }
          if (frame.phase === 'finish') { state.frames.pop(); continue; }
          if (frame.phase === 'error') {
            const prompt = state.frames.findLastIndex(entry => entry.kind === 'prompt'), caller = state.frames[prompt - 1];
            let name: Value = '';
            if (prompt > signalScope && caller?.kind === 'parameter' && frame.evaluation!.error!.name === null) {
              const command = caller.reference === undefined ? this.#program[caller.script]!.lists[caller.list]!.commands[caller.command]! : this.#program[caller.reference]!.lists[0]!.commands[0]!;
              const part = parameterPart(wordAt(command, caller.word, caller.redirect, caller.path.slice(0, -1), caller.element, caller.variant)?.parts[caller.path.at(-1)!]);
              if (part) name = joinValues([caller.target ?? part.name, ': ']);
            }
            if ((parent.kind === 'declaration' || parent.kind === 'export' || parent.kind === 'read' && command.kind !== 'select') && frame.evaluation!.error!.name === null) name = joinValues([parent.kind === 'declaration' ? parent.args[0]! : parent.kind, ': ']);
            await this.#diagnostic(joinValues([name, frame.evaluation!.error!.message, '\n']));
            const error = frame.evaluation!.error!, status = error.name === null ? 1 : this.#unboundStatus();
            const target = state.frames.findLastIndex(entry => (entry.kind === 'substitution' || entry.kind === 'subshell') && (entry.phase === 'body' || entry.phase === 'finish') || entry.kind === 'pipeline' || entry.kind === 'background');
            state.status = status; state.frames.push({ kind: 'unwind', script: frame.script, list: frame.list, command: frame.command, phase: 'before', action: 'exit', status, target, integerFailure: true, interrupt: error.name === null ? 'arithmetic' : 'nounset' }); continue;
          }
          if (!frame.evaluation) {
            frame.evaluation = this.#createArithmetic(source);
          }
          const event = await this.#advanceArithmetic(frame, frame.evaluation);
          if (event.kind === 'write') return { kind: 'before-arithmetic-assignment', sequence: ++this.#state.sequence, offset: command.offset, name: event.name, key: event.key, value: event.value };
          if (event.kind === 'select') return { kind: 'before-arithmetic-reference', sequence: ++this.#state.sequence, offset: command.offset, name: event.name, subscript: event.subscript };
          if (event.kind === 'error') { frame.phase = 'error'; continue; }
          if (event.kind === 'done') {
            if (integer.base !== undefined && frame.addend === undefined) {
              frame.addend = frame.evaluation.value; frame.evaluation = null; frame.phase = 'enter'; continue;
            }
            integer.value = frame.addend === undefined ? frame.evaluation.value : String(BigInt.asIntN(64, BigInt(frame.addend) + BigInt(frame.evaluation.value)));
            frame.phase = 'finish'; return { kind: 'before-integer-write', sequence: ++this.#state.sequence, offset: command.offset, expression: integer.source };
          }
          continue;
        }
        if (frame.kind === 'read-target' || frame.kind === 'descriptor-target' || frame.kind === 'wait-target') {
          const parent = state.frames.at(-2)!;
          const read = parent.kind === 'read' ? parent : undefined;
          const wait = parent.kind === 'wait' ? parent : undefined;
          const redirect = frame.kind === 'descriptor-target' ? state.frames.at(-3) : undefined;
          if (!read && !wait && redirect?.kind !== 'redirect') throw new Error('Invalid variable destination owner');
          if (frame.kind === 'descriptor-target' && frame.phase === 'expand' && state.namerefs.includes(frame.name)) {
            const selected = await this.#resolveNameref(frame.name, state.variables, false, false, true);
            if (selected !== null) delete frame.descriptorCircular;
            if (selected === null) {
              frame.descriptorCircular ??= true;
              if (frame.fd !== null && frame.descriptorCircular === 'warn') await this.#diagnostic(`warning: ${frame.name}: circular name reference\n` + (frame.descriptorReference === undefined ? `warning: ${frame.name}: circular name reference\n` : ''));
              frame.binding = { name: frame.name, target: frame.name, reference: null, key: null, arrayKind: null, ready: true, unreadable: false };
            } else if (typeof selected !== 'string' || !identifier(selected)) frame.descriptorError = selected;
            else {
              const local = state.namerefs.includes(selected) ? state.frames.findIndex(entry => 'locals' in entry && Object.hasOwn(entry.locals, selected) && !entry.locals[selected]!.nameref) : -1;
              if (local < 0 && state.namerefs.includes(selected)) frame.descriptorError = '';
              else {
                if (local >= 0) await this.#diagnostic(`warning: ${frame.name}: circular name reference\nwarning: ${frame.name}: circular name reference\n`);
                frame.binding = { ...(local >= 0 ? { local } : {}), name: selected, target: selected, reference: null, key: null, arrayKind: null, ready: true, unreadable: false };
              }
            }
          }
          const name = frame.binding?.name ?? frame.name, local = frame.binding?.local;
          const hidden = local === undefined ? undefined : state.frames[local];
          const circular = frame.kind === 'descriptor-target' && frame.descriptorCircular && state.namerefs.includes(name);
          const variable = circular ? undefined : read && Object.hasOwn(read.assignments, name) ? read.assignments[name]
            : hidden && 'locals' in hidden ? Object.hasOwn(state.globalWrites, name) ? state.globalWrites[name]!.value : hidden.locals[name]!.value ?? undefined
            : Object.hasOwn(state.variables, name) ? state.variables[name] : undefined;
          if (frame.kind === 'descriptor-target' && frame.phase === 'evaluate') frame.arrayKind ??= isArrayVariable(variable) && variable.kind === 'associative' ? 'associative' : 'indexed';
          const associative = frame.kind === 'descriptor-target' && frame.arrayKind !== null ? frame.arrayKind === 'associative' : isArrayVariable(variable) && variable.kind === 'associative';
          if (frame.phase === 'expand') {
            if (frame.kind === 'descriptor-target' && frame.fd !== null && frame.descriptorReference === undefined && frame.descriptorError === undefined && this.#integerAttribute(name, local !== undefined)) {
              frame.descriptorInteger = true; this.#setInteger(name, false, local !== undefined);
            }
            if (frame.kind === 'descriptor-target' && frame.fd === null && (!isArrayVariable(variable) || variable.unassigned)) {
              frame.key = '0'; frame.arrayKind = 'indexed'; frame.phase = 'write'; continue;
            }
            let parsed = this.#program[frame.reference]!.lists[0]!.commands[0]!;
            if (parsed.kind !== 'simple') throw new Error('Invalid read subscript source');
            if (frame.kind === 'descriptor-target') {
              frame.arrayKind = associative ? 'associative' : 'indexed';
              if (!associative) {
                const selected = this.#compileReference(parsed.words[0]!.array!.label, frame.descriptorReference === undefined, true);
                if (!selected) throw new Error('Invalid indexed descriptor source');
                frame.reference = selected.reference; parsed = this.#program[frame.reference]!.lists[0]!.commands[0]!;
                if (parsed.kind !== 'simple') throw new Error('Invalid indexed descriptor source');
              }
            }
            frame.phase = 'subscript';
            state.frames.push({ kind: 'word', phase: 'expand', script: frame.script, list: frame.list, command: frame.command,
              reference: frame.reference, word: 0, element: parsed.words[0]!.array!.elements[0]!.subscript!, part: 0, prefix: frame.prefix, mode: 'scalar', redirect: false,
              fields: [], patterns: [], pattern: '', value: '', present: false, whitespace: false });
            continue;
          }
          if (frame.phase === 'evaluate') {
            if (associative || frame.expression === '@' || frame.expression === '*') frame.key = frame.expression;
            else {
              if (!frame.evaluation) {
                frame.evaluation = this.#createArithmetic(frame.expression);
              }
              const event = await this.#advanceArithmetic(frame, frame.evaluation);
              if (event.kind === 'write') return { kind: 'before-arithmetic-assignment', sequence: ++this.#state.sequence, offset: command.offset, name: event.name, key: event.key, value: event.value };
              if (event.kind === 'select') return { kind: 'before-arithmetic-reference', sequence: ++this.#state.sequence, offset: command.offset, name: event.name, subscript: event.subscript };
              if (event.kind === 'error') {
                frame.phase = 'error'; const error = frame.evaluation.error!;
                return error.name === null ? { kind: 'before-arithmetic-error', sequence: ++this.#state.sequence, offset: command.offset, message: error.message }
                  : { kind: 'before-unbound-variable', sequence: ++this.#state.sequence, offset: command.offset, name: error.name };
              }
              let key = BigInt(frame.evaluation.value);
              if (key < 0n) {
                const elements = frame.kind === 'descriptor-target' && isArrayVariable(variable) && variable.kind !== frame.arrayKind ? [] : orderedElements(variable, amount => this.#patternWork(amount), this.#task);
                key += elements.length ? BigInt(elements.at(-1)![0] as string) + 1n : frame.kind === 'descriptor-target' && variable !== undefined && !isArrayVariable(variable) ? 1n : 0n;
              }
              frame.key = String(key);
            }
            frame.arrayKind = associative ? 'associative' : 'indexed'; frame.phase = 'write';
            if (frame.kind === 'descriptor-target' && frame.fd === null) continue;
            return { kind: 'before-array-assignment', sequence: ++this.#state.sequence, offset: command.offset, name: frame.name, key: frame.key, value: read ? read.values![read.index!]! : wait ? (wait.result!.pid ?? wait.result!.id) : String(frame.fd) };
          }
          if (frame.phase === 'write' && redirect?.kind === 'redirect') {
            const subscript = frame.descriptorReference === undefined ? undefined : sliceValue(frame.descriptorReference, frame.name.length + 1, -1);
            let valid = frame.key!.length > 0 && subscript !== '@' && subscript !== '*';
            if (valid && frame.arrayKind === 'indexed') valid = frame.key !== '@' && frame.key !== '*' && !String(frame.key).startsWith('-');
            const target = redirect.target!;
            if (valid && frame.fd !== null && local !== undefined) await this.#diagnostic(`warning: ${frame.name}: circular name reference\n`);
            if (valid && frame.fd !== null && frame.descriptorCircular === 'warn') await this.#diagnostic(`warning: ${frame.name}: circular name reference\n`);
            const readonly = !circular && frame.fd !== null && valid && frame.descriptorError === undefined && this.#readonlyAttribute(name, false, local);
            const changed = frame.fd !== null && valid && isArrayVariable(variable) && variable.kind !== frame.arrayKind;
            if (valid && !changed && frame.descriptorInteger) this.#setInteger(name, true, local !== undefined);
            let failure: unknown;
            try {
              if (frame.fd === null && (frame.descriptorError !== undefined || frame.descriptorCircular)) throw new Error('ambiguous redirect');
              if (frame.descriptorError !== undefined && frame.fd !== null) throw new Error('invalid descriptor name');
              if (readonly) throw new Error('readonly variable');
              if (changed) throw new Error(`cannot convert ${variable.kind} to ${frame.arrayKind} array`);
              if (!valid) throw new Error(frame.fd === null ? 'ambiguous redirect' : 'bad array subscript');
              if (circular && frame.fd !== null) {
                this.#setNameref(name, false); this.#setReadonly(name, false); this.#setInteger(name, false); this.#setTraced(name, false); this.#setCase(name, null);
                state.exported = state.exported.filter(entry => entry !== name);
                this.#writeVariable(state.variables, name, { kind: 'indexed', elements: [] }, amount => this.#patternWork(amount));
              }
              if (frame.fd === null) redirect.selected = this.#descriptorValue(isArrayVariable(variable) ? readElement(variable, frame.key!, amount => this.#patternWork(amount)) : frame.key === '0' ? readVariable({ [name]: variable ?? { kind: 'unset' } }, name, amount => this.#patternWork(amount), [], this.#task) : undefined);
              else this.#writeElement(state.variables, name, frame.key!, String(frame.fd), associative ? 'associative' : 'indexed', amount => this.#patternWork(amount));
            } catch (reason) { failure = reason; }
            if (failure) {
              const label = sliceValue(formatShell({ script: frame.reference, list: 0, command: 0 }, this.#program, amount => this.#patternWork(amount)), 0, -1);
              if (frame.descriptorError !== undefined && frame.fd !== null) await this.#diagnostic(joinValues([parent.kind === 'simple' && parent.args.length ? joinValues([parent.args[0]!, ': ']) : '', '`', frame.descriptorError, "': not a valid identifier\n"]));
              else await this.#diagnostic(joinValues([readonly ? frame.name : label, ': ', failure instanceof Error ? failure.message : String(failure), '\n']));
              if (frame.fd !== null && frame.descriptorError === undefined && (!changed || readonly) && state.errexit) {
                state.status = 1;
                const target = state.frames.findLastIndex(entry => (entry.kind === 'substitution' || entry.kind === 'subshell') && (entry.phase === 'body' || entry.phase === 'finish') || entry.kind === 'pipeline' || entry.kind === 'background' || entry.kind === 'trap' && entry.signal === 'EXIT');
                state.frames.push({ kind: 'unwind', script: frame.script, list: frame.list, command: frame.command, phase: 'before', action: 'exit', status: 1, target, interrupt: readonly ? 'readonly' : 'arithmetic', reference: frame.reference });
                continue;
              }
              if (frame.fd !== null) await this.#diagnostic(joinValues([frame.descriptorReference === undefined ? label : command.redirects[redirect.index]!.variable!, ': cannot assign fd to variable\n']));
              state.frames.pop();
              if (typeof frame.fd === 'number') this.#bindDescriptor(frame.fd, undefined);
              delete redirect.selected;
              const body = state.frames.pop(); redirect.phase = 'body'; state.status = negate ? 0 : 1;
              const child = state.frames.at(-2);
              if (body?.kind === 'subshell-body' && child?.kind === 'subshell') { child.redirectFailure = true; continue; }
              if (body?.kind === 'simple' && this.#externalCommand(body)) this.#childChanged(state, state.frames.length - 1);
              return this.#completed(frame, true);
            }
            state.frames.pop();
            if (frame.fd === null) continue;
            redirect.index++; redirect.target = null; redirect.phase = 'targets'; delete redirect.selected;
            return { kind: 'after-redirection', sequence: ++this.#state.sequence, offset: command.offset, fd: frame.fd!, target };
          }
          if (frame.phase === 'write' && wait) {
            const valid = frame.key!.length > 0 && (associative || typeof frame.key === 'string' && !frame.key.startsWith('-') && frame.key !== '@' && frame.key !== '*');
            if (!valid) { await this.#diagnostic(joinValues([frame.name, '[', frame.key!, ']: bad array subscript\n'])); wait.phase = 'finish'; }
            else if (state.readonlyVariables.includes(frame.name)) { await this.#diagnostic(`${frame.name}: readonly variable\n`); wait.phase = 'finish'; }
            else { this.#writeElement(state.variables, frame.name, frame.key!, (wait.result!.pid ?? wait.result!.id), associative ? 'associative' : 'indexed', amount => this.#patternWork(amount)); wait.phase = 'finish'; }
            state.frames.pop(); continue;
          }
          if (frame.phase === 'write') {
            if (!read) throw new Error('Invalid read destination');
            let valid = frame.key!.length > 0;
            if (valid && !associative) {
              try { valid = typeof frame.key === 'string' && String(BigInt.asIntN(64, BigInt(frame.key))) === frame.key && !frame.key.startsWith('-'); }
              catch { valid = false; }
            }
            if (!valid) {
              await this.#diagnostic(joinValues([frame.name, '[', frame.key!, ']: bad array subscript\n']));
              read.status = 1; read.index = read.names.length;
            } else if (this.#readonlyAttribute(frame.name, false, local)) {
              await this.#diagnostic(`${frame.name}: readonly variable\n`); read.status = 1; read.index = read.names.length;
            } else {
              const destination = Object.hasOwn(read.assignments, frame.name) ? read.assignments : state.variables;
              const value = this.#integerValue(frame, frame.name, read.values![read.index!]!);
              if (value === null) continue;
              this.#writeElement(destination, frame.name, frame.key!, value, associative ? 'associative' : 'indexed', amount => this.#patternWork(amount));
              read.index!++;
            }
            read.phase = 'assign'; state.frames.pop();
            if (read.index! < read.names.length) return { kind: 'before-read-assignment', sequence: ++this.#state.sequence, offset: command.offset, fd: read.fd };
            continue;
          }
          if (frame.phase === 'error') {
            await this.#diagnostic(joinValues([frame.evaluation!.error!.message, '\n'])); state.status = 1;
            const target = state.frames.findLastIndex(entry => (entry.kind === 'substitution' || entry.kind === 'subshell') && (entry.phase === 'body' || entry.phase === 'finish') || (entry.kind === 'pipeline' || entry.kind === 'background') || entry.kind === 'trap' && entry.signal === 'EXIT');
            state.frames.push({ kind: 'unwind', script: frame.script, list: frame.list, command: frame.command, phase: 'before', action: 'exit', status: 1, target, interrupt: 'arithmetic' });
            continue;
          }
          throw new Error('Invalid read destination continuation');
        }
        if (frame.kind === 'unset') {
          const local = frame.binding?.local, hidden = local === undefined ? undefined : state.frames[local];
          const variables = frame.name !== null && hidden && 'locals' in hidden ? { [frame.name]: Object.hasOwn(state.globalWrites, frame.name) ? state.globalWrites[frame.name]!.value : hidden.locals[frame.name]!.value ?? { kind: 'unset' as const } } : state.variables;
          if (frame.phase === 'finish') { state.frames.pop(); continue; }
          if (frame.phase === 'next') {
            if (frame.index === frame.args.length) {
              state.status = negate ? Number(frame.status === 0) : frame.status; frame.phase = 'finish';
              return this.#completed(frame);
            }
            let argument = frame.args[frame.index]!, literalName: string | undefined;
            if (frame.options && indexValue(argument, '-') === 0) {
              if (argument === '--') frame.options = false;
              else if (typeof argument !== 'string' || !argument.slice(1).length || [...argument.slice(1)].some(option => !'vfn'.includes(option)) || (frame.args.slice(0, frame.index).some(option => typeof option === 'string' && option.startsWith('-') && option.includes('v')) && argument.includes('f') || frame.mode === 'f' && argument.includes('v') || argument.includes('v') && argument.includes('f'))) {
                frame.status = await this.#unset(frame.args, frame.assignments); frame.index = frame.args.length; continue;
              } else frame.mode = argument.includes('f') || frame.mode === 'f' ? 'f' : argument.includes('n') || frame.mode === 'n' ? 'n' : 'v';
              frame.index++; delete frame.target; continue;
            }
            frame.options = false;
            if (frame.target === undefined && frame.mode !== 'n' && frame.mode !== 'f') {
              const bracket = indexValue(argument, '[');
              const name = bracket < 0 ? argument : sliceValue(argument, 0, bracket);
              if (typeof name === 'string' && identifier(name) && state.namerefs.includes(name) && !Object.hasOwn(frame.assignments, name)) {
                const target = await this.#resolveNameref(name, state.variables);
                if (bracket >= 0 && target !== null && this.#literalVariable(target)) literalName = target;
                frame.target = target === null || literalName !== undefined ? argument : bracket < 0 ? target : joinValues([target, sliceValue(argument, bracket)]);
              }
            }
            argument = frame.target ?? argument;
            if (frame.mode !== 'n' && frame.mode !== 'f' && frame.target !== undefined && indexValue(frame.args[frame.index]!, '[') < 0) {
              const bracket = indexValue(argument, '['), root = sliceValue(argument, 0, bracket);
              if (bracket > 0 && typeof root === 'string' && state.namerefs.includes(root) && !Object.hasOwn(frame.assignments, root)) {
                const selected = await this.#resolveNameref(root, state.variables);
                if (typeof selected === 'string' && identifier(selected)) frame.target = argument = joinValues([selected, sliceValue(argument, bracket)]);
                else { frame.index++; delete frame.target; continue; }
              }
            }
            if ((frame.target === 'BASH_SOURCE' || frame.target === 'BASH_LINENO') && !Object.hasOwn(frame.assignments, frame.target)) {
              await this.#diagnostic(joinValues(['unset: ', frame.args[frame.index]!, ': cannot unset\n']));
              frame.status = 1; frame.index++; delete frame.target; continue;
            }
            if (frame.mode === 'n' || frame.mode === 'f' || indexValue(argument, '[') < 0 || frame.target !== undefined && this.#literalVariable(argument)) {
              frame.status = await this.#unset([...(frame.mode ? ['-' + frame.mode] : []), '--', argument], frame.assignments) || frame.status;
              frame.index++; delete frame.target; continue;
            }
            const target = await this.#builtinReference(argument);
            if (!target) {
              frame.status = await this.#unset([...(frame.mode ? ['-' + frame.mode] : []), '--', argument], frame.assignments) || frame.status;
              frame.index++; delete frame.target; continue;
            }
            const { reference } = target, name = literalName ?? target.name;
            if ((name === 'BASH_ARGC' || name === 'BASH_ARGV' || name === 'BASH_SOURCE' || name === 'BASH_LINENO') && !(frame.target !== undefined && indexValue(frame.args[frame.index]!, '[') < 0)) {
              const supplied = frame.args[frame.index]!, bracket = indexValue(supplied, '[');
              await this.#diagnostic(joinValues(['unset: ', bracket < 0 ? supplied : sliceValue(supplied, 0, bracket), ': cannot unset\n']));
              frame.status = 1; frame.index++; delete frame.target; continue;
            }
            const local = state.namerefs.includes(name) ? state.frames.findIndex(entry => 'locals' in entry && Object.hasOwn(entry.locals, name) && !entry.locals[name]!.nameref) : -1;
            const hidden = state.frames[local], variable = hidden && 'locals' in hidden ? Object.hasOwn(state.globalWrites, name) ? state.globalWrites[name]!.value : hidden.locals[name]!.value ?? undefined : state.variables[name];
            if (!(frame.target !== undefined && indexValue(frame.args[frame.index]!, '[') < 0) && this.#readonlyAttribute(name, false, local < 0 ? undefined : local)) { await this.#diagnostic(joinValues(['unset: ', variableSpelling(name), ': cannot unset: readonly variable\n'])); frame.status = 1; frame.index++; delete frame.target; continue; }
            if (Object.hasOwn(frame.assignments, name) || variable === undefined) { frame.index++; delete frame.target; continue; }
            const parsed = this.#program[reference]!.lists[0]!.commands[0]!;
            if (parsed.kind !== 'simple') throw new Error('Invalid unset reference');
            const element = parsed.words[0]!.array!.elements[0]!;
            if (local >= 0) frame.binding = { local, name, target: name, reference: null, key: null, arrayKind: null, ready: true, unreadable: false };
            frame.reference = reference; frame.name = name; frame.phase = 'subscript';
            state.frames.push({ kind: 'word', phase: 'expand', script: frame.script, list: frame.list, command: frame.command,
              reference, word: 0, element: element.subscript!, part: 0, prefix: false, mode: 'scalar', redirect: false,
              fields: [], patterns: [], pattern: '', value: '', present: false, whitespace: false });
            continue;
          }
          if (frame.phase === 'evaluate') {
            const variable = variables[frame.name!]!;
            const associative = isArrayVariable(variable) && variable.kind === 'associative';
            if (associative || frame.expression === '@' || frame.expression === '*') frame.key = frame.expression;
            else {
              if (!frame.evaluation) {
                frame.evaluation = this.#createArithmetic(frame.expression);
              }
              const event = await this.#advanceArithmetic(frame, frame.evaluation);
              if (event.kind === 'write') return { kind: 'before-arithmetic-assignment', sequence: ++this.#state.sequence, offset: command.offset, name: event.name, key: event.key, value: event.value };
              if (event.kind === 'select') return { kind: 'before-arithmetic-reference', sequence: ++this.#state.sequence, offset: command.offset, name: event.name, subscript: event.subscript };
              if (event.kind === 'error') {
                frame.phase = 'error'; return { kind: 'before-arithmetic-error', sequence: ++this.#state.sequence, offset: command.offset, message: frame.evaluation.error!.message };
              }
              let key = BigInt(frame.evaluation.value);
              if (key < 0n && (isArrayVariable(variable) || !(frame.target !== undefined && indexValue(frame.args[frame.index]!, '[') < 0))) {
                const elements = orderedElements(variable, amount => this.#patternWork(amount), this.#task);
                key += elements.length ? BigInt(elements.at(-1)![0] as string) + 1n : 0n;
              }
              frame.key = String(key);
            }
            frame.phase = 'remove';
            return { kind: 'before-unset-element', sequence: ++this.#state.sequence, offset: command.offset, name: frame.name!, key: frame.key };
          }
          if (frame.phase === 'remove') {
            const variable = variables[frame.name!], associative = isArrayVariable(variable) && variable.kind === 'associative';
            if (local !== undefined && !isArrayVariable(variable) && frame.key === '0') { delete frame.binding; continue; }
            if (variable !== undefined && !isArrayVariable(variable) && frame.key !== '0') {
              if (!(frame.target !== undefined && indexValue(frame.args[frame.index]!, '[') < 0)) { await this.#diagnostic(`unset: ${frame.name}: not an array variable\n`); frame.status = 1; }
            } else if (!frame.key!.length || !associative && typeof frame.key === 'string' && frame.key.startsWith('-')) {
              await this.#diagnostic(`unset: ${frame.name}: bad array subscript\n`); frame.status = 1;
            } else {
              removeElement(variables, frame.name!, frame.key!, amount => this.#patternWork(amount));
              if (!Object.hasOwn(variables, frame.name!)) {
                this.#setReadonly(frame.name!, false, local !== undefined);
                this.#setNameref(frame.name!, false, local !== undefined);
                this.#setTraced(frame.name!, false, local !== undefined);
                this.#setCase(frame.name!, null, local !== undefined);
              }
              if (local !== undefined) {
                this.#writeGlobal(frame.name!, variables[frame.name!] ?? { kind: 'unset' }, Object.hasOwn(variables, frame.name!) ? undefined : false);
                if (!Object.hasOwn(variables, frame.name!)) this.#setInteger(frame.name!, false, true);
              } else {
                if (!Object.hasOwn(state.variables, frame.name!)) this.#setInteger(frame.name!, false);
                if (frame.name === 'OPTIND') this.#syncGetopts();
                if (frame.name === 'GLOBIGNORE') this.#syncGlobIgnore();
                if (!Object.hasOwn(state.variables, frame.name!)) state.exported = state.exported.filter(name => name !== frame.name);
                if (!Object.hasOwn(state.variables, frame.name!) && state.frames.some(entry => 'locals' in entry && Object.hasOwn(entry.locals, frame.name!) && entry.locals[frame.name!]!.declared))
                  this.#writeVariable(state.variables, frame.name!, { kind: 'unset' }, amount => this.#patternWork(amount));
              }
            }
            frame.index++; delete frame.binding; delete frame.target; frame.reference = null; frame.name = null; frame.key = null; frame.expression = ''; frame.evaluation = null; frame.phase = 'next'; continue;
          }
          if (frame.phase === 'error') {
            await this.#diagnostic(joinValues([frame.evaluation!.error!.message, '\n'])); state.status = 1;
            const target = state.frames.findLastIndex(entry => (entry.kind === 'substitution' || entry.kind === 'subshell') && (entry.phase === 'body' || entry.phase === 'finish') || (entry.kind === 'pipeline' || entry.kind === 'background') || entry.kind === 'trap' && entry.signal === 'EXIT');
            state.frames.push({ kind: 'unwind', script: frame.script, list: frame.list, command: frame.command, phase: 'before', action: 'exit', status: 1, target, interrupt: 'arithmetic' }); continue;
          }
          throw new Error('Invalid unset continuation');
        }
        if (frame.kind === 'kill') {
          if (frame.phase === 'finish') { state.frames.pop(); continue; }
          const options = killOptions(frame.args);
          if ('error' in options) throw new Error('Invalid kill continuation');
          const operand = frame.args[frame.index]!;
          if (options.list) {
            const output = killListing(operand);
            if (output === null) { await this.#diagnostic(joinValues(['kill: ', operand, ': invalid signal specification\n'])); frame.status = 1; }
            else if (output) {
              this.#patternWork(output.length);
              try { await this.#write(1, valueBytes(output)); }
              catch (reason) {
                if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason;
                await this.#diagnostic('kill: write error: bad file descriptor\n'); frame.status = 1;
              }
            }
          } else {
            if (frame.phase === 'select') {
              let groupTargets = false, broadcast = false;
              this.#patternWork(operand.length + Object.keys(this.#state.tasks).length + 1);
              if (indexValue(operand, '%') === 0) {
                const { job, ambiguous } = this.#selectJob(operand, state);
                if (!job || ambiguous) await this.#diagnostic(joinValues(['kill: ', operand, ambiguous ? ': ambiguous job spec\n' : ': no such job\n']));
                else if (job.status !== null) await this.#diagnostic(joinValues(['kill: ', operand, ': no such process\n']));
                else {
                  groupTargets = job.controlled;
                  frame.selected = (job.controlled ? [...this.#jobGroup(job.id)] : [job.id]).flatMap(id => {
                  const processes = this.#ownedJob(id)?.job.processes;
                  return processes ? processes.filter(process => process.status === null).map(process => process.id) : [id];
                  });
                }
              } else {
                const number = killNumber(operand);
                if (number === null) await this.#diagnostic(joinValues(['kill: ', operand, ': arguments must be process or job IDs\n']));
                else {
                  if (number > 0) frame.selected = [String(number)];
                  else {
                    groupTargets = true; broadcast = number === -1;
                    const task = this.#state.tasks[this.#taskId], scope = task?.frames[task.scope];
                    let group = number === 0 ? scope && (scope.kind === 'background' || scope.kind === 'pipeline') ? scope.group : '0' : number === -2 ? '0' : String(-number);
                    // A job's public process-group ID is the first stage; its coordinator is internal.
                    for (const id of Object.keys(this.#state.tasks)) {
                      const job = this.#ownedJob(id)?.job;
                      if (job?.controlled && job.processes?.[0]?.id === group) { group = id; break; }
                    }
                    frame.selected = number === -1 ? ['0', ...Object.keys(this.#state.tasks)] : [...this.#jobGroup(group)].filter(id => {
                      if (id === '0') return group === '0';
                      const task = this.#state.tasks[id], scope = task?.frames[task.scope];
                      return (scope?.kind === 'background' || scope?.kind === 'pipeline') && scope.group === group;
                    });
                    frame.selected = frame.selected.flatMap(id => {
                      const job = this.#ownedJob(id)?.job;
                      return job?.processes ? job.processes.filter(process => process.status === null).map(process => process.id) : [id];
                    });
                    frame.selected = [...new Set(frame.selected)];
                  }
                  frame.selected = frame.selected.filter(id => [...this.#processEnvironments()].some(entry => entry.environment.processId === id || groupTargets && entry.taskId === id) ||
                    Object.keys(this.#state.tasks).some(owner => this.#ownedJob(owner)?.job.processes?.some(process => process.id === id && process.status === null)));
                  if (!frame.selected.length) await this.#diagnostic(`kill: (${number}) - No such process\n`);
                }
              }
              // Children receive their signal before an owner can unwind them; self comes last.
              if (groupTargets) frame.selected = frame.selected.flatMap(id => {
                const entries = [...this.#processEnvironments()].filter(entry => entry.taskId === id);
                return entries.length ? entries.map(entry => entry.environment.processId) : [id];
              });
              frame.selected = [...new Set(frame.selected.map(id => id === '0' ? '2' : id))].filter(id => !broadcast || id !== state.processId);
              frame.selected = frame.selected.filter(id => id !== state.processId).sort((left, right) => Number(right) - Number(left))
                .concat(frame.selected.includes(state.processId) ? [state.processId] : []);
              if (frame.selected.length) {
                frame.phase = 'deliver';
                return { kind: 'before-kill-delivery', sequence: ++this.#state.sequence, offset: command.offset, operand, signal: options.signal, target: frame.selected[0]! };
              }
            } else {
              const id = frame.selected[frame.cursor]!, target = [...this.#processEnvironments()].find(entry => entry.environment.processId === id);
              if (!target && Object.keys(this.#state.tasks).some(owner => this.#ownedJob(owner)?.job.processes?.some(process => process.id === id && process.status === null))) return;
              if (target) {
                if (options.signal !== 'EXIT') {
                  const queued = target.environment.signals.includes(options.signal), shell = target.environment.shellSignals.includes(options.signal);
                  if (target.environment === target.task) this.deliverSignal(options.signal, target.taskId);
                  else {
                    const environment = target.environment;
                    if (options.signal === 'CONT') environment.signals = environment.signals.filter(signal => !isStopSignal(signal));
                    else if (isStopSignal(options.signal)) environment.signals = environment.signals.filter(signal => signal !== 'CONT');
                    if (!environment.signals.includes(options.signal)) environment.signals.push(options.signal);
                    this.#notify();
                  }
                  const environment = target.environment;
                  environment.shellSignals = environment.shellSignals.filter(signal => environment.signals.includes(signal));
                  if ((!queued || shell) && !environment.shellSignals.includes(options.signal)) environment.shellSignals.push(options.signal);
                  const pending = [...environment.shellSignals].sort((left, right) => signalNumbers[left] - signalNumbers[right]);
                  let next = 0;
                  environment.signals = environment.signals.map(signal => environment.shellSignals.includes(signal) ? pending[next++]! : signal);
                  let active: Environment = target.task;
                  for (let index = target.task.frames.length - 1; index > (target.taskId === '0' ? -1 : this.#state.tasks[target.taskId]!.scope); index--) {
                    const owner = target.task.frames[index]!;
                    if ((owner.kind === 'subshell' || owner.kind === 'substitution') && (owner.phase === 'body' || owner.phase === 'finish')) active = owner.saved!;
                    else if (owner.kind === 'trap' && active === environment && owner.deferredSignals) {
                      if (environment.traps[options.signal]?.source) delete owner.deferredSignals;
                      else {
                        owner.deferredSignals = owner.deferredSignals.filter(signal => signal !== options.signal);
                        if (!owner.deferredSignals.length) delete owner.deferredSignals;
                      }
                    }
                  }
                }
                frame.status = 0;
              } else await this.#diagnostic(`kill: (${id}) - No such process\n`);
              frame.cursor++;
              if (frame.cursor < frame.selected.length) return { kind: 'before-kill-delivery', sequence: ++this.#state.sequence, offset: command.offset, operand, signal: options.signal, target: frame.selected[frame.cursor]! };
            }
          }
          frame.index++; frame.selected = []; frame.cursor = 0; frame.phase = 'select';
          if (frame.index < frame.args.length) return { kind: 'before-kill', sequence: ++this.#state.sequence, offset: command.offset, operand: frame.args[frame.index]! };
          frame.phase = 'finish'; state.status = negate ? Number(frame.status === 0) : frame.status;
          return this.#completed(frame);
        }
        if (frame.kind === 'signal-list') {
          if (frame.phase === 'finish') { state.frames.pop(); continue; }
          const signal = signalNames[frame.index]!;
          const separator = frame.index + 1 === signalNames.length ? '\t\n' : frame.index % 5 === 4 ? '\n' : '\t';
          const output = String(signalNumbers[signal]).padStart(2) + ') SIG' + signal + separator;
          this.#patternWork(output.length);
          try { await this.#write(1, new TextEncoder().encode(output)); }
          catch (reason) {
            if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason;
            await this.#diagnostic(frame.args[0] + ': write error: bad file descriptor\n'); frame.status = 1;
          }
          frame.index++;
          if (!frame.status && frame.index < signalNames.length) {
            const signal = signalNames[frame.index]!;
            return { kind: 'before-signal-list', sequence: ++this.#state.sequence, offset: command.offset, signal, number: signalNumbers[signal] };
          }
          state.status = negate ? Number(frame.status === 0) : frame.status; frame.phase = 'finish';
          return this.#completed(frame);
        }
        if (frame.kind === 'trap-command') {
          if (frame.phase === 'finish') { state.frames.pop(); continue; }
          const operand = (frame.names ?? frame.args)[frame.index]!;
          let signal: Signal | 'EXIT' | 'ERR' | 'RETURN' | 'DEBUG' | undefined;
          if (frame.action !== null) state.inheritedTraps = null;
          if (typeof operand === 'string') {
            try { signal = operand.toUpperCase() === 'DEBUG' ? 'DEBUG' : operand.toUpperCase() === 'ERR' ? 'ERR' : operand.toUpperCase() === 'RETURN' ? 'RETURN' : signalName(operand); }
            catch (reason) { if (!(reason instanceof SyntaxError)) throw reason; }
          }
          if (signal === undefined) {
            await this.#diagnostic(joinValues(['trap: ', operand, ': invalid signal specification\n'])); frame.status = 1;
          } else if (frame.action !== null) {
            if (frame.action === '-') delete state.traps[signal];
            else state.traps[signal] = { source: frame.action, script: frame.script, list: frame.list, command: frame.command };
          } else {
            const definition = (state.inheritedTraps ?? state.traps)[signal];
            if (definition) {
              this.#patternWork(definition.source.length + 1);
              const output = joinValues(['trap -- ', quoteLiteral(definition.source), ' ', signal === 'DEBUG' || signal === 'RETURN' || signal === 'ERR' || signal === 'EXIT' || signal === '32' || signal === '33' ? signal : 'SIG' + signal, '\n']);
              try { await this.#write(1, valueBytes(output)); }
              catch (reason) {
                if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason;
                await this.#diagnostic('trap: write error: bad file descriptor\n'); frame.status = 1;
              }
            }
          }
          frame.index++; delete frame.binding;
          if (frame.index < (frame.names ?? frame.args).length) {
            const event = { sequence: ++this.#state.sequence, offset: command.offset, signal: (frame.names ?? frame.args)[frame.index]! };
            return frame.action === null ? { kind: 'before-trap-list', ...event } : { kind: 'before-trap-change', ...event, action: frame.action };
          }
          state.status = negate ? Number(frame.status === 0) : frame.status; frame.phase = 'finish';
          return this.#completed(frame);
        }
        if (frame.kind === 'set') {
          if (frame.phase === 'finish') { state.frames.pop(); continue; }
          const action = frame.actions[frame.index]!;
          this.#patternWork(action.kind === 'status' ? 1 : action.kind !== 'positional' ? action.name.length + 1 : action.values.reduce((size, value) => size + value.length + 1, 0));
          if (action.kind !== 'listing') frame.status = 0;
          if (action.kind === 'positional') state.positional = [...action.values];
          else if (action.kind === 'listing') {
            const output = action.reusable ? 'set ' + (state[action.name] ? '-o ' : '+o ') + action.name + '\n'
              : action.name.padEnd(15) + '\t' + (state[action.name] ? 'on' : 'off') + '\n';
            this.#patternWork(output.length);
            try { await this.#write(1, valueBytes(output)); }
            catch (reason) {
              if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason;
              frame.status = 1;
            }
          } else if (action.kind === 'option') {
            if (!setOptionNames.some(name => name === action.name)) {
              await this.#diagnostic(joinValues(['set: ', action.name, ': invalid option name\n'])); frame.status = 2;
            } else {
              state[action.name as typeof setOptionNames[number]] = action.enabled;
              if (action.name === 'monitor') state.jobControl = action.enabled;
            }
          }
          frame.index++;
          if (frame.status !== 2 && frame.index < frame.actions.length) {
            const next = frame.actions[frame.index]!;
            if (next.kind === 'status') continue;
            return next.kind !== 'positional'
              ? { kind: 'before-shell-option', sequence: ++this.#state.sequence, offset: command.offset, name: next.name, action: next.kind === 'listing' ? 'query' : next.enabled ? 'set' : 'unset' }
              : { kind: 'before-positional-assignment', sequence: ++this.#state.sequence, offset: command.offset, args: [...next.values] };
          }
          if (frame.status === 1) await this.#diagnostic('set: write error: bad file descriptor\n');
          state.status = negate ? Number(frame.status === 0) : frame.status; frame.phase = 'finish';
          return this.#completed(frame);
        }
        if (frame.kind === 'shopt') {
          if (frame.phase === 'finish') { state.frames.pop(); continue; }
          const options = frame.options, name = options.names[frame.index]!;
          this.#patternWork(name.length + 1);
          if (!(options.setOptions ? setOptionNames : shoptNames).some(option => option === name)) {
            await this.#diagnostic(joinValues(['shopt: ', name, options.setOptions ? ': invalid option name\n' : ': invalid shell option name\n']));
            if (!options.setOptions || options.change === null) frame.status = 1;
          } else {
            const option = name as ShellOption;
            if (options.named && options.change !== null) {
              state[option] = options.change;
              if (option === 'monitor') state.jobControl = options.change;
              if (option === 'extdebug') { state.errtrace = state.functrace = options.change; if (options.change) this.#argumentStack(true); }
            }
            else {
              const enabled = state[option];
              if (options.named && !enabled) frame.status = 1;
              if (!options.quiet && (options.named || options.change === null || options.change === enabled)) {
                const output = options.reusable
                  ? (options.setOptions ? 'set ' + (enabled ? '-o ' : '+o ') : 'shopt ' + (enabled ? '-s ' : '-u ')) + option + '\n'
                  : option.padEnd(15) + '\t' + (enabled ? 'on' : 'off') + '\n';
                this.#patternWork(output.length);
                try { await this.#write(1, valueBytes(output)); }
                catch (reason) {
                  if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason;
                  await this.#diagnostic('shopt: write error: bad file descriptor\n'); frame.status = 1;
                }
              }
            }
          }
          frame.index++;
          if (frame.index < options.names.length) return { kind: 'before-shell-option', sequence: ++this.#state.sequence, offset: command.offset,
            name: options.names[frame.index]!, action: !options.named || options.change === null ? 'query' : options.change ? 'set' : 'unset' };
          state.status = negate ? Number(frame.status === 0) : frame.status; frame.phase = 'finish';
          return this.#completed(frame);
        }
        if ((frame.kind === 'declaration' || frame.kind === 'export') && frame.phase === 'compound-error') {
          await this.#diagnostic(joinValues([this.#program[frame.compound!]!.error!, '\n']));
          state.status = 1;
          const target = state.frames.findLastIndex(entry => (entry.kind === 'substitution' || entry.kind === 'subshell') && (entry.phase === 'body' || entry.phase === 'finish') || entry.kind === 'pipeline' || entry.kind === 'background' || entry.kind === 'trap' && entry.signal === 'EXIT');
          state.frames.push({ kind: 'unwind', script: frame.script, list: frame.list, command: frame.command, phase: 'before', action: 'exit', status: 1, target, interrupt: 'declaration', reference: frame.compound! }); continue;
        }
        if (frame.kind === 'export') {
          if (frame.phase === 'finish') { state.frames.pop(); continue; }
          if (frame.phase === 'compound') {
            const compiled = this.#program[frame.compound!]!.lists[0]!.commands[0]!;
            const assignment = compiled.kind === 'simple' ? compiled.words[0]!.assignment! : '';
            const name = assignment.endsWith('+') ? assignment.slice(0, -1) : assignment;
            this.#writeGlobal(name, this.#globalVariables()[name]!, !frame.remove);
            if (frame.binding?.local === undefined && frame.remove) state.exported = state.exported.filter(key => key !== name);
            else if (frame.binding?.local === undefined && !state.exported.includes(name)) state.exported.push(name);
            delete frame.compound; delete frame.pending; frame.phase = 'apply';
          } else if (frame.functions) {
            const name = (frame.names ?? frame.args)[frame.index]!;
            this.#patternWork(name.length + 1);
            const definition = this.#function(name);
            if (frame.names) {
              if (definition?.exported) {
                const output = joinValues([formatShell({ name, body: definition.body }, this.#program, amount => this.#patternWork(amount)), definition.readonly ? 'declare -frx ' : 'declare -fx ', name, '\n']);
                try { await this.#write(1, valueBytes(output)); }
                catch (reason) {
                  if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason;
                  await this.#diagnostic('export: write error: bad file descriptor\n'); frame.status = 1;
                }
              }
            } else if (!definition) {
              await this.#diagnostic(joinValues(['export: ', name, ': not a function\n'])); frame.status = 1;
            } else if (!frame.remove && (indexValue(name, '/') >= 0 || indexValue(name, '=') >= 0)) {
              await this.#diagnostic(joinValues(['export: ', name, ': cannot export\n'])); frame.status = 1;
            } else definition.exported = !frame.remove;
          } else if (frame.phase === 'listing') {
            const name = frame.names![frame.index]!;
            const value = typeof name === 'string' ? state.variables[name] : undefined;
            if (typeof name === 'string' && Object.hasOwn(state.variables, name) && state.exported.includes(name) &&
              (!frame.arrayKind || isArrayVariable(value) && value.kind === frame.arrayKind && (!frame.indexedSet || value.kind === 'indexed'))) {
              const variables = { ...state.variables, ...frame.assignments };
              const locale = readVariable(variables, 'LC_ALL', amount => this.#patternWork(amount), this.#task.namerefs, this.#task) || readVariable(variables, 'LC_CTYPE', amount => this.#patternWork(amount), this.#task.namerefs, this.#task) || readVariable(variables, 'LANG', amount => this.#patternWork(amount), this.#task.namerefs, this.#task);
              const output = formatDeclaration(name, state.variables[name]!, true, locale !== 'C' && locale !== 'POSIX', 'declaration', amount => this.#patternWork(amount), this.#integerAttribute(name), state.readonlyVariables.includes(name), state.namerefs.includes(name), state.tracedVariables.includes(name), this.#task, this.#caseAttribute(name));
              try { await this.#write(1, valueBytes(output)); }
              catch (reason) {
                if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason;
                await this.#diagnostic('export: write error: bad file descriptor\n'); frame.status = 1;
              }
            }
          } else {
            const argument = frame.args[frame.index]!, equals = indexValue(argument, '='), append = equals > 0 && sliceValue(argument, equals - 1, equals) === '+';
            let name = equals === -1 ? argument : sliceValue(argument, 0, append ? equals - 1 : equals);
            const referencePrefix = equals === -1 && typeof name === 'string' && state.namerefs.includes(name) && Object.hasOwn(frame.assignments, name) &&
              (frame.remove || !state.frames.some(entry => typeof name === 'string' && 'locals' in entry && Object.hasOwn(entry.locals, name) && !entry.locals[name]!.nameref));
            if (!referencePrefix) exportOperand: {
            if (typeof name === 'string' && identifier(name) && (state.namerefs.includes(name) || frame.binding)) {
              const binding = await this.#binding(frame, name, state.variables);
              if (binding === null) break exportOperand;
              if ('sequence' in binding) return binding;
              name = binding.name;
              if (binding.reference === null && binding.local === undefined && Object.hasOwn(frame.assignments, name)) {
                if (equals !== -1) this.#writeVariable(frame.assignments, name, joinValues([
                  append ? readVariable(frame.assignments, name, amount => this.#patternWork(amount), [], state) ?? '' : '', sliceValue(argument, equals + 1),
                ]), amount => this.#patternWork(amount));
                break exportOperand;
              }
              if (state.namerefs.includes(name) && binding.local === undefined && equals === -1 && !frame.remove) name = '';
            }
            if (typeof name !== 'string' || !identifier(name) && !this.#literalVariable(name)) {
              await this.#diagnostic(joinValues(['export: `', name, "': not a valid identifier\n"])); frame.status = 1;
            } else {
              const compound = frame.arrayKind !== null && equals !== -1 && sliceValue(argument, equals + 1, equals + 2) === '(' && sliceValue(argument, -1) === ')';
              const temporary = Object.hasOwn(frame.assignments, name), variables = compound || frame.binding?.local !== undefined ? this.#globalVariables() : state.variables, current = variables[name];
              if (equals !== -1 || temporary && !frame.remove) exportAssignment: {
                if (frame.binding?.unreadable) { frame.status = 1; break exportAssignment; }
                if (!frame.arrayKind && this.#readonlyAttribute(name, frame.binding?.local !== undefined)) {
                  await this.#diagnostic(joinValues([variableSpelling(name), ': readonly variable\n'])); frame.status = 1; break exportAssignment;
                }
                const arrayKind = frame.indexedSet ? 'indexed' : frame.arrayKind;
                if (arrayKind && equals !== -1) {
                  if (this.#readonlyAttribute(name, compound)) {
                    await this.#diagnostic(joinValues(['export: ', variableSpelling(name), ': readonly variable\n'])); frame.status = 1; break exportAssignment;
                  }
                  if (isArrayVariable(current) && current.kind !== arrayKind) {
                    await this.#diagnostic(`export: ${name}: cannot convert ${current.kind} to ${arrayKind} array\n`); frame.status = 1; break exportAssignment;
                  }
                  if (!isArrayVariable(current)) {
                    const value: Variable = { kind: arrayKind, elements: orderedElements(current, amount => this.#patternWork(amount), this.#task) };
                    if (compound) this.#writeGlobal(name, value);
                    else this.#writeVariable(state.variables, name, value, amount => this.#patternWork(amount));
                  }
                }
                const operand = equals === -1 ? '' : sliceValue(argument, equals + 1);
                const selected = (compound ? this.#globalVariables() : state.variables)[name];
                if (compound && isArrayVariable(selected) && sliceValue(operand, 0, 1) === '(' && sliceValue(operand, -1) === ')' && frame.binding?.key == null) {
                  frame.compound = this.#compile(joinValues([name, append ? '+=' : '=', operand]), 'compound');
                  const event = this.#startCompound(frame, selected.kind);
                  if (event) return event; continue;
                }
                const assigned = equals === -1 ? frame.assignments[name]! : sliceValue(argument, equals + 1);
                if (frame.binding?.local !== undefined && equals !== -1 && !temporary && !frame.integer) await this.#diagnostic(`warning: ${name}: circular name reference\n`);
                if (!frame.retaining && temporary && !frame.remove && equals !== -1) {
                  if (frame.binding?.local !== undefined) await this.#diagnostic(`warning: ${name}: circular name reference\n`);
                  Object.defineProperty(frame.assignments, name, { value: assigned, writable: true, enumerable: true, configurable: true });
                  if ((typeof assigned === 'string' || Array.isArray(assigned)) && this.#integerAttribute(name, frame.binding?.local !== undefined)) frame.retaining = { value: assigned, remaining: 2 };
                }
                const value = typeof assigned !== 'string' && !Array.isArray(assigned) ? assigned : this.#integerValue(frame, name, frame.retaining?.value ?? assigned,
                  append && (!temporary || frame.remove) ? frame.binding?.key !== undefined && frame.binding.key !== null
                    ? isArrayVariable(current) ? readElement(current, frame.binding.key, amount => this.#patternWork(amount)) ?? '' : frame.binding.key === '0' ? readVariable(variables, name, amount => this.#patternWork(amount), [], this.#task) ?? '' : ''
                    : current !== undefined && typeof current === 'object' && !Array.isArray(current) && (current.kind === 'random' || current.kind === 'srandom' || (current.kind === 'seconds' || current.kind === 'epoch-seconds' || current.kind === 'epoch-realtime')) ? current.value ?? '' : readVariable(variables, name, amount => this.#patternWork(amount), [], this.#task) ?? '' : undefined);
                if (value === null) continue;
                if (state.namerefs.includes(name) && frame.binding?.local === undefined && (typeof value === 'string' || Array.isArray(value)) && !identifier(value) && !this.#compileReference(value)) {
                  await this.#diagnostic(joinValues(['export: `', value, "': not a valid identifier\nexport: `': not a valid identifier\n"])); frame.status = 1; break exportOperand;
                }
                if (frame.binding?.key !== undefined && frame.binding.key !== null) this.#writeElement(state.variables, name, frame.binding.key, value as Value, frame.binding.arrayKind!, amount => this.#patternWork(amount));
                else this.#writeVariable(state.variables, name, value, amount => this.#patternWork(amount));
                if (frame.retaining) {
                  if (--frame.retaining.remaining > 0) {
                    frame.retaining.value = readVariable(frame.assignments, name, amount => this.#patternWork(amount), [], state) ?? '';
                    continue;
                  }
                  delete frame.retaining;
                }
              }
              if (!frame.binding || frame.binding.reference === null) {
                if (frame.binding?.local !== undefined) {
                  const value = this.#globalVariables()[name];
                  if (value === undefined && !frame.remove) await this.#diagnostic(`warning: ${name}: circular name reference\n`);
                  if (value !== undefined || !frame.remove) this.#writeGlobal(name, value ?? { kind: 'unset' }, frame.remove && temporary ? undefined : !frame.remove);
                  break exportOperand;
                }
                if (!frame.remove && !Object.hasOwn(state.variables, name)) this.#writeVariable(state.variables, name, { kind: 'unset' }, amount => this.#patternWork(amount));
                if (!frame.remove) readVariable(state.variables, name, amount => this.#patternWork(amount), [], this.#task);
                if (frame.remove) {
                  if (!temporary) state.exported = state.exported.filter(key => key !== name);
                } else if (!state.exported.includes(name)) state.exported.push(name);
              }
            }
            if (!frame.remove && frame.binding && frame.binding.reference !== null) await this.#diagnostic(joinValues(['export: `', frame.binding.target, "': not a valid identifier\n"]));
            }
          }
          frame.index++; delete frame.binding;
          if (frame.index < (frame.names ?? frame.args).length) return { kind: frame.names ? 'before-declaration-list' : 'before-declaration',
            sequence: ++this.#state.sequence, offset: command.offset, name: 'export', argument: (frame.names ?? frame.args)[frame.index]! };
          state.status = negate ? Number(frame.status === 0) : frame.status; frame.phase = 'finish';
          return this.#completed(frame);
        }
        if (frame.kind === 'declaration') {
          const builtin = valueString(frame.args[0]!);
          const optionScope = builtin === 'local' ? this.#localOptionScope() : state.frames.findLast(entry => 'localOptions' in entry);
          const optionBinding = optionScope && 'localOptions' in optionScope ? optionScope.localOptions : undefined;
          if (frame.phase === 'finish') { state.frames.pop(); continue; }
          if (frame.phase === 'error') {
            await this.#diagnostic(`${builtin}: cannot convert array type\n`); state.status = 1;
            const target = state.frames.findLastIndex(entry => (entry.kind === 'substitution' || entry.kind === 'subshell') && (entry.phase === 'body' || entry.phase === 'finish') || (entry.kind === 'pipeline' || entry.kind === 'background') || entry.kind === 'trap' && entry.signal === 'EXIT');
            state.frames.push({ kind: 'unwind', script: frame.script, list: frame.list, command: frame.command, phase: 'before', action: 'exit', status: 1, target, interrupt: 'declaration' }); continue;
          }
          if (frame.phase === 'listing') {
            const { name: spelling, format } = frame.names![frame.index]!;
            const functions = format === 'function' || format === 'function-attributes' || format === 'function-name' || format === 'function-declaration';
            const name = functions ? spelling : variableKey(spelling);
            const variables = builtin === 'set' ? state.variables : { ...state.variables, ...frame.assignments };
            const locals = this.#inheritedLocals(state.frames.length - 2);
            const definition = functions ? this.#function(name) : undefined;
            const found = functions ? definition !== undefined : name === '-' ? optionBinding !== undefined : typeof name === 'string' && (identifier(name) || this.#literalVariable(name)) && Object.hasOwn(variables, name) &&
              (builtin !== 'local' || !Object.hasOwn(frame.assignments, name) && Object.hasOwn(locals, name) && locals[name]!.declared);
            if (functions && builtin !== 'readonly' && frame.args.some(argument => equalValues(argument, name)) && indexValue(name, '=') >= 0) {
              await this.#diagnostic(`${builtin}: cannot use -f to make functions\n`); frame.status = 1;
            } else if (!found) {
              if (!functions || format === 'function-attributes' || format === 'function-declaration') await this.#diagnostic(joinValues([builtin, ': ', spelling, ': not found\n'])); frame.status = 1;
            } else {
              const localeVariables = builtin === 'set' ? { ...variables, ...frame.assignments } : variables;
              const locale = readVariable(localeVariables, 'LC_ALL', amount => this.#patternWork(amount), this.#task.namerefs, this.#task) || readVariable(localeVariables, 'LC_CTYPE', amount => this.#patternWork(amount), this.#task.namerefs, this.#task) || readVariable(localeVariables, 'LANG', amount => this.#patternWork(amount), this.#task.namerefs, this.#task);
              let functionLocation: Value = '';
              if (format === 'function-name' && state.extdebug && definition) {
                let line = 1;
                for (const script of this.#program) for (const list of script.lists) for (const command of list.commands) {
                  this.#patternWork(1);
                  if (command.kind === 'function' && command.body === definition.body) line = command.line;
                }
                functionLocation = joinValues([' ', String(line), ' ', this.#state.sources.findLast(entry => entry.script <= definition.body)?.filename ?? 'environment']);
              }
              const output = name === '-' && !functions ? frame.args.includes('-') ? 'declare -- -\n' : 'local -\n'
                : format === 'function' || format === 'function-attributes' ? joinValues([formatShell({ name, body: definition!.body }, this.#program, amount => this.#patternWork(amount)),
                  format === 'function-attributes' && (definition!.exported || definition!.readonly || definition!.traced || definition!.caseAttribute) ? joinValues(['declare -f' + (definition!.readonly ? 'r' : '') + (definition!.traced ? 't' : '') + (definition!.exported ? 'x' : '') + (definition!.caseAttribute ?? '') + ' ', name, '\n']) : ''])
                : format === 'function-name' ? joinValues([name, functionLocation, '\n']) : format === 'function-declaration' ? joinValues(['declare -f' + (definition!.readonly ? 'r' : '') + (definition!.traced ? 't' : '') + (definition!.exported ? 'x' : '') + (definition!.caseAttribute ?? '') + ' ', name, '\n'])
                : typeof name === 'string' ? formatDeclaration(variableSpelling(name), variables[name]!, state.exported.includes(name) || Object.hasOwn(frame.assignments, name), locale !== 'C' && locale !== 'POSIX', format, amount => this.#patternWork(amount), this.#integerAttribute(name) && !Object.hasOwn(frame.assignments, name), state.readonlyVariables.includes(name), state.namerefs.includes(name), state.tracedVariables.includes(name) && !Object.hasOwn(frame.assignments, name), this.#task, Object.hasOwn(frame.assignments, name) ? null : this.#caseAttribute(name)) : '';
              try { await this.#write(1, valueBytes(output)); }
              catch (reason) {
                if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason;
                await this.#diagnostic(`${builtin}: write error: bad file descriptor\n`); frame.status = 1;
              }
            }
            frame.index++;
            if (frame.index < frame.names!.length) return { kind: 'before-declaration-list', sequence: ++this.#state.sequence, offset: command.offset, name: builtin, argument: frame.names![frame.index]!.name };
            state.status = negate ? Number(frame.status === 0) : frame.status; frame.phase = 'finish';
            return this.#completed(frame);
          }
          if (frame.phase === 'next') {
            delete frame.binding; delete frame.visible; delete frame.reference; delete frame.compound; delete frame.retaining; delete frame.integer; delete frame.namerefRemoval;
            const options = frame.options;
            let indexed = false, associative = false;
            while (frame.options && frame.index < frame.args.length) {
              const argument = frame.args[frame.index]!;
              if (argument === '--') { frame.options = false; frame.index++; break; }
              if (indexValue(argument, '-') !== 0 && (builtin === 'readonly' || indexValue(argument, '+') !== 0) || argument === '-' || argument === '+') break;
              if (typeof argument !== 'string') throw new SyntaxError(`Unsupported ${builtin} attribute`);
              for (const option of argument.slice(1)) {
                if (option === 'x') { if (argument[0] === '-') frame.exportSet = true; else frame.exportUnset = true; }
                else if (option === 't' && builtin !== 'readonly') { if (argument[0] === '-') frame.traceSet = true; else frame.traceUnset = true; }
                else if ((option === 'l' || option === 'u' || option === 'c') && builtin !== 'readonly') { if (argument[0] === '-') frame.caseSet |= option === 'l' ? 1 : option === 'u' ? 2 : 4; else frame.caseUnset |= option === 'l' ? 1 : option === 'u' ? 2 : 4; }
                else if (option === 'I' && builtin !== 'readonly') frame.inherit = true;
                else if (option === 'i') { if (argument[0] === '-') frame.integerSet = true; else frame.integerUnset = true; }
                else if (option === 'n') { if (builtin === 'readonly') frame.readonlyUnset = true; else if (argument[0] === '-') frame.namerefSet = true; else frame.namerefUnset = true; }
                else if (option === 'r') { if (argument[0] === '-') frame.readonlySet = true; else frame.readonlyUnset = true; }
                else if (argument[0] === '+' && option === 'a') frame.indexedUnset = true;
                else if (argument[0] === '+' && option === 'A') frame.associativeUnset = true;
                else if (argument[0] === '+' && option !== 'g' && option !== 'p' && option !== 'f' && option !== 'F') throw new SyntaxError(`Unsupported ${builtin} attribute`);
                else if (option === 'a') { frame.indexedSet = true; if (frame.arrayKind !== 'associative') frame.arrayKind = 'indexed'; indexed = true; }
                else if (option === 'A') { frame.arrayKind = 'associative'; associative = true; }
                else if (option === 'p' && builtin !== 'readonly') frame.listing = true;
                else if (option === 'p') continue;
                else if (option === 'f' || option === 'F') { if (argument[0] === '+') frame.functionUnset = true; else frame.functionMode = option === 'F' || frame.functionMode === 'names' ? 'names' : 'body'; }
                else if (option === 'g') { if (argument[0] === '-') { frame.local = false; frame.global = true; } }
                else throw new SyntaxError(`Unsupported ${builtin} attribute`);
              }
              frame.index++;
            }
            if (frame.functionMode && !frame.listing && builtin !== 'readonly' && frame.index < frame.args.length && (frame.namerefSet || frame.integerSet || frame.arrayKind)) {
              const option = frame.namerefSet ? 'n' : frame.integerSet ? 'i' : associative ? 'A' : 'a';
              await this.#diagnostic(`${builtin}: -${option}: invalid option\n`);
              frame.status = 1; state.status = negate ? 0 : 1; frame.phase = 'finish'; frame.index = frame.args.length; frame.options = false;
              return this.#completed(frame);
            }
            if (frame.functionMode && !frame.listing && (frame.caseSet || frame.caseUnset || frame.traceSet || frame.traceUnset || frame.exportSet || frame.exportUnset || frame.integerSet || frame.integerUnset || frame.readonlySet || frame.readonlyUnset || frame.namerefUnset || frame.indexedUnset || frame.associativeUnset || frame.functionUnset) && frame.index < frame.args.length) {
              frame.options = false; frame.phase = 'function';
              return { kind: 'before-declaration', sequence: ++this.#state.sequence, offset: command.offset, name: builtin, argument: frame.args[frame.index]! };
            }
            if (frame.listing || frame.functionMode || options && frame.index === frame.args.length) {
              const bare = !frame.listing && !frame.arrayKind && !frame.exportSet && !frame.integerSet && !frame.readonlySet && !frame.namerefSet && !frame.traceSet && !frame.caseSet && !frame.functionMode && builtin !== 'local';
              const format = frame.functionMode === 'body' ? frame.listing || frame.index === frame.args.length ? 'function-attributes' : 'function' : frame.functionMode === 'names' ? frame.listing || frame.index === frame.args.length ? 'function-declaration' : 'function-name' : 'declaration';
              if (builtin === 'local' && !state.frames.some(entry => entry.kind === 'call')) {
                await this.#diagnostic('local: can only be used in a function\n'); frame.status = 1; frame.names = [];
              } else if (frame.index < frame.args.length) frame.names = frame.args.slice(frame.index).map(name => ({ name, format }));
              else {
                const variables = builtin === 'set' ? state.variables : { ...state.variables, ...frame.assignments }, locals = this.#inheritedLocals(state.frames.length - 2);
                const sort = (left: Value, right: Value): number => { this.#patternWork(left.length + right.length + 1); return compareValues(left, right); };
                frame.names = frame.functionMode ? [] : Object.keys(variables).filter(name => {
                  this.#patternWork(name.length + 1);
                  if (!identifier(name) && !this.#literalVariable(name)) return false;
                  const value = variables[name]!;
                  if (bare && typeof value === 'object' && !Array.isArray(value) && (value.kind === 'unset' || value.kind === 'random' && value.value === '' || (value.kind === 'srandom' || value.kind === 'epoch-seconds' || value.kind === 'epoch-realtime') && value.value === undefined || isArrayVariable(value) && value.unassigned)) return false;
                  return builtin === 'local' ? !Object.hasOwn(frame.assignments, name) && Object.hasOwn(locals, name) && locals[name]!.declared
                    : (!indexed || isArrayVariable(value) && value.kind === 'indexed') && (!associative || isArrayVariable(value) && value.kind === 'associative') &&
                      (!frame.readonlySet && !frame.integerSet && !frame.exportSet && !frame.namerefSet && !frame.traceSet && !frame.caseSet || frame.traceSet && state.tracedVariables.includes(name) || frame.caseSet && (frame.caseSet & caseAttributes.indexOf(this.#caseAttribute(name) ?? null)) !== 0 || frame.namerefSet && state.namerefs.includes(name) || frame.readonlySet && state.readonlyVariables.includes(name) || frame.integerSet && this.#integerAttribute(name) || frame.exportSet && (state.exported.includes(name) || Object.hasOwn(frame.assignments, name)));
                }).map(variableSpelling).sort(sort).map(name => ({ name, format: bare ? 'assignment' : 'declaration' }));
                if (optionBinding && !bare && !frame.functionMode && (builtin === 'local' || !frame.arrayKind && !frame.exportSet && !frame.integerSet && !frame.integerUnset && !frame.readonlySet && !frame.namerefSet && !frame.traceSet && !frame.caseSet)) frame.names.unshift({ name: '-', format: 'declaration' });
                if (builtin !== 'local' && (bare || frame.functionMode && ((!frame.integerSet && !frame.arrayKind && !frame.namerefSet) || frame.exportSet || frame.readonlySet))) for (const { name, exported, readonly, traced, caseAttribute } of [...state.functions].sort((a, b) => sort(a.name, b.name))) {
                  this.#patternWork(name.length + 1);
                  if (frame.functionMode && (frame.caseSet || frame.traceSet || frame.exportSet || frame.readonlySet) && !(frame.caseSet && (frame.caseSet & caseAttributes.indexOf(caseAttribute ?? null)) !== 0 || frame.traceSet && traced || frame.exportSet && exported || frame.readonlySet && readonly)) continue;
                  frame.names.push({ name, format: bare ? 'function' : format });
                }
              }
              frame.listing = true; frame.options = false; frame.index = 0;
              if (frame.names.length) {
                frame.phase = 'listing';
                return { kind: 'before-declaration-list', sequence: ++this.#state.sequence, offset: command.offset, name: builtin, argument: frame.names[0]!.name };
              }
            }
            if (frame.names !== null || frame.index === frame.args.length) {
              state.status = negate ? Number(frame.status === 0) : frame.status; frame.phase = 'finish';
              return this.#completed(frame);
            }
            frame.options = false; frame.phase = 'apply';
            return { kind: 'before-declaration', sequence: ++this.#state.sequence, offset: command.offset, name: builtin, argument: frame.args[frame.index]! };
          }
          if (frame.phase === 'function') {
            const name = frame.args[frame.index]!, definition = this.#function(name);
            this.#patternWork(name.length + 1);
            if (frame.integerSet) {
              await this.#diagnostic(`${builtin}: -i: invalid option\n`); frame.status = 1;
            } else if (builtin !== 'readonly' && indexValue(name, '=') >= 0) {
              await this.#diagnostic(`${builtin}: cannot use -f to make functions\n`); frame.status = 1;
            } else if (!definition) {
              if (builtin === 'readonly') await this.#diagnostic(joinValues(['readonly: ', name, ': not a function\n']));
              frame.status = 1;
            }
            else if (builtin !== 'readonly' && frame.readonlyUnset && definition.readonly) {
              await this.#diagnostic(joinValues([builtin, ': ', name, ': readonly function\n'])); frame.status = 1;
            } else {
              if (frame.caseSet || frame.caseUnset) {
                const selected = (caseAttributes.indexOf(definition.caseAttribute ?? null) | frame.caseSet) & ~frame.caseUnset & ~(frame.caseSet & 1 ? 6 : 0) & ~(frame.caseSet & 2 ? 5 : 0) & ~(frame.caseSet & 4 ? 3 : 0);
                if (selected === 1 || selected === 2 || selected === 4) definition.caseAttribute = selected === 1 ? 'l' : selected === 2 ? 'u' : 'c'; else delete definition.caseAttribute;
              }
              if (frame.traceUnset) definition.traced = false; else if (frame.traceSet) definition.traced = true;
              if (frame.readonlySet && !frame.readonlyUnset) definition.readonly = true;
              if (frame.exportUnset) definition.exported = false;
              else if (frame.exportSet) definition.exported = true;
            }
            frame.index++;
            if (frame.index < frame.args.length) return { kind: 'before-declaration', sequence: ++this.#state.sequence, offset: command.offset, name: builtin, argument: frame.args[frame.index]! };
            state.status = negate ? Number(frame.status === 0) : frame.status; frame.phase = 'finish';
            return this.#completed(frame);
          }
          if (frame.phase !== 'apply') throw new Error('Invalid declaration continuation');
          let compound = frame.arrays.find(entry => entry.argument === frame.index);
          if (!compound && builtin !== 'readonly') {
            const argument = frame.args[frame.index]!, bracket = indexValue(argument, '['), name = sliceValue(argument, 0, bracket);
            const operand = identifier(name) ? expandedElement(argument, name as string) : null;
            if (operand) {
              const target = this.#compileReference(joinValues([name, '[', operand.key, ']']));
              if (target) {
                frame.reference = target.reference;
                compound = { argument: frame.index, word: 0, key: operand.key, value: operand.value, append: operand.append };
                if (sliceValue(operand.value, 0, 1) === '(' && sliceValue(operand.value, -1) === ')')
                  await this.#diagnostic(joinValues(['warning: ', argument, ': quoted compound array assignment deprecated\n']));
              }
            }
          }
          if (compound && compound.key !== null && compound.value !== null) {
            if (builtin === 'readonly') {
              const argument = frame.args[frame.index]!, equals = indexValue(argument, '=');
              await this.#diagnostic(joinValues(["readonly: `", sliceValue(argument, 0, sliceValue(argument, equals - 1, equals) === '+' ? equals - 1 : equals), "': not a valid identifier\n"]));
              frame.status = 1; frame.index++; frame.phase = 'next'; continue;
            }
            frame.word = compound.word; frame.phase = 'array';
            const word = wordAt(frame.reference === undefined ? command : this.#program[frame.reference]!.lists[0]!.commands[0]!, frame.word, false)!, name = word.assignment!.endsWith('+') ? word.assignment!.slice(0, -1) : word.assignment!;
            if (frame.namerefSet) {
              await this.#diagnostic(joinValues([builtin, ': ', word.array!.label, ': reference variable cannot be an array\n']));
              frame.status = 1; frame.index++; frame.phase = 'next'; continue;
            }
            if (this.#readonlyAttribute(name, frame.global) && (!frame.local || !state.frames.some(entry => 'locals' in entry && entry.locals[name]?.declared) || Object.hasOwn(this.#inheritedLocals(state.frames.length - 2), name))) {
              await this.#diagnostic(joinValues([builtin, ': ', variableSpelling(name), ': readonly variable\n'])); frame.status = 1; frame.index++; frame.phase = 'next'; continue;
            }
            const current = !frame.global && Object.hasOwn(frame.assignments, name) ? frame.assignments[name] : Object.hasOwn(state.variables, name) ? state.variables[name] : undefined;
            if (frame.reference === undefined && !frame.local && !frame.global && frame.arrayKind !== 'associative' && Object.hasOwn(frame.assignments, name) &&
              isArrayVariable(state.variables[name]) && state.variables[name].kind === 'associative') {
              await this.#diagnostic(`${builtin}: ${name}: cannot convert array type\n`);
              frame.status = 1; frame.index++; frame.phase = 'next'; continue;
            }
            if (frame.global) {
              const variables = this.#globalVariables(), previous = Object.hasOwn(variables, name) ? variables[name] : undefined;
              const kind = frame.arrayKind ?? (isArrayVariable(previous) ? previous.kind : 'indexed');
              if (isArrayVariable(previous) && previous.kind !== kind) {
                await this.#diagnostic(`${builtin}: ${name}: cannot convert array type\n`);
                frame.status = 1; frame.index++; frame.phase = 'next'; continue;
              }
              if (!isArrayVariable(previous)) this.#writeGlobal(name, { kind,
                elements: orderedElements(previous, amount => this.#patternWork(amount), this.#task),
                ...(kind === 'associative' && previous !== undefined ? { buckets: 128 } : {}) });
            }
            if (frame.global) this.#declarationExport(frame, name);
            if (!frame.global && frame.arrayKind && isArrayVariable(current) && current.kind !== frame.arrayKind &&
              (!frame.local || Object.hasOwn(this.#inheritedLocals(state.frames.length - 2), name))) {
              await this.#diagnostic(`${builtin}: ${name}: cannot convert ${current.kind} to ${frame.arrayKind} array\n`);
              frame.status = 1; frame.index++; frame.phase = 'next'; continue;
            }
            state.frames.push({ kind: 'array-assignment', script: frame.script, list: frame.list, command: frame.command, word: frame.word,
              ...(frame.reference === undefined ? {} : { reference: frame.reference }), phase: 'reset', arrayKind: null, values: [[compound.value]], keys: [], index: 0, field: 0, next: '0', key: null, expression: '', evaluation: null });
            continue;
          }
          const argument = frame.args[frame.index]!, equals = indexValue(argument, '='), append = equals > 0 && sliceValue(argument, equals - 1, equals) === '+';
          let name = equals === -1 ? argument : sliceValue(argument, 0, append ? equals - 1 : equals);
          const bareReference = equals === -1 && builtin !== 'readonly' && !identifier(name) ? this.#compileReference(name) : null;
          if (bareReference) name = bareReference.name;
          const arrayKind = builtin === 'readonly' && equals === -1 ? null : builtin === 'readonly' && frame.indexedSet ? 'indexed' : frame.arrayKind ?? (bareReference ? 'indexed' : null);
          const declaredName = name;
          const special = typeof name === 'string' ? state.variables[name] : undefined;
          if (isArrayVariable(special) && special.callStack && frame.local) {
            await this.#diagnostic(`${builtin}: ${name}: variable may not be assigned value\n`);
            frame.status = 1; frame.index++; frame.phase = 'next'; continue;
          }
          if (argument === '-' && builtin === 'local') {
            const scope = this.#localOptionScope();
            if (!scope || !state.frames.some(entry => entry.kind === 'call')) {
              await this.#diagnostic('local: can only be used in a function\n'); frame.status = 1;
            } else scope.localOptions = { allexport: state.allexport, braceexpand: state.braceexpand, functrace: state.functrace, errtrace: state.errtrace, errexit: state.errexit, noclobber: state.noclobber,
              noglob: state.noglob, nounset: state.nounset, physical: state.physical, pipefail: state.pipefail, monitor: state.monitor, notify: state.notify, inherit_errexit: state.inherit_errexit };
          } else if (builtin !== 'readonly' && equals >= 0 && typeof name === 'string' && name.endsWith('[]') && identifier(name.slice(0, -2))) {
            await this.#diagnostic(`${name}: bad array subscript\n`); frame.status = 1;
          } else if (typeof name !== 'string' || !identifier(name)) {
            await this.#diagnostic(joinValues([builtin, ': `', name, "': not a valid identifier\n"])); frame.status = 1;
          } else {
            if (bareReference && frame.namerefSet) {
              await this.#diagnostic(joinValues([builtin, ': ', argument, ': reference variable cannot be an array\n']));
              frame.status = 1; frame.index++; frame.phase = 'next'; continue;
            }
            let referenceRoot: string | undefined;
            if (frame.namerefSet && equals !== -1 && !frame.integer && !frame.retaining && !frame.visible) {
              const target = sliceValue(argument, equals + 1);
              if (target.length) {
                referenceRoot = typeof target === 'string' && identifier(target) ? target : this.#compileReference(target)?.name;
                if (referenceRoot === undefined || referenceRoot === name && !frame.local) {
                  await this.#diagnostic(referenceRoot === name ? `${builtin}: ${name}: nameref variable self references not allowed\n` : joinValues([builtin, ': `', target, "': invalid variable name for name reference\n"]));
                  frame.status = 1; frame.index++; frame.phase = 'next'; continue;
                }
                if (referenceRoot === name) await this.#diagnostic(`${builtin}: warning: ${name}: circular name reference\n`);
              }
            }
            let temporary = !frame.global && Object.hasOwn(frame.assignments, name);
            if (builtin === 'readonly' && temporary && state.namerefs.includes(name)) { frame.index++; frame.phase = 'next'; continue; }
            const localReference = frame.local && Object.hasOwn(this.#inheritedLocals(state.frames.length - 2), name);
            if (!bareReference && !frame.namerefSet && (!frame.namerefUnset || equals !== -1 || !frame.local && (frame.arrayKind || frame.exportSet || frame.exportUnset || frame.integerSet || frame.integerUnset || frame.readonlySet || frame.readonlyUnset || frame.traceSet || frame.traceUnset || frame.caseSet || frame.caseUnset || frame.indexedUnset || frame.associativeUnset)) && !temporary && (!frame.local || localReference) && (this.#namerefAttribute(name, frame.global) || frame.binding)) {
              const binding = await this.#binding(frame, name, frame.global ? this.#globalVariables() : state.variables, frame.global);
              if (binding === null) { frame.index++; frame.phase = 'next'; continue; }
              if ('sequence' in binding) return binding;
              name = binding.name;
              temporary = !frame.global && Object.hasOwn(frame.assignments, name);
              if (builtin === 'readonly' && temporary && binding.reference === null) {
                if (equals !== -1) this.#writeVariable(frame.assignments, name, joinValues([
                  append ? readVariable(frame.assignments, name, amount => this.#patternWork(amount), [], state) ?? '' : '', sliceValue(argument, equals + 1),
                ]), amount => this.#patternWork(amount));
                frame.index++; frame.phase = 'next'; continue;
              }
              if (builtin === 'readonly' && binding.reference !== null) {
                if (binding.unreadable) frame.status = 1;
                else if (this.#readonlyAttribute(name, frame.global)) await this.#diagnostic(joinValues([variableSpelling(name), ': readonly variable\n']));
                else if (equals !== -1) {
                  const current = state.variables[name];
                  const value = this.#integerValue(frame, name, sliceValue(argument, equals + 1), append
                    ? isArrayVariable(current) ? readElement(current, binding.key!, amount => this.#patternWork(amount)) ?? ''
                      : binding.key === '0' ? readVariable(state.variables, name, amount => this.#patternWork(amount), [], this.#task) ?? '' : '' : undefined);
                  if (value === null) continue;
                  this.#writeElement(state.variables, name, binding.key!, value, binding.arrayKind!, amount => this.#patternWork(amount));
                }
                await this.#diagnostic(joinValues(['readonly: `', binding.target, "': not a valid identifier\n"]));
                frame.index++; frame.phase = 'next'; continue;
              }
              if (binding.unreadable) { frame.status = 1; frame.index++; frame.phase = 'next'; continue; }
            }
            const compoundGlobal = builtin === 'readonly' && arrayKind !== null && equals !== -1 && sliceValue(argument, equals + 1, equals + 2) === '(' && sliceValue(argument, -1) === ')';
            const variables = frame.global || compoundGlobal ? this.#globalVariables() : !frame.local && temporary ? frame.assignments : state.variables;
            if (builtin === 'readonly' && frame.binding?.local === undefined && this.#namerefAttribute(name, frame.global) && !frame.namerefSet && equals === -1) {
              await this.#diagnostic("readonly: `': not a valid identifier\n"); frame.status = 1; frame.index++; frame.phase = 'next'; continue;
            }
            const selectedName = name;
            const bound = Object.hasOwn(variables, name);
            if (this.#readonlyAttribute(name, frame.global) && (frame.local || !frame.namerefSet || frame.integer || frame.retaining || frame.visible) && (frame.local && !frame.binding ? !state.frames.some(entry => 'locals' in entry && entry.locals[selectedName]?.declared) || Object.hasOwn(this.#inheritedLocals(state.frames.length - 2), name) : equals !== -1 || builtin !== 'readonly' && frame.readonlyUnset || !frame.global && frame.exportSet && Object.hasOwn(frame.assignments, name))) {
              await this.#diagnostic(joinValues([builtin === 'readonly' && this.#literalVariable(name) ? '' : builtin + ': ', builtin === 'readonly' ? variableSpelling(name) : declaredName, ': readonly variable\n'])); frame.status = 1; frame.index++; frame.phase = 'next'; continue;
            }
            if (frame.local && !frame.integer && (!frame.binding || !identifier(frame.binding.name))) {
              const current = variables[name];
              if (this.#literalVariable(name) && arrayKind && isArrayVariable(current) && current.kind !== arrayKind) {
                await this.#diagnostic(joinValues([builtin, ': ', declaredName, `: cannot convert ${current.kind} to ${arrayKind} array\n`]));
                frame.status = 1; frame.index++; frame.phase = 'next'; continue;
              }
              const status = await this.#local([name], frame.assignments, arrayKind, frame.inherit || state.localvar_inherit);
              if (status) { frame.status = status; frame.index++; frame.phase = 'next'; continue; }
            }
            if (bareReference && this.#namerefAttribute(name, frame.global)) {
              this.#setNameref(name, false, frame.global); delete variables[name];
            }
            if (frame.namerefSet && !frame.integer && !frame.retaining && !frame.visible) {
              if (isArrayVariable(variables[name])) {
                await this.#diagnostic(`${builtin}: ${name}: reference variable cannot be an array\n`); frame.status = 1; frame.index++; frame.phase = 'next'; continue;
              }
              const target = equals === -1 ? readVariable(variables, name, amount => this.#patternWork(amount), [], this.#task)
                : joinValues([append ? readVariable(variables, name, amount => this.#patternWork(amount), [], this.#task) ?? '' : '', sliceValue(argument, equals + 1)]);
              const targetRoot = target === undefined ? undefined : typeof target === 'string' && identifier(target) ? target : this.#compileReference(target)?.name;
              const invalidTarget = target !== undefined && (targetRoot === undefined || targetRoot === name && !frame.local);
              if (equals === -1 && invalidTarget) {
                await this.#diagnostic(targetRoot === name ? `${builtin}: ${name}: nameref variable self references not allowed\n` : joinValues([builtin, ': `', target!, target!.length ? "': invalid variable name for name reference\n" : "': not a valid identifier\n"]));
                frame.status = 1; frame.index++; frame.phase = 'next'; continue;
              }
              if (this.#readonlyAttribute(name, frame.global)) {
                await this.#diagnostic(joinValues([builtin, ': ', variableSpelling(name), ': readonly variable\n'])); frame.status = 1; frame.index++; frame.phase = 'next'; continue;
              }
              if ((bound || frame.local) && variables !== frame.assignments) {
                this.#setInteger(name, false, frame.global);
                this.#setCase(name, null, frame.global);
              }
              if (!arrayKind && equals !== -1 && (frame.integerSet && !frame.integerUnset || invalidTarget)) {
                if ((bound || frame.local) && variables !== frame.assignments) {
                  this.#setInteger(name, frame.integerSet && !frame.integerUnset, frame.global);
                  this.#declarationCase(name, frame.caseSet, frame.caseUnset, frame.global);
                  this.#declarationExport(frame, name);
                  if (frame.readonlySet && !frame.readonlyUnset) this.#setReadonly(name, true, frame.global);
                  if (frame.traceSet || frame.traceUnset) this.#setTraced(name, frame.traceSet && !frame.traceUnset, frame.global);
                }
                if (equals === argument.length - 1) await this.#diagnostic(`${builtin}: \`': not a valid identifier\n`);
                frame.status = 1; frame.index++; frame.phase = 'next'; continue;
              }
              if (!arrayKind && targetRoot === name) await this.#diagnostic(`${referenceRoot === name ? '' : `${builtin}: warning: ${name}: circular name reference\n`}warning: ${name}: circular name reference\n`);
            }
            if (frame.global && frame.namerefSet && arrayKind && !isArrayVariable(variables[name])) {
              variables[name] = { kind: arrayKind, elements: orderedElements(variables[name], amount => this.#patternWork(amount), this.#task),
                ...(arrayKind === 'associative' && bound ? { buckets: 128 } : {}) };
              this.#writeGlobal(name, variables[name]!);
              this.#setNameref(name, false, true);
            }
            const current = variables[name];
            if (!frame.integer && !frame.local && builtin !== 'readonly' && current !== undefined && typeof current === 'object' && !Array.isArray(current) && (current.kind === 'random' || current.kind === 'srandom' || (current.kind === 'seconds' || current.kind === 'epoch-seconds' || current.kind === 'epoch-realtime'))) {
              readVariable(variables, name, amount => this.#patternWork(amount), [], state);
              readVariable(variables, name, amount => this.#patternWork(amount), [], state);
            }
            if (!frame.integer && builtin !== 'readonly' && current !== undefined && typeof current === 'object' && !Array.isArray(current) && current.kind === 'subshell') current.value = String(current.level);
            if (arrayKind && current !== undefined && typeof current === 'object' && !Array.isArray(current) && (current.kind === 'random' || current.kind === 'srandom' || current.kind === 'seconds')) this.#setInteger(name, true, frame.global);
            if (arrayKind && current !== undefined && typeof current === 'object' && !Array.isArray(current) && (current.kind === 'random' || current.kind === 'srandom' || current.kind === 'seconds' || current.kind === 'epoch-seconds' || current.kind === 'epoch-realtime' || current.kind === 'shell-name' || current.kind === 'command' || current.kind === 'line' || current.kind === 'subshell' || current.kind === 'pid')) variables[name] = current.kind === 'pid' ? current.pid : current.kind === 'subshell' ? String(current.level) : current.kind === 'command' ? current.value = current.current : current.value ?? '';
            if (isArrayVariable(current) && (current.kind === 'indexed' ? frame.indexedUnset : frame.associativeUnset)) {
              await this.#diagnostic(`${builtin}: ${declaredName}: cannot destroy array variables in this way\n`);
              frame.status = 1; frame.index++; frame.phase = 'next'; continue;
            }
            if (arrayKind && isArrayVariable(current) && current.kind !== arrayKind) {
              if (builtin === 'readonly' && !frame.readonlyUnset) this.#setReadonly(name, true, frame.global);
              await this.#diagnostic(`${builtin}: ${name}: cannot convert ${current.kind} to ${arrayKind} array\n`);
              frame.status = 1; frame.index++; frame.phase = 'next'; continue;
            }
            if (arrayKind === 'associative' && frame.indexedSet && builtin !== 'readonly' && (isArrayVariable(current) || !frame.indexedUnset || current === undefined || typeof current === 'object' && !Array.isArray(current) && current.kind === 'unset')) {
              if (!isArrayVariable(current)) {
                const value: Variable = { kind: 'associative', elements: orderedElements(current, amount => this.#patternWork(amount), this.#task),
                  ...(equals === -1 && (current === undefined || typeof current === 'object' && !Array.isArray(current) && current.kind === 'unset') ? { unassigned: true } : {}),
                  ...(bound ? { buckets: 128 } : {}) };
                if (frame.global) this.#writeGlobal(name, value);
                else Object.defineProperty(variables, name, { value, enumerable: true, writable: true, configurable: true });
              }
              await this.#diagnostic(`${builtin}: ${declaredName}: ${frame.associativeUnset ? 'cannot destroy array variables in this way' : 'cannot convert associative to indexed array'}\n`);
              frame.status = 1; frame.index++; frame.phase = 'next'; continue;
            }
            if (!frame.integer && (frame.caseSet || frame.caseUnset) && (frame.local || frame.global || !Object.hasOwn(frame.assignments, name))) this.#declarationCase(name, frame.caseSet, frame.caseUnset, frame.global);
            if (!frame.integer && (frame.integerSet || frame.integerUnset) && (frame.local || frame.global || !Object.hasOwn(frame.assignments, name)))
              this.#setInteger(name, frame.integerSet && !frame.integerUnset, frame.global);
            const operand = equals === -1 ? '' : sliceValue(argument, equals + 1);
            if ((builtin === 'readonly' ? arrayKind !== null : arrayKind || isArrayVariable(current)) && sliceValue(operand, 0, 1) === '(' && sliceValue(operand, -1) === ')' && frame.binding?.key == null) {
              const kind = arrayKind ?? (isArrayVariable(current) ? current.kind : 'indexed');
              if (!isArrayVariable(current)) {
                const value: Variable = { kind, elements: orderedElements(current, amount => this.#patternWork(amount), this.#task), ...(kind === 'associative' && bound && !frame.local ? { buckets: 128 } : {}) };
                if (frame.global || compoundGlobal || frame.binding?.local !== undefined) this.#writeGlobal(name, value);
                else this.#writeVariable(variables, name, value, amount => this.#patternWork(amount));
              }
              frame.compound = this.#compile(joinValues([name, append ? '+=' : '=', operand]), 'compound');
              const event = this.#startCompound(frame, kind);
              if (event) return event; continue;
            }
            const globalReference = !frame.visible && frame.global && isArrayVariable(current) && current.kind === 'indexed' && state.namerefs.includes(name) && readVariable(state.variables, name, amount => this.#patternWork(amount), [], this.#task) === name;
            if (equals !== -1 && globalReference && !frame.integer) await this.#resolveNameref(name, state.variables, false, true);
            if (!frame.retaining && (frame.visible || equals !== -1 && frame.global && !globalReference && isArrayVariable(current) && (current.kind === 'indexed' || frame.binding?.reference != null) &&
              state.frames.some(entry => 'locals' in entry && Object.hasOwn(entry.locals, selectedName)))) {
              if (!frame.visible) {
                const target = await this.#resolveNameref(name, state.variables, false, false, true);
                if (typeof target !== 'string' || !identifier(target)) await this.#diagnostic(joinValues([builtin, ': `', target ?? name, "': not a valid identifier\n"]));
                else {
                  const local = state.namerefs.includes(target) ? state.frames.findIndex(entry => 'locals' in entry && Object.hasOwn(entry.locals, target) && !entry.locals[target]!.nameref) : -1;
                  const selected = local < 0 ? state.variables : this.#globalVariables();
                  const key = frame.binding?.key ?? '0', current = selected[target];
                  frame.visible = { name: target, base: append ? isArrayVariable(current) ? readElement(current, key, amount => this.#patternWork(amount)) ?? '' : key === '0' ? readVariable(selected, target, amount => this.#patternWork(amount), [], this.#task) ?? '' : '' : null, ...(local < 0 ? {} : { local }) };
                  return { kind: 'before-array-assignment', sequence: ++this.#state.sequence, offset: command.offset, name: target, key, value: sliceValue(argument, equals + 1) };
                }
              }
              if (frame.visible) {
                const target = frame.visible.name;
                if (frame.binding?.key != null && this.#readonlyAttribute(target, frame.visible.local !== undefined)) await this.#diagnostic(`${target}: readonly variable\n`);
                else {
                  const value = this.#integerValue(frame, target, sliceValue(argument, equals + 1), frame.visible.base ?? undefined);
                  if (value === null) continue;
                  const visible = frame.visible.local === undefined ? state.variables[target] : this.#globalVariables()[target];
                  if (frame.binding?.key == null && isArrayVariable(visible) && visible.kind === 'associative') this.#writeVariable(state.variables, target, { kind: 'indexed', elements: [] }, amount => this.#patternWork(amount));
                  this.#writeElement(state.variables, target, frame.binding?.key ?? '0', value, frame.binding?.arrayKind ?? 'indexed', amount => this.#patternWork(amount));
                  if (frame.visible.local !== undefined && target === name) variables[name] = this.#globalVariables()[name]!;
                }
              }
            }
            else if (equals !== -1 && !frame.retaining && frame.readonlySet && !frame.readonlyUnset && frame.binding && frame.binding.reference !== null) {
              this.#setReadonly(name, true, frame.global);
              await this.#diagnostic(joinValues([variableSpelling(name), ': readonly variable\n']));
            }
            else if (equals !== -1 && !frame.retaining) {
              const value = this.#integerValue(frame, name, sliceValue(argument, equals + 1), append && !(builtin === 'readonly' && temporary) ? frame.binding?.key !== undefined && frame.binding.key !== null
                ? isArrayVariable(current) ? readElement(current, frame.binding.key, amount => this.#patternWork(amount)) ?? '' : frame.binding.key === '0' ? readVariable(variables, name, amount => this.#patternWork(amount), [], this.#task) ?? '' : ''
                : current !== undefined && typeof current === 'object' && !Array.isArray(current) && (current.kind === 'random' || current.kind === 'srandom' || (current.kind === 'seconds' || current.kind === 'epoch-seconds' || current.kind === 'epoch-realtime')) ? current.value ?? '' : readVariable(variables, name, amount => this.#patternWork(amount), [], this.#task) ?? '' : undefined);
              if (value === null) continue;
              if (!frame.namerefSet && this.#namerefAttribute(name, frame.global) && frame.binding?.local === undefined && !identifier(value) && !this.#compileReference(value)) {
                await this.#diagnostic(joinValues([builtin, ': `', value, "': not a valid identifier\n"]));
                if (builtin === 'readonly') await this.#diagnostic("readonly: `': not a valid identifier\n");
                else { delete variables[name]; this.#setNameref(name, false, frame.global); }
                frame.status = 1; frame.index++; frame.phase = 'next'; continue;
              }
              if (frame.binding?.key !== undefined && frame.binding.key !== null) this.#writeElement(variables, name, frame.binding.key, value, frame.binding.arrayKind!, amount => this.#patternWork(amount));
              else this.#writeVariable(variables, name, value, amount => this.#patternWork(amount));
            }
            else if (!frame.retaining && !Object.hasOwn(variables, name) && !(builtin === 'readonly' && frame.readonlyUnset)) this.#writeVariable(variables, name, { kind: 'unset' }, amount => this.#patternWork(amount));
            if (arrayKind && (builtin !== 'readonly' || equals !== -1)) {
              const value = Object.hasOwn(variables, name) ? variables[name] : undefined;
              if (!isArrayVariable(value))
                Object.defineProperty(variables, name, { value: { kind: arrayKind,
                  ...(typeof value === 'string' || Array.isArray(value) ? { elements: [['0', value]] } : { elements: [], unassigned: true }),
                  ...(arrayKind === 'associative' && bound && !frame.local ? { buckets: 128 } : {}) }, enumerable: true, writable: true, configurable: true });
            }
            if (builtin === 'readonly') readVariable(variables, name, amount => this.#patternWork(amount), [], this.#task);
            const dynamic = variables[name];
            const autoexport = state.allexport && !(builtin === 'readonly' && dynamic !== undefined && typeof dynamic === 'object' && !Array.isArray(dynamic) && (dynamic.kind === 'random' || dynamic.kind === 'seconds' || dynamic.kind === 'epoch-seconds' || dynamic.kind === 'epoch-realtime' || dynamic.kind === 'shell-name' || dynamic.kind === 'command' || dynamic.kind === 'line' || dynamic.kind === 'subshell' || dynamic.kind === 'pid')) && !isArrayVariable(variables[name]) &&
              (equals !== -1 || !bound && !frame.local);
            if (frame.global) this.#writeGlobal(name, variables[name]!, autoexport && equals === -1 ? true : undefined);
            else if (!frame.local && (frame.exportSet || frame.readonlySet && !frame.readonlyUnset) && Object.hasOwn(frame.assignments, name)) {
              if (this.#readonlyAttribute(name)) {
                await this.#diagnostic(joinValues([variableSpelling(name), ': readonly variable\n'])); frame.index++; frame.phase = 'next'; continue;
              }
              if (!frame.retaining && frame.integerSet && !frame.integerUnset) this.#setInteger(name, true);
              if (!frame.retaining && frame.caseSet) this.#setCase(name, caseAttributes[caseAttributes.indexOf(this.#caseAttribute(name)) | frame.caseSet]!);
              frame.retaining ??= { value: readVariable(variables, name, amount => this.#patternWork(amount), [], state) ?? '', remaining: builtin === 'readonly' && (equals === -1 || frame.arrayKind !== null) ? 1 : 2 };
              const value = this.#integerValue(frame, name, frame.retaining.value);
              if (value === null) continue;
              this.#writeVariable(state.variables, name, value, amount => this.#patternWork(amount));
              if (--frame.retaining.remaining > 0) continue;
              delete frame.retaining;
              if (builtin === 'readonly' && frame.arrayKind !== null && equals !== -1) await this.#diagnostic(joinValues([variableSpelling(name), ': readonly variable\n']));
              if (frame.readonlySet && !frame.readonlyUnset && !state.exported.includes(name)) state.exported.push(name);
            }
            if (autoexport && equals === -1 && variables === state.variables) this.#autoexport(name);
            this.#declarationExport(frame, name);
            if (frame.readonlySet && !frame.readonlyUnset) this.#setReadonly(name, true, frame.global);
            if (frame.traceSet || frame.traceUnset) this.#setTraced(name, frame.traceSet && !frame.traceUnset, frame.global);
            if ((frame.namerefSet || frame.namerefUnset) && !frame.namerefRemoval?.applied && (variables !== frame.assignments || frame.exportSet || frame.readonlySet && !frame.readonlyUnset)) {
              this.#setNameref(frame.namerefRemoval?.name ?? (frame.local && frame.binding ? name : declaredName as string), frame.namerefSet && !frame.namerefUnset && !arrayKind, frame.global);
              if (frame.namerefRemoval) frame.namerefRemoval.applied = true;
            }
            if (name === 'OPTIND') this.#syncGetopts();
            if (name === 'GLOBIGNORE' && (equals !== -1 || builtin !== 'readonly' && !frame.namerefUnset)) this.#syncGlobIgnore();
            if (autoexport && equals !== -1) {
              if (frame.global) this.#writeGlobal(name, variables[name]!, true);
              else if (variables === state.variables) this.#autoexport(name);
            }
          }
          frame.index++; frame.phase = 'next'; continue;
        }
        if (frame.kind === 'declaration-operand' && command.kind === 'simple') {
          const parent = state.frames.at(-2)!, word = command.words[frame.word]!, element = word.array!.elements[0]!;
          if (parent.kind !== 'simple') throw new Error('Invalid declaration operand owner');
          if (frame.phase === 'finish') {
            const append = word.assignment!.endsWith('+'), name = append ? word.assignment!.slice(0, -1) : word.assignment!;
            (parent.arrays ??= []).push({ argument: parent.args.length, word: frame.word, key: frame.key!, value: frame.value });
            parent.args.push(joinValues([name, '[', frame.key!, append ? ']+=' : ']=', frame.value]));
            parent.word++; state.frames.pop(); continue;
          }
          state.frames.push({ kind: 'word', phase: 'expand', script: frame.script, list: frame.list, command: frame.command,
            word: frame.word, element: frame.phase === 'key' ? element.subscript! : element.value, part: 0, prefix: false,
            mode: frame.phase === 'key' ? 'scalar' : 'assignment', redirect: false,
            fields: [], patterns: [], pattern: '', value: '', present: false, whitespace: false });
          continue;
        }
        if (frame.kind === 'array-assignment') {
          if (frame.phase === 'nameref-error') {
            const value = frame.expression; state.frames.pop();
            await this.#invalidName(frame, value); continue;
          }
          const parent = state.frames.at(-2)!;
          const word = wordAt(frame.reference === undefined ? command : this.#program[frame.reference]!.lists[0]!.commands[0]!, frame.word, false); let array = word?.array;
          if (parent.kind !== 'simple' && parent.kind !== 'declaration' && parent.kind !== 'export' || !array || !word?.assignment) throw new Error('Invalid array assignment owner');
          if (array.error && array.compound && frame.scope === undefined && frame.phase === 'values') {
            frame.phase = 'target-error';
            return { kind: 'before-array-error', sequence: ++this.#state.sequence, offset: command.offset,
              name: word.assignment.endsWith('+') ? word.assignment.slice(0, -1) : word.assignment,
              message: joinValues([word.assignment.endsWith('+') ? sliceValue(array.label, 0, -1) : array.label, ': ', array.error, '\n']) };
          }
          if (frame.phase === 'target-error' || frame.phase === 'invalid' && !array.compound) {
            await this.#diagnostic(joinValues([word.assignment.endsWith('+') ? sliceValue(array.label, 0, -1) : array.label, ': ', array.error ?? 'bad array subscript', '\n']));
            if (parent.kind === 'declaration') { parent.status = 1; parent.index++; parent.phase = 'next'; parent.pending = {}; state.frames.pop(); continue; }
            state.status = 1;
            let target = state.frames.findLastIndex(entry => (entry.kind === 'substitution' || entry.kind === 'subshell') && (entry.phase === 'body' || entry.phase === 'finish') ||
              entry.kind === 'pipeline' || entry.kind === 'background' || entry.kind === 'trap' && entry.signal === 'EXIT');
            let action: 'exit' | 'discard' = 'exit';
            if (target < 0) {
              const reader = state.frames.findLastIndex(entry => (entry.kind === 'eval' || entry.kind === 'source' || entry.kind === 'trap') && entry.phase === 'body');
              const owner = state.frames[reader], handler = state.frames.findLastIndex(entry => entry.kind === 'trap');
              const ignored = this.#errorContext().evaluating || (owner?.kind === 'eval' || owner?.kind === 'source') && state.frames.slice(handler + 1, reader).some(entry => {
                if ((entry.kind === 'if' || entry.kind === 'while' || entry.kind === 'until') && entry.phase === 'condition') return true;
                if (entry.kind !== 'and-or' || entry.command === 0) return false;
                const list = this.#program[entry.script]!.lists[entry.list]!;
                return entry.command < list.commands.length || list.commands[entry.command - 1]!.negate && !subshellInvertsBody(this.#program, this.#task.frames, entry.script);
              });
              if (!state.errexit || ignored) { target = reader + 1; action = 'discard'; }
            }
            state.frames.push({ kind: 'unwind', script: frame.script, list: frame.list, command: frame.command, phase: 'before', action, status: 1, target, interrupt: 'array' }); continue;
          }
          const quoted = frame.reference !== undefined && array.compound;
          const append = word.assignment.endsWith('+');
          let name = append ? word.assignment.slice(0, -1) : word.assignment;
          const global = frame.scope === 'global' || parent.kind === 'declaration' && parent.global || quoted && (parent.kind === 'export' || parent.kind === 'declaration' && parent.args[0] === 'readonly' || parent.binding?.local !== undefined);
          let assignments = frame.pending ?? (parent.kind === 'export' ? parent.pending! : frame.scope === 'global' ? this.#globalVariables() : frame.scope ? state.variables : parent.kind === 'declaration' ? parent.pending : parent.assignments);
          const variables = { ...(quoted && global ? this.#globalVariables() : state.variables), ...(quoted && global || parent.kind === 'declaration' && parent.global ? {} : parent.assignments), ...assignments };
          if (frame.reference === undefined && (parent.kind === 'simple' ? parent.args.length === 0 || frame.scope === 'visible' || frame.scope === 'global' || frame.scope === 'local' && Object.hasOwn(this.#inheritedLocals(state.frames.length - 2), name) : parent.kind === 'declaration' && (!parent.local || Object.hasOwn(this.#inheritedLocals(state.frames.length - 2), name))) && (this.#namerefAttribute(name, global) || frame.binding)) {
            const binding = await this.#binding(frame, name, variables, global);
            if (binding === null) { await this.#invalidName(frame); continue; }
            if ('sequence' in binding) return binding;
            name = binding.name;
            if (this.#namerefAttribute(name, global) && binding.local === undefined) {
              if (readVariable(variables, name, amount => this.#patternWork(amount), [], this.#task) === undefined) await this.#diagnostic(`warning: ${word.assignment}: removing nameref attribute\n`);
              this.#setNameref(name, false, global);
            }
            if (parent.kind === 'simple' && frame.scope === undefined && !parent.assignmentTargets?.some(target => target.word === frame.word)) (parent.assignmentTargets ??= []).push({ word: frame.word, name, ...(frame.binding?.local !== undefined ? { local: frame.binding.local } : {}) });
          }
          const local = frame.binding?.local === undefined ? undefined : state.frames[frame.binding.local];
          let previous = local && 'locals' in local && !Object.hasOwn(assignments, name) ? Object.hasOwn(state.globalWrites, name) ? state.globalWrites[name]!.value : local.locals[name]!.value ?? undefined : Object.hasOwn(variables, name) ? variables[name] : undefined;
          const visible = state.variables[name];
          if (parent.kind === 'declaration' && !parent.local && !parent.global && parent.arrayKind !== 'associative' && Object.hasOwn(parent.assignments, name) &&
            (frame.reference === undefined || !isArrayVariable(visible) || visible.kind !== 'associative'))
            previous = Object.hasOwn(assignments, name) ? assignments[name] : Object.hasOwn(state.variables, name) ? state.variables[name] : undefined;
          let inherit = state.localvar_inherit || parent.kind === 'declaration' && parent.inherit;
          if (parent.kind === 'simple') for (const argument of parent.args.slice(1)) {
            if (typeof argument !== 'string' || !argument.startsWith('-') && !argument.startsWith('+') || argument === '-' || argument === '+' || argument === '--') break;
            if (argument.includes('I')) inherit = true;
          }
          const kind = frame.arrayKind ??= parent.kind === 'declaration' && !parent.global && !(parent.local && Object.hasOwn(parent.assignments, name)) && parent.arrayKind !== null ? parent.arrayKind
            : (frame.scope === 'local' || parent.kind === 'declaration' && parent.local) && !inherit && !Object.hasOwn(this.#inheritedLocals(state.frames.length - 2), name) ? 'indexed'
            : isArrayVariable(previous) ? previous.kind : 'indexed';
          const associative = kind === 'associative' && array.compound && (quoted || frame.scope !== undefined || parent.kind === 'declaration' || parent.kind === 'simple' && parent.args.length === 0);
          frame.braceexpand ??= state.braceexpand && !associative;
          array = { ...array, elements: arrayElements(array, frame.braceexpand) };
          const paired = associative && array.elements[0]?.subscript === null;
          const incremental = associative && append && (quoted || parent.kind === 'simple' && frame.scope === undefined);
          const entry = (index: number): Value => {
            const element = array.elements[index];
            if (!element) return '';
            const value = frame.values[index]![0] ?? '';
            this.#patternWork(value.length + (frame.keys[index]?.length ?? 0) + 1);
            return element.subscript === null ? value : joinValues(['[', frame.keys[index]!, element.append ? ']+=' : ']=', value]);
          };
          const emptySubscript = (): boolean => {
            if (frame.entry) return frame.entry.key !== null && frame.entry.key.length === 0;
            const element = array.elements[frame.index];
            return element?.subscript !== null && element?.subscript !== undefined && !array.words[element.subscript]!.parts.length;
          };
          const warning = (index = frame.index): Value => {
            const element = array.elements[index]!;
            if (associative && !paired && element.subscript === null) {
              const spelling = frame.values[index]?.[0] ?? formatShell({ word: array.words[element.value]!, observation: true }, this.#program, amount => this.#patternWork(amount));
              this.#patternWork(spelling.length + 1);
              return joinValues([name, ': ', !quoted && (frame.scope !== undefined || parent.kind === 'declaration') ? quoteLiteral(spelling) : spelling, ': must use subscript when assigning associative array\n']);
            }
            if (associative && !paired && element.subscript !== null) {
              if (!quoted && (frame.scope !== undefined || parent.kind === 'declaration')) {
                const key = frame.keys[index]!, value = frame.values[index]![0] ?? '';
                this.#patternWork(key.length + value.length + 1);
                return joinValues(['[', quoteLiteral(key), element.append ? ']+=' : ']=', quoteLiteral(value), ': bad array subscript\n']);
              }
              return joinValues(['[', formatShell({ word: array.words[element.subscript]!, observation: true }, this.#program, amount => this.#patternWork(amount)),
                element.append ? ']+=' : ']=', formatShell({ word: array.words[element.value]!, observation: true }, this.#program, amount => this.#patternWork(amount)), ': bad array subscript\n']);
            }
            return joinValues([emptySubscript() ? entry(index) : name, ': bad array subscript\n']);
          };
          if (frame.phase === 'key-warning') {
            await this.#diagnostic(warning(frame.values.length));
            frame.values.push([]); frame.phase = 'values'; continue;
          }
          if (frame.phase === 'finish') {
            if ((quoted || frame.pending) && Object.hasOwn(assignments, name)) {
              if (global) this.#writeGlobal(name, assignments[name]!);
              else this.#writeVariable(frame.pending && frame.scope === undefined && parent.kind === 'simple' ? parent.assignments : state.variables, name, assignments[name]!, amount => this.#patternWork(amount));
            }
            if (parent.kind === 'simple') {
              if (frame.scope) parent.args.push(append ? word.assignment.slice(0, -1) : word.assignment);
              parent.word++;
            }
            else if (parent.kind === 'declaration') {
              if (quoted) this.#declarationExport(parent, name);
              if (!quoted && Object.hasOwn(assignments, name)) this.#writeVariable(!parent.local && !parent.global && parent.arrayKind === 'associative' && Object.hasOwn(parent.assignments, name) ? parent.assignments : state.variables,
                name, assignments[name]!, amount => this.#patternWork(amount));
              if (parent.traceSet || parent.traceUnset) this.#setTraced(name, parent.traceSet && !parent.traceUnset, parent.global);
              if (parent.readonlySet && !parent.readonlyUnset) {
                this.#setReadonly(name, true, global);
                if (quoted && global && !parent.global && parent.binding?.local === undefined) this.#setReadonly(name, true);
              }
              parent.pending = {}; parent.index++; parent.phase = 'next';
            }
            state.frames.pop(); continue;
          }
          if (frame.phase === 'values') {
            const end = incremental ? Math.min(array.elements.length, frame.index + (paired ? 2 : 1)) : array.elements.length;
            if (frame.values.length < end) {
              frame.phase = 'value';
              const element = array.elements[frame.values.length]!;
              if (array.compound && frame.keys.length === frame.values.length) {
                if (element.subscript !== null) {
                  frame.phase = 'expand-key';
                  state.frames.push({ kind: 'word', phase: 'expand', script: frame.script, list: frame.list, command: frame.command,
                    word: frame.word, ...(frame.reference === undefined ? {} : { reference: frame.reference }), element: element.subscript, part: 0, prefix: true, mode: 'scalar', redirect: false,
                    fields: [], patterns: [], pattern: '', value: '', present: false, whitespace: false });
                  continue;
                }
                frame.keys.push(null);
              }
              if (associative && !paired && (quoted || parent.kind === 'simple' && frame.scope === undefined) && (element.subscript === null || frame.keys[frame.values.length] === '')) {
                frame.phase = 'key-warning';
                return { kind: 'before-array-error', sequence: ++this.#state.sequence, offset: command.offset, name, message: warning(frame.values.length) };
              }
              if (associative && !paired && element.subscript === null) {
                frame.values.push([formatShell({ word: array.words[element.value]!, observation: true }, this.#program, amount => this.#patternWork(amount))]);
                frame.phase = 'values'; continue;
              }
              state.frames.push({ kind: 'word', phase: 'expand', script: frame.script, list: frame.list, command: frame.command,
                word: frame.word, ...(frame.reference === undefined ? {} : { reference: frame.reference }), element: element.value, part: 0, prefix: true,
                mode: associative ? 'scalar' : array.compound && element.subscript === null ? 'fields' : 'assignment', redirect: false,
                fields: [], patterns: [], pattern: '', value: '', present: false, whitespace: false });
              continue;
            }
            if (incremental && frame.index > 0) { frame.phase = 'key'; continue; }
            if (frame.scope === 'global' && kind === 'associative') {
              let explicit = false;
              for (const argument of parent.args.slice(1)) {
                if (typeof argument !== 'string' || !argument.startsWith('-') && !argument.startsWith('+') || argument === '-' || argument === '+' || argument === '--') break;
                if (argument[0] === '-' && (argument.includes('a') || argument.includes('A'))) explicit = true;
              }
              if (!explicit) {
                frame.phase = append ? 'conversion' : 'retype';
                return append
                  ? { kind: 'before-array-error', sequence: ++this.#state.sequence, offset: command.offset, name, message: `${name}: cannot convert array type\n` }
                  : { kind: 'before-array-assignment', sequence: ++this.#state.sequence, offset: command.offset, name, key: null, value: null };
              }
            }
            if (frame.scope && isArrayVariable(previous) && previous.kind !== kind &&
              (frame.scope !== 'local' || Object.hasOwn(this.#inheritedLocals(state.frames.length - 2), name))) {
              frame.phase = 'conversion'; frame.conversion = previous.kind;
              return { kind: 'before-array-error', sequence: ++this.#state.sequence, offset: command.offset, name, message: joinValues([this.#literalVariable(name) ? append ? word.assignment.slice(0, -1) : word.assignment : variableSpelling(name), `: cannot convert ${previous.kind} to ${kind} array\n`]) };
            }
            frame.phase = 'reset';
            if (array.compound && (frame.scope !== undefined || (parent.kind === 'declaration' || parent.kind === 'simple' && parent.args.length === 0) && !append))
              return { kind: 'before-array-assignment', sequence: ++this.#state.sequence, offset: command.offset, name, key: null, value: null };
          }
          if (frame.phase === 'conversion') {
            const caller = this.#literalVariable(name) ? undefined : state.frames.findLast(entry => entry.kind === 'call');
            await this.#diagnostic(joinValues([...(caller ? [caller.name, ': '] : []), this.#literalVariable(name) ? append ? word.assignment.slice(0, -1) : word.assignment : variableSpelling(name), `: cannot convert ${frame.conversion ? frame.conversion + ' to ' + kind + ' array' : 'array type'}\n`]));
            if (frame.scope === 'local') { delete frame.conversion; frame.phase = 'finish'; continue; }
            state.status = 1;
            const target = state.frames.findLastIndex(entry => (entry.kind === 'substitution' || entry.kind === 'subshell') && (entry.phase === 'body' || entry.phase === 'finish') || (entry.kind === 'pipeline' || entry.kind === 'background') || entry.kind === 'trap' && entry.signal === 'EXIT');
            state.frames.push({ kind: 'unwind', script: frame.script, list: frame.list, command: frame.command, phase: 'before', action: 'exit', status: 1, target, interrupt: 'declaration' }); continue;
          }
          if (frame.phase === 'retype') {
            const quote = (value: Value): Value => { this.#patternWork(value.length + 1); return quoteLiteral(value); };
            frame.values = frame.values.map(fields => fields.map(quote));
            frame.keys = frame.keys.map(key => key === null ? null : quote(key));
            this.#writeGlobal(name, { kind: 'indexed', elements: [] });
            frame.arrayKind = 'indexed'; frame.phase = 'reset'; continue;
          }
          if (frame.phase === 'reset') {
            if (array.error) {
              frame.phase = 'target-error';
              return { kind: 'before-array-error', sequence: ++this.#state.sequence, offset: command.offset, name,
                message: joinValues([append ? sliceValue(array.label, 0, -1) : array.label, ': ', array.error, '\n']) };
            }
            if (parent.kind === 'simple' && parent.args.length > 0 && frame.scope === undefined) {
              const elements = frame.values.flatMap((values, index) => frame.keys[index] === null ? values :
                [joinValues(['[', frame.keys[index]!, array.elements[index]!.append ? ']+=' : ']=', joinValues(values)])]);
              Object.defineProperty(assignments, name, { value: joinValues(['(', joinValues(elements, ' '), ')']), enumerable: true, writable: true, configurable: true });
              frame.phase = 'finish'; continue;
            }
            if (!quoted && (frame.scope === 'local' || parent.kind === 'declaration' && parent.local)) {
              const status = await this.#local([name], parent.assignments, kind, inherit);
              if (status) { if (parent.kind === 'declaration') parent.status = status; frame.phase = 'finish'; continue; }
              previous = Object.hasOwn(state.variables, name) ? state.variables[name] : undefined;
            }
            if (!quoted && frame.reference !== undefined && this.#namerefAttribute(name, global)) {
              await this.#diagnostic(`warning: ${name}: removing nameref attribute\n`);
              this.#setNameref(name, false, global); previous = undefined;
            }
            if (array.compound && this.#readonlyAttribute(name, frame.scope === 'global' || parent.kind === 'declaration' && parent.global)) { await this.#readonlyExit(frame, name); continue; }
            if (array.compound && isArrayVariable(previous) && previous.callStack) {
              state.status = 1;
              const target = state.frames.findLastIndex(entry => (entry.kind === 'substitution' || entry.kind === 'subshell') && (entry.phase === 'body' || entry.phase === 'finish') || entry.kind === 'pipeline' || entry.kind === 'background' || entry.kind === 'trap' && entry.signal === 'EXIT');
              state.frames.push({ kind: 'unwind', script: frame.script, list: frame.list, command: frame.command, phase: 'before', action: 'exit', status: 1, target, interrupt: 'declaration' }); continue;
            }
            if (parent.kind === 'declaration' && parent.arrayKind === 'associative' && parent.indexedSet && parent.args[0] !== 'readonly') {
              const value: Variable = isArrayVariable(previous) ? previous : { kind: 'associative', elements: orderedElements(previous, amount => this.#patternWork(amount), this.#task), ...(previous === undefined ? {} : { buckets: 128 }) };
              if (parent.global) this.#writeGlobal(name, value);
              else this.#writeVariable(state.variables, name, value, amount => this.#patternWork(amount));
              await this.#diagnostic(`${parent.args[0]}: ${word!.assignment}: ${parent.associativeUnset ? 'cannot destroy array variables in this way' : 'cannot convert associative to indexed array'}\n`);
              parent.status = 1; parent.index++; parent.phase = 'next'; parent.pending = {}; state.frames.pop(); continue;
            }
            if (parent.kind === 'declaration' && !parent.global && (parent.local || !Object.hasOwn(parent.assignments, name))) this.#declarationExport(parent, name);
            if (parent.kind === 'simple' && frame.scope !== undefined) {
              let set = 0, unset = 0;
              for (const argument of parent.args.slice(1)) {
                if (typeof argument !== 'string' || !argument.startsWith('-') && !argument.startsWith('+') || argument === '-' || argument === '+' || argument === '--') break;
                for (const option of argument.slice(1)) if (option === 'l' || option === 'u' || option === 'c') { if (argument[0] === '-') set |= option === 'l' ? 1 : option === 'u' ? 2 : 4; else unset |= option === 'l' ? 1 : option === 'u' ? 2 : 4; }
              }
              if (set || unset) this.#declarationCase(name, set, unset, global);
            }
            if (previous !== undefined && typeof previous === 'object' && !Array.isArray(previous) && (previous.kind === 'epoch-seconds' || previous.kind === 'epoch-realtime')) sampleDynamic(previous, state);
            if (previous !== undefined && typeof previous === 'object' && !Array.isArray(previous) && (previous.kind === 'random' || previous.kind === 'srandom' || previous.kind === 'seconds')) {
              delete previous.integer; this.#setInteger(name, true, global);
              sampleDynamic(previous, state); sampleDynamic(previous, state);
            }
            if (previous !== undefined && typeof previous === 'object' && !Array.isArray(previous) && (previous.kind === 'random' || previous.kind === 'srandom' || previous.kind === 'seconds' || previous.kind === 'epoch-seconds' || previous.kind === 'epoch-realtime' || previous.kind === 'shell-name' || previous.kind === 'command' || previous.kind === 'line' || previous.kind === 'subshell' || previous.kind === 'pid')) previous = previous.kind === 'pid' ? previous.pid : previous.kind === 'subshell' ? String(previous.level) : previous.kind === 'command' ? previous.value = previous.current : previous.value ?? '';
            const buckets = kind === 'associative' ? isArrayVariable(previous) ? previous.buckets : previous !== undefined && frame.scope !== 'local' && !(parent.kind === 'declaration' && parent.local) ? 128 : undefined : undefined;
            if (associative && !append && parent.kind === 'simple') assignments = frame.pending = {};
            if (array.compound && !append) Object.defineProperty(assignments, name, { value: { kind, elements: [], ...(buckets === undefined ? {} : { buckets }) }, enumerable: true, writable: true, configurable: true });
            else if (array.compound && append && !(typeof previous === 'string' || Array.isArray(previous)))
              Object.defineProperty(assignments, name, { value: { kind, elements: isArrayVariable(previous) ? previous.elements : [], ...(buckets === undefined ? {} : { buckets }) }, enumerable: true, writable: true, configurable: true });
            else if (previous !== undefined) Object.defineProperty(assignments, name, { value: previous, enumerable: true, writable: true, configurable: true });
            if (!quoted && frame.reference !== undefined && parent.kind === 'declaration') {
              const value = isArrayVariable(previous) ? previous : { kind, elements: orderedElements(previous, amount => this.#patternWork(amount), this.#task) };
              Object.defineProperty(assignments, name, { value, enumerable: true, writable: true, configurable: true });
              this.#writeVariable(state.variables, name, value, amount => this.#patternWork(amount));
              if (parent.traceSet || parent.traceUnset) this.#setTraced(name, parent.traceSet && !parent.traceUnset, parent.global);
              if (parent.readonlySet && !parent.readonlyUnset) this.#setReadonly(name, true, parent.global);
              if (kind === 'indexed' ? parent.indexedUnset : parent.associativeUnset) {
                await this.#diagnostic(`${parent.args[0]}: ${name}: cannot destroy array variables in this way\n`);
                parent.status = 1; frame.phase = 'finish'; continue;
              }
            }
            if (array.compound && append && isArrayVariable(previous) && kind === 'indexed') {
              let next = 0n;
              for (const [key] of previous.elements) { this.#patternWork(1); if (BigInt(valueString(key)) >= next) next = BigInt(valueString(key)) + 1n; }
              frame.next = String(next);
            } else if (array.compound && append && (typeof previous === 'string' || Array.isArray(previous))) frame.next = '1';
            if (parent.kind === 'declaration') {
              if (parent.caseSet || parent.caseUnset) this.#declarationCase(name, parent.caseSet, parent.caseUnset, parent.global);
              if (parent.integerSet || parent.integerUnset) this.#setInteger(name, parent.integerSet && !parent.integerUnset, parent.global);
            } else if (frame.scope) {
              let set = false, unset = false;
              for (const argument of parent.args.slice(1)) {
                if (typeof argument !== 'string' || !argument.startsWith('-') && !argument.startsWith('+') || argument === '-' || argument === '+' || argument === '--') break;
                if (argument.includes('i')) { if (argument[0] === '-') set = true; else unset = true; }
              }
              if (set || unset) this.#setInteger(name, set && !unset, frame.scope === 'global');
            }
            if ((!frame.pending && frame.scope === 'global' || quoted && global && incremental) && Object.hasOwn(assignments, name)) this.#writeGlobal(name, assignments[name]!);
            frame.phase = 'key';
          }
          if (frame.phase === 'key') {
            if (frame.index === array.elements.length) { frame.phase = 'finish'; continue; }
            const element = array.elements[frame.index]!;
            if (frame.field === frame.values[frame.index]!.length) { frame.index++; frame.field = 0; if (incremental) frame.phase = 'values'; continue; }
            if (kind === 'indexed' && array.compound && element.subscript !== null && frame.field === 0) {
              const spelling = entry(frame.index), operand = expandedElement(spelling, '');
              frame.entry = operand ?? { key: null, value: spelling, append: false };
            }
            if (array.compound && emptySubscript()) {
              frame.key = ''; frame.phase = 'warning';
              return { kind: 'before-array-error', sequence: ++this.#state.sequence, offset: command.offset, name, message: warning() };
            }
            if (paired) {
              frame.key = entry(frame.index); frame.phase = 'write';
              return { kind: 'before-array-assignment', sequence: ++this.#state.sequence, offset: command.offset, name, key: frame.key, value: entry(frame.index + 1) };
            }
            if (associative && element.subscript === null) {
              frame.phase = 'warning';
              return { kind: 'before-array-error', sequence: ++this.#state.sequence, offset: command.offset, name, message: warning() };
            }
            if (element.subscript !== null && frame.field === 0 && frame.entry?.key !== null) {
              if (array.compound) { frame.expression = frame.entry?.key ?? frame.keys[frame.index]!; frame.phase = 'evaluate'; continue; }
              if (parent.kind === 'declaration' && frame.reference === undefined) {
                frame.expression = parent.arrays.find(entry => entry.word === frame.word && entry.argument === parent.index)!.key!; frame.phase = 'evaluate'; continue;
              }
              frame.phase = 'subscript';
              state.frames.push({ kind: 'word', phase: 'expand', script: frame.script, list: frame.list, command: frame.command,
                word: frame.word, ...(frame.reference === undefined ? {} : { reference: frame.reference }), element: element.subscript, part: 0, prefix: true, mode: 'scalar', redirect: false,
                fields: [], patterns: [], pattern: '', value: '', present: false, whitespace: false });
              continue;
            }
            frame.key = frame.next; frame.phase = 'write';
            return { kind: 'before-array-assignment', sequence: ++this.#state.sequence, offset: command.offset, name, key: frame.key, value: frame.entry?.value ?? frame.values[frame.index]![frame.field]! };
          }
          if (frame.phase === 'evaluate') {
            if (kind === 'associative') frame.key = frame.expression;
            else {
              if (!frame.evaluation) {
                frame.evaluation = this.#createArithmetic(frame.expression);
              }
              const event = await this.#advanceArithmetic(frame, frame.evaluation);
              if (event.kind === 'write') return { kind: 'before-arithmetic-assignment', sequence: ++this.#state.sequence, offset: command.offset, name: event.name, key: event.key, value: event.value };
              if (event.kind === 'select') return { kind: 'before-arithmetic-reference', sequence: ++this.#state.sequence, offset: command.offset, name: event.name, subscript: event.subscript };
              if (event.kind === 'error') {
                frame.phase = 'error';
                return { kind: 'before-arithmetic-error', sequence: ++this.#state.sequence, offset: command.offset, message: frame.evaluation.error!.message };
              }
              let key = BigInt(frame.evaluation.value);
              if (key < 0n) {
                let maximum = -1n;
                const array = assignments[name];
                if (isArrayVariable(array))
                  for (const [index] of array.elements) { this.#patternWork(1); if (BigInt(valueString(index)) > maximum) maximum = BigInt(valueString(index)); }
                else if (typeof array === 'string' || Array.isArray(array)) maximum = 0n;
                key += maximum + 1n;
              }
              frame.key = String(key);
            }
            frame.phase = 'write';
            return { kind: 'before-array-assignment', sequence: ++this.#state.sequence, offset: command.offset, name, key: frame.key, value: frame.entry?.value ?? frame.values[frame.index]![frame.field]! };
          }
          if (frame.phase === 'warning' || frame.phase === 'invalid') {
            await this.#diagnostic(frame.phase === 'invalid' ? joinValues([entry(frame.index), ': bad array subscript\n']) : warning());
            frame.index = Math.min(array.elements.length, frame.index + (paired ? 2 : 1));
            frame.field = 0; delete frame.entry; frame.key = null; frame.expression = ''; frame.evaluation = null; frame.phase = incremental ? 'values' : 'key'; continue;
          }
          if (frame.phase === 'write') {
            if (associative && !frame.key?.length) {
              frame.phase = 'warning';
              return { kind: 'before-array-error', sequence: ++this.#state.sequence, offset: command.offset, name, message: warning() };
            }
            if (!frame.key?.length || kind === 'indexed' && (BigInt(valueString(frame.key)) < 0n || BigInt(valueString(frame.key)) > 9223372036854775807n)) {
              frame.phase = 'invalid';
              return { kind: 'before-array-error', sequence: ++this.#state.sequence, offset: command.offset, name, message: joinValues([array.compound ? entry(frame.index) : append ? sliceValue(array.label, 0, -1) : array.label, ': bad array subscript\n']) };
            }
            if (this.#readonlyAttribute(name, frame.scope === 'global' || parent.kind === 'declaration' && parent.global)) {
              if (!quoted && frame.reference !== undefined && parent.kind === 'declaration') {
                await this.#diagnostic(joinValues([variableSpelling(name), ': readonly variable\n'])); parent.status = 1; frame.phase = 'finish'; continue;
              }
              await this.#readonlyExit(frame, name); continue;
            }
            const element = array.elements[frame.index]!, current = associative && !append
              ? (global ? this.#globalVariables() : parent.kind === 'simple' && frame.scope === undefined && Object.hasOwn(parent.assignments, name) ? parent.assignments : state.variables)[name] : assignments[name];
            const base = !paired && (frame.entry?.append ?? (parent.kind === 'declaration' ? (frame.reference === undefined ? parent.arrays.find(entry => entry.argument === parent.index)?.append : expandedElement(parent.args[parent.index]!, name)?.append) ?? element.append : element.append)) ? isArrayVariable(current)
              ? readElement(current, frame.key, amount => this.#patternWork(amount)) ?? '' : frame.key === '0' && (typeof current === 'string' || Array.isArray(current)) ? current : '' : '';
            const value = this.#integerValue(frame, name, paired ? entry(frame.index + 1) : frame.entry?.value ?? frame.values[frame.index]![frame.field]!, base === '' ? undefined : base);
            if (value === null) continue;
            this.#writeElement(assignments, name, frame.key, value, kind, amount => this.#patternWork(amount));
            if (!frame.pending && frame.scope === 'global' || quoted && global && incremental) this.#writeGlobal(name, assignments[name]!);
            if (incremental && !global) this.#writeVariable(state.variables, name, assignments[name]!, amount => this.#patternWork(amount));
            if (kind === 'indexed') frame.next = String(BigInt(valueString(frame.key)) + 1n);
            if (paired) frame.index = Math.min(array.elements.length, frame.index + 2);
            else if (incremental) frame.index++;
            else frame.field++;
            frame.phase = incremental ? 'values' : 'key'; delete frame.entry; frame.key = null; frame.expression = ''; frame.evaluation = null; continue;
          }
          if (frame.phase === 'error') {
            await this.#diagnostic(joinValues([frame.evaluation!.error!.message, '\n']));
            state.status = frame.evaluation!.error!.name === null ? 1 : this.#unboundStatus();
            const target = state.frames.findLastIndex(entry => (entry.kind === 'substitution' || entry.kind === 'subshell') && (entry.phase === 'body' || entry.phase === 'finish') ||
              (entry.kind === 'pipeline' || entry.kind === 'background') || entry.kind === 'trap' && entry.signal === 'EXIT');
            state.frames.push({ kind: 'unwind', script: frame.script, list: frame.list, command: frame.command, phase: 'before', action: 'exit', status: state.status, target, interrupt: 'arithmetic' });
            continue;
          }
          throw new Error('Invalid array assignment phase');
        }
        const pendingRedirect = state.frames.at(-2);
        if (frame.kind === 'conditional' && command.kind === 'conditional' && !(pendingRedirect?.kind === 'redirect' && pendingRedirect.phase !== 'body')) {
          if (frame.phase === 'enter') { this.#admitCommand(); frame.phase = 'walk'; }
          if (frame.phase === 'result') { delete frame.variable; delete frame.binding; delete frame.regex; delete frame.captures; frame.stack.pop(); frame.operands = []; frame.numbers = []; frame.evaluation = null; frame.phase = 'walk'; }
          if (frame.phase === 'walk') {
            while (frame.stack.length) {
              const current = frame.stack.at(-1)!, node = command.nodes[current.node]!;
              this.#patternWork(1);
              if (node.kind === 'test') { frame.phase = 'operand'; break; }
              if (current.phase === 'enter') {
                current.phase = 'left'; frame.stack.push({ node: node.kind === 'not' ? node.operand : node.left, phase: 'enter' });
              } else if (node.kind === 'not') { frame.status = Number(frame.status === 0); frame.stack.pop(); }
              else if (current.phase === 'right' || (node.kind === 'and' ? frame.status !== 0 : frame.status === 0)) frame.stack.pop();
              else { current.phase = 'right'; frame.stack.push({ node: node.right, phase: 'enter' }); }
            }
            if (!frame.stack.length) {
              state.status = negate ? Number(frame.status === 0) : frame.status;
              state.frames.pop(); return this.#completed(frame);
            }
          }
          const node = command.nodes[frame.stack.at(-1)!.node]!;
          if (node.kind !== 'test') throw new Error('Invalid conditional continuation');
          if (frame.phase === 'operand') {
            if (frame.operands.length < node.words.length) {
              frame.word = node.words[frame.operands.length]!; frame.phase = 'expand';
              return { kind: 'before-conditional-operand', sequence: ++this.#state.sequence, offset: command.offset, word: frame.word };
            }
            frame.phase = 'test';
            return { kind: 'before-conditional-test', sequence: ++this.#state.sequence, offset: command.offset, operator: node.operator, operands: [...frame.operands] };
          }
          if (frame.phase === 'expand') {
            const pattern = frame.operands.length === 1 && ['=', '==', '!='].includes(node.operator);
            state.frames.push({ kind: 'word', phase: 'expand', script: frame.script, list: frame.list, command: frame.command, word: frame.word,
              part: 0, prefix: false, mode: pattern ? 'pattern' : frame.operands.length === 1 && node.operator === '=~' ? 'regex' : 'scalar', redirect: false, fields: [], patterns: [], pattern: '', value: '', present: false, whitespace: false });
            continue;
          }
          if (frame.phase === 'captures') {
            this.#patternWork(frame.captures!.reduce((size, value) => size + value.length + 1, 0) + 1);
            this.#setReadonly('BASH_REMATCH', false, true);
            this.#writeGlobal('BASH_REMATCH', { kind: 'indexed', elements: frame.captures!.map((value, index) => [String(index), value]) }, false);
            frame.phase = 'result';
            return { kind: 'after-conditional-test', sequence: ++this.#state.sequence, offset: command.offset, exitCode: frame.status };
          }
          if (frame.phase === 'test') {
            if (node.operator === '=~') {
              const locale = readVariable(state.variables, 'LC_ALL', amount => this.#patternWork(amount), this.#task.namerefs, this.#task) || readVariable(state.variables, 'LC_CTYPE', amount => this.#patternWork(amount), this.#task.namerefs, this.#task) || readVariable(state.variables, 'LANG', amount => this.#patternWork(amount), this.#task.namerefs, this.#task);
              const collate = readVariable(state.variables, 'LC_ALL', amount => this.#patternWork(amount), this.#task.namerefs, this.#task) || readVariable(state.variables, 'LC_COLLATE', amount => this.#patternWork(amount), this.#task.namerefs, this.#task) || readVariable(state.variables, 'LANG', amount => this.#patternWork(amount), this.#task.namerefs, this.#task);
              const budget = this.#state.limits.maxPatternSteps! - this.#state.patternSteps;
              const ledger = new EreLedger({ maxExpansionBytes: budget, maxExpansionFields: budget },
                { work: budget, states: budget, allocationUnits: Math.min(Number.MAX_SAFE_INTEGER, budget * 16), patternBytes: budget, subjectBytes: budget });
              try {
                const compiled = await compileEreBytes((frame.regex ?? []).map(part => ({ bytes: valueBytes(part.value), literal: part.quoted })), ledger, this.#options.signal, state.nocasematch,
                  { ranges: true, classes: true, unicode: locale !== 'C' && locale !== 'POSIX', ...(typeof collate === 'string' && collate ? { collate } : {}) });
                const result = await matchEreBytes(compiled, valueBytes(frame.operands[0]!), ledger, this.#options.signal);
                frame.captures = result.values.map(value => valueFromBytes(value));
                frame.status = result.matched ? 0 : 1;
              } catch (error) {
                if (!(error instanceof EreSyntaxError) && !(error instanceof EreUnsupportedError)) throw error;
                frame.status = 2;
              } finally { this.#patternWork(ledger.usage.work); }
              if (frame.captures) {
                frame.phase = 'captures';
                return { kind: 'before-regex-captures', sequence: ++this.#state.sequence, offset: command.offset, captures: structuredClone(frame.captures) };
              }
              frame.phase = 'result';
              return { kind: 'after-conditional-test', sequence: ++this.#state.sequence, offset: command.offset, exitCode: frame.status };
            }
            if (['-eq', '-ne', '-lt', '-le', '-gt', '-ge'].includes(node.operator)) frame.phase = 'numeric';
            else {
              let operands = frame.operands;
              if (node.operator === '-v' && typeof operands[0] === 'string' && state.namerefs.includes(operands[0])) {
                const target = await this.#resolveNameref(operands[0], state.variables);
                operands = [target ?? ''];
              } else if (node.operator === '-v') {
                const target = operands[0]!, reference = this.#compileReference(target);
                if (reference) {
                  frame.variable = state.namerefs.includes(reference.name) ? await this.#resolveNameref(reference.name, state.variables) ?? '' : reference.name;
                  const subscript = sliceValue(target, reference.name.length + 1, -1), variable = typeof frame.variable === 'string' ? state.variables[frame.variable] : undefined;
                  if ((subscript === '@' || subscript === '*') && !(isArrayVariable(variable) && variable.kind === 'associative')) {
                    frame.status = Number(isArrayVariable(variable) ? !orderedElements(variable, amount => this.#patternWork(amount), state).some(([key]) => readElement(variable, key, amount => this.#patternWork(amount)) !== undefined)
                      : typeof frame.variable !== 'string' || readVariable(state.variables, frame.variable, amount => this.#patternWork(amount), [], state) === undefined);
                    delete frame.variable;
                    frame.phase = 'result';
                    return { kind: 'after-conditional-test', sequence: ++this.#state.sequence, offset: command.offset, exitCode: frame.status };
                  }
                  frame.binding = { ...reference, target, key: null, arrayKind: null, ready: false, unreadable: false };
                  frame.phase = 'reference';
                  state.frames.push({ kind: 'binding-reference', script: frame.script, list: frame.list, command: frame.command, phase: 'expand',
                    ...reference, subscript, prefix: false, expression: '', key: null, arrayKind: null, unreadable: false, evaluation: null });
                  return { kind: 'before-arithmetic-reference', sequence: ++this.#state.sequence, offset: command.offset, name: reference.name, subscript };
                }
              }
              if ((filePredicateOperators as readonly string[]).includes(node.operator)) {
                const result = this.#advancePredicateCheck(frame, node.operator, operands); if (typeof result !== 'number') return result;
                frame.status = result;
              } else frame.status = await this.#conditionalTest(node.operator, operands);
              frame.phase = 'result';
              return { kind: 'after-conditional-test', sequence: ++this.#state.sequence, offset: command.offset, exitCode: frame.status };
            }
          }
          if (frame.phase === 'reference') {
            const binding = frame.binding!, variable = typeof frame.variable === 'string' ? state.variables[frame.variable] : undefined;
            frame.status = Number(binding.unreadable || (isArrayVariable(variable) ? readElement(variable, binding.key!, amount => this.#patternWork(amount))
              : binding.key === '0' && typeof frame.variable === 'string' ? readVariable(state.variables, frame.variable, amount => this.#patternWork(amount), [], state) : undefined) === undefined);
            frame.phase = 'result';
            return { kind: 'after-conditional-test', sequence: ++this.#state.sequence, offset: command.offset, exitCode: frame.status };
          }
          if (frame.phase === 'numeric') {
            if (!frame.evaluation) {
              const source = frame.operands[frame.numbers.length]!;
              frame.evaluation = this.#createArithmetic(source);
            }
            const event = await this.#advanceArithmetic(frame, frame.evaluation);
            if (event.kind === 'write') return { kind: 'before-arithmetic-assignment', sequence: ++this.#state.sequence, offset: command.offset, name: event.name, key: event.key, value: event.value };
              if (event.kind === 'select') return { kind: 'before-arithmetic-reference', sequence: ++this.#state.sequence, offset: command.offset, name: event.name, subscript: event.subscript };
            if (event.kind === 'error') {
              frame.phase = 'error'; const error = frame.evaluation.error!;
              return error.name === null ? { kind: 'before-arithmetic-error', sequence: ++this.#state.sequence, offset: command.offset, message: error.message }
                : { kind: 'before-unbound-variable', sequence: ++this.#state.sequence, offset: command.offset, name: error.name };
            }
            frame.numbers.push(frame.evaluation.value); frame.evaluation = null;
            if (frame.numbers.length < 2) continue;
            const left = BigInt(frame.numbers[0]!), right = BigInt(frame.numbers[1]!);
            frame.status = Number(!(node.operator === '-eq' ? left === right : node.operator === '-ne' ? left !== right : node.operator === '-lt' ? left < right
              : node.operator === '-le' ? left <= right : node.operator === '-gt' ? left > right : left >= right));
            frame.phase = 'result';
            return { kind: 'after-conditional-test', sequence: ++this.#state.sequence, offset: command.offset, exitCode: frame.status };
          }
          if (frame.phase === 'error') {
            await this.#diagnostic(joinValues([frame.evaluation!.error!.name === null ? '[[: ' : '', frame.evaluation!.error!.message, '\n']));
            if (frame.evaluation!.error!.name !== null) {
              state.status = frame.evaluation!.error!.name === null ? 1 : this.#unboundStatus();
              const target = state.frames.findLastIndex(entry => (entry.kind === 'substitution' || entry.kind === 'subshell') && (entry.phase === 'body' || entry.phase === 'finish') ||
                (entry.kind === 'pipeline' || entry.kind === 'background') || entry.kind === 'trap' && entry.signal === 'EXIT');
              const callback = state.frames.findLastIndex(entry => entry.kind === 'eval' && entry.callback === true);
              if (callback > target && frame.evaluation!.error!.name !== null) state.status = 127;
              state.frames.push({ kind: 'unwind', script: frame.script, list: frame.list, command: frame.command, phase: 'before', action: 'exit', status: state.status,
                target: callback > target && frame.evaluation!.error!.name === null ? callback : target, interrupt: 'arithmetic' });
              continue;
            }
            frame.status = 1; frame.phase = 'result';
            return { kind: 'after-conditional-test', sequence: ++this.#state.sequence, offset: command.offset, exitCode: frame.status };
          }
          throw new Error('Invalid conditional phase');
        }
        if (frame.kind === 'simple' && frame.phase === 'invoke') return this.#advanceInvocation(frame, command.offset);
        if (frame.kind === 'directory-change') {
          if (frame.phase !== 'complete') {
            const event = await this.#advanceDirectoryChange(frame);
            if (event || state.frames.at(-1) === frame) return event;
            continue;
          }
          state.frames.pop();
          const parent = state.frames.at(-1);
          if (parent?.kind === 'directory-stack' && parent.phase === 'change') { state.status = frame.status; continue; }
          state.status = negate ? Number(frame.status === 0) : frame.status;
          return this.#completed(frame, false, [frame.status]);
        }
        if (frame.kind === 'directory-stack') {
          if (frame.phase === 'finish') { state.frames.pop(); continue; }
          const status = await this.#directoryStack(frame);
          if (typeof status !== 'number') return status;
          state.status = negate ? Number(status === 0) : status;
          frame.phase = 'finish';
          return this.#completed(frame, false, [status]);
        }
        if (frame.kind === "trap") {
          if (frame.phase === "enter") {
            const depth = state.frames.filter(entry => entry.kind === "call" || entry.kind === "eval" || entry.kind === "source" || entry.kind === "trap").length;
            if (this.#state.limits.maxCallDepth !== undefined && depth > this.#state.limits.maxCallDepth) throw new Error("Call depth limit exceeded");
            if (frame.source.length) this.#cleanupJobs();
            try { frame.body = this.#compile(frame.source); }
            catch (reason) {
              if (!(reason instanceof SyntaxError)) throw reason;
              await this.#diagnostic(`trap: ${reason.message}\n`);
              frame.phase = "finish";
              return { kind: "trap-leave", sequence: ++this.#state.sequence, offset: command.offset, signal: frame.signal };
            }
            frame.phase = "body";
            state.frames.push({ kind: "script", script: frame.body, list: 0 });
            continue;
          }
          if (frame.phase === "body") {
            frame.phase = "finish";
            return { kind: "trap-leave", sequence: ++this.#state.sequence, offset: command.offset, signal: frame.signal };
          }
          const debugStatus = frame.signal === 'DEBUG' && state.extdebug ? state.status : 0;
          const batch = state.frames.at(-2);
          if (!(batch?.kind === 'signal' && batch.children)) {
            state.status = frame.status;
            const current = state.variables.PIPESTATUS;
            if (frame.pipelineStatus !== null && isArrayVariable(frame.pipelineStatus) && frame.pipelineStatus.kind === 'indexed' && !frame.pipelineStatus.unassigned &&
              (current === undefined || isArrayVariable(current) && current.kind === 'indexed' && !current.unassigned)) state.variables.PIPESTATUS = frame.pipelineStatus;
          }
          state.frames.pop();
          const pending = state.frames.at(-1);
          if (frame.signal === "EXIT" && pending?.kind === "unwind" && pending.status !== frame.status) {
            pending.initialStatus ??= pending.status;
            pending.status = frame.status;
            if (pending.initialStatus === pending.status) delete pending.initialStatus;
          }
          if (debugStatus !== 0 && pending && 'command' in pending) {
            this.#eventSource = this.#source(pending.script);
            const observed = this.#program[pending.script]!.lists[pending.list]!.commands[pending.command]!;
            if (pending.kind === 'call') {
              state.status = debugStatus; pending.phase = 'finish';
              return { kind: 'function-leave', sequence: ++this.#state.sequence, offset: observed.offset, name: pending.name };
            }
            const caller = state.frames.findLastIndex(entry => entry.kind === 'call' || entry.kind === 'source' && entry.phase === 'body');
            if (debugStatus === 2 && caller >= 0) {
              const child = state.frames.findLastIndex(entry => (entry.kind === 'subshell' || entry.kind === 'substitution') && (entry.phase === 'body' || entry.phase === 'finish') || entry.kind === 'pipeline' || entry.kind === 'background');
              state.status = pending.kind === 'pipeline-join' ? 0 : 2;
              state.frames.push({ kind: 'unwind', script: pending.script, list: pending.list, command: pending.command, phase: 'before', action: 'return', status: state.status, returnStatus: frame.status, target: Math.max(caller, child), interrupt: 'debug' });
              continue;
            }
            state.status = 0;
            if (pending.kind === 'for') { pending.status = debugStatus; pending.index++; pending.phase = 'iterate'; delete pending.debugged; continue; }
            if (pending.kind === 'arithmetic-for') {
              if (pending.word === 1) pending.phase = 'finish';
              else { pending.word = 1; pending.phase = 'header'; }
              continue;
            }
            if (pending.kind === 'pipeline-join' && observed.kind === 'pipeline') {
              if (pending.last && pending.index === observed.stages.length - 1) {
                releasePipe(this.#state.pipes[pending.pipes.at(-1)!]!, 'read');
                pending.last.phase = 'done'; pending.last.status = 0;
              } else {
                const job = this.#ownedJob(this.#taskId)?.job;
                const process = job?.processes && !job.lastpipe && job.script === pending.script && job.list === pending.list && (job.command ?? 0) === pending.command ? job.processes[pending.index] : undefined;
                const id = process?.id ?? String(this.#state.nextTask++);
                if (process) process.status = 0;
                pending.stages.push({ id, status: 0 });
                if (pending.index > 0) releasePipe(this.#state.pipes[pending.pipes[pending.index - 1]!]!, 'read');
                if (pending.index < pending.pipes.length) releasePipe(this.#state.pipes[pending.pipes[pending.index]!]!, 'write');
              }
              delete pending.debugged; pending.index++; this.#notify();
              if (pending.index < observed.stages.length) return { kind: 'pipeline-stage-enter', sequence: ++this.#state.sequence, offset: observed.offset, index: pending.index };
              pending.phase = 'body'; continue;
            }
            state.frames.pop();
            state.status = Number(observed.negate && !subshellInvertsBody(this.#program, state.frames, pending.script));
            return this.#completed(pending, false, [0], true);
          }
          if (frame.failure) {
            this.#eventSource = this.#source(frame.failure.script);
            return this.#completed(frame.failure, frame.failure.redirectFailure, frame.failure.statuses, true);
          }
          continue;
        }
        if (frame.kind === "redirect") {
          const event = await this.#closeRedirect(frame);
          if (event === false) return;
          if (event) return event;
          state.frames.pop();
          continue;
        }
        if (frame.kind === "unbound" || frame.kind === 'bad-substitution') {
          const parent = state.frames.at(-2)!;
          const source = parent.kind === 'parameter' ? parent.reference === undefined ? command : this.#program[parent.reference]!.lists[0]!.commands[0]! : null;
          const parameter = source && parent.kind === 'parameter' ? parameterPart(wordAt(source, parent.word, parent.redirect, parent.path.slice(0, -1), parent.element, parent.variant)?.parts[parent.path.at(-1)!]) : undefined;
          const label = parameter?.kind === 'parameter' && !parameter.length && !parameter.indirect ? parameter.label : undefined;
          await this.#diagnostic(frame.kind === 'unbound' ? joinValues([label ?? frame.name, ': unbound variable\n']) : frame.diagnostic === undefined ? joinValues([frame.source, ': bad substitution\n']) : joinValues([frame.diagnostic, '\n']));
          state.status = frame.kind === 'unbound' && !(parameter?.kind === 'parameter' && parameter.length) ? this.#unboundStatus() : frame.kind === 'bad-substitution' && state.errexit ? frame.errexitStatus ?? 1 : 1;
          let target = state.frames.findLastIndex(entry => (entry.kind === "substitution" || entry.kind === "subshell") && (entry.phase === "body" || entry.phase === "finish") ||
            (entry.kind === "pipeline" || entry.kind === "background") || entry.kind === "trap" && entry.signal === "EXIT");
          let action: 'exit' | 'discard' = 'exit';
          if (state.frames.slice(target + 1).some(entry => entry.kind === 'eval' && entry.callback)) state.status = 127;
          if (frame.kind === 'bad-substitution' && (state.status === 1 || state.status === 2) && target < 0) {
            const reader = state.frames.findLastIndex(entry => (entry.kind === 'eval' || entry.kind === 'source' || entry.kind === 'trap') && entry.phase === 'body');
            const owner = state.frames[reader], handler = state.frames.findLastIndex(entry => entry.kind === 'trap');
            const ignored = this.#errorContext().evaluating || (owner?.kind === 'eval' || owner?.kind === 'source') && state.frames.slice(handler + 1, reader).some(entry => {
              if ((entry.kind === 'if' || entry.kind === 'while' || entry.kind === 'until') && entry.phase === 'condition') return true;
              if (entry.kind !== 'and-or' || entry.command === 0) return false;
              const list = this.#program[entry.script]!.lists[entry.list]!;
              return entry.command < list.commands.length || list.commands[entry.command - 1]!.negate && !subshellInvertsBody(this.#program, this.#task.frames, entry.script);
            });
            if (!state.errexit || ignored) { target = reader + 1; action = 'discard'; }
          }
          state.frames.push({ kind: "unwind", script: frame.script, list: frame.list, command: frame.command,
            phase: "before", action, status: state.status, target, interrupt: frame.kind === 'unbound' ? 'nounset' : 'parameter',
            ...(frame.kind === 'bad-substitution' && frame.reference !== undefined ? { reference: frame.reference } : {}) });
          continue;
        }
        if (frame.kind === 'glob') {
          const parent = state.frames.at(-2)!;
          if (parent.kind !== 'word' || parent.phase !== 'glob') throw new Error('Invalid glob owner');
          if (frame.phase === 'finish') {
            parent.fields = frame.result; parent.patterns = frame.result.map(() => '');
            parent.phase = 'finish'; state.frames.pop(); continue;
          }
          if (frame.phase === 'error') {
            await this.#diagnostic(joinValues(['no match: ', parent.fields[frame.index]!, '\n']));
            state.status = 1;
            const child = state.frames.findLastIndex(entry => (entry.kind === 'subshell' || entry.kind === 'substitution') &&
              (entry.phase === 'body' || entry.phase === 'finish') || (entry.kind === 'pipeline' || entry.kind === 'background'));
            const reader = state.frames.findLastIndex(entry => (entry.kind === 'eval' || entry.kind === 'source' || entry.kind === 'trap') && entry.phase === 'body');
            const owner = state.frames[reader];
            const handler = state.frames.findLastIndex(entry => entry.kind === 'trap');
            // eval/source temporarily suppress errexit when their invocation is
            // tested. Ordinary function calls do not suppress expansion errors.
            const ignored = this.#errorContext().evaluating || (owner?.kind === 'eval' || owner?.kind === 'source') && state.frames.slice(handler + 1, reader).some(entry => {
              if ((entry.kind === 'if' || entry.kind === 'while' || entry.kind === 'until') && entry.phase === 'condition') return true;
              if (entry.kind !== 'and-or' || entry.command === 0) return false;
              const list = this.#program[entry.script]!.lists[entry.list]!;
              return entry.command < list.commands.length || list.commands[entry.command - 1]!.negate && !subshellInvertsBody(this.#program, this.#task.frames, entry.script);
            });
            const exiting = child >= 0 || state.errexit && !ignored;
            const target = exiting ? Math.max(child, state.frames.findLastIndex(entry => entry.kind === 'trap' && entry.signal === 'EXIT')) : reader + 1;
            state.frames.push({ kind: 'unwind', script: frame.script, list: frame.list, command: frame.command,
              phase: 'before', action: exiting ? 'exit' : 'discard', status: 1, target, interrupt: 'failglob' });
            continue;
          }
          if (frame.phase === 'read' || frame.phase === 'stat' || frame.phase === 'descend') {
            const reading = frame.phase === 'read';
            const path = indexValue(frame.current!.path, '/') === 0 ? frame.current!.path : joinValues([frame.cwd, '/', frame.current!.path]);
            if (reading) {
              if (frame.directory) return this.#advanceGlobDirectory(frame, command.offset, path);
              const opened = this.#advanceDirectoryOpen(frame, path);
              if (typeof opened !== 'boolean') return opened;
              if (opened) return this.#advanceGlobDirectory(frame, command.offset, path);
              frame.phase = 'walk'; frame.current = null;
              return { kind: 'after-glob-directory', sequence: ++this.#state.sequence, offset: command.offset, path };
            }
            const inspected = this.#advanceGlobStat(frame, path);
            if (inspected === undefined || typeof inspected === 'object' && inspected !== null) return inspected;
            if (inspected !== null) {
              if (frame.phase === 'descend') finishGlobDescent(frame, inspected, amount => this.#patternWork(amount), path => this.#globRetain(path));
              else if (sliceValue(path, -1) !== '/' || inspected === 'directory') frame.matches.push(frame.current!.path);
            }
            frame.phase = 'walk'; frame.current = null;
            return { kind: 'after-glob-stat', sequence: ++this.#state.sequence, offset: command.offset, path };
          }

          const next = advanceGlob(frame, parent.fields, parent.patterns, amount => this.#patternWork(amount), path => this.#globRetain(path));
          if (next === 'error') return { kind: 'before-glob-error', sequence: ++this.#state.sequence, offset: command.offset, pattern: parent.fields[frame.index]! };
          if (next === 'finish') return { kind: 'glob-leave', sequence: ++this.#state.sequence, offset: command.offset };
          const path = indexValue(frame.current!.path, '/') === 0 ? frame.current!.path : joinValues([frame.cwd, '/', frame.current!.path]);
          return { kind: next === 'read' ? 'before-glob-directory' : 'before-glob-stat', sequence: ++this.#state.sequence, offset: command.offset, path };
        }
        if (frame.kind === 'prompt') {
          const parent = state.frames.at(-2);
          if (parent?.kind !== 'parameter' || parent.phase !== 'prompt') throw new Error('Invalid prompt owner');
          if (frame.phase === 'value') {
            frame.values.push(frame.value); frame.source = null; frame.value = ''; frame.cursor = 0; frame.now = null; frame.identity = {}; delete frame.reference;
            state.status = frame.status;
            if (frame.pipelineStatus === null) delete state.variables.PIPESTATUS; else state.variables.PIPESTATUS = structuredClone(frame.pipelineStatus);
            if (frame.values.length === parent.operands!.length) {
              parent.operands = frame.values; parent.phase = 'removed'; state.frames.pop(); continue;
            }
            frame.phase = 'decode';
            return { kind: 'prompt-enter', sequence: ++this.#state.sequence, offset: command.offset, index: frame.values.length };
          }
          if (frame.phase === 'read') {
            const path = frame.reading!;
            let value: Value | null = null;
            if (!frame.loading) {
              try {
                const id = this.#advanceFileOpen(frame, { path, mode: 'r', permissions: 0o666 & ~state.umask, exclusive: false, descriptor: null });
                if (typeof id !== 'string') return id;
                frame.loading = { descriptor: id, bytes: [], phase: 'input' };
                if (this.#file(id).file.attr.type === 'directory') throw new FsError('EISDIR', { syscall: 'readFile', path });
              } catch (reason) {
                if (this.#failure) throw this.#failure.reason;
                this.#options.signal?.throwIfAborted();
                if (!(reason instanceof FsError) || !['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(reason.code)) throw reason;
              }
            }
            const loading = frame.loading;
            if (loading) {
              if (loading.phase === 'input') {
                if (!loading.unavailable) {
                  const remaining = Math.min(this.#state.limits.maxReadBytes! - loading.bytes.length,
                    this.#state.limits.maxInputBytes === undefined ? Infinity : this.#state.limits.maxInputBytes - this.#state.inputBytes);
                  const consumed = await this.#input(loading.descriptor, (bytes, start, end) => {
                    if (end - start > remaining) throw new FsError('EFBIG', { syscall: 'readFile', path });
                    for (let cursor = start; cursor < end; cursor++) loading.bytes.push(bytes[cursor]!);
                    return end - start;
                  });
                  if (typeof consumed !== 'number') return consumed;
                  if (consumed < 0) return;
                  if (consumed > 0) continue;
                }
                loading.phase = 'release';
                return { kind: 'before-close', sequence: ++this.#state.sequence, offset: command.offset, binding: loading.descriptor };
              }
              const closed = this.#advanceFileClose(loading.descriptor); if (closed !== true) return closed;
              this.#state.retained.splice(this.#state.retained.indexOf(loading.descriptor), 1); delete frame.loading;
              if (!loading.unavailable) { this.#patternWork(loading.bytes.length + 1); value = valueFromBytes(Uint8Array.from(loading.bytes)); }
            }
            frame.identity[path === '/etc/passwd' ? 'passwd' : 'hostname'] = value;
            delete frame.reading; frame.phase = 'decode';
            return { kind: 'after-prompt-read', sequence: ++this.#state.sequence, offset: command.offset, path };
          }
          if (frame.phase === 'decode') {
            const source = await this.#prompt(parent.operands![frame.values.length]!, frame);
            if (source === undefined) return { kind: 'before-prompt-read', sequence: ++this.#state.sequence, offset: command.offset, path: frame.reading! };
            frame.source = source; frame.value = '';
            if (!state.promptvars) {
              frame.value = frame.source; frame.phase = 'value';
              return { kind: 'prompt-leave', sequence: ++this.#state.sequence, offset: command.offset, index: frame.values.length };
            }
            frame.reference = this.#compile(frame.source, false, 0, undefined, undefined, undefined, true);
            frame.phase = 'expand';
            state.frames.push({ kind: 'word', phase: 'expand', script: frame.script, list: frame.list, command: frame.command,
              reference: frame.reference, word: 0, part: 0, prefix: false, redirect: false, mode: 'scalar', fields: [], patterns: [], pattern: '', value: '', present: false, whitespace: false });
            continue;
          }
          throw new Error('Missing prompt expansion frame');
        }
        if (frame.kind === "word" || frame.kind === "parameter" || frame.kind === "arithmetic" || frame.kind === "arithmetic-subscript") {
          const path = frame.kind === "word" ? [] : frame.path;
          const wordCommand = frame.reference === undefined ? command : this.#program[frame.reference]!.lists[0]!.commands[0]!;
          const word = wordAt(wordCommand, frame.word, frame.redirect, path, frame.element, frame.variant);
          if (!word) throw new Error("Invalid word source");
          const parent = state.frames.at(-2)!;
          if (frame.kind === 'word') {
            const original = wordAt(wordCommand, frame.word, frame.redirect, [], frame.element)!;
            const eligible = !frame.prefix && (frame.mode === 'fields' || parent.kind === 'simple' && frame.mode === 'assignment') ||
              parent.kind === 'array-assignment' && parent.phase === 'value' && frame.mode !== 'scalar' && wordCommand.kind === 'simple' && wordCommand.words[frame.word]!.array?.compound;
            if (original.braces && eligible && (frame.variant !== undefined || (parent.kind === 'array-assignment' ? parent.braceexpand : state.braceexpand)) && (!frame.redirect || !['<<', '<<-', '<<<'].includes(command.redirects[frame.word]!.operator))) {
              if (frame.variant === undefined && frame.phase === 'expand' && frame.part === 0) {
                frame.variant = 0; frame.brace = { fields: [] }; frame.mode = 'fields'; frame.phase = 'brace';
                return { kind: 'before-brace-word', sequence: ++this.#state.sequence, offset: command.offset, index: 0, count: original.braces.count };
              }
              if (frame.phase === 'brace') {
                selectBrace(original.braces, BigInt(frame.variant!), amount => this.#patternWork(amount));
                frame.phase = 'expand';
              }
            }
          }
          const owner = this.#arithmeticOwner(frame);
          let variables = frame.prefix && (owner.kind === 'simple' || owner.kind === 'declaration' || owner.kind === 'export' || owner.kind === 'read' || owner.kind === 'printf' || owner.kind === 'let') ? { ...state.variables, ...owner.assignments, ...(owner.kind === 'declaration' ? owner.pending : {}) } : state.variables;
          const implicitReferences = frame.prefix && 'assignments' in owner ? state.namerefs.filter(name => !Object.hasOwn(owner.assignments, name)) : state.namerefs;
          const wrapper = state.frames.at(-3);
          const sourceParameter = frame.kind === "parameter" ? parameterPart(wordAt(wordCommand, frame.word, frame.redirect, path.slice(0, -1), frame.element, frame.variant)?.parts[path.at(-1)! < 0 ? -path.at(-1)! - 1 : path.at(-1)!]) : undefined;
          let parameter = sourceParameter?.kind === 'parameter' && frame.kind === 'parameter' && typeof frame.target === 'string'
            ? { ...sourceParameter, name: frame.target } : sourceParameter;
          if (parameter && frame.kind === 'parameter' && frame.nameref === undefined && state.namerefs.includes(parameter.name) &&
            !(frame.prefix && 'assignments' in owner && Object.hasOwn(owner.assignments, parameter.name))) {
            frame.nameref = await this.#resolveNameref(parameter.name, variables, false, true);
            if (typeof frame.nameref === 'string' && state.namerefs.includes(frame.nameref)) {
              const name = frame.nameref, local = state.frames.find(entry => 'locals' in entry && Object.hasOwn(entry.locals, name));
              if (local && 'locals' in local) frame.namerefLocal = structuredClone(Object.hasOwn(state.globalWrites, name) ? state.globalWrites[name]!.value : local.locals[name]!.value ?? { kind: 'unset' });
            }
            if (parameter.subscript && frame.nameref !== null && (typeof frame.nameref !== 'string' || !identifier(frame.nameref) && !this.#literalVariable(frame.nameref))) frame.nameref = null;
            if (frame.nameref !== null && !identifier(frame.nameref) && !this.#literalVariable(frame.nameref) && !this.#compileReference(frame.nameref)) {
              if (parameter.length && !state.nounset) frame.nameref = null;
              else frame.namerefInvalid = true;
            }
            return { kind: 'parameter-reference', sequence: ++this.#state.sequence, offset: command.offset, name: parameter.name, target: frame.nameref };
          }
          if (parameter && frame.kind === 'parameter' && frame.namerefInvalid && !parameter.indirect) {
            await this.#diagnostic(joinValues([frame.nameref!, ': invalid variable name for name reference\n']));
            await this.#invalidName(frame); continue;
          }
          if (parameter && frame.kind === 'parameter' && frame.namerefLocal !== undefined) variables = { ...variables, [frame.nameref as string]: frame.namerefLocal };
          if (parameter && frame.kind === 'parameter' && frame.nameref !== undefined) {
            if (typeof frame.nameref === 'string' && (identifier(frame.nameref) || this.#literalVariable(frame.nameref))) parameter = { ...parameter, name: frame.nameref };
            else if (frame.nameref !== null && frame.target === undefined && (!parameter.indirect || !frame.namerefInvalid && !['', '-', '+', '=', '?'].includes(parameter.operator))) {
              if (parameter.length) parameter = { ...parameter, name: valueString(frame.nameref) };
              else { frame.target = frame.nameref; frame.phase = 'reference'; continue; }
            }
          }
          if (parameter?.kind === 'parameter' && frame.kind === 'parameter' && frame.indirect) {
            const selected = this.#program[frame.indirect.reference]!.lists[0]!.commands[0]!;
            if (selected.kind !== 'simple') throw new Error('Invalid indirect reference source');
            parameter = { ...parameter, name: selected.words[0]!.assignment! };
          }
          const missingReference = frame.kind === 'parameter' && (frame.target === null || frame.nameref === null);
          if (frame.kind === 'arithmetic-subscript' && frame.part === word.parts.length) {
            if (parent.kind !== 'word' && parent.kind !== 'arithmetic' && parent.kind !== 'arithmetic-subscript') throw new Error('Invalid arithmetic subscript owner');
            this.#patternWork(frame.value.length + 1);
            let end = parent.value.length - 1;
            while (end > 0) {
              const unit = sliceValue(parent.value, end - 1, end); this.#patternWork(1);
              if (typeof unit !== 'string' || !' \t\r\n'.includes(unit)) break;
              end--;
            }
            let start = end;
            while (start > 0) {
              const unit = sliceValue(parent.value, start - 1, start); this.#patternWork(1);
              if (typeof unit !== 'string' || !identifier('_' + unit)) break;
              start--;
            }
            let value = frame.value;
            if (identifier(sliceValue(parent.value, start, end))) {
              const pieces: Value[] = []; let start = 0;
              for (let index = 0; index < frame.value.length; index++) {
                const unit = sliceValue(frame.value, index, index + 1);
                if (typeof unit !== 'string' || !'[]$`~\\\'"'.includes(unit)) continue;
                pieces.push(sliceValue(frame.value, start, index), '\\', unit); start = index + 1;
              }
              pieces.push(sliceValue(frame.value, start)); value = joinValues(pieces);
            }
            this.#patternWork(value.length);
            expand({ kind: 'value', value, quoted: true }, variables, state.status, state.positional, parent.mode, parent, this.#task.argv0, amount => this.#patternWork(amount), [], implicitReferences, this.#task);
            parent.part++; state.frames.pop(); continue;
          }
          if (frame.kind === 'arithmetic') {
            const part = wordAt(wordCommand, frame.word, frame.redirect, path.slice(0, -1), frame.element, frame.variant)?.parts[path.at(-1)!];
            if (parent.kind !== 'arithmetic-command' && parent.kind !== 'arithmetic-for' && (part?.kind !== 'arithmetic' || parent.kind !== 'word' && parent.kind !== 'parameter' && parent.kind !== 'arithmetic' && parent.kind !== 'arithmetic-subscript')) throw new Error('Invalid arithmetic owner');
            if (frame.phase === 'error') {
              const error = frame.evaluation!.error!, pending = frame.evaluation!.frames.at(-1);
              const writeError = pending?.kind === 'node' && pending.phase === 'write';
              await this.#diagnostic(joinValues([(parent.kind === 'arithmetic-command' || parent.kind === 'arithmetic-for') && error.name === null && !writeError ? '((: ' : '', error.message, '\n']));
              if ((parent.kind === 'arithmetic-command' || parent.kind === 'arithmetic-for') && frame.evaluation!.error!.name === null) {
                parent.status = 1;
                if (parent.kind === 'arithmetic-for') parent.phase = 'finish';
                state.frames.pop(); continue;
              }
              state.status = frame.evaluation!.error!.name === null ? 1 : this.#unboundStatus();
              let target = state.frames.findLastIndex(entry => (entry.kind === 'substitution' || entry.kind === 'subshell') && (entry.phase === 'body' || entry.phase === 'finish') ||
                (entry.kind === 'pipeline' || entry.kind === 'background') || entry.kind === 'trap' && entry.signal === 'EXIT');
              const callback = state.frames.findLastIndex(entry => entry.kind === 'eval' && entry.callback === true);
              let action: 'exit' | 'discard' = 'exit';
              if (callback > target) {
                if (error.name !== null) state.status = 127;
                else target = callback;
              } else if (error.name === null && target < 0) {
                const reader = state.frames.findLastIndex(entry => (entry.kind === 'eval' || entry.kind === 'source' || entry.kind === 'trap') && entry.phase === 'body');
                target = reader + 1; action = 'discard';
              }
              state.frames.push({ kind: 'unwind', script: frame.script, list: frame.list, command: frame.command, phase: 'before', action, status: state.status,
                target, interrupt: 'arithmetic' });
              continue;
            }
            if (frame.phase === 'finish') {
              if (parent.kind === 'arithmetic-command') parent.status = Number(frame.evaluation!.value === '0');
              else if (parent.kind === 'arithmetic-for') {
                if (parent.word === 1) parent.phase = frame.evaluation!.value !== '0' || word.parts.every(part => part.kind === 'text' && !part.quoted && part.value.trim() === '') ? 'iterate' : 'finish';
                else { parent.word = 1; parent.phase = 'header'; }
              }
              else {
                if (part?.kind !== 'arithmetic') throw new Error('Invalid arithmetic expression');
                expand({ kind: 'value', value: frame.evaluation!.value, quoted: part.quoted }, variables, state.status, state.positional, parent.mode, parent, this.#task.argv0, amount => this.#patternWork(amount), [], implicitReferences, this.#task);
                parent.part++;
              }
              state.frames.pop(); continue;
            }
            if (frame.phase === 'evaluate') {
              if (!frame.evaluation) {
                frame.evaluation = this.#createArithmetic(frame.value);
              }
              const event = await this.#advanceArithmetic(frame, frame.evaluation);
              if (event.kind === 'write') return { kind: 'before-arithmetic-assignment', sequence: ++this.#state.sequence, offset: command.offset, name: event.name, key: event.key, value: event.value };
              if (event.kind === 'select') return { kind: 'before-arithmetic-reference', sequence: ++this.#state.sequence, offset: command.offset, name: event.name, subscript: event.subscript };
              if (event.kind === 'error') {
                frame.phase = 'error';
                const error = frame.evaluation.error!;
                return error.name === null ? { kind: 'before-arithmetic-error', sequence: ++this.#state.sequence, offset: command.offset, message: error.message }
                  : { kind: 'before-unbound-variable', sequence: ++this.#state.sequence, offset: command.offset, name: error.name };
              }
              frame.phase = 'finish';
              return { kind: 'arithmetic-leave', sequence: ++this.#state.sequence, offset: command.offset };
            }
            if (frame.part === word.parts.length) {
              frame.phase = 'evaluate';
              return { kind: 'before-arithmetic', sequence: ++this.#state.sequence, offset: command.offset, expression: frame.value };
            }
          }
          if (frame.kind === "parameter") {
            if (parent.kind !== "word" && parent.kind !== "parameter" && parent.kind !== 'arithmetic' && parent.kind !== 'arithmetic-subscript') throw new Error("Invalid parameter owner");
            if (parameter?.kind !== "parameter") throw new Error("Invalid parameter source");
            let recoveredIndex = false, warnedIndex = false;
            if (frame.phase === 'index-error') {
              await this.#diagnostic(joinValues([frame.indexEvaluation!.error!.message, '\n']));
              if (frame.indexEvaluation!.error!.name === null && state.frames.findLastIndex(entry => entry.kind === 'prompt') > signalScope) {
                recoveredIndex = true; frame.phase = 'index';
              } else {
                state.status = frame.indexEvaluation!.error!.name === null ? 1 : this.#unboundStatus();
                const target = state.frames.findLastIndex(entry => (entry.kind === 'substitution' || entry.kind === 'subshell') && (entry.phase === 'body' || entry.phase === 'finish') ||
                  (entry.kind === 'pipeline' || entry.kind === 'background') || entry.kind === 'trap' && entry.signal === 'EXIT');
                state.frames.push({ kind: 'unwind', script: frame.script, list: frame.list, command: frame.command, phase: 'before', action: 'exit', status: state.status, target, interrupt: 'arithmetic' });
                continue;
              }
            }
            if (frame.phase === 'index-warning') {
              await this.#diagnostic(`${parameter.name}: bad array subscript\n`);
              if (state.errexit) {
                const target = state.frames.findLastIndex(entry => (entry.kind === 'substitution' || entry.kind === 'subshell') && (entry.phase === 'body' || entry.phase === 'finish') ||
                  entry.kind === 'pipeline' || entry.kind === 'background' || entry.kind === 'trap' && entry.signal === 'EXIT');
                state.status = 1;
                state.frames.push({ kind: 'unwind', script: frame.script, list: frame.list, command: frame.command, phase: 'before', action: 'exit', status: 1, target, interrupt: 'arithmetic' });
                continue;
              }
              frame.phase = 'index'; warnedIndex = true;
            }
            if (frame.phase === 'subscript' && frame.part === word.parts.length) {
              const variable = Object.hasOwn(variables, parameter.name) ? variables[parameter.name] : undefined;
              frame.phase = 'index';
              if (isArrayVariable(variable) && variable.kind === 'associative' && frame.value.length === 0 && !parameter.length && !frame.destination) {
                frame.phase = 'index-warning';
                return { kind: 'before-arithmetic-error', sequence: ++this.#state.sequence, offset: command.offset, message: `${parameter.name}: bad array subscript` };
              }
            }
            if (frame.phase === 'index') {
              const variable = Object.hasOwn(variables, parameter.name) ? variables[parameter.name] : undefined;
              const vector = parameter.subscript?.plain === '@' || parameter.subscript?.plain === '*';
              if (recoveredIndex) frame.key = '0';
              else if (vector || isArrayVariable(variable) && variable.kind === 'associative') frame.key = frame.value;
              else {
                if (!frame.indexEvaluation) {
                  frame.indexEvaluation = this.#createArithmetic(frame.value);
                }
                const event = await this.#advanceArithmetic(frame, frame.indexEvaluation);
                if (event.kind === 'write') return { kind: 'before-arithmetic-assignment', sequence: ++this.#state.sequence, offset: command.offset, name: event.name, key: event.key, value: event.value };
              if (event.kind === 'select') return { kind: 'before-arithmetic-reference', sequence: ++this.#state.sequence, offset: command.offset, name: event.name, subscript: event.subscript };
                if (event.kind === 'error') {
                  frame.phase = 'index-error';
                  return { kind: 'before-arithmetic-error', sequence: ++this.#state.sequence, offset: command.offset, message: frame.indexEvaluation.error!.message };
                }
                let key = BigInt(frame.indexEvaluation.value);
                if (key < 0n && isArrayVariable(variable)) {
                  const elements = orderedElements(variable, amount => this.#patternWork(amount), this.#task);
                  key += elements.length ? BigInt(elements.at(-1)![0] as string) + 1n : 0n;
                }
                if (key < 0n && !parameter.length && !frame.destination && !warnedIndex) {
                  frame.phase = 'index-warning';
                  return { kind: 'before-arithmetic-error', sequence: ++this.#state.sequence, offset: command.offset, message: `${parameter.name}: bad array subscript` };
                }
                frame.key = String(key);
              }
              frame.arrayMode = vector && !(parameter.operator === ':' && variable !== undefined && (typeof variable === 'string' || Array.isArray(variable))) ? parameter.subscript!.plain as '@' | '*' : 'scalar';
              frame.path[frame.path.length - 1] = -frame.path.at(-1)! - 1;
              frame.phase = 'enter'; frame.part = 0; frame.mode = parent.mode;
              if (parent.regex) frame.regex = [...parent.regex];
              frame.fields = [...parent.fields]; frame.patterns = [...parent.patterns]; frame.pattern = parent.pattern; frame.value = parent.value; frame.present = parent.present; frame.whitespace = parent.whitespace;
              if (parent.quotedEmpty) frame.quotedEmpty = true;
              delete frame.indexEvaluation;
              if (frame.destination) {
                frame.destination.selected = true; frame.phase = 'assign'; frame.part = parameter.word.parts.length; frame.mode = 'assignment';
                frame.value = frame.destination.value; frame.pattern = ''; frame.fields = []; frame.patterns = []; frame.present = true; frame.whitespace = false;
                delete frame.regex; delete frame.quotedEmpty;
              }
              return { kind: 'parameter-reference', sequence: ++this.#state.sequence, offset: command.offset, name: parameter.name, target: frame.key };
            }
            if (frame.phase !== 'subscript') {
            const indirectVector = typeof frame.target === 'string' && (frame.target.endsWith('[@]') || frame.target.endsWith('[*]')) && identifier(frame.target.slice(0, -3)) ? frame.target.at(-2) as '@' | '*' : null;
            const arrayReference = frame.indirect !== undefined || indirectVector !== null || frame.key !== undefined && parameter.subscript !== undefined && frame.target === undefined;
            const indirectNameref = parameter.indirect && frame.nameref !== undefined && frame.nameref !== null;
            const variableName = indirectNameref && frame.target === undefined ? valueString(frame.nameref!) : indirectVector ? parameter.name.slice(0, -3) : parameter.name;
            const variable = Object.hasOwn(variables, variableName) ? variables[variableName] : undefined;
            const namerefOperand = indirectNameref && frame.target === undefined && (!isArrayVariable(variable) || variable.unassigned || ['', '-', '+', '=', '?'].includes(parameter.operator)) ? typeof frame.nameref === 'string' ? variableSpelling(frame.nameref) : frame.nameref : undefined;
            const vector = indirectVector !== null || arrayReference && (frame.arrayMode === '@' || frame.arrayMode === '*');
            const dynamicRandom = variable !== undefined && typeof variable === 'object' && !Array.isArray(variable) && (variable.kind === 'random' || variable.kind === 'srandom' || (variable.kind === 'seconds' || variable.kind === 'epoch-seconds' || variable.kind === 'epoch-realtime')) ? variable : undefined;
            const selecting = frame.phase === 'enter' || frame.phase === 'reference';
            if (dynamicRandom && arrayReference && selecting && !parameter.length) {
              // Bash resolves scalar array syntax before fetching its value; transforms resolve it twice.
              const draws = parameter.operator === '' || ['-', '+', '=', '?'].includes(parameter.operator) ? 1 : parameter.operator === '@a' ? 2 : 3;
              for (let index = 0; index < draws; index++) readVariable(variables, variableName, amount => this.#patternWork(amount), [], state);
            }
            const observed = dynamicRandom && !selecting ? dynamicRandom.unassigned ? undefined : dynamicRandom.value : variable;
            const elements = vector ? orderedElements(observed, amount => this.#patternWork(amount), this.#task) : [];
            const indices = parameter.indices;
            const positionals = vector ? elements.map(element => element[indices ? 0 : 1]) : state.positional;
            const selectedKey = frame.indirect?.key ?? frame.key;
            if (dynamicRandom && arrayReference && !vector && selecting && !parameter.length && selectedKey !== '0') readVariable(variables, variableName, amount => this.#patternWork(amount), [], state);
            const selected = frame.indirect?.unreadable ? undefined : arrayReference && !vector ? isArrayVariable(variable)
              ? readElement(variable, selectedKey!, amount => this.#patternWork(amount)) : selectedKey === '0' || parameter.operator === ':' && (frame.key === '@' || frame.key === '*') ? dynamicRandom && !selecting ? dynamicRandom.unassigned ? undefined : dynamicRandom.value : readVariable(variables, parameter.name, amount => this.#patternWork(amount), [], this.#task) : undefined : undefined;
            if (vector) parameter = { ...parameter, name: indirectVector ?? parameter.subscript!.plain! };
            let operand = namerefOperand !== undefined ? { kind: 'value' as const, value: namerefOperand! } : arrayReference ? vector ? { kind: 'vector' as const, value: parameter.name as '@' | '*', values: positionals }
              : { kind: 'value' as const, value: selected ?? '' } : parameter.name === '!' || parameter.name === '-' || parameter.name === '$' ? { kind: 'value' as const, value: parameter.name === '$' ? '2' : parameter.name === '-' ? optionFlags(state) : state.lastBackground ?? '' } : { kind: parameter.length ? 'length' as const : 'variable' as const, braced: true as const, value: parameter.name };
            if (arrayReference && parameter.length && frame.phase === 'enter') {
              if (!vector && state.nounset && (!isArrayVariable(variable) || variable.unassigned) && (!dynamicRandom || dynamicRandom.unassigned)) {
                frame.phase = 'unbound';
                state.frames.push({ kind: 'unbound', script: frame.script, list: frame.list, command: frame.command, name: parameter.name });
                return { kind: 'before-unbound-variable', sequence: ++this.#state.sequence, offset: command.offset, name: parameter.name };
              }
              if (!vector && isArrayVariable(variable) && variable.kind === 'associative' && !variable.unassigned && selectedKey?.length === 0) {
                frame.phase = 'invalid';
                return { kind: 'before-arithmetic-error', sequence: ++this.#state.sequence, offset: command.offset, message: joinValues([sliceValue(parameter.label!, sourceParameter!.name.length + 1), ': bad array subscript']) };
              }
              const locale = readVariable(variables, 'LC_ALL', amount => this.#patternWork(amount), implicitReferences, this.#task) || readVariable(variables, 'LC_CTYPE', amount => this.#patternWork(amount), implicitReferences, this.#task) || readVariable(variables, 'LANG', amount => this.#patternWork(amount), implicitReferences, this.#task);
              expand({ kind: 'value', value: String(vector ? positionals.length : valueCharacters(selected ?? '', locale !== 'C' && locale !== 'POSIX').length), quoted: parameter.quoted },
                variables, state.status, state.positional, frame.mode, frame, this.#task.argv0, amount => this.#patternWork(amount), [], implicitReferences, this.#task);
              frame.phase = 'finish';
              return { kind: 'parameter-leave', sequence: ++this.#state.sequence, offset: command.offset, name: parameter.name };
            }
            if (frame.phase === 'enter' && parameter.indirect && frame.target === undefined && frame.nameref === undefined) {
              const name = parameter.name;
              const set = arrayReference && !vector ? selected !== undefined : identifier(name) || this.#literalVariable(name) ? readVariable(variables, name, amount => this.#patternWork(amount), [], this.#task) !== undefined : name === '@' || name === '*' ? positionals.length > 0
                : ['?', '#', '-', '$'].includes(name) || Number(name) <= positionals.length;
              const sample: Expansion = { fields: [], patterns: [], pattern: '', value: '', present: false, whitespace: false };
              expand({ ...operand, quoted: true }, variables, state.status, positionals, 'scalar', sample, this.#task.argv0, amount => this.#patternWork(amount), [], implicitReferences, this.#task);
              this.#patternWork(name.length + sample.value.length + 1);
              frame.target = set ? sample.value : null; frame.phase = !set && isArrayVariable(variable) && parameter.operator.startsWith('@') ? 'enter' : 'reference';
              return { kind: 'parameter-reference', sequence: ++this.#state.sequence, offset: command.offset, name, target: frame.target };
            }
            if (frame.phase === 'reference' && !frame.indirect && !indirectVector && frame.target !== null && frame.target !== undefined && indexValue(frame.target, '[') > 0 && sliceValue(frame.target, -1) === ']') {
              let reference: number | undefined;
              try { reference = this.#compile(joinValues([frame.target, '=']), true); }
              catch (reason) { if (!(reason instanceof SyntaxError)) throw reason; }
              const script = reference === undefined ? undefined : this.#program[reference], parsed = script?.lists[0]?.commands[0], word = parsed?.kind === 'simple' ? parsed.words[0] : undefined;
              const array = word?.array, element = array?.elements[0], value = element && array?.words[element.value];
              if (reference !== undefined && script?.lists.length === 1 && script.lists[0]!.commands.length === 1 && parsed?.kind === 'simple' && !parsed.redirects.length && parsed.words.length === 1 &&
                word?.assignment && !word.assignment.endsWith('+') && array && equalValues(array.label, frame.target) && !array.compound && array.elements.length === 1 && element?.subscript !== null && element?.subscript !== undefined &&
                value?.parts.length === 1 && value.parts[0]?.kind === 'text' && value.parts[0].value === '' && frame.target.length > word.assignment.length + 2) {
                frame.indirect = { reference, key: null, unreadable: false, pass: 1, kind: null };
                state.frames.push({ kind: 'indirect-reference', script: frame.script, list: frame.list, command: frame.command, phase: 'expand', reference, name: word.assignment,
                  subscript: sliceValue(frame.target, word.assignment.length + 1, -1), prefix: frame.prefix, expression: '', key: null, arrayKind: null, unreadable: false, evaluation: null });
                continue;
              }
            }
            const invalidReference = frame.phase === 'reference' && !frame.indirect && !indirectVector && (frame.target === null ? identifier(parameter.name) : typeof frame.target !== 'string' ||
              !identifier(frame.target) && !['?', '#', '@', '*', '-', '$'].includes(frame.target) && !(frame.target.length > 0 && [...frame.target].every(character => character >= '0' && character <= '9')));
            if (frame.phase === 'reference' && !invalidReference) frame.phase = 'enter';
            if (frame.phase === "match" || frame.phase === "transform") {
              const operator = parameter.operator;
              if (operator === '@P') {
                if (state.frames.filter(entry => entry.kind === 'prompt').length >= (this.#state.limits.maxSyntaxDepth ?? 128)) throw new Error('Prompt expansion depth limit exceeded');
                frame.phase = 'prompt';
                state.frames.push({ kind: 'prompt', script: frame.script, list: frame.list, command: frame.command, phase: 'decode', cursor: 0, now: null, identity: {}, values: [], source: null, value: '', status: state.status, pipelineStatus: structuredClone(state.variables.PIPESTATUS ?? null) });
                return { kind: 'prompt-enter', sequence: ++this.#state.sequence, offset: command.offset, index: 0 };
              }
              if (operator === '@invalid') {
                await this.#diagnostic(joinValues([parameter.invalidTransform!, ': bad substitution\n']));
                state.status = this.#unboundStatus();
                const target = state.frames.findLastIndex(entry => (entry.kind === 'substitution' || entry.kind === 'subshell') && (entry.phase === 'body' || entry.phase === 'finish') ||
                  entry.kind === 'pipeline' || entry.kind === 'background' || entry.kind === 'trap' && entry.signal === 'EXIT');
                state.frames.push({ kind: 'unwind', script: frame.script, list: frame.list, command: frame.command, phase: 'before', action: 'exit', status: state.status, target, interrupt: 'parameter' });
                continue;
              }
              this.#patternWork(frame.operands!.length);
              const locale = readVariable(variables, 'LC_ALL', amount => this.#patternWork(amount), implicitReferences, this.#task) || readVariable(variables, 'LC_CTYPE', amount => this.#patternWork(amount), implicitReferences, this.#task) || readVariable(variables, 'LANG', amount => this.#patternWork(amount), implicitReferences, this.#task);
              const unicode = locale !== 'C' && locale !== 'POSIX';
              if (operator === '@K' || operator === '@k') {
                frame.operands = frame.arrayTransform ? formatArrayTransform(frame.operands!, frame.arrayTransform, operator, unicode, amount => this.#patternWork(amount))
                  : frame.operands!.map(value => transformParameter(value, '@Q', unicode, amount => this.#patternWork(amount)));
                delete frame.arrayTransform;
              } else if (operator === '@A') {
                frame.operands = formatAssignmentTransform(variableSpelling(variableName), frame.operands!, frame.declaration!, unicode, amount => this.#patternWork(amount));
                delete frame.declaration!.keys;
              } else if (operator === '@a') {
                this.#patternWork(frame.operands!.reduce((size, value) => size + value.length + 1, 0));
              } else if (operator === '@Q' || operator === '@E' || operator === '@U' || operator === '@u' || operator === '@L') {
                frame.operands = frame.operands!.map(value => transformParameter(value, operator, unicode, amount => this.#patternWork(amount)));
              } else if (operator === '^' || operator === '^^' || operator === ',' || operator === ',,') {
                frame.operands = frame.operands!.map(value => modifyCase(value, frame.value || (frame.quotedEmpty ? '' : null), operator,
                  unicode, amount => this.#patternWork(amount), state.extglob));
              } else if (operator === '/' || operator === '//' || operator === '/#' || operator === '/%') {
                frame.operands = frame.operands!.map(value => replacePattern(value, frame.search!, frame.value, operator, amount => this.#patternWork(amount), unicode, state.nocasematch, state.extglob, frame.mode === 'replacement'));
              } else {
                if (operator !== "#" && operator !== "##" && operator !== "%" && operator !== "%%") throw new Error("Invalid removal source");
                frame.operands = frame.operands!.map(value => removePattern(value, frame.value, operator, amount => this.#patternWork(amount), unicode, state.extglob));
              }
              frame.phase = "removed";
              return { kind: "parameter-leave", sequence: ++this.#state.sequence, offset: command.offset, name: parameter.name };
            }
            if (frame.phase === 'slice') {
              const vector = parameter.name === '@' || parameter.name === '*';
              this.#arithmeticWork((vector ? frame.operands!.length : frame.operands![0]!.length) + 1);
              const characters = vector ? frame.operands! : valueCharacters(frame.operands![0]!, frame.unicode);
              const length = word.parts.length === 1 ? BigInt(characters.length) : BigInt(valueString(frame.value));
              let end = length < 0n ? BigInt(characters.length) + length : BigInt(frame.start!) + length;
              // Bash's positional walk selects its first item before testing a wrapped end.
              if (vector && length >= 0n && BigInt.asIntN(64, end) < 0n) end = BigInt(frame.start!) + 1n;
              if (vector && length < 0n || end < BigInt(frame.start!)) frame.phase = 'error';
              else {
                const selected = characters.slice(frame.start!, Number(end > BigInt(characters.length) ? BigInt(characters.length) : end));
                frame.operands = vector ? selected : [joinValues(selected)];
                delete frame.start;
                frame.phase = 'removed';
              }
              return { kind: 'parameter-leave', sequence: ++this.#state.sequence, offset: command.offset, name: parameter.name };
            }
            if (frame.phase === "removed") {
              const locale = readVariable(variables, 'LC_ALL', amount => this.#patternWork(amount), implicitReferences, this.#task) || readVariable(variables, 'LC_CTYPE', amount => this.#patternWork(amount), implicitReferences, this.#task) || readVariable(variables, 'LANG', amount => this.#patternWork(amount), implicitReferences, this.#task);
              const unicode = locale !== 'C' && locale !== 'POSIX';
              if (parameter.operator === '@A' && frame.declaration?.vector && !missingReference) {
                const positional = variableName === '@' || variableName === '*';
                const ifs = readVariable(variables, 'IFS', amount => this.#patternWork(amount), implicitReferences, this.#task) ?? ' \t\n';
                const scalar = parent.mode === 'scalar' || parent.mode === 'assignment' || parent.mode === 'pattern' || parent.mode === 'replacement' || parent.mode === 'regex';
                const separator = parameter.indirect ? ' ' : valueCharacters(ifs, unicode)[0] ?? (parameter.name === '@' ? ' ' : '');
                const joined = positional && frame.operands!.length > 0 ? joinValues([frame.operands![0]!, ' ', joinValues(frame.operands!.slice(1), separator)]) : joinValues(frame.operands!);
                this.#patternWork(joined.length + 1);
                if (scalar || parameter.name === '*' || indirectNameref) {
                  expand({ kind: 'value', value: joined, quoted: parameter.quoted }, variables, state.status, positionals, parent.mode, parent, this.#task.argv0, amount => this.#patternWork(amount), [], implicitReferences, this.#task);
                } else if (!parameter.quoted && ifs.length > 0) {
                  expand({ kind: 'value', value: joined, quoted: false }, variables, state.status, positionals, parent.mode, parent, this.#task.argv0, amount => this.#patternWork(amount), [], implicitReferences, this.#task);
                } else {
                  const result: Expansion = { fields: [], patterns: [], value: '', pattern: '', present: false, whitespace: false };
                  const scope = { ...variables, IFS: ifs.length ? ifs : ' ' };
                  for (let index = 0; index < frame.operands!.length; index++) {
                    if (positional && (index === 1 || parameter.indirect && index > 1)) expand({ kind: 'value', value: ' ', quoted: false }, scope, state.status, positionals, 'fields', result, this.#task.argv0, amount => this.#patternWork(amount), [], implicitReferences.filter(name => name !== 'IFS'), this.#task);
                    if (positional && index > 1 && !parameter.indirect) {
                      if (result.present) result.fields.push(result.value);
                      result.value = ''; result.pattern = ''; result.present = false; result.whitespace = false;
                    }
                    expand({ kind: 'value', value: frame.operands![index]!, quoted: index > 0 }, scope, state.status, positionals, 'fields', result, this.#task.argv0, amount => this.#patternWork(amount), [], implicitReferences.filter(name => name !== 'IFS'), this.#task);
                  }
                  if (result.present) result.fields.push(result.value);
                  expand({ kind: 'vector', value: '@', values: result.fields, quoted: parameter.quoted }, variables, state.status, positionals, parent.mode, parent, this.#task.argv0, amount => this.#patternWork(amount), [], implicitReferences, this.#task);
                }
              } else if (indirectNameref && vector && !missingReference) {
                const { name, quoted, operator } = parameter;
                const ifs = readVariable(variables, 'IFS', amount => this.#patternWork(amount), implicitReferences, this.#task) ?? ' \t\n';
                const assignment = parent.mode === 'assignment';
                const separator = assignment && !quoted && name === '@' && ['/', '//', '/#', '/%'].includes(operator) ? ' '
                  : valueCharacters(ifs, unicode)[0] ?? (name === '@' || !quoted && !assignment ? ' ' : '');
                const values = frame.operands!.map(value => {
                  if (!assignment && quoted && name === '@' && value === '' && frame.operands!.length > 1) return '\x7f';
                  if (!quoted && ifs === '' && (!assignment || name === '@') && ['#', '##', '%', '%%'].includes(operator)) {
                    this.#patternWork(value.length + 1);
                    return joinValues(valueCharacters(value).map(character => character === ' ' || character === '\x01' || character === '\x7f' ? joinValues(['\x01', character]) : character));
                  }
                  return value;
                });
                const joined = joinValues(values, separator); this.#patternWork(joined.length + 1);
                expand({ kind: 'value', value: joined, quoted: quoted }, variables, state.status, positionals, parent.mode, parent, this.#task.argv0, amount => this.#patternWork(amount), [], implicitReferences, this.#task);
              } else if (parameter.indirect && !missingReference && (parameter.name === '@' || parameter.name === '*') &&
                [':', '#', '##', '%', '%%', '@Q', '@E', '@U', '@u', '@L', '@a', '@K', '@k'].includes(parameter.operator)) {
                const scalar = parent.mode === 'scalar' || parent.mode === 'assignment' || parent.mode === 'pattern' || parent.mode === 'replacement' || parent.mode === 'regex';
                const ifs = readVariable(variables, 'IFS', amount => this.#patternWork(amount), implicitReferences, this.#task) ?? ' \t\n';
                const quotedStar = parameter.name === '*' && parameter.quoted && !scalar;
                const joined = scalar || quotedStar || !parameter.quoted || ifs.length > 0 && indexValue(ifs, ' ') < 0;
                this.#patternWork(frame.operands!.reduce((size, value) => size + value.length + 1, 0));
                // Indirect positional edge/slice expansions use a space-separated result.
                // Bash retains its empty-argument marker in a quoted star command word.
                if (parent.mode === 'assignment' && !parameter.quoted && ifs === '' && parameter.operator.startsWith('@')) {
                  expand({ kind: 'value', value: joinValues(valueCharacters(joinValues(frame.operands!, ' ')).filter(character => character !== '\x01' && character !== '\x7f')), quoted: false },
                    variables, state.status, positionals, parent.mode, parent, this.#task.argv0, amount => this.#patternWork(amount), [], implicitReferences, this.#task);
                } else if (!scalar && !parameter.quoted && ifs === '') {
                  const value = valueCharacters(joinValues(frame.operands!, ' ')), scope = { ...variables, IFS: ' ' };
                  let start = 0;
                  for (let index = 0; index <= value.length; index++) {
                    const character = value[index];
                    if (index < value.length && character !== '\x01' && character !== '\x7f') continue;
                    if (index > start) expand({ kind: 'value', value: joinValues(value.slice(start, index)), quoted: false }, scope, state.status, positionals, parent.mode, parent, this.#task.argv0, amount => this.#patternWork(amount), [], implicitReferences.filter(name => name !== 'IFS'), this.#task);
                    if (character === '\x01' || character === '\x7f') {
                      const escaped = character === '\x01' && index + 1 < value.length ? value[index + 1]! : '';
                      expand({ kind: 'value', value: escaped, quoted: true }, scope, state.status, positionals, parent.mode, parent, this.#task.argv0, amount => this.#patternWork(amount), [], implicitReferences.filter(name => name !== 'IFS'), this.#task);
                      index += escaped === '' ? 0 : 1;
                    }
                    start = index + 1;
                  }
                } else expand(joined && (scalar || parameter.name === '*' || frame.operands!.length > 0)
                  ? parameter.name === '@' && !scalar && parameter.quoted
                    ? { kind: 'vector', value: '@', values: [joinValues(frame.operands!, ' ')], quoted: true }
                    : { kind: 'value', value: joinValues(frame.operands!.map(value => quotedStar && value === '' && frame.operands!.length > 1 ? '\x7f' : value), ' '), quoted: parameter.quoted }
                  : { kind: 'vector', value: parameter.name, values: frame.operands!, quoted: parameter.quoted },
                variables, state.status, positionals, parent.mode, parent, this.#task.argv0, amount => this.#patternWork(amount), [], implicitReferences, this.#task);
              } else expand(missingReference
                ? { kind: 'value', value: frame.operands![0]!, quoted: parameter.quoted }
                : parameter.name === '@' && parent.mode === 'assignment' && parameter.operator.startsWith('@') && parameter.operator.length === 2
                ? { kind: 'value', value: joinValues(frame.operands!, valueCharacters(readVariable(variables, 'IFS', amount => this.#patternWork(amount), implicitReferences, this.#task) ?? ' \t\n', unicode)[0] || ' '), quoted: parameter.quoted }
                : parameter.operator === '*'
                ? { kind: 'value', value: joinValues(frame.operands!, valueCharacters(readVariable(variables, 'IFS', amount => this.#patternWork(amount), implicitReferences, this.#task) ?? ' \t\n', unicode)[0] ?? ''), quoted: parameter.quoted }
                : parameter.operator === '@'
                  ? { kind: 'vector', value: '@', values: frame.operands!, quoted: parameter.quoted }
                : parameter.name === "@" || parameter.name === "*"
                ? { kind: "vector", value: parameter.name, values: frame.operands!, quoted: parameter.quoted }
                : { kind: "value", value: frame.operands![0]!, quoted: parameter.quoted },
              variables, state.status, positionals, parent.mode, parent, this.#task.argv0, amount => this.#patternWork(amount), [], implicitReferences, this.#task);
              parent.part++;
              state.frames.pop();
              continue;
            }
            if (frame.phase === "error" || frame.phase === "invalid" || invalidReference) {
              const label = missingReference && !invalidReference ? '!' + parameter.name : this.#literalVariable(parameter.name) ? sourceParameter!.name : parameter.name;
              const message = parameter.length && parameter.subscript ? joinValues([sliceValue(parameter.label!, sourceParameter!.name.length + 1), ': bad array subscript'])
                : invalidReference ? frame.target === null ? `${parameter.name}: invalid indirect expansion` : joinValues([frame.target!, ': invalid variable name'])
                : parameter.operator === ':' ? `${parameter.name}: substring expression < 0`
                : frame.phase === "invalid" ? missingReference && parameter.name !== '@' && parameter.name !== '*' ? `${label}: invalid indirect expansion` : `$${label}: cannot assign in this way`
                : joinValues([`${label}: `, parameter.word.parts.length === 0 ? parameter.colon ? "parameter null or not set" : "parameter not set"
                  : joinValues([...frame.fields, ...(frame.present ? [frame.value] : [])], " ")]);
              await this.#diagnostic(joinValues([message, '\n']));
              state.status = parameter.operator === '?' && frame.phase === 'error' ? this.#unboundStatus() : 1;
              let target = state.frames.findLastIndex(entry => (entry.kind === "substitution" || entry.kind === "subshell") && (entry.phase === "body" || entry.phase === "finish") ||
                (entry.kind === "pipeline" || entry.kind === "background") || entry.kind === "trap" && entry.signal === "EXIT");
              let action: 'exit' | 'discard' = 'exit';
              if (state.frames.slice(target + 1).some(entry => entry.kind === 'eval' && entry.callback)) state.status = 127;
              else if (parameter.operator === ':' && frame.phase === 'error' && !invalidReference) {
                const redirect = frame.redirect ? state.frames.findLastIndex(entry => entry.kind === 'redirect' && entry.phase === 'targets' &&
                  entry.script === frame.script && entry.list === frame.list && entry.command === frame.command) : -1;
                const body = state.frames[redirect + 1];
                if (redirect > target && body?.kind === 'simple' && this.#externalCommand(body)) { target = redirect + 1; action = 'discard'; }
                else if (target < 0) {
                  const reader = state.frames.findLastIndex(entry => (entry.kind === 'eval' || entry.kind === 'source' || entry.kind === 'trap') && entry.phase === 'body');
                  target = reader + 1; action = 'discard';
                }
              }
              state.frames.push({ kind: "unwind", script: frame.script, list: frame.list, command: frame.command,
                phase: "before", action, status: state.status, target, interrupt: "parameter" });
              continue;
            }
            if (frame.phase === "assign") {
              if (arrayReference && parameter.subscript && frame.arrayMode === 'scalar' && !frame.destination) {
                frame.destination = { value: frame.value, selected: false }; frame.phase = 'subscript'; frame.part = 0; frame.mode = 'scalar';
                frame.path[frame.path.length - 1] = -frame.path.at(-1)! - 1;
                frame.value = ''; frame.pattern = ''; frame.fields = []; frame.patterns = []; frame.present = false; frame.whitespace = false;
                delete frame.key; delete frame.arrayMode; delete frame.regex; delete frame.quotedEmpty;
                continue;
              }
              if (frame.nameref === null && readVariable(variables, parameter.name, amount => this.#patternWork(amount), [], this.#task) !== undefined) { await this.#invalidName(frame); continue; }
              if (state.readonlyVariables.includes(parameter.name)) { await this.#readonlyExit(frame, parameter.name); continue; }
              if (arrayReference && (frame.key?.length === 0 || typeof frame.key === 'string' && frame.key.startsWith('-') && (!isArrayVariable(variable) || variable.kind !== 'associative'))) {
                await this.#diagnostic(joinValues([parameter.label ?? parameter.name, ': bad array subscript\n']));
                state.status = 1;
                const target = state.frames.findLastIndex(entry => (entry.kind === 'substitution' || entry.kind === 'subshell') && (entry.phase === 'body' || entry.phase === 'finish') || entry.kind === 'pipeline' || entry.kind === 'background' || entry.kind === 'trap' && entry.signal === 'EXIT');
                state.frames.push({ kind: 'unwind', script: frame.script, list: frame.list, command: frame.command, phase: 'before', action: 'exit', status: 1, target, interrupt: 'parameter', subscriptFailure: true }); continue;
              }
              const destination = frame.prefix && (owner.kind === 'read' || owner.kind === 'printf') && Object.hasOwn(owner.assignments, parameter.name) ? owner.assignments : state.variables;
              const selected = destination[parameter.name];
              if (isArrayVariable(selected) && selected.callStack) {
                state.status = 1;
                const target = state.frames.findLastIndex(entry => (entry.kind === 'substitution' || entry.kind === 'subshell') && (entry.phase === 'body' || entry.phase === 'finish') || entry.kind === 'pipeline' || entry.kind === 'background' || entry.kind === 'trap' && entry.signal === 'EXIT');
                state.frames.push({ kind: 'unwind', script: frame.script, list: frame.list, command: frame.command, phase: 'before', action: 'exit', status: 1, target, interrupt: 'parameter' }); continue;
              }
              const value = this.#integerValue(frame, parameter.name, frame.value);
              if (value === null) continue;
              frame.value = value;
              if (!arrayReference && state.namerefs.includes(parameter.name) && frame.namerefLocal === undefined && !identifier(value) && !this.#compileReference(value)) {
                await this.#invalidName(frame, value); continue;
              }
              if (arrayReference) {
                const kind = isArrayVariable(variable) ? variable.kind : 'indexed';
                this.#writeElement(destination, parameter.name, frame.key!, frame.value, kind, amount => this.#patternWork(amount));
              } else {
                this.#writeVariable(destination, parameter.name, frame.value, amount => this.#patternWork(amount));
                if (destination === state.variables) this.#autoexport(parameter.name);
              }
              if (this.#caseAttribute(parameter.name)) {
                const assigned = destination[parameter.name];
                frame.value = isArrayVariable(assigned) ? readElement(assigned, arrayReference ? frame.key! : '0', amount => this.#patternWork(amount)) ?? '' : readVariable(destination, parameter.name, amount => this.#patternWork(amount), [], this.#task) ?? '';
              }
              if (frame.prefix && (owner.kind === "simple" || owner.kind === "let") && Object.hasOwn(owner.assignments, parameter.name)) this.#writeVariable(owner.assignments, parameter.name, frame.value, amount => this.#patternWork(amount));
              expand({ kind: "value", value: frame.value, quoted: parameter.quoted }, frame.prefix && (owner.kind === 'simple' || owner.kind === 'declaration' || owner.kind === 'export' || owner.kind === 'read' || owner.kind === 'printf' || owner.kind === 'let') ? { ...state.variables, ...owner.assignments, ...(owner.kind === 'declaration' ? owner.pending : {}) } : state.variables,
                state.status, positionals, parent.mode, parent, this.#task.argv0, amount => this.#patternWork(amount), [], implicitReferences, this.#task);
              parent.part++;
              state.frames.pop();
              continue;
            }
            if (frame.phase === "finish") {
              if (frame.regex) parent.regex = frame.regex;
              parent.fields = frame.fields; parent.patterns = frame.patterns; parent.pattern = frame.pattern; parent.value = frame.value; parent.present = frame.present; parent.whitespace = frame.whitespace;
              if (frame.quotedEmpty) parent.quotedEmpty = true;
              parent.part++;
              state.frames.pop();
              continue;
            }
            if (frame.phase === "enter") {
              const { name } = parameter;
              if (parameter.indirect && frame.nameref === null) { frame.target = null; frame.phase = 'reference'; continue; }
              if (parameter.operator === '@' || parameter.operator === '*') {
                const names: Value[] = [];
                for (const name of Object.keys(variables)) {
                  this.#patternWork(name.length + parameter.name.length + 1);
                  const value = variables[name]!;
                  if ((identifier(name) || this.#literalVariable(name)) && indexValue(variableSpelling(name), parameter.name) === 0 && !(typeof value === 'object' && !Array.isArray(value) && (value.kind === 'unset' || isArrayVariable(value) && value.unassigned))) names.push(variableSpelling(name));
                }
                names.sort((left, right) => {
                  this.#patternWork(Math.min(left.length, right.length) + 1);
                  return compareValues(left, right);
                });
                frame.operands = names; frame.phase = 'removed';
                return { kind: 'parameter-leave', sequence: ++this.#state.sequence, offset: command.offset, name };
              }
              const sampled = !arrayReference && variable !== undefined && typeof variable === 'object' && !Array.isArray(variable) && (variable.kind === 'random' || variable.kind === 'srandom' || (variable.kind === 'seconds' || variable.kind === 'epoch-seconds' || variable.kind === 'epoch-realtime'))
                ? readVariable(variables, variableName, amount => this.#patternWork(amount), [], state) : undefined;
              if (!arrayReference && dynamicRandom && namerefOperand === undefined) {
                if (parameter.length) readVariable(variables, variableName, amount => this.#patternWork(amount), [], state);
                operand = { kind: 'value', value: parameter.length ? String(sampled?.length ?? 0) : sampled ?? '' };
              }
              const set = namerefOperand !== undefined || !missingReference && (arrayReference && !vector ? selected !== undefined : name === "@" || name === "*" ? positionals.length > 0
                : name === "!" ? state.lastBackground !== null : name === "?" || name === "#" || name === "-" || name === "$" ? true
                  : identifier(name) || this.#literalVariable(name) ? !arrayReference && dynamicRandom ? sampled !== undefined : readVariable(variables, name, amount => this.#patternWork(amount), [], this.#task) !== undefined : Number(name) <= positionals.length);
              if (parameter.operator === '') {
                if (!set && state.nounset && (missingReference || name !== '@' && name !== '*')) {
                  if (sourceParameter?.kind !== 'parameter') throw new Error('Invalid indirect source');
                  const name = (sourceParameter.indirect ? '!' : '') + sourceParameter.name;
                  frame.phase = 'unbound';
                  state.frames.push({ kind: 'unbound', script: frame.script, list: frame.list, command: frame.command, name });
                  return { kind: 'before-unbound-variable', sequence: ++this.#state.sequence, offset: command.offset, name };
                }
                expand({ ...(missingReference ? { kind: 'value' as const, value: parameter.length ? '0' : '' } : operand), quoted: parameter.quoted }, variables, state.status, positionals, frame.mode, frame, this.#task.argv0, amount => this.#patternWork(amount), [], implicitReferences, this.#task);
                frame.phase = 'finish';
                return { kind: 'parameter-leave', sequence: ++this.#state.sequence, offset: command.offset, name };
              }
              const transform = parameter.operator === '@P' || parameter.operator === '@Q' || parameter.operator === '@E' || parameter.operator === '@U' || parameter.operator === '@u' || parameter.operator === '@L' || parameter.operator === '@a' || parameter.operator === '@A' || parameter.operator === '@K' || parameter.operator === '@k' || parameter.operator === '@invalid';
              const casing = parameter.operator === '^' || parameter.operator === '^^' || parameter.operator === ',' || parameter.operator === ',,';
              const replacement = parameter.operator === '/' || parameter.operator === '//' || parameter.operator === '/#' || parameter.operator === '/%';
              if (transform || replacement || casing || parameter.operator === ':' || parameter.operator === "#" || parameter.operator === "##" || parameter.operator === "%" || parameter.operator === "%%") {
                if (!arrayReference && dynamicRandom && namerefOperand === undefined) { readVariable(variables, variableName, amount => this.#patternWork(amount), [], state); readVariable(variables, variableName, amount => this.#patternWork(amount), [], state); }
                if (!set && state.nounset && frame.indirect?.pass !== 2 && (missingReference || name !== "@" && name !== "*")) {
                  const diagnosticName = sourceParameter?.kind === 'parameter' ? (sourceParameter.indirect ? '!' : '') + sourceParameter.name : name;
                  frame.phase = "unbound";
                  state.frames.push({ kind: "unbound", script: frame.script, list: frame.list, command: frame.command, name: diagnosticName });
                  return { kind: "before-unbound-variable", sequence: ++this.#state.sequence, offset: command.offset, name: diagnosticName };
                }
                if (frame.nameref === undefined && frame.indirect?.pass === 1 && (parameter.operator === '@a' || parameter.operator === '@A' || set &&
                  (!['#', '##', '%', '%%'].includes(parameter.operator) || selected?.length))) {
                  frame.indirect.pass = 2; frame.indirect.key = null; frame.indirect.kind = null; frame.indirect.unreadable = false; frame.phase = 'reference';
                  state.frames.push({ kind: 'indirect-reference', script: frame.script, list: frame.list, command: frame.command, phase: 'expand', reference: frame.indirect.reference, name: variableName,
                    subscript: sliceValue(frame.target!, variableName.length + 1, -1), prefix: frame.prefix, expression: '', key: null, arrayKind: null, unreadable: false, evaluation: null });
                  continue;
                }
                if (parameter.operator === '@a' || parameter.operator === '@A') {
                  const exported = identifier(variableName) && (state.exported.includes(variableName) || frame.prefix &&
                    (owner.kind === 'read' || owner.kind === 'printf' || owner.kind === 'let' || owner.kind === 'declaration' || owner.kind === 'simple' && owner.args.length > 0) && Object.hasOwn(owner.assignments, variableName));
                  const attributes = (isArrayVariable(variable) ? variable.kind === 'indexed' ? 'a' : 'A' : '') + (this.#integerAttribute(variableName) ? 'i' : '') + (state.readonlyVariables.includes(variableName) ? 'r' : '') + (state.tracedVariables.includes(variableName) ? 't' : '') + (exported ? 'x' : '') + (this.#caseAttribute(variableName) ?? '');
                  const count = vector ? isArrayVariable(variable) ? variable.unassigned ? 1 : elements.length : attributes ? 1 : 0
                    : name === '@' || name === '*' ? positionals.length : 1;
                  this.#patternWork(attributes.length + count + 1);
                  if (parameter.operator === '@a') frame.operands = Array<Value>(count).fill(attributes);
                  else {
                    const array = isArrayVariable(variable);
                    frame.declaration = { attributes, vector: vector && array || !arrayReference && (name === '@' || name === '*') };
                    if (vector && array) {
                      frame.operands = elements.map(entry => entry[1]);
                      if (!variable.unassigned) frame.declaration.keys = elements.map(entry => entry[0]);
                    } else if (!arrayReference && (name === '@' || name === '*')) frame.operands = [...positionals];
                    else {
                      const value = sampled ?? (arrayReference ? vector ? readVariable(variables, variableName, amount => this.#patternWork(amount), [], this.#task) : selected : readVariable(variables, variableName, amount => this.#patternWork(amount), [], this.#task));
                      frame.operands = value === undefined ? [] : [namerefOperand ?? value];
                    }
                    this.#patternWork(frame.operands.reduce((size, value) => size + value.length + 1, 0));
                  }
                } else if (!missingReference && (name === "@" || name === "*")) {
                  if (parameter.operator === ':') {
                    this.#arithmeticWork(positionals.length + 1);
                    frame.operands = vector ? [...positionals] : parameter.indirect && positionals.length === 0 ? [] : [this.#task.argv0, ...positionals];
                    if (vector && (variable === undefined || typeof variable === 'string' || Array.isArray(variable) || variable.kind === 'indexed')) frame.arrayIndices = elements.map(([key]) => key as string);
                  } else {
                    this.#patternWork(positionals.length);
                    frame.operands = [...positionals];
                  }
                } else {
                  const sample: Expansion = { fields: [], patterns: [], pattern: "", value: "", present: false, whitespace: false };
                  expand({ ...(missingReference ? { kind: 'value' as const, value: parameter.length ? '0' : '' } : operand), quoted: true }, variables, state.status, positionals, "scalar", sample, this.#task.argv0, amount => this.#patternWork(amount), [], implicitReferences, this.#task);
                  frame.operands = [sample.value];
                }
                if ((parameter.operator === '@K' || parameter.operator === '@k') && vector && isArrayVariable(variable) && elements.length > 0) {
                  frame.arrayTransform = { kind: variable.kind, keys: elements.map(([key]) => key) };
                  this.#patternWork(frame.arrayTransform.keys.reduce((size, key) => size + key.length + 1, 0));
                }
                if (parameter.operator === ':') frame.unicode = !['C', 'POSIX'].some(locale => locale === (readVariable(variables, 'LC_ALL', amount => this.#patternWork(amount), implicitReferences, this.#task) || readVariable(variables, 'LC_CTYPE', amount => this.#patternWork(amount), implicitReferences, this.#task) || readVariable(variables, 'LANG', amount => this.#patternWork(amount), implicitReferences, this.#task)));
                delete frame.quotedEmpty; delete frame.regex;
                frame.mode = parameter.operator === ':' ? 'scalar' : "pattern";
                frame.fields = []; frame.patterns = []; frame.pattern = ""; frame.value = ""; frame.present = false; frame.whitespace = false;
                if (parameter.operator === '@A' ? missingReference || !frame.declaration!.attributes && frame.operands.length === 0 : frame.operands.length === 0 || missingReference || (parameter.operator === ':' ? !set && name !== '@' && name !== '*' : parameter.operator === '@a' ? false : transform || casing || replacement ? !set : name !== "@" && name !== "*" && frame.operands[0] === "")) {
                  if (parameter.operator === '@A' && (missingReference || !frame.declaration!.vector)) frame.operands = !missingReference && (name === '@' || name === '*') ? [] : [''];
                  frame.phase = "removed";
                  return { kind: "parameter-leave", sequence: ++this.#state.sequence, offset: command.offset, name };
                }
                if (transform) {
                  frame.phase = "transform";
                  return { kind: "before-parameter-transform", sequence: ++this.#state.sequence, offset: command.offset, name };
                }
                frame.phase = "expand";
              } else {
                let available = set;
                if (set && parameter.colon) {
                  if (name === "@" || name === "*" && !parameter.quoted && frame.mode !== "scalar" && frame.mode !== 'assignment' && frame.mode !== "pattern" && frame.mode !== 'replacement' && frame.mode !== 'regex') {
                    available = positionals.length > 1 || positionals[0] !== "";
                  } else {
                    const sample: Expansion = { fields: [], patterns: [], pattern: "", value: "", present: false, whitespace: false };
                    expand({ ...operand, quoted: true }, variables, state.status, positionals, "scalar", sample, this.#task.argv0, amount => this.#patternWork(amount), [], implicitReferences, this.#task);
                    available = sample.value !== "";
                  }
                }
                if (parameter.operator === "+" ? available : !available) {
                  if (parameter.operator === "=" && (!identifier(name) && !this.#literalVariable(name) || frame.indirect !== undefined)) {
                    frame.phase = "invalid";
                    return { kind: "parameter-leave", sequence: ++this.#state.sequence, offset: command.offset, name };
                  }
                  frame.phase = "expand";
                  if (parameter.operator === "=" || parameter.operator === "?") {
                    delete frame.quotedEmpty; delete frame.regex;
                    frame.mode = parameter.operator === "=" ? "assignment" : "message";
                    frame.fields = []; frame.patterns = []; frame.pattern = ""; frame.value = ""; frame.present = false; frame.whitespace = false;
                  }
                  if (parameter.quoted && parameter.operator !== "?") {
                    frame.present = true; frame.whitespace = false;
                    if (frame.mode === 'pattern') frame.quotedEmpty = true;
                  }
                } else {
                  if (missingReference || parameter.operator !== "+" || name !== "@" || set || frame.mode === "scalar" || frame.mode === 'assignment' || frame.mode === "pattern" || frame.mode === 'replacement' || frame.mode === 'regex') {
                    expand({ ...(parameter.operator !== "+" ? operand : { kind: "value" as const, value: "" }), quoted: parameter.quoted },
                      variables, state.status, positionals, frame.mode, frame, this.#task.argv0, amount => this.#patternWork(amount), state.directoryStack, implicitReferences, this.#task);
                  }
                  frame.phase = "finish";
                  return { kind: "parameter-leave", sequence: ++this.#state.sequence, offset: command.offset, name };
                }
              }
            }
            if (word.replacementStart !== undefined && frame.part === word.replacementStart && frame.search === undefined) {
              frame.search = frame.value;
              frame.value = ''; frame.pattern = ''; frame.present = false; frame.whitespace = false;
              delete frame.quotedEmpty;
              frame.mode = state.patsub_replacement ? 'replacement' : 'scalar';
            }
            if (parameter.operator === ':' && frame.part === 1 && frame.start === undefined) {
              const vector = parameter.name === '@' || parameter.name === '*';
              this.#arithmeticWork((vector ? frame.operands!.length : frame.operands![0]!.length) + 1);
              const size = frame.arrayIndices ? frame.arrayIndices.length ? BigInt(frame.arrayIndices.at(-1)!) + 1n : 0n : BigInt(vector ? frame.operands!.length : valueCharacters(frame.operands![0]!, frame.unicode).length);
              const offset = BigInt(valueString(frame.value));
              const start = offset < 0n ? size + offset : offset;
              if (start < 0n || start > size) {
                frame.operands = vector ? [] : ['']; frame.phase = 'removed';
                return { kind: 'parameter-leave', sequence: ++this.#state.sequence, offset: command.offset, name: parameter.name };
              }
              frame.start = frame.arrayIndices ? frame.arrayIndices.filter(key => BigInt(key) < start).length : Number(start); frame.value = ''; frame.present = false;
            }
            if (frame.part === word.parts.length) {
              if (parameter.operator === ':') {
                frame.phase = 'slice';
                return { kind: 'before-parameter-slice', sequence: ++this.#state.sequence, offset: command.offset, name: parameter.name };
              }
              if (frame.operands !== undefined) {
                frame.phase = "match";
                return { kind: "before-parameter-match", sequence: ++this.#state.sequence, offset: command.offset, name: parameter.name };
              }
              frame.phase = parameter.operator === "=" ? "assign" : parameter.operator === "?" ? "error" : "finish";
              return { kind: "parameter-leave", sequence: ++this.#state.sequence, offset: command.offset, name: parameter.name };
            }
            }
          } else if (frame.kind === 'word' && !frame.redirect && parent.kind !== "prompt" && parent.kind !== "coproc" && parent.kind !== "simple" && parent.kind !== "for" && parent.kind !== "select" && parent.kind !== "case" && parent.kind !== 'conditional' && parent.kind !== 'array-assignment' && parent.kind !== 'declaration-operand' && parent.kind !== 'unset' && parent.kind !== 'arithmetic-reference' && parent.kind !== 'indirect-reference' && parent.kind !== 'binding-reference' && parent.kind !== 'read-target' && parent.kind !== 'descriptor-target' && parent.kind !== 'wait-target') throw new Error("Invalid expansion owner");
          if (frame.part === word.parts.length) {
            if (frame.kind !== 'word') throw new Error('Invalid completed expansion');
            if (frame.phase === 'error') {
              if (wrapper?.kind !== 'redirect' || !frame.diagnostic) throw new Error('Invalid redirection diagnostic');
              const redirect = command.redirects[wrapper.index]!;
              const label = redirect.variable ?? (frame.fields.length === 1 ? frame.fields[0]! : formatShell({ word: redirect.word, observation: true }, this.#program, amount => this.#patternWork(amount)));
              state.frames.pop();
              this.#admitCommand();
              await this.#diagnostic(joinValues([label, ': ambiguous redirect\n']));
              state.frames.pop(); state.status = negate ? 0 : 1; wrapper.phase = 'body';
              if (parent.kind === 'simple' && this.#externalCommand(parent)) this.#childChanged(state, state.frames.length - 1);
              return this.#completed(frame, true);
            }
            if (frame.phase === 'expand') {
              if (frame.present) { frame.fields.push(frame.value); frame.patterns.push(frame.pattern); }
              frame.value = ''; frame.pattern = ''; frame.present = false; frame.whitespace = false;
              frame.phase = 'finish';
              if (frame.mode === 'fields' && !state.noglob && frame.patterns.some(pattern =>
                (indexValue(pattern, '*') >= 0 || indexValue(pattern, '?') >= 0 || indexValue(pattern, '[') >= 0 || state.extglob && indexValue(pattern, '(') >= 0) &&
                hasPattern(pattern, amount => this.#patternWork(amount), state.extglob))) {
                frame.phase = 'glob';
                const locale = readVariable(variables, 'LC_ALL', amount => this.#patternWork(amount), implicitReferences, this.#task) || readVariable(variables, 'LC_CTYPE', amount => this.#patternWork(amount), implicitReferences, this.#task) || readVariable(variables, 'LANG', amount => this.#patternWork(amount), implicitReferences, this.#task);
                state.frames.push({ kind: 'glob', ignore: state.globignore, globskipdots: state.globskipdots, failglob: state.failglob, globstar: state.globstar, extglob: state.extglob, nullglob: state.nullglob, dotglob: state.dotglob, nocaseglob: state.nocaseglob, unicode: locale !== 'C' && locale !== 'POSIX', script: frame.script, list: frame.list, command: frame.command, cwd: state.cwd,
                  phase: 'field', readPage: false, index: 0, components: [], pending: [], current: null, entries: [], matches: [], result: [] });
                return { kind: 'glob-enter', sequence: ++this.#state.sequence, offset: command.offset };
              }
            }
            if (frame.brace) {
              const original = wordAt(wordCommand, frame.word, frame.redirect, [], frame.element)!;
              this.#patternWork(frame.fields.reduce((size, value) => size + value.length + 1, 0) + 1);
              for (const value of frame.fields) frame.brace.fields.push(value);
              if (BigInt(frame.variant! + 1) < BigInt(original.braces!.count)) {
                frame.variant!++; frame.part = 0; frame.phase = 'brace'; frame.fields = []; frame.patterns = [];
                return { kind: 'before-brace-word', sequence: ++this.#state.sequence, offset: command.offset, index: frame.variant!, count: original.braces!.count };
              }
              frame.fields = frame.brace.fields;
            }
            if (frame.kind === 'word' && !frame.prefix && !frame.redirect && frame.element === undefined && parent.kind === 'simple') {
              const original = wordAt(wordCommand, frame.word, false)!;
              if (original.array && !original.array.compound) {
                parent.arrays ??= [];
                if (frame.fields.length === 0) (parent.emptyArrays ??= []).push(frame.word);
                const name = original.assignment!.endsWith('+') ? original.assignment!.slice(0, -1) : original.assignment!;
                for (let index = 0; index < frame.fields.length; index++) parent.arrays.push({
                  ...(expandedElement(frame.fields[index]!, name) ?? { key: null, value: null }),
                  expanded: true, argument: parent.args.length + index, word: frame.word,
                });
              }
            }
            if (frame.redirect) {
              if (wrapper?.kind !== "redirect") throw new Error("Invalid redirection owner");
              const redirect = command.redirects[wrapper.index]!;
              if (frame.diagnostic) {
                frame.phase = 'error'; frame.patterns = [];
                return { kind: 'before-redirection-error', sequence: ++this.#state.sequence, offset: command.offset, fd: redirect.fd };
              }
              state.frames.pop();
              if (frame.fields.length !== 1 && !redirect.move) {
                state.frames.push({ kind: 'word', diagnostic: true, phase: redirect.variable === undefined ? 'expand' : 'error', script: frame.script, list: frame.list, command: frame.command,
                  word: wrapper.index, part: redirect.variable === undefined ? 0 : redirect.word.parts.length, prefix: false, redirect: true, mode: 'fields', fields: [], patterns: [], pattern: '', value: '', present: false, whitespace: false });
                if (redirect.variable !== undefined) return { kind: 'before-redirection-error', sequence: ++this.#state.sequence, offset: command.offset, fd: redirect.fd };
                continue;
              }
              wrapper.target = frame.fields.length === 1 ? frame.fields[0]! : '-';
              wrapper.phase = "apply";
              return { kind: "before-redirection", sequence: ++this.#state.sequence, offset: command.offset, fd: redirect.fd, target: wrapper.target, ...(redirect.variable === undefined ? {} : { variable: redirect.variable }) };
            }
            if (parent.kind === 'prompt') { parent.value = joinValues(frame.fields); parent.phase = 'value'; state.frames.pop(); return { kind: 'prompt-leave', sequence: ++this.#state.sequence, offset: command.offset, index: parent.values.length }; }
            if (parent.kind === 'unset' || parent.kind === 'arithmetic-reference' || parent.kind === 'indirect-reference' || parent.kind === 'binding-reference' || parent.kind === 'read-target' || parent.kind === 'descriptor-target' || parent.kind === 'wait-target') { parent.expression = joinValues(frame.fields); parent.phase = 'evaluate'; }
            else if (parent.kind === 'declaration-operand') {
              if (parent.phase === 'key') { parent.key = joinValues(frame.fields); parent.phase = 'value'; }
              else { parent.value = joinValues(frame.fields); parent.phase = 'finish'; }
            }
            else if (parent.kind === 'array-assignment') {
              if (parent.phase === 'value') { parent.values.push(frame.fields); parent.phase = 'values'; }
              else if (parent.phase === 'expand-key') { parent.keys.push(joinValues(frame.fields)); parent.phase = 'values'; }
              else if (parent.phase === 'subscript') { parent.expression = joinValues(frame.fields); parent.phase = 'evaluate'; }
              else throw new Error('Invalid array expansion continuation');
            }
            else if (parent.kind === 'conditional') { parent.operands.push(joinValues(frame.fields)); if (frame.mode === 'regex') parent.regex = frame.regex ?? []; parent.phase = 'operand'; }
            else if (parent.kind === "case") {
              if (frame.word === 0) { parent.subject = joinValues(frame.fields); parent.phase = "patterns"; }
              else { parent.value = joinValues(frame.fields); parent.phase = "match"; }
            } else if ((parent.kind === "for" || parent.kind === "select")) parent.values.push(...frame.fields);
            else if (parent.kind === "simple" && frame.prefix) {
              const append = word.assignment!.endsWith('+');
              let name = frame.binding?.name ?? (append ? word.assignment!.slice(0, -1) : word.assignment!);
              if (parent.args.length === 0 && (state.namerefs.includes(name) || frame.binding)) {
                const binding = await this.#binding(frame, name, { ...state.variables, ...parent.assignments });
                if (binding === null) { await this.#invalidName(frame); continue; }
                if ('sequence' in binding) return binding;
                if (binding.unreadable) { await this.#invalidName(frame); continue; }
                name = binding.name;
              }
              const local = frame.binding?.local === undefined ? undefined : state.frames[frame.binding.local];
              if (this.#readonlyAttribute(name, false, frame.binding?.local)) { await this.#readonlyExit(frame, name); continue; }
              const variables = Object.hasOwn(parent.assignments, name) ? parent.assignments : local && 'locals' in local ? { [name]: Object.hasOwn(state.globalWrites, name) ? state.globalWrites[name]!.value : local.locals[name]!.value ?? { kind: 'unset' as const } } : state.variables, current = variables[name];
              if (!frame.integer && current !== undefined && typeof current === 'object' && !Array.isArray(current) && (current.kind === 'random' || current.kind === 'srandom' || (current.kind === 'seconds' || current.kind === 'epoch-seconds' || current.kind === 'epoch-realtime'))) {
                if (parent.args.length > 0) readVariable(variables, name, amount => this.#patternWork(amount), [], state);
                else if (name !== (append ? word.assignment!.slice(0, -1) : word.assignment!)) {
                  readVariable(variables, name, amount => this.#patternWork(amount), [], state);
                  readVariable(variables, name, amount => this.#patternWork(amount), [], state);
                }
              }
              if (parent.args.length > 0 && current !== undefined && typeof current === 'object' && !Array.isArray(current) && current.kind === 'command') current.value = current.current;
              const base = append && !frame.appendUnset ? frame.binding?.key !== undefined && frame.binding.key !== null
                ? isArrayVariable(current) ? readElement(current, frame.binding.key, amount => this.#patternWork(amount)) ?? '' : ''
                : current !== undefined && typeof current === 'object' && !Array.isArray(current) && (current.kind === 'random' || current.kind === 'srandom' || (current.kind === 'seconds' || current.kind === 'epoch-seconds' || current.kind === 'epoch-realtime')) ? current.value ?? ''
                : readVariable(variables, name, amount => this.#patternWork(amount), [], this.#task) ?? '' : '';
              const value = this.#integerValue(frame, name, sliceValue(joinValues(frame.fields), word.assignment!.length + 1), append ? base : undefined);
              if (value === null) continue;
              if (parent.args.length === 0 && state.namerefs.includes(name) && frame.binding?.local === undefined && !identifier(value) && !this.#compileReference(value)) {
                await this.#invalidName(frame, value); continue;
              }
              if (parent.args.length === 0 && !Object.hasOwn(parent.assignments, name) && Object.hasOwn(state.variables, name))
                Object.defineProperty(parent.assignments, name, { value: current, enumerable: true, writable: true, configurable: true });
              if (frame.binding?.key !== undefined && frame.binding.key !== null) this.#writeElement(parent.assignments, name, frame.binding.key, value, frame.binding.arrayKind!, amount => this.#patternWork(amount));
              else this.#writeVariable(parent.assignments, name, value, amount => this.#patternWork(amount));
              if (frame.binding) (parent.assignmentTargets ??= []).push({ word: frame.word, name, ...(frame.binding?.local !== undefined ? { local: frame.binding.local } : {}) });
              if (parent.args.length === 0) this.#autoexport(name);
            }
            else if (parent.kind === 'coproc') parent.name = joinValues(frame.fields);
            else if (parent.kind === "simple") parent.args.push(...frame.fields);
            if (parent.kind === "simple" || parent.kind === "for" || parent.kind === "select") parent.word++;
            state.frames.pop();
            continue;
          }
          const part = word.parts[frame.part]!;
          if (part.kind === 'arithmetic-subscript') {
            state.frames.push({ kind: 'arithmetic-subscript', script: frame.script, list: frame.list, command: frame.command, word: frame.word, redirect: frame.redirect,
              ...(frame.element === undefined ? {} : { element: frame.element }), ...(frame.reference === undefined ? {} : { reference: frame.reference }), ...(frame.variant === undefined ? {} : { variant: frame.variant }),
              prefix: frame.prefix, mode: 'scalar', path: [...path, frame.part], phase: 'expand', part: 0,
              fields: [], patterns: [], value: '', pattern: '', present: false, whitespace: false });
            continue;
          }
          if (part.kind === 'bad-substitution') {
            state.frames.push({ kind: 'bad-substitution', script: frame.script, list: frame.list, command: frame.command, ...(frame.reference === undefined ? {} : { reference: frame.reference }), source: part.source, ...(part.diagnostic === undefined ? {} : { diagnostic: part.diagnostic }), ...(part.errexitStatus === undefined ? {} : { errexitStatus: part.errexitStatus }) });
            return { kind: 'before-bad-substitution', sequence: ++this.#state.sequence, offset: command.offset, expression: part.source };
          }
          if (part.kind === 'arithmetic') {
            state.frames.push({ kind: 'arithmetic', script: frame.script, list: frame.list, command: frame.command, word: frame.word, redirect: frame.redirect,
              ...(frame.element === undefined ? {} : { element: frame.element }), ...(frame.reference === undefined ? {} : { reference: frame.reference }), ...(frame.variant === undefined ? {} : { variant: frame.variant }), path: [...path, frame.part], prefix: frame.prefix, mode: 'scalar', phase: 'expand', part: 0, fields: [], patterns: [], pattern: "", value: '', present: false, whitespace: false, evaluation: null });
            return { kind: 'arithmetic-enter', sequence: ++this.#state.sequence, offset: command.offset };
          }
          const directVariable = part.kind === 'variable' || part.kind === 'length' ? variables[part.value] : undefined;
          if ((part.kind === "variable" || part.kind === "length") && !state.namerefs.includes(part.value) && state.nounset && (identifier(part.value) ? !(directVariable !== undefined && typeof directVariable === 'object' && !Array.isArray(directVariable) && (directVariable.kind === 'random' || directVariable.kind === 'srandom' || (directVariable.kind === 'seconds' || directVariable.kind === 'epoch-seconds' || directVariable.kind === 'epoch-realtime')) && !directVariable.unassigned) && readVariable(variables, part.value, amount => this.#patternWork(amount), [], this.#task) === undefined
            : part.value === "!" ? part.kind !== "length" && state.lastBackground === null : !["?", "#", "@", "*", "-", "$"].includes(part.value) && Number(part.value) > state.positional.length)) {
            const name = part.kind === 'variable' && part.value === '!' && !part.braced ? '$!' : part.value;
            state.frames.push({ kind: "unbound", script: frame.script, list: frame.list, command: frame.command, name });
            return { kind: "before-unbound-variable", sequence: ++this.#state.sequence, offset: command.offset, name };
          }
          const expansion = part.kind === 'parameter' ? part : (part.kind === 'variable' || part.kind === 'length') && state.namerefs.includes(part.value) ? parameterPart(part) : undefined;
          if (part.kind === 'parameter' || expansion) {
            const part = expansion!;
            state.frames.push({ kind: 'parameter', script: frame.script, list: frame.list, command: frame.command, word: frame.word,
              redirect: frame.redirect, ...(frame.element === undefined ? {} : { element: frame.element }), ...(frame.reference === undefined ? {} : { reference: frame.reference }), ...(frame.variant === undefined ? {} : { variant: frame.variant }), prefix: frame.prefix, mode: part.subscript ? 'scalar' : frame.mode, path: [...path, part.subscript ? -frame.part - 1 : frame.part], phase: part.subscript ? 'subscript' : 'enter', part: 0,
              fields: part.subscript ? [] : [...frame.fields], patterns: part.subscript ? [] : [...frame.patterns], value: part.subscript ? '' : frame.value, pattern: part.subscript ? '' : frame.pattern, present: part.subscript ? false : frame.present, whitespace: part.subscript ? false : frame.whitespace,
              ...(!part.subscript && frame.regex ? { regex: [...frame.regex] } : {}),
              ...(!part.subscript && frame.quotedEmpty ? { quotedEmpty: true } : {}) });
            return { kind: "parameter-enter", sequence: ++this.#state.sequence, offset: command.offset, name: part.name };
          }
          if (part.kind === 'process') {
            state.frames.push({ kind: 'process-start', script: frame.script, list: frame.list, command: frame.command, body: part.script, mode: part.mode });
            return { kind: 'before-process-substitution', sequence: ++this.#state.sequence, offset: command.offset };
          }
          if (part.kind === "substitution") {
            if (frame.kind === 'word' && frame.diagnostic) {
              const literal = part.spelling ?? joinValues(['$(', formatShell({ name: null, body: part.script, substitution: true }, this.#program, amount => this.#patternWork(amount)), ')']);
              expand(typeof literal === 'string' ? { kind: 'text', value: literal, quoted: part.quoted } : { kind: 'bytes', value: literal, quoted: part.quoted }, variables, state.status, state.positional, frame.mode, frame, this.#task.argv0, amount => this.#patternWork(amount), [], state.namerefs, this.#task);
              frame.part++; continue;
            }
            const capture = crypto.randomUUID();
            this.#state.descriptions[capture] = { kind: "capture", stat: this.#streamStat(), bytes: [] };
            state.frames.push({ kind: "substitution", script: frame.script, list: frame.list, command: frame.command,
              phase: "enter", body: part.script, capture, locals: this.#inheritedLocals(state.frames.length - 1),
              saved: this.#environment() });
            return { kind: "substitution-enter", sequence: ++this.#state.sequence, offset: command.offset };
          }
          const message = parameter?.kind === "parameter" && parameter.operator === "?" && frame.mode === "message";
          const special = (part.kind === 'variable' || part.kind === 'length') && (part.value === '!' || part.value === '-' || part.value === '$')
            ? part.value === '$' ? '2' : part.value === '-' ? optionFlags(state) : state.lastBackground ?? '' : undefined;
          expand(special !== undefined ? { kind: 'value', value: part.kind === 'length' ? String(special.length) : special, quoted: part.quoted } : frame.kind === "parameter" && !message && part.kind === "text" ? { ...part, kind: "value" } : part,
            variables, state.status, state.positional, frame.mode, frame, this.#task.argv0, amount => this.#patternWork(amount), state.directoryStack, implicitReferences, this.#task);
          frame.part++;
          continue;
        }
        if (frame.kind === "substitution") {
          const parent = state.frames.at(-2)!;
          if (parent.kind !== "word" && parent.kind !== "parameter" && parent.kind !== 'arithmetic' && parent.kind !== 'arithmetic-subscript') throw new Error("Invalid substitution owner");
          const path = parent.kind === 'word' ? [] : parent.path;
          const wordCommand = parent.reference === undefined ? command : this.#program[parent.reference]!.lists[0]!.commands[0]!;
          const word = wordAt(wordCommand, parent.word, parent.redirect, path, parent.element, parent.variant);
          const owner = this.#arithmeticOwner(parent);
          const part = word?.parts[parent.part];
          if (part?.kind !== "substitution") throw new Error("Invalid substitution source");
          if (frame.phase === "enter") {
            if (part.warning) await this.#diagnostic(joinValues([part.warning, '\n']));
            this.#cleanupJobs();
            // Bash prepares exported strings before forking a command substitution.
            // Reading the dynamic PID later does not invalidate that cached string.
            const pid = state.variables.BASHPID;
            if (state.exported.includes('BASHPID') && pid !== undefined && typeof pid === 'object' && !Array.isArray(pid) && pid.kind === 'pid') pid.exported ??= pid.value;
            const language = state.exported.includes('LANGUAGE') && !isArrayVariable(state.variables.LANGUAGE) ? readVariable(state.variables, 'LANGUAGE', amount => this.#patternWork(amount), [], this.#task) : '';
            state.messageLanguage = typeof language === 'string' ? language : '';
            frame.saved = this.#environment();
            frame.locals = this.#inheritedLocals(state.frames.length - 2);
            const localOptions = this.#localOptionScope()?.localOptions;
            if (localOptions) frame.localOptions = localOptions;
            state.random = { seed: crypto.getRandomValues(new Uint32Array(1))[0]!, last: 0 }; state.processId = String(this.#state.nextTask++);
            state.subshellLevel = (state.subshellLevel + 1) | 0;
            state.variables = { ...state.variables, ...(parent.prefix && (owner.kind === 'simple' || owner.kind === 'declaration' || owner.kind === 'export' || owner.kind === 'read' || owner.kind === 'printf' || owner.kind === 'let') ? { ...owner.assignments, ...(owner.kind === 'declaration' ? owner.pending : {}) } : {}) };
            for (const name of ['RANDOM', 'SRANDOM', 'SECONDS', 'EPOCHSECONDS', 'EPOCHREALTIME']) {
              const random = state.variables[name];
              if (random !== undefined && typeof random === 'object' && !Array.isArray(random) && (random.kind === 'random' || random.kind === 'srandom' || (random.kind === 'seconds' || random.kind === 'epoch-seconds' || random.kind === 'epoch-realtime'))) state.variables[name] = { ...random };
            }
            state.globalWrites = structuredClone(state.globalWrites);
            state.exported = parent.prefix && (owner.kind === 'read' || owner.kind === 'printf' || owner.kind === 'let' || owner.kind === 'declaration' || owner.kind === 'simple' && owner.args.length > 0)
              ? [...new Set([...state.exported, ...Object.keys(owner.assignments)])] : [...state.exported];
            state.functions = state.functions.map(entry => ({ ...entry }));
            state.positional = [...state.positional];
            state.fds = { ...state.fds, "1": frame.capture };
            state.inheritedTraps ??= state.traps;
            state.traps = Object.fromEntries(Object.entries(state.traps).filter(([name, trap]) => trap.source === "" || name === "ERR" && state.errtrace || (name === "RETURN" || name === "DEBUG") && state.functrace));
            state.exitTrapFired = false;
            state.signals = []; state.shellSignals = []; state.childSignals = 0;
            state.inheritedJobs = structuredClone([...state.inheritedJobs, ...state.jobs]);
            state.jobs = [];
            for (const job of state.inheritedJobs) if (job.status !== null && (job.processes?.at(-1)?.id ?? job.id) !== state.lastBackground) { job.notified = true; this.#hideJob(job); }
            if (!state.inherit_errexit) state.errexit = false;
            frame.phase = "body";
            const backtick = this.#program[part.script]!.backtick;
            if (backtick) {
              const originLine = this.#state.sources.findLast(entry => entry.script <= part.script)?.lineOffset ?? 0;
              frame.body = this.#compile(this.#source(part.script), false, backtick.offsets[0]!, part.script, undefined, originLine + line - command.line);
            }
            if (this.#program[frame.body]!.lists.length === 0) state.status = 0;
            state.frames.push({ kind: "script", script: frame.body, list: 0 });
            continue;
          }
          if (frame.phase === "body") {
            const event = this.#startExitTrap();
            if (event) return event;
            frame.phase = "finish";
            return { kind: "substitution-leave", sequence: ++this.#state.sequence, offset: command.offset };
          }
          // A substitution reads through EOF, including writers inherited by async children.
          if (Object.entries(this.#state.tasks).some(([id, task]) => {
            if (id === this.#taskId) return false;
            if (Object.values(task.fds).includes(frame.capture) || task.writes.some(write => write.descriptor === frame.capture)) return true;
            return task.frames.slice(task.scope + 1).some(entry =>
              (entry.kind === 'subshell' || entry.kind === 'substitution') && (entry.phase === 'body' || entry.phase === 'finish') && entry.saved && Object.values(entry.saved.fds).includes(frame.capture) ||
              entry.kind === 'simple' && entry.invocation && Object.values(entry.invocation.context.fds).includes(frame.capture));
          })) return;
          const description = this.#state.descriptions[frame.capture];
          if (description?.kind !== "capture") throw new Error("Missing substitution capture");
          let capture = description.bytes;
          if (capture.includes(0)) {
            await this.#diagnostic("command substitution: ignored null byte in input\n");
            capture = capture.filter(byte => byte !== 0);
          }
          let end = capture.length;
          while (end > 0 && capture[end - 1] === 10) end--;
          const value = valueFromBytes(Uint8Array.from(capture.slice(0, end)));
          state.status &= 255;
          this.#restoreRemovedLocals(frame);
          state.variables = frame.saved.variables;
          state.globalWrites = frame.saved.globalWrites;
          state.exported = frame.saved.exported;
          state.functions = frame.saved.functions;
          state.positional = frame.saved.positional;
          state.seconds = frame.saved!.seconds; state.random = frame.saved!.random; state.argv0 = frame.saved!.argv0; state.diagnosticName = frame.saved.diagnosticName; state.currentCommand = frame.saved.currentCommand; state.aliases = frame.saved.aliases; state.expand_aliases = frame.saved.expand_aliases; state.disabledBuiltins = frame.saved.disabledBuiltins; state.cwd = frame.saved.cwd; state.umask = frame.saved.umask; state.getopts = frame.saved.getopts; state.integers = frame.saved.integers; state.readonlyVariables = frame.saved.readonlyVariables; state.tracedVariables = frame.saved.tracedVariables; state.caseAttributes = frame.saved.caseAttributes; state.namerefs = frame.saved.namerefs;
          state.directoryStack = frame.saved.directoryStack;
          state.fds = frame.saved.fds; state.closeOnExec = frame.saved.closeOnExec;
          state.traps = frame.saved.traps;
          state.inheritedTraps = frame.saved.inheritedTraps;
          state.exitTrapFired = frame.saved.exitTrapFired;
          state.functrace = frame.saved.functrace; state.errtrace = frame.saved.errtrace; state.errexit = frame.saved.errexit;
          state.pipefail = frame.saved.pipefail;
          state.nounset = frame.saved.nounset;
          state.noglob = frame.saved.noglob;
          state.braceexpand = frame.saved.braceexpand;
          state.promptvars = frame.saved.promptvars;
          state.nocasematch = frame.saved.nocasematch; state.patsub_replacement = frame.saved.patsub_replacement;
          state.nullglob = frame.saved.nullglob; state.dotglob = frame.saved.dotglob; state.nocaseglob = frame.saved.nocaseglob; state.globskipdots = frame.saved.globskipdots; state.globignore = frame.saved.globignore; state.failglob = frame.saved.failglob; state.globstar = frame.saved.globstar; state.noclobber = frame.saved.noclobber; state.varredir_close = frame.saved.varredir_close; state.execfail = frame.saved.execfail; state.extdebug = frame.saved.extdebug; state.extglob = frame.saved.extglob; state.lastpipe = frame.saved.lastpipe; state.localvar_inherit = frame.saved.localvar_inherit; state.localvar_unset = frame.saved.localvar_unset; state.arithmeticExpanded = frame.saved.arithmeticExpanded; state.assoc_expand_once = frame.saved.assoc_expand_once; state.noexpand_translation = frame.saved.noexpand_translation; state.messageLanguage = frame.saved.messageLanguage; state.physical = frame.saved.physical; state.allexport = frame.saved.allexport; state.inherit_errexit = frame.saved.inherit_errexit; state.monitor = frame.saved.monitor; state.notify = frame.saved.notify; state.jobControl = frame.saved.jobControl;
          state.processId = frame.saved.processId; state.subshellLevel = frame.saved.subshellLevel; state.signals = frame.saved.signals; state.shellSignals = frame.saved.shellSignals; state.childSignals = frame.saved.childSignals; state.jobs = frame.saved.jobs; state.inheritedJobs = frame.saved.inheritedJobs; state.currentJob = frame.saved.currentJob; state.previousJob = frame.saved.previousJob; state.lastBackground = frame.saved.lastBackground;
          if (descriptorReferences(this.#state).has(frame.capture)) this.#state.retained.push(frame.capture);
          else delete this.#state.descriptions[frame.capture];
          expand({ kind: "value", value, quoted: part.quoted }, state.variables, state.status, state.positional, parent.mode, parent, this.#task.argv0, amount => this.#patternWork(amount), [], state.namerefs, this.#task);
          parent.part++;
          if (owner.kind === "simple") owner.substitutionStatus = state.status;
          state.frames.pop();
          this.#childChanged(state, state.frames.length - 1);
          this.#notifyCompletedJobs();
          continue;
        }
        const wrapper = state.frames.at(-2);
        if (wrapper?.kind === "redirect" && wrapper.phase !== "body" && !(frame.kind === "simple" && (frame.phase === "arguments" || frame.phase === "assignments"))) {
          const task = this.#state.tasks[this.#taskId];
          const scope = task?.frames[task.scope];
          const childCommand = task && (task.kind === 'pipeline' || scope?.kind === 'background' && scope.foreground || this.#program[wrapper.script]!.lists[wrapper.list]!.commands.length === 1) &&
            state.frames.indexOf(wrapper) === task.scope + (task.kind === 'background' ? scope?.kind === 'background' && scope.foreground ? 1 : 2 : 3) + Number(frame.kind === 'subshell-body');
          if (childCommand) {
            // A redirection on the entire stage has no later shell command to restore its pipe for.
            if (wrapper.close !== undefined) {
              const descriptor = this.#state.descriptions[wrapper.close];
              if (descriptor?.kind !== 'pipe') throw new Error('Invalid pipe endpoint');
              releasePipe(this.#state.pipes[descriptor.pipe]!, descriptor.mode === 'r' ? 'read' : 'write');
              task.endpoints.splice(task.endpoints.indexOf(wrapper.close), 1); delete wrapper.close; this.#notify();
            }
            const descriptor = task.endpoints.find(id => !pipeEndpoints(this.#state, Object.values(state.fds)).has(id));
            if (descriptor !== undefined) {
              wrapper.close = descriptor;
              return { kind: 'before-pipe-close', sequence: ++this.#state.sequence, offset: command.offset, descriptor };
            }
          }
          if (frame.kind === 'simple' && frame.args.length === 0 && wrapper.index === 0 && wrapper.phase === 'targets') {
            let failed: string | undefined;
            for (const name of Object.keys(frame.assignments)) if (this.#readonlyAttribute(name, false, frame.assignmentTargets?.findLast(target => target.name === name)?.local)) { failed = name; break; }
            if (failed !== undefined) { await this.#readonlyExit(frame, failed); continue; }
            for (const [name, value] of Object.entries(frame.assignments)) this.#writeVariable(state.variables, name, value, amount => this.#patternWork(amount));
            frame.assignments = {};
            if (command.redirects.some(redirect => redirect.variable !== undefined)) {
              state.frames.splice(-2, 2, { kind: 'subshell', script: frame.script, list: frame.list, command: frame.command,
                phase: 'enter', saved: null, locals: {}, redirectionOnly: true });
              continue;
            }
          }
          const child = state.frames.at(-3);
          // A whole pipeline stage or standalone background command already owns its child scope.
          if (frame.kind === 'simple' && wrapper.index === 0 && wrapper.phase === 'targets' && this.#externalCommand(frame) &&
            !childCommand &&
            !(child?.kind === 'subshell' && child.externalRedirection && child.script === frame.script && child.list === frame.list && child.command === frame.command)) {
            if (state.jobControl) {
              // Transfer the unexpanded redirections with the foreground child so STOP can return to its caller.
              state.frames.splice(-2, 2, frame); state.fds = wrapper.saved; state.closeOnExec = wrapper.savedCloseOnExec;
              const selected = this.#forkJob(frame), foreground = this.#state.tasks[selected]!;
              foreground.subshellLevel = state.subshellLevel;
              wrapper.saved = foreground.fds; wrapper.savedCloseOnExec = foreground.closeOnExec; foreground.fds = { ...foreground.fds };
              foreground.frames.splice(foreground.scope + 1, 0, wrapper);
              return { kind: 'foreground-started', sequence: ++this.#state.sequence, offset: command.offset, job: selected };
            }
            state.frames.push({ kind: 'subshell', script: frame.script, list: frame.list, command: frame.command,
              phase: 'enter', saved: null, locals: {}, externalRedirection: true,
              ...(task && (processReplacesCommand(this.#program, task, state.frames.length - 1) || functionReplacesCommand(this.#program, task, state.frames.length - 1)) ? { replacement: true as const } : {}) });
            continue;
          }
          if (wrapper.index === command.redirects.length) { wrapper.phase = "body"; continue; }
          if (wrapper.phase === "targets") {
            const redirect = command.redirects[wrapper.index]!;
            const document = redirect.operator === "<<" || redirect.operator === "<<-";
            state.frames.push({ kind: "word", phase: "expand", script: frame.script, list: frame.list, command: frame.command,
              word: wrapper.index, part: 0, prefix: false, mode: document ? "scalar" : redirect.operator === '<<<' ? 'assignment' : "fields", redirect: true, fields: [], patterns: [], pattern: "", value: "", present: false, whitespace: false });
            if (document) return { kind: "before-here-document", sequence: ++this.#state.sequence, offset: command.offset, fd: redirect.fd, delimiter: redirect.delimiter };
            if (redirect.operator === "<<<") return { kind: "before-here-string", sequence: ++this.#state.sequence, offset: command.offset, fd: redirect.fd };
            continue;
          }
          const redirect = command.redirects[wrapper.index]!;
          const target = wrapper.target!;
          let fd = wrapper.opening?.fd ?? redirect.fd;
          const namedClose = redirect.variable !== undefined && target === '-' && (redirect.operator === '>&' || redirect.operator === '<&');
          const opened = wrapper.opening?.occupied ?? (redirect.operator !== '>&' && redirect.operator !== '<&' ? this.#availableDescriptor(0) : undefined);
          const descriptorTarget = (redirect.operator === '>&' || redirect.operator === '<&') && target.length > 0 && [...target].every(character => character >= '0' && character <= '9');
          const outputFile = redirect.operator === '>&' && redirect.variable === undefined && fd === 1 && !redirect.move && target !== '-' && target.length > 0 && !descriptorTarget;
          this.#admitCommand();
          try {
            if (redirect.variable !== undefined) {
              if (namedClose) {
                if (typeof redirect.variable !== 'string' || !identifier(redirect.variable)) {
                  if (wrapper.selected === undefined) {
                    const reference = this.#compileReference(redirect.variable, true);
                    if (!reference) throw new Error('ambiguous redirect');
                    state.frames.push({ kind: 'descriptor-target', script: frame.script, list: frame.list, command: frame.command,
                      ...reference, phase: 'expand', prefix: false, fd: null, expression: '', key: null, arrayKind: null, evaluation: null });
                    return { kind: 'before-descriptor-variable', sequence: ++this.#state.sequence, offset: command.offset, variable: redirect.variable, fd: null };
                  }
                  fd = wrapper.selected;
                } else if (state.namerefs.includes(redirect.variable) || frame.binding) {
                  const binding = await this.#binding(frame, redirect.variable, state.variables);
                  if (binding === null) throw new Error(`${redirect.variable}: ambiguous redirect`);
                  if ('sequence' in binding) return binding;
                  const variable = state.variables[binding.name];
                  const value = binding.key === null ? readVariable(state.variables, binding.name, amount => this.#patternWork(amount), [], this.#task)
                    : isArrayVariable(variable) ? readElement(variable, binding.key, amount => this.#patternWork(amount)) : binding.key === '0' ? variable as Value : undefined;
                  if (value === undefined || !value.length) throw new Error(`${redirect.variable}: ambiguous redirect`);
                  fd = this.#descriptorValue(value);
                } else fd = this.#descriptorValue(readVariable(state.variables, redirect.variable, amount => this.#patternWork(amount), [], this.#task));
              } else if (!wrapper.opening) fd = this.#availableDescriptor(10, opened);
            }
            if (redirect.operator === "<<" || redirect.operator === "<<-" || redirect.operator === "<<<") {
              const bytes = valueBytes(target);
              const buffered = Object.values(this.#state.descriptions).reduce((sum, description) => sum + (description.kind === "document" ? description.bytes.length : 0), 0);
              if (buffered + bytes.length > this.#state.limits.maxHereDocumentBytes!) {
                const reason = new Error("Here-document byte limit exceeded"); this.#failure = { reason }; throw reason;
              }
              const id = crypto.randomUUID();
              this.#state.descriptions[id] = { kind: "document", stat: this.#streamStat(), bytes: Array.from(bytes), position: 0 };
              wrapper.resources.push(id);
              if (redirect.variable === undefined || state.varredir_close) this.#saveDescriptor(wrapper, fd, 10, opened);
              this.#bindDescriptor(fd, id);
            } else if (!outputFile && (redirect.operator === ">&" || redirect.operator === "<&")) {
              if (target === "-") {
                if (state.fds[String(fd)] !== undefined) this.#saveDescriptor(wrapper, fd, 10, undefined, true);
                this.#bindDescriptor(fd, undefined);
              }
              else {
                if (!descriptorTarget && target.length) {
                  wrapper.phase = 'targets'; wrapper.target = null;
                  state.frames.push({ kind: 'word', diagnostic: true, phase: redirect.variable === undefined ? 'expand' : 'error', script: frame.script, list: frame.list, command: frame.command,
                    word: wrapper.index, part: redirect.variable === undefined ? 0 : redirect.word.parts.length, prefix: false, redirect: true, mode: 'fields', fields: [], patterns: [], pattern: '', value: '', present: false, whitespace: false });
                  if (redirect.variable !== undefined) return { kind: 'before-redirection-error', sequence: ++this.#state.sequence, offset: command.offset, fd: redirect.fd };
                  continue;
                }
                if (!descriptorTarget || !Number.isSafeInteger(Number(target))) throw new FsError("EBADF");
                const descriptor = Number(target);
                if (descriptor !== fd) {
                  const source = state.fds[String(descriptor)];
                  if (source === undefined) throw new FsError("EBADF");
                  const restoreSource = redirect.variable !== undefined || state.fds[String(fd)] !== undefined;
                  const closeOnExec = state.closeOnExec.includes(descriptor);
                  if (redirect.variable === undefined || state.varredir_close) this.#saveDescriptor(wrapper, fd, Math.max(10, descriptor + 1));
                  if (redirect.move) {
                    if (restoreSource) this.#saveDescriptor(wrapper, descriptor, 10, fd, true);
                    else if (!wrapper.undo.some(entry => entry.fd === descriptor)) { delete wrapper.saved[String(descriptor)]; wrapper.savedCloseOnExec = wrapper.savedCloseOnExec.filter(fd => fd !== descriptor); }
                    this.#bindDescriptor(descriptor, undefined);
                  }
                  this.#bindDescriptor(fd, source, closeOnExec);
                }
              }
            } else {
              if (!target) throw new FsError("ENOENT");
              const pendingOpen = wrapper.opening && this.#state.openings[wrapper.opening.id];
              const mode = pendingOpen ? pendingOpen.mode : redirect.operator === "<>" ? "rw" : redirect.operator === "<" ? "r" : redirect.operator === ">>" ? "a" : "w";
              const path = pendingOpen ? pendingOpen.path : indexValue(target, "/") === 0 ? target : joinValues([state.cwd, "/", target]);
              const exclusive = pendingOpen ? pendingOpen.exclusive : mode === 'w' && state.noclobber && redirect.operatorSpelling !== '>|';
              const alias = pendingOpen ? null : this.#advanceDescriptorResolution(wrapper, path, exclusive);
              if (alias === undefined || typeof alias === 'object' && alias !== null) return alias;
              const inherited = pendingOpen ? pendingOpen.descriptor ?? undefined : alias === null ? undefined : state.fds[String(alias)];
              const description = inherited === undefined ? undefined : this.#state.descriptions[inherited];
              let id: string;
              if (description?.kind === 'pipe') id = this.#openShellPipe(description, mode === 'a' ? 'w' : mode);
              else if (description && description.kind !== 'file') {
                const readable = description.kind === 'empty' || description.kind === 'input' || description.kind === 'document';
                const writable = description.kind === 'stdout' || description.kind === 'stderr' || description.kind === 'capture';
                if (mode !== 'r' && !writable || (mode === 'r' || mode === 'rw') && !readable) throw new FsError('EACCES');
                id = inherited!;
              } else {
                const result = this.#advanceFileOpen(wrapper, { path, mode, permissions: 0o666 & ~state.umask, exclusive, descriptor: inherited ?? null }, fd, opened);
                if (typeof result !== 'string') return result;
                id = result;
              }
              if (redirect.variable === undefined || state.varredir_close) this.#saveDescriptor(wrapper, fd, 10, opened);
              this.#bindDescriptor(fd, id);
              if (outputFile) { this.#saveDescriptor(wrapper, 2); this.#bindDescriptor(2, id); }
            }
            if (redirect.variable !== undefined && !namedClose) {
              if (typeof redirect.variable === 'string' && identifier(redirect.variable)) {
                wrapper.phase = 'variable'; wrapper.selected = fd;
                state.frames.push({ kind: 'descriptor-binding', script: frame.script, list: frame.list, command: frame.command, phase: 'bind', fd });
                return { kind: 'before-descriptor-variable', sequence: ++this.#state.sequence, offset: command.offset, variable: redirect.variable, fd };
              }
              else {
                const reference = this.#compileReference(redirect.variable, true);
                if (!reference) throw new Error('Invalid descriptor variable');
                wrapper.phase = 'variable'; wrapper.selected = fd;
                state.frames.push({ kind: 'descriptor-target', script: frame.script, list: frame.list, command: frame.command,
                  ...reference, phase: 'expand', prefix: false, fd, expression: '', key: null, arrayKind: null, evaluation: null });
                return { kind: 'before-descriptor-variable', sequence: ++this.#state.sequence, offset: command.offset, variable: redirect.variable, fd };
              }
            }
          } catch (reason) {
            if (this.#failure) throw this.#failure.reason;
            this.#options.signal?.throwIfAborted();
            if (namedClose && reason instanceof Error && reason.message === 'ambiguous redirect') await this.#diagnostic(joinValues([redirect.variable!, ': ambiguous redirect\n']));
            else if (reason instanceof FsError && reason.code === 'EBADF' && !namedClose && (redirect.operator === '<&' || redirect.operator === '>&')) {
              const literal = redirect.word.plain !== null && [...redirect.word.plain].every(character => character >= '0' && character <= '9');
              const label = literal || redirect.variable !== undefined ? target : redirect.fd === (redirect.operator === '<&' ? 0 : 1)
                ? formatShell({ word: redirect.word, observation: true }, this.#program, amount => this.#patternWork(amount)) : String(redirect.fd);
              await this.#diagnostic(joinValues([redirect.variable === undefined ? '' : 'redirection error: cannot duplicate fd: Bad file descriptor\n', label, ': Bad file descriptor\n']));
            }
            else if (reason instanceof FsError && reason.code === 'ENOENT') await this.#diagnostic(joinValues([target, ': No such file or directory\n']));
            else await this.#diagnostic(`redirection: ${reason instanceof Error ? reason.message : String(reason)}\n`);
            state.frames.pop();
            wrapper.phase = "body";
            state.status = negate ? 0 : 1;
            const child = state.frames.at(-2);
            if (frame.kind === 'subshell-body' && child?.kind === 'subshell') { child.redirectFailure = true; continue; }
            if (frame.kind === 'simple' && this.#externalCommand(frame)) this.#childChanged(state, state.frames.length - 1);
            return this.#completed(frame, true);
          }
          delete wrapper.selected; delete frame.binding;
          wrapper.index++;
          wrapper.target = null;
          wrapper.phase = "targets";
          return { kind: "after-redirection", sequence: ++this.#state.sequence, offset: command.offset, fd, target };
        }
        if (frame.kind === 'arithmetic-command') {
          if (frame.phase === 'enter') {
            this.#admitCommand(); frame.phase = 'body';
            state.frames.push({ kind: 'arithmetic', script: frame.script, list: frame.list, command: frame.command, word: 0, redirect: false,
              path: [], prefix: false, mode: 'scalar', phase: 'expand', part: 0, fields: [], patterns: [], pattern: "", value: '', present: false, whitespace: false, evaluation: null });
            return { kind: 'arithmetic-enter', sequence: ++this.#state.sequence, offset: command.offset };
          }
          state.status = negate ? Number(frame.status === 0) : frame.status;
          state.frames.pop();
          return this.#completed(frame);
        }
        if (frame.kind === 'arithmetic-for' && command.kind === 'arithmetic-for') {
          if (frame.phase === 'enter') { this.#admitCommand(); frame.phase = 'header'; }
          if (frame.phase === 'body') { frame.status = state.status; frame.word = 2; frame.phase = 'header'; }
          if (frame.phase === 'header') {
            delete frame.debugged;
            frame.phase = 'expand';
            return { kind: frame.word === 0 ? 'loop-initialize' : frame.word === 1 ? 'loop-condition' : 'loop-increment', sequence: ++this.#state.sequence, offset: command.offset, index: frame.index };
          }
          if (frame.phase === 'expand') {
            frame.phase = 'evaluate';
            state.frames.push({ kind: 'arithmetic', script: frame.script, list: frame.list, command: frame.command, word: frame.word, redirect: false,
              path: [], prefix: false, mode: 'scalar', phase: 'expand', part: 0, fields: [], patterns: [], pattern: "", value: '', present: false, whitespace: false, evaluation: null });
            return { kind: 'arithmetic-enter', sequence: ++this.#state.sequence, offset: command.offset };
          }
          if (frame.phase === 'iterate') {
            frame.phase = 'admit';
            return { kind: 'loop-body', sequence: ++this.#state.sequence, offset: command.offset, index: frame.index };
          }
          if (frame.phase === 'admit') {
            if (this.#state.limits.maxLoopIterations !== undefined && this.#state.iterations >= this.#state.limits.maxLoopIterations) throw new Error('Loop iteration limit exceeded');
            this.#state.iterations++; frame.index++; frame.phase = 'body';
            state.frames.push({ kind: 'script', script: command.body, list: 0 });
            continue;
          }
          if (frame.phase !== 'finish') throw new Error('Invalid arithmetic for continuation');
          state.status = negate ? Number(frame.status === 0) : frame.status;
          state.frames.pop();
          return this.#completed(frame);
        }
        if (frame.kind === "function" && command.kind === "function") {
          this.#admitCommand();
          const definition = this.#function(command.name);
          if (command.invalidName) {
            await this.#diagnostic(joinValues(['`', command.name, "': not a valid identifier\n"])); state.status = Number(!negate);
          } else if (definition?.readonly) {
            await this.#diagnostic(joinValues([command.name, ': readonly function\n'])); state.status = Number(!negate);
          } else {
            if (definition) { definition.body = command.body; definition.exported ||= state.allexport; }
            else state.functions.push({ name: command.name, body: command.body, exported: state.allexport, readonly: false, traced: false });
            state.status = Number(negate);
          }
          state.frames.pop();
          return this.#completed(frame);
        }
        if (frame.kind === "case" && command.kind === "case") {
          if (frame.phase === "subject" || frame.phase === "expand") {
            if (frame.phase === "subject") this.#admitCommand();
            state.frames.push({ kind: "word", phase: "expand", script: frame.script, list: frame.list, command: frame.command,
              word: frame.word, part: 0, prefix: false, mode: frame.word === 0 ? "scalar" : "pattern", redirect: false, fields: [], patterns: [], pattern: "", value: "", present: false, whitespace: false });
            continue;
          }
          if (frame.phase === "patterns") {
            if (frame.pattern === command.clauses[frame.clause]?.patterns.length) { frame.clause++; frame.pattern = 0; }
            if (frame.clause === command.clauses.length) { frame.phase = "finish"; continue; }
            frame.word = command.clauses[frame.clause]!.patterns[frame.pattern]!;
            frame.value = "";
            frame.phase = "expand";
            return { kind: "before-case-pattern", sequence: ++this.#state.sequence, offset: command.offset, clause: frame.clause, pattern: frame.pattern, subject: frame.subject };
          }
          if (frame.phase === "match") {
            const locale = readVariable(state.variables, 'LC_ALL', amount => this.#patternWork(amount), this.#task.namerefs, this.#task) || readVariable(state.variables, 'LC_CTYPE', amount => this.#patternWork(amount), this.#task.namerefs, this.#task) || readVariable(state.variables, 'LANG', amount => this.#patternWork(amount), this.#task.namerefs, this.#task);
            const matched = matchPattern(frame.subject, frame.value, amount => this.#patternWork(amount), locale !== 'C' && locale !== 'POSIX', state.extglob, state.nocasematch);
            if (!matched) { frame.pattern++; frame.phase = "patterns"; continue; }
            frame.phase = "select";
            return { kind: "case-selected", sequence: ++this.#state.sequence, offset: command.offset, clause: frame.clause };
          }
          if (frame.phase === "select") {
            const body = command.clauses[frame.clause]!.body;
            if (!this.#program[body]!.lists.length) state.status = 0;
            frame.phase = "body";
            state.frames.push({ kind: "script", script: body, list: 0 });
            continue;
          }
          if (frame.phase === "body") {
            frame.status = state.status;
            const ending = command.clauses[frame.clause]!.ending;
            if (ending !== ";;" && frame.clause + 1 < command.clauses.length) {
              frame.clause++; frame.pattern = 0;
              if (ending === ";;&") { frame.phase = "patterns"; continue; }
              frame.word = command.clauses[frame.clause]!.patterns[0]!;
              frame.value = "";
              frame.phase = "select";
              return { kind: "case-selected", sequence: ++this.#state.sequence, offset: command.offset, clause: frame.clause };
            }
            frame.phase = "finish";
          }
          state.status = negate ? Number(frame.status === 0) : frame.status;
          state.frames.pop();
          return this.#completed(frame);
        }
        if (frame.kind === "source" && frame.phase === "read") {
          const depth = state.frames.filter(entry => entry.kind === "call" || entry.kind === "eval" || entry.kind === "source" || entry.kind === "trap").length;
          if (this.#state.limits.maxCallDepth !== undefined && depth > this.#state.limits.maxCallDepth) throw new Error("Call depth limit exceeded");
          try { const event = await this.#readSource(frame); if (event !== true) return event; }
          catch (reason) {
            this.#options.signal?.throwIfAborted();
            if (this.#failure || !(reason instanceof FsError) && !(reason instanceof SyntaxError)) throw reason;
            await this.#diagnostic(joinValues(['source: ', frame.path, `: ${reason.message}\n`]));
            state.status = reason instanceof SyntaxError ? 2 : 1;
            frame.phase = "finish";
            return { kind: "source-leave", sequence: ++this.#state.sequence, offset: command.offset, path: frame.path };
          }
          if (frame.loading) { frame.phase = "load"; continue; }
          frame.phase = "enter";
          return { kind: "source-enter", sequence: ++this.#state.sequence, offset: command.offset, path: frame.path };
        }
        if (frame.kind === 'source' && frame.loading) {
          const loading = frame.loading;
          if (frame.phase === 'load') {
            const consumed = await this.#input(loading.descriptor, (bytes, start, end) => {
              for (let cursor = start; cursor < end; cursor++) loading.bytes.push(bytes[cursor]!);
              return end - start;
            });
            if (typeof consumed !== 'number') return consumed;
            if (consumed < 0) return;
            if (consumed > 0) continue;
            frame.phase = 'close';
          }
          if (frame.phase === 'close') {
            frame.phase = 'release';
            return { kind: 'before-close', sequence: ++this.#state.sequence, offset: command.offset, binding: loading.descriptor };
          }
          const closed = this.#advanceFileClose(loading.descriptor); if (closed !== true) return closed;
          this.#state.retained.splice(this.#state.retained.indexOf(loading.descriptor), 1);
          delete frame.loading;
          if (loading.error !== undefined) {
            await this.#diagnostic(joinValues(['source: ', frame.path, `: ${loading.error}\n`]));
            state.status = 1; frame.phase = 'finish';
            return { kind: 'source-leave', sequence: ++this.#state.sequence, offset: command.offset, path: frame.path };
          }
          frame.source = joinValues([loading.bytes]); frame.phase = 'enter';
          return { kind: 'source-enter', sequence: ++this.#state.sequence, offset: command.offset, path: frame.path };
        }
        if (frame.kind === 'source' && frame.stream && (frame.phase === 'input' || frame.phase === 'parse')) {
          const stream = frame.stream;
          if (frame.phase === 'input') {
            let line = false;
            const buffered = state.frames.reduce((sum, entry) => sum + (entry.kind === 'printf' ? entry.output.length : entry.kind === 'read' || entry.kind === 'mapfile' ? entry.bytes.length : entry.kind === 'source' && entry.stream ? entry.stream.bytes.length : 0), 0);
            let capacity = this.#state.limits.maxReadBytes! - buffered;
            const consumed = await this.#input(stream.descriptor, (bytes, start, end) => {
              for (let cursor = start; cursor < end; cursor++) {
                if (capacity-- <= 0) throw new Error('Read byte limit exceeded');
                stream.bytes.push(bytes[cursor]!);
                if (bytes[cursor] === 10) { line = true; return cursor - start + 1; }
              }
              return end - start;
            });
            if (typeof consumed !== 'number') return consumed;
            if (consumed < 0) return;
            if (consumed === 0) stream.eof = true;
            if (line || stream.eof) {
              frame.phase = 'parse';
              this.#eventSource = [...valueBytes(frame.source!), ...stream.bytes];
              return { kind: 'before-source-unit', sequence: ++this.#state.sequence, offset: stream.offset };
            }
            return { kind: 'before-source-read', sequence: ++this.#state.sequence, offset: command.offset, path: frame.path };
          }
          if (stream.eof && !stream.bytes.length) { if (frame.emptyStatus !== undefined) state.status = 0; frame.phase = 'finish'; return { kind: 'source-leave', sequence: ++this.#state.sequence, offset: command.offset, path: frame.path }; }
          if (stream.byteLocale === null) {
            this.#cleanupJobs();
            const locale = readVariable(state.variables, 'LC_ALL', amount => this.#patternWork(amount), state.namerefs, this.#task) || readVariable(state.variables, 'LC_CTYPE', amount => this.#patternWork(amount), state.namerefs, this.#task) || readVariable(state.variables, 'LANG', amount => this.#patternWork(amount), state.namerefs, this.#task);
            stream.translation = this.#translationLocale();
            stream.byteLocale = locale === 'C' || locale === 'POSIX'; stream.extglob = state.extglob; stream.disabledBuiltins = [...state.disabledBuiltins]; stream.aliases = state.expand_aliases ? [...state.aliases] : [];
          }
          const source = [...valueBytes(frame.source!), ...stream.bytes];
          if (stream.translationRequest) {
            const pending = stream.translationRequest;
            const paths = pending.message.length ? cataloguePaths(stream.translation!, amount => this.#patternWork(amount)) : [];
            if (pending.index % 2) {
              pending.index++;
              return { kind: 'before-translation', sequence: ++this.#state.sequence, offset: pending.offset, message: pending.message, path: paths[pending.index / 2] ?? null };
            }
            const path = paths[pending.index / 2] ?? null;
            const value = path === null ? null : await this.#readCatalogue(path, pending, frame);
            if (value === undefined || value !== null && typeof value === 'object' && !Array.isArray(value)) return value;
            if (value === null && pending.index / 2 + 1 < paths.length) pending.index++;
            else { stream.translation!.values.push({ message: pending.message, value }); delete stream.translationRequest; }
            return { kind: 'after-translation', sequence: ++this.#state.sequence, offset: pending.offset, message: pending.message, path };
          }
          const body = this.#program.length;
          try { parse(source, this.#state.limits.maxSyntaxDepth, this.#program, false, { work: amount => this.#patternWork(amount), offset: stream.offset, byteLocale: stream.byteLocale, aliasLocale: stream.byteLocale, extglob: stream.extglob!, disabledBuiltins: stream.disabledBuiltins!, aliases: stream.aliases!, translation: stream.translation!, ...(!stream.eof ? { partial: true } as const : {}) }); }
          catch (reason) {
            if (reason instanceof IncompleteSource) { frame.phase = 'input'; return { kind: 'before-source-read', sequence: ++this.#state.sequence, offset: command.offset, path: frame.path }; }
            if (!(reason instanceof SyntaxError)) throw reason;
            await this.#diagnostic(`source: ${reason.message}\n`); this.#syntaxFailure(reason instanceof GrammarError, frame); delete frame.emptyStatus; frame.phase = 'finish';
            return { kind: 'source-leave', sequence: ++this.#state.sequence, offset: command.offset, path: frame.path };
          }
          const pending = this.#program[body]!.translation;
          if (pending) {
            this.#program.length = body;
            stream.translationRequest = { ...pending, index: 0 };
            const paths = pending.message.length ? cataloguePaths(stream.translation!, amount => this.#patternWork(amount)) : [];
            return { kind: 'before-translation', sequence: ++this.#state.sequence, offset: pending.offset, message: pending.message, path: paths[0] ?? null };
          }
          if (stream.origin === null) {
            stream.origin = body;
            this.#state.sources.push({ lineOffset: 0, filename: frame.name, stream: true, source, script: body, end: source.length, offset: stream.offset, byteLocale: stream.byteLocale, aliasLocale: stream.byteLocale, extglob: stream.extglob!, disabledBuiltins: stream.disabledBuiltins!, aliases: stream.aliases! });
          } else {
            this.#state.sources.find(entry => entry.script === stream.origin)!.source = source;
            this.#state.sources.push({ lineOffset: 0, filename: frame.name, origin: stream.origin, script: body, end: source.length, offset: stream.offset, byteLocale: stream.byteLocale, aliasLocale: stream.byteLocale, extglob: stream.extglob!, disabledBuiltins: stream.disabledBuiltins!, aliases: stream.aliases! });
          }
          if (stream.translation!.values.length) this.#state.sources.at(-1)!.translation = structuredClone(stream.translation!);
          frame.source = source; stream.bytes = []; stream.offset = source.length;
          frame.body = body; frame.phase = 'body';
          if (this.#program[body]!.lists.length) delete frame.emptyStatus;
          state.frames.push({ kind: 'script', script: body, list: 0 }); continue;
        }
        if (frame.kind === "eval" || frame.kind === "source") {
          if (frame.phase === "enter") {
            const depth = state.frames.filter(entry => entry.kind === "call" || entry.kind === "eval" || entry.kind === "source" || entry.kind === "trap").length;
            if (this.#state.limits.maxCallDepth !== undefined && depth > this.#state.limits.maxCallDepth) throw new Error("Call depth limit exceeded");
            for (const [name, value] of Object.entries(frame.assignments)) {
              if (isArrayVariable(state.variables[name]) && state.variables[name].callStack) continue;
              this.#saveLocal(frame, name);
              this.#setInteger(name, false); this.#setNameref(name, false); this.#setTraced(name, false); this.#setCase(name, null);
              this.#writeVariable(state.variables, name, value, amount => this.#patternWork(amount));
              if (!state.exported.includes(name)) state.exported.push(name);
            }
            if (frame.kind === "source" && frame.args.length) {
              frame.positional = state.positional;
              state.positional = [...frame.args];
            }
            if (frame.kind === 'source') {
              this.#enterCallStack(frame, 'source');
              if (frame.stacked && !state.functrace) { frame.debugTrap = state.traps.DEBUG ?? null; delete state.traps.DEBUG; }
            }
            if (frame.kind === 'source' && frame.stream) {
              frame.emptyStatus = state.status;
              frame.stream.byteLocale = null; frame.stream.extglob = null; frame.stream.disabledBuiltins = null; frame.stream.aliases = null; frame.stream.translation = null; frame.phase = 'input';
              return { kind: 'before-source-read', sequence: ++this.#state.sequence, offset: command.offset, path: frame.path };
            }
            if (frame.kind === 'source') {
              const input = sourceInput(frame.source!);
              if (input.empty) {
                frame.emptyStatus = state.status; state.status = input.binary ? 126 : 0; frame.phase = 'finish';
                if (input.binary) await this.#diagnostic(joinValues(['source: ', frame.path, ': cannot execute binary file\n']));
                return { kind: 'source-leave', sequence: ++this.#state.sequence, offset: command.offset, path: frame.path };
              }
              frame.phase = 'start'; continue;
            }
          }
          if (frame.phase === 'enter' || frame.kind === 'source' && frame.phase === 'start') {
            if (frame.source!.length) this.#cleanupJobs();
            try { frame.body = this.#compile(frame.source!, false, 0, undefined, frame.kind === 'source' ? frame.name : undefined, frame.kind === 'eval' ? command.endLine - 1 : 0); }
            catch (reason) {
              if (!(reason instanceof SyntaxError)) throw reason;
              await this.#diagnostic(`${frame.kind}: ${reason.message}\n`);
              this.#syntaxFailure(frame.kind === 'source' && reason instanceof GrammarError, frame);
              frame.phase = "finish";
              return frame.kind === "eval" ? { kind: "eval-leave", sequence: ++this.#state.sequence, offset: command.offset }
                : { kind: "source-leave", sequence: ++this.#state.sequence, offset: command.offset, path: frame.path };
            }
            frame.phase = "body";
            if (!this.#program[frame.body]!.lists.length) { if (frame.kind === "source") frame.emptyStatus = state.status; state.status = 0; }
            state.frames.push({ kind: "script", script: frame.body, list: 0 });
            continue;
          }
          if (frame.phase === "body") {
            if (frame.kind === 'source' && frame.stream && !this.#program[frame.body!]!.error) {
              frame.stream.byteLocale = null; frame.stream.extglob = null; frame.stream.disabledBuiltins = null; frame.stream.aliases = null; frame.stream.translation = null; frame.phase = 'input';
              return { kind: 'before-source-read', sequence: ++this.#state.sequence, offset: command.offset, path: frame.path };
            }
            frame.phase = "finish";
            return frame.kind === "eval" ? { kind: "eval-leave", sequence: ++this.#state.sequence, offset: command.offset }
              : { kind: "source-leave", sequence: ++this.#state.sequence, offset: command.offset, path: frame.path };
          }
          if (frame.kind === 'source') { const event = this.#startReturnTrap(frame); if (event) return event; }
          this.#leaveCall(frame);
          state.frames.pop();
          if (frame.kind === 'eval' && frame.callback) return { kind: 'mapfile-callback-leave', sequence: ++this.#state.sequence, offset: command.offset, name: (state.frames.at(-1) as Extract<Frame, { kind: 'mapfile' }>).name };
          const status = state.status;
          state.status = negate ? Number(status === 0) : status;
          return this.#completed(frame, false, [status]);
        }
        if (frame.kind === "call") {
          if (frame.phase === "enter") {
            const depth = state.frames.filter(entry => entry.kind === "call" || entry.kind === "eval" || entry.kind === "source" || entry.kind === "trap").length;
            if (this.#state.limits.maxCallDepth !== undefined && depth > this.#state.limits.maxCallDepth) throw new Error("Call depth limit exceeded");
            for (const [name, value] of Object.entries(frame.assignments)) {
              if (isArrayVariable(state.variables[name]) && state.variables[name].callStack) continue;
              this.#saveLocal(frame, name);
              this.#setInteger(name, false); this.#setNameref(name, false); this.#setTraced(name, false); this.#setCase(name, null);
              this.#writeVariable(state.variables, name, value, amount => this.#patternWork(amount));
              if (!state.exported.includes(name)) state.exported.push(name);
            }
            state.positional = [...frame.args];
            this.#enterCallStack(frame, frame.name);
            if (!state.errtrace) { frame.errorTrap = state.traps.ERR ?? null; delete state.traps.ERR; }
            if (!state.functrace && !frame.traced || this.#debugActive()) {
              frame.returnTrap = state.traps.RETURN ?? null; delete state.traps.RETURN;
            }
            if (!state.functrace && !frame.traced) {
              frame.debugTrap = state.traps.DEBUG ?? null; delete state.traps.DEBUG;
            }
            frame.phase = "start";
          }
          if (frame.phase === 'start') {
            const event = this.#startDebugTrap(frame); if (event) return event;
            frame.phase = "body";
            state.frames.push({ kind: "script", script: frame.body, list: 0 });
            continue;
          }
          if (frame.phase === "body") {
            frame.phase = "finish";
            return { kind: "function-leave", sequence: ++this.#state.sequence, offset: command.offset, name: frame.name };
          }
          const returning = this.#startReturnTrap(frame); if (returning) return returning;
          const task = this.#state.tasks[this.#taskId];
          if (task && (task.kind === 'pipeline' || this.#program[frame.script]!.lists[frame.list]!.commands.length === 1) &&
            (state.frames.length === task.scope + (task.kind === 'background' ? 3 : 4) || state.frames.length === task.scope + (task.kind === 'background' ? 4 : 5) && state.frames.at(-2)?.kind === 'redirect')) {
            const event = this.#startExitTrap(); if (event) return event;
          }
          if (frame.localOptions) {
            if (state.monitor !== frame.localOptions.monitor) state.jobControl = frame.localOptions.monitor;
            for (const name of localOptionNames) state[name] = frame.localOptions[name];
          }
          this.#leaveCall(frame);
          state.frames.pop();
          const status = state.status;
          state.status = negate ? Number(status === 0) : status;
          return this.#completed(frame, false, [status]);
        }
        if ((frame.kind === "while" || frame.kind === "until") && (command.kind === "while" || command.kind === "until")) {
          if (frame.phase === "enter") { this.#admitCommand(); frame.phase = "test"; }
          if (frame.phase === "body") { frame.status = state.status; frame.phase = "test"; }
          if (frame.phase === "test") {
            frame.phase = "condition";
            state.frames.push({ kind: "script", script: command.condition, list: 0 });
            return { kind: "loop-condition", sequence: ++this.#state.sequence, offset: command.offset, index: frame.index };
          }
          if (frame.phase === "condition") {
            const repeat = command.kind === "while" ? state.status === 0 : state.status !== 0;
            if (!repeat) {
              state.frames.pop();
              state.status = negate ? Number(frame.status === 0) : frame.status;
              return this.#completed(frame);
            }
            frame.phase = "iterate";
            return { kind: "loop-body", sequence: ++this.#state.sequence, offset: command.offset, index: frame.index };
          }
          if (this.#state.limits.maxLoopIterations !== undefined && this.#state.iterations >= this.#state.limits.maxLoopIterations) throw new Error("Loop iteration limit exceeded");
          this.#state.iterations++;
          frame.index++;
          frame.phase = "body";
          state.frames.push({ kind: "script", script: command.body, list: 0 });
          continue;
        }
        if (frame.kind === "if" && command.kind === "if") {
          if (frame.phase === "test") {
            if (frame.branch === 0) this.#admitCommand();
            frame.phase = "condition";
            state.frames.push({ kind: "script", script: command.branches[frame.branch]!.condition, list: 0 });
            return { kind: "before-condition", sequence: ++this.#state.sequence, offset: command.offset, branch: frame.branch };
          }
          if (frame.phase === "condition") {
            if (state.status !== 0 && ++frame.branch < command.branches.length) {
              frame.phase = "test";
              continue;
            }
            const body = frame.branch < command.branches.length ? command.branches[frame.branch]!.body : command.otherwise;
            if (body !== null) {
              frame.phase = "body";
              state.frames.push({ kind: "script", script: body, list: 0 });
              return { kind: "branch-selected", sequence: ++this.#state.sequence, offset: command.offset, branch: frame.branch };
            }
            state.status = 0;
          }
          state.frames.pop();
          const status = state.status;
          state.status = negate ? Number(status === 0) : status;
          return this.#completed(frame, false, [status]);
        }
        if (frame.kind === "select" && command.kind === "select") {
          if (typeof command.name !== 'string' || !identifier(command.name)) {
            this.#admitCommand();
            await this.#diagnostic(joinValues(['`', command.name, "': not a valid identifier\n"]));
            state.status = Number(!(command.negate && !subshellInvertsBody(this.#program, state.frames, frame.script))); state.frames.pop(); return this.#completed(frame);
          }
          if (frame.phase === "expand") {
            this.#admitCommand();
            if (command.words === null) frame.values = [...state.positional];
            frame.phase = "words";
          }
          if (frame.phase === "words") {
            if (command.words !== null && frame.word < command.words.length) {
              state.frames.push({ kind: "word", phase: "expand", script: frame.script, list: frame.list, command: frame.command,
                word: frame.word, part: 0, prefix: false, mode: "fields", redirect: false, fields: [], patterns: [], pattern: "", value: "", present: false, whitespace: false });
              continue;
            }
            frame.phase = frame.values.length ? "prompt-value" : "finish";
            if (frame.values.length) frame.status = state.status;
          }
          if (frame.phase === "body") {
            frame.status = state.status;
            frame.phase = "next";
          }
          if (frame.phase === "prompt-value" || frame.phase === "columns" || frame.phase === "reply" || frame.phase === "next") {
            const name = frame.phase === 'prompt-value' ? 'PS3' : frame.phase === 'columns' ? 'COLUMNS' : 'REPLY';
            let value: Value | undefined;
            if (state.namerefs.includes(name) || frame.binding) {
              const binding = await this.#binding(frame, name, state.variables);
              if (binding !== null && 'sequence' in binding) return binding;
              if (binding !== null) {
                const variable = state.variables[binding.name];
                value = binding.key === null ? readVariable(state.variables, binding.name, amount => this.#patternWork(amount), [], this.#task)
                  : isArrayVariable(variable) ? readElement(variable, binding.key, amount => this.#patternWork(amount)) : binding.key === '0' ? variable as Value : undefined;
              }
              delete frame.binding;
            } else value = readVariable(state.variables, name, amount => this.#patternWork(amount), [], this.#task);
            if (frame.phase === "prompt-value") { frame.prompt = value ?? '#? '; frame.phase = "columns"; continue; }
            if (frame.phase === "columns") {
              const locale = readVariable(state.variables, 'LC_ALL', amount => this.#patternWork(amount), state.namerefs, this.#task) || readVariable(state.variables, 'LC_CTYPE', amount => this.#patternWork(amount), state.namerefs, this.#task) || readVariable(state.variables, 'LANG', amount => this.#patternWork(amount), state.namerefs, this.#task);
              frame.rows = selectMenu(frame.values, value, locale === 'C' || locale === 'POSIX', amount => this.#patternWork(amount));
              frame.menu = 0; frame.phase = frame.showMenu ? "menu" : "prompt"; continue;
            }
            if (frame.phase === "next") { frame.showMenu = value !== undefined && value.length === 0; frame.phase = "prompt-value"; continue; }
            if (value === undefined) { frame.status = 1; frame.phase = "finish"; continue; }
            frame.reply = value; frame.phase = "choose";
          }
          if (frame.phase === "menu-write") {
            await this.#diagnostic(frame.rows[frame.menu]!);
            frame.menu++; frame.phase = "menu";
          }
          if (frame.phase === "menu") {
            if (frame.menu < frame.rows.length) {
              frame.phase = "menu-write";
              return { kind: 'select-menu', sequence: ++this.#state.sequence, offset: command.offset, index: frame.menu, value: frame.rows[frame.menu]! };
            }
            frame.phase = "prompt";
          }
          if (frame.phase === "prompt") {
            frame.phase = "input-start";
            return { kind: 'select-prompt', sequence: ++this.#state.sequence, offset: command.offset, index: frame.index, value: frame.prompt };
          }
          if (frame.phase === "input-start") {
            if (this.#state.limits.maxLoopIterations !== undefined && this.#state.iterations >= this.#state.limits.maxLoopIterations) throw new Error("Loop iteration limit exceeded");
            this.#state.iterations++; frame.index++;
            await this.#diagnostic(frame.prompt);
            frame.phase = "input";
            const id = state.fds['0'], description = id === undefined ? undefined : this.#state.descriptions[id];
            if (!description || description.kind === 'file' && description.mode !== 'r' && description.mode !== 'rw' || description.kind === 'pipe' && description.mode === 'w' || ['stdout', 'stderr', 'capture'].includes(description.kind)) {
              await this.#diagnostic('read error: 0: Bad file descriptor\n'); frame.phase = "eof";
              return { kind: 'select-input', sequence: ++this.#state.sequence, offset: command.offset, exitCode: 1 };
            }
            const timeout = description.kind === 'file' && this.#file(id!).file.attr.type === 'file' ? undefined : readTimeout(readVariable(state.variables, 'TMOUT', amount => this.#patternWork(amount), state.namerefs, this.#task) ?? '');
            const locale = readVariable(state.variables, 'LC_ALL', amount => this.#patternWork(amount), state.namerefs, this.#task) || readVariable(state.variables, 'LC_CTYPE', amount => this.#patternWork(amount), state.namerefs, this.#task) || readVariable(state.variables, 'LANG', amount => this.#patternWork(amount), state.namerefs, this.#task);
            state.frames.push({ kind: "read", script: frame.script, list: frame.list, command: frame.command, phase: "input",
              fd: 0, raw: false, delimiter: 10, count: null, exact: false, names: ['REPLY'], reply: true, ifs: ' \t\n', assignments: {},
              ...(timeout ? { timeout, deadline: Math.min(Number.MAX_SAFE_INTEGER, Date.now() + timeout) } : {}),
              unicode: locale !== 'C' && locale !== 'POSIX', bytes: [], protected: [], escaped: false, continuation: 0, characters: 0, status: 0 });
            return { kind: 'before-read', sequence: ++this.#state.sequence, offset: command.offset, fd: 0 };
          }
          if (frame.phase === "choose") {
            if (!frame.reply.length) { frame.menu = 0; frame.phase = "menu"; continue; }
            this.#patternWork(frame.reply.length);
            frame.selected = selectValue(frame.reply, frame.values);
            frame.phase = "assign";
            return { kind: 'select-choice', sequence: ++this.#state.sequence, offset: command.offset, index: frame.index - 1, value: frame.selected };
          }
          if (frame.phase === "assign") {
            let name = command.name;
            if (state.namerefs.includes(name) || frame.binding) {
              const binding = await this.#binding(frame, name, state.variables);
              if (binding === null || !('sequence' in binding) && binding.unreadable) { frame.status = 1; frame.phase = "finish"; continue; }
              if ('sequence' in binding) return binding;
              name = binding.name;
            }
            if (this.#readonlyAttribute(name, false, frame.binding?.local)) {
              await this.#diagnostic(joinValues([variableSpelling(name), ': readonly variable\n'])); delete frame.binding; frame.status = 1; frame.phase = "finish"; continue;
            }
            const selected = state.variables[name];
            if (isArrayVariable(selected) && selected.callStack) { delete frame.binding; frame.status = 1; frame.phase = 'finish'; continue; }
            const value = this.#integerValue(frame, name, frame.selected!);
            if (value === null) continue;
            if (state.namerefs.includes(name) && frame.binding?.local === undefined && !identifier(value) && !this.#compileReference(value)) {
              await this.#diagnostic(joinValues(['`', value, "': not a valid identifier\n"])); delete frame.binding; frame.status = 1; frame.phase = "finish"; continue;
            }
            if (frame.binding?.key !== undefined && frame.binding.key !== null) this.#writeElement(state.variables, name, frame.binding.key, value, frame.binding.arrayKind!, amount => this.#patternWork(amount));
            else this.#writeVariable(state.variables, name, value, amount => this.#patternWork(amount));
            this.#autoexport(name); delete frame.binding;
            frame.phase = "body";
            state.frames.push({ kind: "script", script: command.body, list: 0 });
            continue;
          }
          if (frame.phase === "eof") {
            const id = state.fds['1'], description = id === undefined ? undefined : this.#state.descriptions[id];
            if (description && !['empty', 'document', 'input'].includes(description.kind) && !((description.kind === 'file' || description.kind === 'pipe') && description.mode === 'r')) await this.#write(1, new Uint8Array([10]));
            frame.status = 1; frame.phase = "finish";
          }
          if (frame.phase !== "finish") throw new Error('Invalid select continuation');
          state.status = command.negate && !subshellInvertsBody(this.#program, state.frames, frame.script) ? Number(frame.status === 0) : frame.status;
          state.frames.pop(); return this.#completed(frame);
        }
        if (frame.kind === "for" && command.kind === "for") {
          if (typeof command.name !== 'string' || !identifier(command.name)) {
            this.#admitCommand();
            await this.#diagnostic(joinValues(['`', command.name, "': not a valid identifier\n"]));
            state.status = Number(!negate); state.frames.pop(); return this.#completed(frame);
          }
          if (frame.phase === "expand") {
            this.#admitCommand();
            if (command.words === null) { frame.values = [...state.positional]; frame.phase = "iterate"; }
            else frame.phase = "words";
          }
          if (frame.phase === "words") {
            if (frame.word === command.words!.length) frame.phase = "iterate";
            else {
              state.frames.push({ kind: "word", phase: "expand", script: frame.script, list: frame.list, command: frame.command,
                word: frame.word, part: 0, prefix: false, mode: "fields", redirect: false, fields: [], patterns: [], pattern: "", value: "", present: false, whitespace: false });
              continue;
            }
          }
          if (frame.phase === "body") { delete frame.debugged; frame.status = state.status; frame.phase = "iterate"; }
          if (frame.phase === "iterate") {
            if (frame.index === frame.values.length) {
              state.frames.pop();
              state.status = negate ? Number(frame.status === 0) : frame.status;
              return this.#completed(frame);
            }
            frame.phase = "assign";
            return { kind: "loop-iteration", sequence: ++this.#state.sequence, offset: command.offset, index: frame.index, value: frame.values[frame.index]! };
          }
          if (this.#state.limits.maxLoopIterations !== undefined && this.#state.iterations >= this.#state.limits.maxLoopIterations) throw new Error("Loop iteration limit exceeded");
          const global = state.namerefs.includes(command.name) && readVariable(state.variables, command.name, amount => this.#patternWork(amount), [], this.#task) === command.name;
          if (global && !frame.integer) await this.#resolveNameref(command.name, state.variables, false, true);
          if (this.#readonlyAttribute(command.name, global)) {
            await this.#diagnostic(`${command.name}: readonly variable\n`); state.status = Number(!negate); state.frames.pop(); return this.#completed(frame);
          }
          const target = state.variables[command.name];
          if (isArrayVariable(target) && target.callStack) {
            state.status = Number(!negate); state.frames.pop(); return this.#completed(frame);
          }
          const value = this.#integerValue(frame, command.name, frame.values[frame.index]!);
          if (value === null) continue;
          if (!global && state.namerefs.includes(command.name) && !identifier(value) && !this.#compileReference(value)) {
            await this.#diagnostic(joinValues(['`', value, "': not a valid identifier\n"])); state.status = Number(!negate); state.frames.pop(); return this.#completed(frame);
          }
          this.#state.iterations++;
          if (global) {
            const variables = this.#globalVariables(); writeVariable(variables, command.name, value, amount => this.#patternWork(amount), this.#task);
            this.#writeGlobal(command.name, variables[command.name]!, state.allexport && !isArrayVariable(variables[command.name]) ? true : undefined);
          } else { this.#writeVariable(state.variables, command.name, value, amount => this.#patternWork(amount)); this.#autoexport(command.name); }
          frame.index++;
          frame.phase = "body";
          state.frames.push({ kind: "script", script: command.body, list: 0 });
          continue;
        }
        if ((frame.kind === 'pipeline-join' || frame.kind === 'subshell') && frame.phase === 'enter' && state.jobControl) {
          const selected = this.#forkJob(frame);
          return { kind: 'foreground-started', sequence: ++this.#state.sequence, offset: command.offset, job: selected };
        }
        if (frame.kind === 'pipeline-join' && command.kind === 'pipeline') {
          if (frame.phase === 'enter') {
            if (this.#state.limits.maxPipelineBytes === 0) throw new Error('Pipeline byte capacity is zero');
            const job = this.#ownedJob(this.#taskId)?.job;
            const lastpipe = state.lastpipe && !state.jobControl && !(job?.processes && !job.lastpipe && job.script === frame.script && job.list === frame.list && (job.command ?? 0) === frame.command);
            if (Object.keys(this.#state.tasks).length + command.stages.length - Number(lastpipe) > this.#state.limits.maxTasks!) throw new Error('Task limit exceeded');
            if (lastpipe && state.jobs.length + state.inheritedJobs.length >= this.#state.limits.maxJobs!) throw new Error('Job limit exceeded');
            this.#admitCommand(); frame.pipefail = state.pipefail;
            if (lastpipe) frame.last = { phase: 'pending', stdin: null, status: null };
            for (let index = 0; index < command.stages.length - 1; index++) {
              const id = 'p' + this.#state.nextPipe++;
              this.#state.pipes[id] = createPipe(this.#state.limits.maxPipelineBytes!);
              this.#state.descriptions[id + ':r'] = { kind: 'pipe', pipe: id, mode: 'r', stat: this.#streamStat() };
              this.#state.descriptions[id + ':w'] = { kind: 'pipe', pipe: id, mode: 'w', stat: (this.#state.descriptions[id + ':r'] as Extract<Description, { kind: 'pipe' }>).stat };
              frame.pipes.push(id);
            }
            frame.phase = 'start';
            return { kind: 'pipeline-stage-enter', sequence: ++this.#state.sequence, offset: command.offset, index: 0 };
          }
          if (frame.phase === 'start') {
            if (this.#program[command.stages[frame.index]!]!.lists[0]?.commands[0]?.kind === 'simple') {
              const event = this.#startDebugTrap(frame); if (event) return event;
            }
            if (frame.last && frame.index === command.stages.length - 1) {
              if (state.jobs.length + state.inheritedJobs.length >= this.#state.limits.maxJobs!) throw new Error('Job limit exceeded');
              const done = frame.stages.every(stage => stage.status !== null);
              state.jobs.push({ lastpipe: true, id: frame.stages[0]!.id, script: frame.script, list: frame.list, command: frame.command,
                number: [...state.inheritedJobs, ...state.jobs].reduce((maximum, job) => job.listed ? Math.max(maximum, job.number) : maximum, 0) + 1,
                controlled: false, listed: true, notified: false, status: done ? (frame.pipefail ? frame.stages.findLast(stage => stage.status !== 0)?.status ?? 0 : frame.stages.at(-1)!.status) : null,
                completed: done ? this.#state.sequence : null, processes: structuredClone(frame.stages) });
              frame.last.stdin = state.fds['0'] ?? null;
              const input = frame.pipes.at(-1)! + ':r';
              state.fds = { ...state.fds, '0': input };
              this.#state.retainedEndpoints.push({ owner: this.#taskId, descriptor: input });
              frame.last.phase = 'body'; frame.index++; frame.phase = 'body';
              state.status = frame.status;
              state.frames.push({ kind: 'script', script: command.stages.at(-1)!, list: 0 });
              continue;
            }
            this.#forkPipelineStage(frame, command.stages[frame.index]!);
            frame.index++;
            if (frame.index < command.stages.length) return { kind: 'pipeline-stage-enter', sequence: ++this.#state.sequence, offset: command.offset, index: frame.index };
            frame.phase = 'body';
          }
          const task = this.#state.tasks[this.#taskId], job = this.#ownedJob(this.#taskId)?.job;
          if (frame.close !== undefined) {
            const description = this.#state.descriptions[frame.close];
            if (!task || description?.kind !== 'pipe') throw new Error('Invalid pipeline coordinator endpoint');
            releasePipe(this.#state.pipes[description.pipe]!, description.mode === 'r' ? 'read' : 'write');
            task.endpoints.splice(task.endpoints.indexOf(frame.close), 1); delete frame.close; this.#notify();
          }
          // A whole background/foreground pipeline has only its stage processes.
          // Its scheduling frame must not keep an extra inherited pipe lease alive.
          if (task?.endpoints.length && !frame.last && job?.processes && !job.lastpipe &&
            job.script === frame.script && job.list === frame.list && (job.command ?? 0) === frame.command) {
            frame.close = task.endpoints.at(-1)!;
            return { kind: 'before-pipe-close', sequence: ++this.#state.sequence, offset: command.offset, descriptor: frame.close };
          }
          const event = this.#finishLastpipe(frame); if (event) return event;
          if (frame.stages.some(stage => stage.status === null)) return;
          const statuses = [...frame.stages.map(stage => stage.status!), ...(frame.last ? [frame.last.status!] : [])];
          if (frame.last) state.jobs = state.jobs.filter(job => job.id !== frame.stages[0]!.id);
          state.status = frame.pipefail ? statuses.findLast(status => status !== 0) ?? 0 : statuses.at(-1)!;
          this.#state.retainedPipes.push(...frame.pipes);
          state.frames.pop();
          this.#notifyCompletedJobs();
          const owner = state.frames.at(-1);
          state.status = negate && !(owner?.kind === 'background' && owner.foreground) ? Number(state.status === 0) : state.status;
          return this.#completed(frame, false, statuses);
        }
        if (frame.kind === 'background' || frame.kind === 'pipeline' && command.kind === 'pipeline') {
          if (frame.kind === 'background') { const event = this.#releaseProcesses(frame); if (event) return event; }
          if (frame.phase === 'body') {
            if (frame.kind === 'pipeline' || frame.foreground || frame.substitution || frame.coprocess || this.#program[frame.script]!.lists[frame.list]!.commands.length === 1) {
              const event = this.#startExitTrap(); if (event) return event;
            }
            if (frame.kind === 'pipeline') delete frame.expanding;
            frame.phase = 'leave';
            return frame.kind === 'background' ? { kind: frame.substitution ? 'process-substitution-leave' : 'background-leave', sequence: ++this.#state.sequence, offset: command.offset }
              : { kind: 'pipeline-stage-leave', sequence: ++this.#state.sequence, offset: command.offset, index: frame.index };
          }
          const task = this.#state.tasks[this.#taskId]!;
          if (frame.phase === 'close') {
            const id = task.endpoints.pop()!, description = this.#state.descriptions[id];
            if (description?.kind !== 'pipe') throw new Error('Missing pipe endpoint');
            releasePipe(this.#state.pipes[description.pipe]!, description.mode === 'r' ? 'read' : 'write');
            frame.phase = 'leave'; this.#notify();
          }
          if (task.endpoints.length) {
            frame.phase = 'close';
            return { kind: 'before-pipe-close', sequence: ++this.#state.sequence, offset: command.offset, descriptor: task.endpoints.at(-1)! };
          }
          if (frame.kind === 'background') {
            const status = state.status & 255;
            const owned = this.#ownedJob(this.#taskId), job = owned?.job;
            if (job) {
              delete job.stopped; job.status = status; job.completed = this.#state.sequence; job.notified = job.substitution !== undefined;
              for (const process of job.processes ?? []) { delete process.stopped; if (process.status === null) process.status = status; }
              if (!job.processes) this.#childChanged(owned!.owner, owned!.scope, task.frames.slice(0, task.scope));
            }
          } else {
          const parent = task.parent === '0' ? this.#state : this.#state.tasks[task.parent];
          const detached = this.#state.detachedPipelines.find(entry => entry.owner === task.parent && entry.scope === task.scope && entry.frame.stages[frame.index]?.id === this.#taskId);
          const join = detached?.frame ?? parent?.frames[task.scope];
          if (join?.kind !== 'pipeline-join') throw new Error('Missing pipeline owner');
          join.stages[frame.index]!.status = state.status & 255;
          const owned = join.last ? this.#ownedJob(this.#taskId) : detached ? undefined : this.#ownedJob(task.parent), job = owned?.job, process = job?.processes?.find(process => process.id === this.#taskId);
          if (process) { process.status = state.status & 255; job!.notified = false; this.#updateJobStopped(this.#taskId); }
          if (job?.lastpipe && join.stages.every(stage => stage.status !== null)) {
            job.status = join.pipefail ? join.stages.findLast(stage => stage.status !== 0)?.status ?? 0 : join.stages.at(-1)!.status!;
            job.completed = this.#state.sequence; delete job.stopped;
          }
          if (parent) this.#childChanged(process ? owned!.owner : parent, process ? owned!.scope : task.scope,
            process && !job?.lastpipe ? parent.frames.slice(0, this.#state.tasks[task.parent]!.scope) : task.frames.slice(0, task.scope));
          if (detached && join.stages.every(stage => stage.status !== null)) {
            this.#state.retainedPipes.push(...join.pipes);
            this.#state.detachedPipelines.splice(this.#state.detachedPipelines.indexOf(detached), 1);
          }
          }
          delete this.#state.tasks[this.#taskId]; this.#notify(); return;
        }
        if (frame.kind === "subshell-body" && (command.kind === "subshell" || command.kind === "simple")) {
          if (frame.phase === "start") {
            const child = state.frames.at(-3);
            if (child?.kind !== 'subshell') throw new Error('Invalid subshell body owner');
            delete child.redirecting;
            frame.phase = "body";
            if (command.kind === 'simple') state.status = 0;
            else state.frames.push({ kind: "script", script: command.body, list: 0 });
            continue;
          }
          const event = this.#startExitTrap();
          if (event) return event;
          state.frames.pop();
          continue;
        }
        if (frame.kind === "subshell" && (command.kind === "subshell" || command.kind === "simple")) {
          if (frame.phase === "enter") {
            this.#admitCommand();
            if (frame.externalRedirection) {
              const redirect = state.frames.at(-3);
              if (redirect?.kind !== 'redirect') throw new Error('Invalid external redirection scope');
              redirect.admitted = true;
            }
            frame.saved = this.#environment();
            frame.locals = this.#inheritedLocals(state.frames.length - 2);
            frame.phase = "start";
            return { kind: "subshell-enter", sequence: ++this.#state.sequence, offset: command.offset };
          }
          if (frame.phase === "start") {
            this.#cleanupJobs();
            frame.saved = this.#environment();
            frame.locals = this.#inheritedLocals(state.frames.length - 2);
            const localOptions = this.#localOptionScope()?.localOptions;
            if (localOptions) frame.localOptions = localOptions;
            const task = this.#state.tasks[this.#taskId], scope = task?.frames[task.scope];
            const enclosing = scope && (scope.kind === 'pipeline' || scope.kind === 'background') ? this.#program[scope.script]!.lists[scope.list]!.commands[scope.command]! : undefined;
            const shared = scope?.kind === 'background' && scope.script === frame.script && scope.list === frame.list && scope.command === frame.command ||
              scope?.kind === 'pipeline' && enclosing?.kind === 'pipeline' && enclosing.stages[scope.index] === frame.script && frame.list === 0 && frame.command === 0;
            if (!shared) {
              state.random = { seed: crypto.getRandomValues(new Uint32Array(1))[0]!, last: 0 }; state.processId = String(this.#state.nextTask++);
              if (frame.redirectionOnly === undefined && !frame.externalRedirection) state.subshellLevel = (state.subshellLevel + 1) | 0;
            }
            state.variables = { ...state.variables };
            for (const name of ['RANDOM', 'SRANDOM', 'SECONDS', 'EPOCHSECONDS', 'EPOCHREALTIME']) {
              const random = state.variables[name];
              if (random !== undefined && typeof random === 'object' && !Array.isArray(random) && (random.kind === 'random' || random.kind === 'srandom' || (random.kind === 'seconds' || random.kind === 'epoch-seconds' || random.kind === 'epoch-realtime'))) state.variables[name] = { ...random };
            }
            state.globalWrites = structuredClone(state.globalWrites);
            state.exported = [...state.exported];
            state.functions = state.functions.map(entry => ({ ...entry }));
            state.positional = [...state.positional];
            state.fds = { ...state.fds };
            if (!frame.externalRedirection) for (const job of [...state.jobs, ...state.inheritedJobs]) if (job.coprocess) { this.#bindDescriptor(job.coprocess.read, undefined); this.#bindDescriptor(job.coprocess.write, undefined); }
            state.inheritedTraps ??= state.traps;
            state.traps = Object.fromEntries(Object.entries(state.traps).filter(([name, trap]) => trap.source === "" || name === "ERR" && state.errtrace || (name === "RETURN" || name === "DEBUG") && state.functrace));
            state.exitTrapFired = false;
            state.signals = []; state.shellSignals = []; state.childSignals = 0;
            state.jobControl = false;
            state.inheritedJobs = []; state.currentJob = null; state.previousJob = null;
            state.jobs = [];
            frame.phase = "body";
            if (frame.externalRedirection) {
              const pending = state.frames.splice(-3, 2);
              const redirect = pending[0], simple = pending[1];
              if (redirect?.kind !== 'redirect' || simple?.kind !== 'simple') throw new Error('Invalid external redirection scope');
              redirect.saved = state.fds; redirect.savedCloseOnExec = state.closeOnExec; state.fds = { ...state.fds };
              state.frames.push(redirect, simple);
            } else if (command.redirects.length) {
              frame.redirecting = true;
              state.frames.push({ kind: "redirect", script: frame.script, list: frame.list, command: frame.command,
                phase: "targets", index: 0, target: null, admitted: true, resources: [], saved: state.fds, savedCloseOnExec: state.closeOnExec, undo: [] });
              state.fds = { ...state.fds };
              state.frames.push({ kind: "subshell-body", script: frame.script, list: frame.list, command: frame.command, phase: "start" });
            } else if (command.kind === 'subshell') state.frames.push({ kind: "script", script: command.body, list: 0 });
            continue;
          }
          if (frame.phase === "body") {
            const event = this.#startExitTrap();
            if (event) return event;
            frame.phase = "finish";
            return { kind: "subshell-leave", sequence: ++this.#state.sequence, offset: command.offset };
          }
          this.#restoreRemovedLocals(frame);
          state.variables = frame.saved!.variables;
          state.globalWrites = frame.saved!.globalWrites;
          state.exported = frame.saved!.exported;
          state.functions = frame.saved!.functions;
          state.positional = frame.saved!.positional;
          state.seconds = frame.saved!.seconds; state.random = frame.saved!.random; state.argv0 = frame.saved!.argv0; state.diagnosticName = frame.saved!.diagnosticName; state.currentCommand = frame.saved!.currentCommand; state.aliases = frame.saved!.aliases; state.expand_aliases = frame.saved!.expand_aliases; state.disabledBuiltins = frame.saved!.disabledBuiltins; state.cwd = frame.saved!.cwd; state.umask = frame.saved!.umask; state.getopts = frame.saved!.getopts; state.integers = frame.saved!.integers; state.readonlyVariables = frame.saved!.readonlyVariables; state.tracedVariables = frame.saved!.tracedVariables; state.caseAttributes = frame.saved!.caseAttributes; state.namerefs = frame.saved!.namerefs;
          state.directoryStack = frame.saved!.directoryStack;
          state.fds = frame.saved!.fds; state.closeOnExec = frame.saved!.closeOnExec;
          state.traps = frame.saved!.traps;
          state.inheritedTraps = frame.saved!.inheritedTraps;
          state.exitTrapFired = frame.saved!.exitTrapFired;
          state.functrace = frame.saved!.functrace; state.errtrace = frame.saved!.errtrace; state.errexit = frame.saved!.errexit;
          state.pipefail = frame.saved!.pipefail;
          state.nounset = frame.saved!.nounset;
          state.noglob = frame.saved!.noglob;
          state.braceexpand = frame.saved!.braceexpand;
          state.promptvars = frame.saved!.promptvars;
          state.nocasematch = frame.saved!.nocasematch; state.patsub_replacement = frame.saved!.patsub_replacement;
          state.nullglob = frame.saved!.nullglob; state.dotglob = frame.saved!.dotglob; state.nocaseglob = frame.saved!.nocaseglob; state.globskipdots = frame.saved!.globskipdots; state.globignore = frame.saved!.globignore; state.failglob = frame.saved!.failglob; state.globstar = frame.saved!.globstar; state.noclobber = frame.saved!.noclobber; state.varredir_close = frame.saved!.varredir_close; state.execfail = frame.saved!.execfail; state.extdebug = frame.saved!.extdebug; state.extglob = frame.saved!.extglob; state.lastpipe = frame.saved!.lastpipe; state.localvar_inherit = frame.saved!.localvar_inherit; state.localvar_unset = frame.saved!.localvar_unset; state.arithmeticExpanded = frame.saved!.arithmeticExpanded; state.assoc_expand_once = frame.saved!.assoc_expand_once; state.noexpand_translation = frame.saved!.noexpand_translation; state.messageLanguage = frame.saved!.messageLanguage; state.physical = frame.saved!.physical; state.allexport = frame.saved!.allexport; state.inherit_errexit = frame.saved!.inherit_errexit; state.monitor = frame.saved!.monitor; state.notify = frame.saved!.notify; state.jobControl = frame.saved!.jobControl;
          state.processId = frame.saved!.processId; state.subshellLevel = frame.saved!.subshellLevel; state.signals = frame.saved!.signals; state.shellSignals = frame.saved!.shellSignals; state.childSignals = frame.saved!.childSignals; state.jobs = frame.saved!.jobs; state.inheritedJobs = frame.saved!.inheritedJobs; state.currentJob = frame.saved!.currentJob; state.previousJob = frame.saved!.previousJob; state.lastBackground = frame.saved!.lastBackground;
          const replacementScope = subshellTailScope(this.#program, state.frames, state.frames.length - 1);
          state.frames.pop();
          this.#childChanged(state, state.frames.length - 1);
          this.#notifyCompletedJobs();
          state.status &= 255;
          const owner = state.frames.at(-1);
          const status = frame.redirectionOnly && frame.redirectFailure ? 1 : state.status;
          const foreground = owner?.kind === 'background' && owner.foreground;
          const redirectFailure = frame.redirectFailure === true && !foreground && !frame.redirectionOnly;
          state.status = redirectFailure ? 1 : negate && !foreground ? Number(status === 0) : status;
          if (replacementScope !== null) this.#exitReplacedShell({ ...frame, replacementScope });
          else if (frame.replacement) this.#exitReplacedShell(frame);
          return this.#completed(frame, redirectFailure, redirectFailure ? undefined : [status]);
        }
        if (frame.kind === 'time' && command.kind === 'time') {
          if (frame.phase === 'enter') {
            this.#admitCommand(); frame.phase = 'start';
            return { kind: 'before-time', sequence: ++this.#state.sequence, offset: command.offset };
          }
          if (frame.phase === 'start') {
            frame.startedAt = Date.now(); frame.phase = 'body';
            if (!this.#program[command.body]!.lists.length) {
              state.status = 0;
              const previous = state.variables.PIPESTATUS;
              if (previous === undefined || isArrayVariable(previous) && previous.kind === 'indexed' && !previous.unassigned) {
                this.#patternWork(2);
                Object.defineProperty(state.variables, 'PIPESTATUS', { value: { kind: 'indexed', elements: [['0', '0']] }, enumerable: true, writable: true, configurable: true });
              }
            }
            state.frames.push({ kind: 'script', script: command.body, list: 0 }); continue;
          }
          if (frame.phase === 'body') {
            frame.elapsed = Math.max(0, Date.now() - frame.startedAt!); frame.status = state.status; frame.phase = 'report';
            return { kind: 'before-time-report', sequence: ++this.#state.sequence, offset: command.offset };
          }
          if (frame.phase === 'report') { await this.#reportTime(frame); continue; }
          state.frames.pop(); const status = frame.status!;
          state.status = negate ? Number(status === 0) : status;
          return this.#completed({ ...frame, status }, false, [status]);
        }
        if (frame.kind === "group" && command.kind === "group") {
          if (frame.phase === "enter") {
            this.#admitCommand();
            frame.phase = "body";
            state.frames.push({ kind: "script", script: command.body, list: 0 });
            return { kind: "enter-group", sequence: ++this.#state.sequence, offset: command.offset };
          }
          if (frame.phase === "body") {
            frame.phase = "finish";
            return { kind: "leave-group", sequence: ++this.#state.sequence, offset: command.offset };
          }
          state.frames.pop();
          const status = state.status;
          state.status = negate ? Number(status === 0) : status;
          return this.#completed(frame, false, [status]);
        }
        if (frame.kind === 'foreground-wait') {
          if (frame.phase === 'finish') { state.frames.pop(); continue; }
          if (frame.phase === 'wait') {
            const job = state.jobs.find(job => job.id === frame.selected)!;
            if (job.status === null && !job.stopped) return;
            frame.status = job.status ?? stoppedWaitResult(job, '%').status;
            frame.statuses = job.processes?.map(process => process.status ?? (process.stopped ? 128 + signalNumbers[process.stopped] : 0)) ?? [frame.status];
            if (negate) frame.status = Number(frame.status === 0);
            if (!job.stopped) { state.jobs = state.jobs.filter(entry => entry !== job); this.#resetCurrentJobs(state); }
            frame.phase = 'leave'; state.status = frame.status;
            return { kind: 'foreground-leave', sequence: ++this.#state.sequence, offset: command.offset, job: frame.selected, exitCode: frame.status };
          }
          frame.phase = 'finish'; state.status = frame.status;
          return this.#completed(frame, false, frame.statuses!);
        }
        if (frame.kind === 'bg' || frame.kind === 'fg') {
          const foreground = frame.kind === 'fg' && !frame.background, count = frame.kind === 'fg' ? 1 : Math.max(1, frame.args.length);
          if (frame.phase === 'finish') { state.frames.pop(); continue; }
          if (frame.kind === 'fg' && frame.phase === 'wait') {
            const job = state.jobs.find(job => job.id === frame.selected);
            if (job?.status === null && !job.stopped) return;
            frame.status = job?.status ?? (job?.stopped ? stoppedWaitResult(job, '%').status : 127);
            if (job && !job.stopped) { state.jobs = state.jobs.filter(entry => entry !== job); this.#resetCurrentJobs(state); }
            frame.phase = 'leave'; state.status = negate ? Number(frame.status === 0) : frame.status;
            return { kind: 'foreground-leave', sequence: ++this.#state.sequence, offset: command.offset, job: frame.selected!, exitCode: frame.status };
          }
          if (frame.phase === 'leave') {
            frame.selected = null; frame.phase = 'finish'; state.status = negate ? Number(frame.status === 0) : frame.status;
            return this.#completed(frame);
          }
          if (frame.phase === 'resume') {
            const job = state.jobs.find(job => job.id === frame.selected);
            if (!job || !foreground && job.status !== null) { await this.#diagnostic(`${frame.kind}: job has terminated\n`); frame.status = 1; }
            else {
              if (frame.kind === 'bg' || frame.resume) for (const id of this.#jobGroup(job.id)) if (this.#state.tasks[id]) this.deliverSignal('CONT', id);
              if (foreground && frame.kind === 'fg') {
                if (job.listed && state.currentJob !== job.id) { state.previousJob = state.currentJob ?? job.id; state.currentJob = job.id; }
                frame.phase = 'wait'; frame.index = 1;
                return { kind: 'foreground-enter', sequence: ++this.#state.sequence, offset: command.offset, job: job.id };
              } else this.#resetCurrentJobs(state);
            }
            frame.selected = null; frame.index++; frame.phase = 'select';
            if (frame.index < count) return { kind: 'before-bg', sequence: ++this.#state.sequence, offset: command.offset };
          }
          if (frame.index < count) {
            const argument = frame.args[frame.index] ?? '%+';
            const { job, ambiguous } = this.#selectJob(argument, state);
            if (!job || ambiguous) {
              const label = frame.args.length ? ambiguous && indexValue(argument, '%') === 0 ? sliceValue(argument, 1) : argument : 'current';
              await this.#diagnostic(joinValues([frame.kind + ': ', label, ambiguous ? ': ambiguous job spec\n' : ': no such job\n'])); frame.status = 1;
            } else if (!job.controlled) { await this.#diagnostic(`${frame.kind}: job ${job.number} started without job control\n`); frame.status = 1; }
            else if (state.frames.some(entry => entry.kind === 'substitution' && ['body', 'finish'].includes(entry.phase))) {
              await this.#diagnostic(frame.kind + ': no current jobs\n'); frame.status = 1;
            } else if (job.status !== null) { await this.#diagnostic(frame.kind + ': job has terminated\n'); frame.status = 1; }
            else {
              if (frame.kind === 'bg') state.lastBackground = job.processes?.[0]?.id ?? job.id;
              if (!foreground && !job.stopped) await this.#diagnostic(`${frame.kind}: job ${job.number} already in background\n`);
              else {
                frame.selected = job.id; frame.phase = 'resume';
                if (frame.kind === 'fg') frame.resume = Boolean(job.stopped);
                const task = this.#state.tasks[job.id]!, scope = task.frames[task.scope];
                const cwd = scope?.kind === 'background' ? scope.saved.cwd : state.cwd;
                const home = readVariable(state.variables, 'HOME', amount => this.#patternWork(amount), this.#task.namerefs, this.#task);
                const display = home && home !== '/' && (cwd === home || cwd.startsWith(home + '/')) ? '~' + cwd.slice(home.length) : cwd;
                const output = joinValues([foreground ? '' : '[' + job.number + ']' + (job.id === state.currentJob ? '+' : job.id === state.previousJob ? '-' : ' ') + ' ',
                  formatShell(job, this.#program, amount => this.#patternWork(amount)),
                  foreground ? '' : ' &', cwd === state.cwd ? '' : '\t(wd: ' + display + ')', '\n']);
                this.#patternWork(output.length + 1);
                try { await this.#write(1, valueBytes(output)); }
                catch (reason) { if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason; }
                return { kind: foreground ? 'before-foreground' : 'before-job-resume', sequence: ++this.#state.sequence, offset: command.offset, job: job.id };
              }
            }
            frame.index++;
          }
          if (frame.index < count) return { kind: 'before-bg', sequence: ++this.#state.sequence, offset: command.offset };
          frame.phase = 'finish'; state.status = negate ? Number(frame.status === 0) : frame.status;
          return this.#completed(frame);
        }
        if (frame.kind === 'jobs') {
          if (frame.phase === 'finish') { state.frames.pop(); continue; }
          const options = frame.options, explicit = options.index < frame.args.length;
          const task = this.#state.tasks[this.#taskId], scope = task?.frames[task.scope];
          const pipeline = scope?.kind === 'pipeline' ? this.#program[scope.script]!.lists[scope.list]!.commands[scope.command] : undefined;
          const environment = scope?.kind === 'pipeline' && pipeline?.kind === 'pipeline' && pipeline.stages[scope.index] === frame.script ? scope.saved : state;
          const jobs = [...environment.inheritedJobs, ...environment.jobs];
          if (frame.phase === 'enter') {
            if (!options.execute && !explicit) {
              this.#cleanupJobs(environment);
              frame.selected = jobs.filter(job => job.listed).map(job => job.id);
            }
            frame.phase = 'apply';
          }
          const length = options.execute || explicit ? frame.args.length - options.index : frame.selected.length;
          if (frame.index < length) {
            const argument = frame.args[options.index + frame.index];
            const { job, ambiguous } = options.execute && indexValue(argument!, '%') !== 0
              ? { job: undefined, ambiguous: false }
              : explicit ? this.#selectJob(argument!, environment) : { job: jobs.find(job => job.id === frame.selected[frame.index] && job.listed), ambiguous: false };
            if (ambiguous) await this.#diagnostic(joinValues(['jobs: ', indexValue(argument!, '%') === 0 ? sliceValue(argument!, 1) : argument!, ': ambiguous job spec\n']));
            if (options.execute) frame.transformed.push(job ? job.id : argument!);
            else if (!job && explicit) { await this.#diagnostic(joinValues(['jobs: ', argument!, ': no such job\n'])); frame.status = 1; }
            else if (job && (explicit || options.state === null || options.state === 'running' && job.status === null && !job.stopped || options.state === 'stopped' && job.stopped) && (options.format !== 'changed' || !job.notified)) {
              const marker = job.id === environment.currentJob ? '+' : job.id === environment.previousJob ? '-' : ' ';
              const status = job.stopped ? options.format === 'long' ? stopDescription(job.stopped.signal) : 'Stopped' : job.status === null ? 'Running' : job.status === 0 ? 'Done' : 'Exit ' + job.status;
              const pipeline = this.#program[job.script]!.lists[job.list]!.commands[job.command ?? 0];
              const output = options.format === 'pid' ? (job.processes?.[0]?.id ?? job.id) + '\n' : options.format === 'long' && job.processes && pipeline?.kind === 'pipeline'
                ? joinValues(job.processes.map((process, index) => {
                  const status = job.status === null && !job.stopped ? 'Running' : process.stopped ? stopDescription(process.stopped) : process.status === null && job.status === null ? 'Running' : (process.status ?? 0) === 0 ? 'Done' : 'Exit ' + process.status;
                  const same = index > 0 && process.status === job.processes![0]!.status && process.stopped === job.processes![0]!.stopped;
                  return joinValues([
                    (index === 0 ? '[' + job.number + ']' + marker + ' ' : '     ') + process.id + ' ',
                    same ? ' '.repeat(22) : status.padEnd(24), index === 0 ? '' : '| ',
                    formatShell({ script: pipeline.stages[index]!, list: 0 }, this.#program, amount => this.#patternWork(amount)),
                    index === job.processes!.length - 1 && !job.lastpipe && job.status === null && !job.stopped ? ' &\n' : '\n',
                  ]);
                })) : joinValues([
                '[' + job.number + ']' + marker + (options.format === 'long' ? ' ' + job.id + ' ' : '  '),
                status.padEnd(24), formatShell(job, this.#program, amount => this.#patternWork(amount)), !job.lastpipe && job.status === null && !job.stopped ? ' &\n' : '\n',
              ]);
              this.#patternWork(output.length + 1);
              try { await this.#write(1, valueBytes(output)); }
              catch (reason) { if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason; }
              if (options.format !== 'pid') job.notified = true;
            }
            if (job && explicit && !options.execute && job.notified && job.status !== null) this.#hideJob(job, environment);
            frame.index++;
            if (frame.index < length) return { kind: 'before-jobs', sequence: ++this.#state.sequence, offset: command.offset };
          }
          if (options.execute && frame.transformed.length) {
            state.frames[state.frames.length - 1] = { kind: 'simple', script: frame.script, list: frame.list, command: frame.command,
              phase: 'dispatch', args: frame.transformed, assignments: frame.assignments, word: frame.word, substitutionStatus: null };
            return { kind: 'before-dispatch', sequence: ++this.#state.sequence, offset: command.offset, args: [...frame.transformed] };
          }
          state.status = negate ? Number(frame.status === 0) : frame.status; frame.phase = 'finish';
          return this.#completed(frame);
        }
        if (frame.kind === 'wait') {
          if (frame.phase === 'clear' || frame.phase === 'publish') {
            const clearing = frame.phase === 'clear';
            if (frame.variable !== null) {
              let name = frame.variable;
              if (typeof name === 'string' && state.namerefs.includes(name)) {
                const target = await this.#resolveNameref(name, state.variables);
                if (typeof target === 'string' && (identifier(target) || this.#literalVariable(target))) name = target;
                // A failed lookup is repeated by Bash's unset operation.
                else if (target === null && clearing) await this.#resolveNameref(name, state.variables);
              }
              if (typeof name === 'string' && (identifier(name) || this.#literalVariable(name))) {
                if (state.readonlyVariables.includes(name)) { await this.#diagnostic(joinValues(['wait: ', clearing ? frame.variable : variableSpelling(name), clearing ? ': cannot unset: readonly variable\n' : ': readonly variable\n'])); frame.status = 1; frame.phase = 'finish'; continue; }
                if (clearing) await this.#unset(['-v', name], {});
                else { this.#writeVariable(state.variables, name, (frame.result!.pid ?? frame.result!.id), amount => this.#patternWork(amount)); this.#autoexport(name); }
              } else {
                const target = this.#compileReference(name);
                if (!target) { await this.#diagnostic(joinValues(['wait: `', name, "': not a valid identifier\n"])); frame.status = 1; frame.phase = 'finish'; }
                else if (!clearing) {
                  frame.phase = 'publish-target';
                  state.frames.push({ kind: 'wait-target', script: frame.script, list: frame.list, command: frame.command, phase: 'expand',
                    reference: target.reference, name: target.name, prefix: false, expression: '', key: null, arrayKind: null, evaluation: null });
                  return { kind: 'before-wait', sequence: ++this.#state.sequence, offset: command.offset };
                }
              }
            }
            if (frame.phase !== 'finish') frame.phase = clearing ? 'select' : 'finish';
          }
          if (frame.phase === 'select') {
            if (frame.args.length === 0) {
              if (frame.all) {
                const job = state.jobs.filter(job => !job.lastpipe && job.status === null && job.number > frame.index).sort((a, b) => a.number - b.number)[0];
                if (job?.stopped) {
                  frame.index = job.number;
                  await this.#diagnostic(`wait: warning: job ${job.number}[${job.processes?.at(-1)?.id ?? job.id}] stopped\n`);
                  return { kind: 'before-wait', sequence: ++this.#state.sequence, offset: command.offset };
                }
                frame.selected = job ? [job.id] : []; frame.phase = 'wait';
              } else {
                frame.selected = [...state.inheritedJobs, ...state.jobs].filter(job => !job.lastpipe && job.listed && (job.status === null || !job.notified)).map(job => job.id); frame.phase = 'wait';
              }
            } else if (frame.index === frame.args.length) {
              frame.phase = frame.next ? 'wait' : 'finish';
            } else {
              const argument = frame.args[frame.index++]!;
              let job: TaskState['jobs'][number] | undefined;
              let ambiguous = false;
              this.#patternWork(argument.length + 1);
              const pid = waitPid(argument, frame.next);
              const digitLeading = typeof argument === 'string' && argument[0]! >= '0' && argument[0]! <= '9';
              if (pid !== null) job = [...state.inheritedJobs, ...state.jobs].find(job =>
                (job.processes ? job.processes.some((process, index) => process.id === String(pid) && (job.listed || index === job.processes!.length - 1)) : job.id === String(pid)) && (!frame.next || job.listed));
              else if (indexValue(argument, '%') === 0) ({ job, ambiguous } = this.#selectJob(argument, state));
              if (!job) {
                if (ambiguous) { await this.#diagnostic(joinValues(['wait: ', sliceValue(argument, 1), ': ambiguous job spec\n'])); frame.status = 127; }
                else if (frame.next || indexValue(argument, '%') === 0) { await this.#diagnostic(joinValues(['wait: ', argument, ': no such job\n'])); frame.status = 127; }
                else if (pid !== null) { await this.#diagnostic(`wait: pid ${pid} is not a child of this shell\n`); frame.status = 127; }
                else { await this.#diagnostic(joinValues(['wait: `', argument, "': not a pid or valid job spec\n"])); frame.status = 1; if (digitLeading) { frame.phase = 'finish'; frame.result = null; } }
              } else if (frame.next) { if (!frame.selected.includes(job.id)) frame.selected.push(job.id); }
              else {
                frame.selected = [job.id]; frame.phase = 'wait';
                if (job.stopped && pid === null) await this.#diagnostic(`warning: wait_for_job: job ${job.number} is stopped\n`);
              }
            }
            if (frame.phase === 'wait') return { kind: 'before-wait', sequence: ++this.#state.sequence, offset: command.offset };
          }
          // Bash freezes its job table during CHLD handlers; wait -n cannot reap it.
          if (frame.phase === 'wait' && frame.next && state.frames.some(entry => entry.kind === 'trap' && entry.signal === 'CHLD')) {
            frame.status = 127; frame.result = null; frame.selected = []; frame.phase = 'finish'; delete frame.completed;
          }
          if (frame.phase === 'wait') {
            const table = [...state.inheritedJobs, ...state.jobs];
            const jobs = frame.selected.flatMap(id => { const job = table.find(job => job.id === id); return job && (!frame.next || !job.lastpipe && !job.stopped && (job.status === null || !job.notified || job.id === frame.completed)) ? [job] : []; });
            const foreign = state.inheritedJobs.filter(job => jobs.includes(job));
            const owned = jobs.filter(job => !state.inheritedJobs.includes(job));
            let done = frame.next ? jobs.filter(job => job.status !== null).sort((a, b) => a.completed! - b.completed!)[0]
              : jobs.every(job => job.status !== null || job.stopped && (frame.all || !frame.force)) ? jobs.at(-1) : undefined;
            if (!done && owned.length || foreign.length && !done && state.jobs.some(job => job.status === null)) return;
            let foreignStatus: number | undefined;
            if (!frame.next && !frame.all && foreign.length) {
              const job = foreign[0]!;
              foreignStatus = job.status === null || job.listed && job.observation === 'wait-job' ? -1 : job.status;
              if (indexValue(frame.args[frame.index - 1]!, '%') === 0) {
                for (const entry of state.inheritedJobs) if (foreignStatus === -1 && entry.status === null) {
                  delete entry.stopped; for (const process of entry.processes ?? []) delete process.stopped; entry.status = 0; entry.completed = this.#state.sequence; entry.observation = 'wait-job';
                }
                job.notified = true;
              }
              done = job;
            } else if (frame.all && !jobs.length || frame.next && !done && foreign.length) {
              for (const job of state.inheritedJobs) if (job.status === null) {
                delete job.stopped; for (const process of job.processes ?? []) delete process.stopped; job.status = 0; job.completed = this.#state.sequence; job.observation = 'wait-all';
              }
              if (frame.all) { for (const job of state.inheritedJobs) if ((job.processes?.at(-1)?.id ?? job.id) !== state.lastBackground) { job.notified = true; this.#hideJob(job); } }
              else done = foreign[0];
            }
            if (!done && jobs.length) return;
            const stopped = !frame.all && done?.stopped ? stoppedWaitResult(done, frame.args[frame.index - 1]!) : undefined;
            frame.status = frame.all ? 0 : foreignStatus ?? done?.status ?? stopped?.status ?? 127;
            if (owned.length && !done?.stopped) { this.#cleanupJobs(); this.#notifyCompletedJobs(); }
            for (const job of frame.next ? done ? [done] : [] : owned) if (!job.stopped) { job.notified = true; if (frame.next) this.#hideJob(job); }
            frame.selected = []; delete frame.completed;
            const pid = !frame.next && frame.index > 0 ? waitPid(frame.args[frame.index - 1]!, false) : null;
            frame.result = !frame.all && done && stopped?.publish !== false ? { ...structuredClone(done), notified: true, ...(done.processes ? { pid: pid === null ? done.processes.at(-1)!.id : String(pid) } : {}), ...(state.inheritedJobs.includes(done) ? { inherited: true } : {}) } : null;
            frame.phase = frame.all ? done ? 'select' : 'finish' : frame.next || frame.index === frame.args.length ? frame.variable !== null && frame.result !== null ? 'publish' : 'finish' : 'select';
            if (frame.all && frame.phase === 'select') frame.index = 0;
            if (frame.phase === 'select') frame.result = null;
            if (frame.phase === 'publish') return { kind: 'before-wait', sequence: ++this.#state.sequence, offset: command.offset };
          }
          if (frame.phase === 'finish') {
            if (frame.all && frame.status === 0 && !state.frames.some(frame => frame.kind === 'trap' && frame.signal === 'CHLD')) {
              state.jobs = state.jobs.filter(job => job.lastpipe || job.substitution !== undefined || job.stopped || (job.processes?.at(-1)?.id ?? job.id) === state.lastBackground && !job.notified);
              if ([state.currentJob, state.previousJob].some(id => id !== null && ![...state.inheritedJobs, ...state.jobs].some(job => job.listed && job.id === id))) this.#resetCurrentJobs(state);
            }
            state.status = negate ? Number(frame.status === 0) : frame.status;
            state.frames.pop(); return this.#completed(frame);
          }
          return { kind: 'before-wait', sequence: ++this.#state.sequence, offset: command.offset };
        }
        if (frame.kind === 'let') {
          if (frame.phase === 'error') {
            const error = frame.evaluation!.error!;
            await this.#diagnostic(joinValues(['let: ', error.message, '\n']));
            if (error.name !== null) {
              const target = state.frames.findLastIndex(entry => (entry.kind === 'substitution' || entry.kind === 'subshell') && (entry.phase === 'body' || entry.phase === 'finish') ||
                entry.kind === 'pipeline' || entry.kind === 'background' || entry.kind === 'trap' && entry.signal === 'EXIT');
              state.status = state.errexit || state.frames.some(entry => (entry.kind === 'substitution' || entry.kind === 'subshell') && (entry.phase === 'body' || entry.phase === 'finish') || entry.kind === 'pipeline' || entry.kind === 'background') ? 1 : 127;
              state.frames.push({ kind: 'unwind', script: frame.script, list: frame.list, command: frame.command, phase: 'before', action: 'exit', status: state.status, target, interrupt: 'let' });
              continue;
            }
            state.status = negate ? 0 : 1; state.frames.pop(); return this.#completed(frame, false, [1]);
          }
          if (frame.phase === 'next') {
            if (++frame.index === frame.args.length) {
              state.status = negate ? Number(frame.status === 0) : frame.status;
              state.frames.pop(); return this.#completed(frame);
            }
            frame.phase = 'evaluate'; frame.evaluation = null;
            return { kind: 'before-arithmetic', sequence: ++this.#state.sequence, offset: command.offset, expression: frame.args[frame.index]! };
          }
          if (!frame.evaluation) {
            const source = frame.args[frame.index]!;
            frame.evaluation = this.#createArithmetic(source, true);
          }
          const event = await this.#advanceArithmetic(frame, frame.evaluation);
          if (event.kind === 'write') return { kind: 'before-arithmetic-assignment', sequence: ++this.#state.sequence, offset: command.offset, name: event.name, key: event.key, value: event.value };
          if (event.kind === 'select') return { kind: 'before-arithmetic-reference', sequence: ++this.#state.sequence, offset: command.offset, name: event.name, subscript: event.subscript };
          if (event.kind === 'error') {
            frame.phase = 'error';
            const error = frame.evaluation.error!;
            return error.name === null ? { kind: 'before-arithmetic-error', sequence: ++this.#state.sequence, offset: command.offset, message: error.message }
              : { kind: 'before-unbound-variable', sequence: ++this.#state.sequence, offset: command.offset, name: error.name };
          }
          if (event.kind === 'done') {
            frame.status = Number(frame.evaluation.value === '0'); frame.phase = 'next';
            return { kind: 'arithmetic-leave', sequence: ++this.#state.sequence, offset: command.offset };
          }
          continue;
        }
        if (frame.kind === 'getopts') {
          if (frame.phase === 'scan') {
            frame.start = structuredClone(state.getopts);
            frame.argv0 = state.argv0;
            frame.result = scanGetopts(frame.start, frame.spec, frame.input, frame.report, frame.argv0, amount => this.#patternWork(amount));
            state.getopts = structuredClone(frame.result.cursor); frame.status = Number(frame.result.kind === 'end'); frame.phase = 'index';
            if (frame.result.diagnostic !== null) await this.#diagnostic(frame.result.diagnostic);
            return { kind: 'before-getopts-assignment', sequence: ++this.#state.sequence, offset: command.offset, name: 'OPTIND', value: String(frame.result.cursor.index) };
          }
          const result = frame.result!, optionError = result.kind === 'unknown' || result.kind === 'missing';
          if (frame.phase === 'index') {
            if (state.readonlyVariables.includes('OPTIND')) await this.#diagnostic('OPTIND: readonly variable\n');
            else { writeVariable(state.variables, 'OPTIND', String(result.cursor.index), amount => this.#patternWork(amount), this.#task); this.#autoexport('OPTIND'); }
            frame.phase = optionError ? 'destination' : 'argument';
          } else if (frame.phase === 'argument') {
            if (result.kind !== 'end' && state.readonlyVariables.includes('OPTARG')) await this.#diagnostic('OPTARG: readonly variable\n');
            else if (result.argument !== null || result.kind === 'option' && state.integers.includes('OPTARG')) {
              const value = this.#integerValue(frame, 'OPTARG', result.argument ?? '');
              if (value === null) continue;
              writeVariable(state.variables, 'OPTARG', value, amount => this.#patternWork(amount), this.#task); this.#autoexport('OPTARG');
            }
            else if (result.kind === 'option' && isArrayVariable(state.variables.OPTARG)) {
              writeElement(state.variables, 'OPTARG', '0', '', state.variables.OPTARG.kind, amount => this.#patternWork(amount), this.#task);
              (state.variables.OPTARG as Extract<Variable, { elements: unknown }>).nullElements = ['0'];
            }
            else if (result.kind === 'option') writeVariable(state.variables, 'OPTARG', { kind: 'unset' }, amount => this.#patternWork(amount), this.#task);
            else {
              this.#setReadonly('OPTARG', false);
              await this.#unset(['-v', 'OPTARG'], {});
              const owner = state.frames.findLast(entry => 'locals' in entry && Object.hasOwn(entry.locals, 'OPTARG'));
              if (owner?.kind === 'call' && !owner.locals.OPTARG!.declared) {
                const previous = owner.locals.OPTARG!;
                if (previous.value === null) delete state.variables.OPTARG; else state.variables.OPTARG = previous.value;
                this.#setInteger('OPTARG', previous.integer);
                if (previous.exported) state.exported.push('OPTARG'); delete owner.locals.OPTARG;
              }
            }
            frame.phase = optionError ? 'finish' : 'destination';
          } else if (frame.phase === 'destination') {
            let name = frame.name;
            if (typeof name === 'string' && identifier(name) && (state.namerefs.includes(name) || frame.binding)) {
              const binding = await this.#binding(frame, name, state.variables);
              if (binding === null) { frame.status = 1; frame.phase = 'finish'; continue; }
              if ('sequence' in binding) return binding;
              name = binding.name;
            }
            if (typeof name !== 'string' || !identifier(name) && !this.#literalVariable(name)) {
              await this.#diagnostic(joinValues(['getopts: `', name, "': not a valid identifier\n"])); frame.status = 1;
            } else if (state.readonlyVariables.includes(name)) {
              await this.#diagnostic(joinValues([variableSpelling(name), ': readonly variable\n'])); frame.status = result.kind === 'end' ? 1 : 2;
            } else if (frame.binding?.unreadable) frame.status = 1;
            else {
              const value = this.#integerValue(frame, name, result.option);
              if (value === null) continue;
              if (frame.binding?.key !== undefined && frame.binding.key !== null) this.#writeElement(state.variables, name, frame.binding.key, value, frame.binding.arrayKind!, amount => this.#patternWork(amount));
              else this.#writeVariable(state.variables, name, value, amount => this.#patternWork(amount)); this.#autoexport(name);
            }
            frame.phase = optionError ? 'argument' : 'finish';
          }
          if (frame.phase === 'finish') { if (frame.reset) this.#syncGetopts(); state.status = negate ? Number(frame.status === 0) : frame.status; state.frames.pop(); return this.#completed(frame); }
          return { kind: 'before-getopts-assignment', sequence: ++this.#state.sequence, offset: command.offset,
            name: frame.phase === 'argument' ? 'OPTARG' : frame.name, value: frame.phase === 'argument' ? result.argument : result.option };
        }
        if (frame.kind === 'lookup') {
          const { options } = frame;
          if (frame.index < frame.args.length) {
            const name = frame.args[frame.index]!;
            this.#patternWork(name.length + 1);
            const kinds: ('alias' | 'keyword' | 'function' | 'builtin' | 'file')[] = [];
            const alias = !options.external && state.expand_aliases ? state.aliases.find(entry => equalValues(entry.name, name)) : undefined;
            if (alias) kinds.push('alias');
            if (!options.external) {
              if (typeof name === 'string' && keywordNames.has(name)) kinds.push('keyword');
              if (options.functions && this.#function(name)) kinds.push('function');
              if (this.#builtin(name)) kinds.push('builtin');
            }
            if (typeof name === 'string' && this.#options.commands.has(name) && (!hostedBuiltinNames.has(name) || state.disabledBuiltins.includes(name))) kinds.push('file');
            if (!options.all && kinds.length > 1) kinds.splice(1);
            if (frame.args[0] === 'command') { if (kinds.length) frame.status = 0; }
            else if (!kinds.length) frame.status = 1;
            if (!kinds.length && options.mode === 'verbose') await this.#diagnostic(joinValues([frame.args[0]!, ': ', name, ': not found\n']));
            for (const kind of kinds) {
              let output: Value;
              if (options.mode === 'path' && kind !== 'file') continue;
              if (options.mode === 'kind') output = kind + '\n';
              else if (kind === 'alias') output = options.mode === 'verbose'
                ? joinValues([name, " is aliased to `", alias!.value, "'\n"])
                : joinValues(['alias ', indexValue(name, '-') === 0 ? '-- ' : '', name, '=', quoteLiteral(alias!.value), '\n']);
              else if (options.mode !== 'verbose') output = joinValues([name, '\n']);
              else if (kind === 'function') output = joinValues([name, ' is a function\n', formatShell({ name, body: this.#function(name)!.body }, this.#program, amount => this.#patternWork(amount))]);
              else output = joinValues([name, ' is ', kind === 'keyword' ? 'a shell keyword' : kind === 'builtin' ? 'a shell builtin' : name, '\n']);
              try { await this.#write(1, valueBytes(output)); }
              catch (reason) {
                if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason;
                if (frame.args[0] === 'command') break;
                await this.#diagnostic(joinValues([frame.args[0]!, ': write error: ', reason.message, '\n'])); frame.failed = true; break;
              }
            }
            frame.index++;
            if (frame.index < frame.args.length) return { kind: 'before-command-lookup', sequence: ++this.#state.sequence, offset: command.offset, name: frame.args[frame.index]! };
          }
          const status = frame.failed ? 1 : frame.status;
          state.status = negate ? Number(status === 0) : status;
          state.frames.pop(); return this.#completed(frame, false, [status]);
        }
        if (frame.kind === 'alias') {
          if (frame.phase === 'list' || frame.phase === 'apply') {
            const removing = frame.args[0] === 'unalias';
            let output: Alias | undefined;
            if (frame.phase === 'list') output = frame.rows[frame.index]!;
            else if (frame.options.all) state.aliases = [];
            else {
              const argument = frame.args[frame.index]!, equals = removing ? -1 : indexValue(argument, '=');
              this.#patternWork(argument.length + 1);
              const name = equals > 0 ? sliceValue(argument, 0, equals) : argument;
              const index = state.aliases.findIndex(alias => equalValues(alias.name, name));
              if (equals > 0) {
                if (!aliasName(name)) { await this.#diagnostic(joinValues(['alias: `', name, "': invalid alias name\n"])); frame.status = 1; }
                else {
                  const alias = { name, value: sliceValue(argument, equals + 1) };
                  state.aliases = index < 0 ? [...state.aliases, alias] : state.aliases.map((entry, position) => position === index ? alias : entry);
                }
              } else if (index < 0) { await this.#diagnostic(joinValues([frame.args[0]!, ': ', name, ': not found\n'])); frame.status = 1; }
              else if (removing) state.aliases = state.aliases.filter((_, position) => position !== index);
              else output = state.aliases[index]!;
            }
            if (output) {
              try { await this.#write(1, valueBytes(joinValues(['alias ', indexValue(output.name, '-') === 0 ? '-- ' : '', output.name, '=', quoteLiteral(output.value), '\n']))); }
              catch (reason) {
                if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason;
                await this.#diagnostic('alias: write error: ' + reason.message + '\n'); frame.status = 1;
              }
            }
            frame.index++;
            if (frame.phase === 'list' && frame.index === frame.rows.length) { frame.phase = 'apply'; frame.index = frame.options.index; }
            if (frame.options.all || frame.phase === 'apply' && frame.index === frame.args.length) frame.phase = 'finish';
            else return this.#aliasBoundary(frame);
          }
          state.status = negate ? Number(frame.status === 0) : frame.status;
          state.frames.pop(); return this.#completed(frame);
        }
        if (frame.kind === 'enable') {
          if (frame.phase === 'apply') {
            if (frame.names !== null) {
              const row = frame.names[frame.index]!; this.#patternWork(row.name.length + 1);
              try { await this.#write(1, valueBytes('enable ' + (row.disabled ? '-n ' : '') + row.name + '\n')); }
              catch (reason) {
                if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason;
                await this.#diagnostic('enable: write error: ' + reason.message + '\n'); frame.status = 1;
              }
            } else {
              const name = frame.args[frame.index]!; this.#patternWork(name.length + 1);
              if (typeof name !== 'string' || !(builtinNames.has(name) || hostedBuiltinNames.has(name) && this.#options.commands.has(name))) {
                await this.#diagnostic(joinValues(['enable: ', name, ': not a shell builtin\n'])); frame.status = 1;
              } else if (frame.options.disable) {
                if (!state.disabledBuiltins.includes(name)) state.disabledBuiltins = [...state.disabledBuiltins, name];
              } else state.disabledBuiltins = state.disabledBuiltins.filter(entry => entry !== name);
            }
            frame.index++;
            if (frame.index < (frame.names ?? frame.args).length) {
              const row = frame.names?.[frame.index];
              return row
                ? { kind: 'before-builtin-listing', sequence: ++this.#state.sequence, offset: command.offset, name: row.name, enabled: !row.disabled }
                : { kind: 'before-builtin-change', sequence: ++this.#state.sequence, offset: command.offset, name: frame.args[frame.index]!, enabled: !frame.options.disable };
            }
            frame.phase = 'finish';
          }
          state.status = negate ? Number(frame.status === 0) : frame.status;
          state.frames.pop(); return this.#completed(frame);
        }
        if (frame.kind === 'umask') {
          const result = parseUmask(frame.args, state.umask);
          state.umask = result.mask;
          if (result.error !== null) await this.#diagnostic(result.error);
          if (result.output !== null) {
            try { await this.#write(1, valueBytes(result.output)); }
            catch (reason) {
              if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason;
              if (result.status !== 2) { await this.#diagnostic(`umask: write error: ${reason.message}\n`); result.status = 1; }
            }
          }
          state.status = negate ? Number(result.status === 0) : result.status;
          state.frames.pop(); return this.#completed(frame, false, [result.status]);
        }
        if (frame.kind === 'mapfile') {
          let name = frame.binding?.name ?? frame.name;
          const local = frame.binding?.local === undefined ? undefined : state.frames[frame.binding.local];
          const variables = local && 'locals' in local ? { [name]: Object.hasOwn(state.globalWrites, name) ? state.globalWrites[name]!.value : local.locals[name]!.value ?? { kind: 'unset' as const } } : state.variables;
          const event = { offset: command.offset, name };
          const key = String((frame.origin + frame.written) >>> 0);
          if (frame.phase === 'enter') {
            for (const [name, value] of Object.entries(frame.assignments)) {
              if (isArrayVariable(state.variables[name]) && state.variables[name].callStack) continue;
              this.#saveLocal(frame, name); this.#setInteger(name, false); this.#setNameref(name, false); this.#setTraced(name, false); this.#setCase(name, null); this.#writeVariable(state.variables, name, value, amount => this.#patternWork(amount));
              if (!state.exported.includes(name)) state.exported.push(name);
            }
            if (state.namerefs.includes(frame.name)) {
              const target = await this.#resolveNameref(frame.name, state.variables, false, false, true) ?? frame.name;
              if (typeof target !== 'string' || !identifier(target) && !this.#literalVariable(target)) {
                await this.#diagnostic(joinValues([frame.builtin, ': `', target, "': not a valid identifier\n"])); frame.status = 1; frame.phase = 'finish'; continue;
              }
              const binding = await this.#binding(frame, frame.name, state.variables);
              if (!binding || 'sequence' in binding) throw new Error('Invalid mapfile array binding');
              name = target; event.name = target;
            }
            const variable = variables[name];
            if (this.#readonlyAttribute(name, false, frame.binding?.local)) { await this.#diagnostic(joinValues([frame.name, ': readonly variable\n'])); frame.status = 1; frame.phase = 'finish'; continue; }
            if (!frame.detached && isArrayVariable(variable) && variable.kind === 'associative') {
              await this.#diagnostic(`${frame.builtin}: ${this.#literalVariable(name) ? frame.name : name}: not an indexed array\n`); frame.status = 1; frame.phase = 'finish'; continue;
            }
            frame.phase = 'clear';
            return { kind: 'before-array-assignment', ...event, sequence: ++this.#state.sequence, key: null, value: null };
          }
          if (frame.phase === 'clear') {
            if (this.#readonlyAttribute(name, false, frame.binding?.local)) { await this.#diagnostic(joinValues([frame.name, ': readonly variable\n'])); frame.status = 1; frame.phase = 'finish'; continue; }
            const previous = Object.hasOwn(variables, name) ? variables[name] : undefined;
            if (isArrayVariable(previous) && previous.callStack) { frame.status = 1; frame.phase = 'finish'; continue; }
            if (isArrayVariable(previous) && previous.kind === 'associative') {
              await this.#diagnostic(`${frame.builtin}: ${this.#literalVariable(name) ? frame.name : name}: not an indexed array\n`); frame.status = 1; frame.phase = 'finish'; continue;
            }
            if (!frame.preserve || !isArrayVariable(previous)) {
              if (state.namerefs.includes(name) && frame.binding?.local === undefined) {
                if (readVariable(state.variables, name, amount => this.#patternWork(amount), [], this.#task) === undefined) await this.#diagnostic(`warning: ${frame.name}: removing nameref attribute\n`);
                this.#setNameref(name, false);
              }
              this.#writeVariable(state.variables, name, { kind: 'indexed', elements: frame.preserve ? orderedElements(previous, amount => this.#patternWork(amount), this.#task) : [] }, amount => this.#patternWork(amount));
              this.#autoexport(name);
            }
            frame.phase = 'input';
            return { kind: 'before-read', ...event, sequence: ++this.#state.sequence, fd: frame.fd };
          }
          if (frame.phase === 'input') {
            let done = false;
            const buffered = state.frames.reduce((sum, entry) => sum + (entry.kind === 'printf' ? entry.output.length : entry.kind === 'read' || entry.kind === 'mapfile' ? entry.bytes.length : entry.kind === 'source' && entry.stream ? entry.stream.bytes.length : 0), 0);
            let capacity = this.#state.limits.maxReadBytes! - buffered;
            let consumed: number | FrameBoundary;
            try { consumed = await this.#input(frame.fd, (bytes, start, end) => {
              for (let cursor = start; cursor < end; cursor++) {
                const byte = bytes[cursor]!; frame.present = true;
                if (byte === 0) frame.truncated = true;
                if (frame.skipped >= frame.skip && !frame.truncated && (byte !== frame.delimiter || !frame.strip)) {
                  if (capacity-- <= 0) throw new Error('Read byte limit exceeded');
                  frame.bytes.push(byte);
                }
                if (byte === frame.delimiter) { done = true; return cursor - start + 1; }
              }
              return end - start;
            }); } catch (reason) {
              if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason;
              consumed = 0;
            }
            if (typeof consumed !== 'number') return consumed;
            if (consumed < 0) return;
            if (consumed === 0) { frame.eof = true; done = frame.present; if (!done) { frame.phase = 'finish'; continue; } }
            if (!done) return { kind: 'before-read', ...event, sequence: ++this.#state.sequence, fd: frame.fd };
            if (frame.skipped < frame.skip) {
              frame.skipped++; frame.bytes = []; frame.present = false; frame.truncated = false;
              if (frame.eof) { frame.phase = 'finish'; continue; }
              return { kind: 'before-read', ...event, sequence: ++this.#state.sequence, fd: frame.fd };
            }
            frame.phase = frame.callback !== null && (frame.written + 1) % frame.quantum === 0 ? 'callback' : 'assign';
            return frame.phase === 'callback' ? { kind: 'before-mapfile-callback', ...event, sequence: ++this.#state.sequence }
              : { kind: 'before-array-assignment', ...event, sequence: ++this.#state.sequence, key, value: valueFromBytes(Uint8Array.from(frame.bytes)) };
          }
          if (frame.phase === 'callback') {
            const id = state.fds[String(frame.fd)], description = id === undefined ? undefined : this.#state.descriptions[id];
            if (description?.kind === 'file' && this.#file(id!).file.attr.type === 'file') { description.bytes = []; description.cursor = 0; }
            const source = joinValues([frame.callback!, ' ', key, ' ', quoteLiteral(valueFromBytes(Uint8Array.from(frame.bytes)))]);
            frame.phase = 'callback-body';
            state.frames.push({ kind: 'eval', currentCommand: state.currentCommand, script: frame.script, list: frame.list, command: frame.command, phase: 'enter', source, body: null, assignments: {}, locals: {}, callback: true });
            return { kind: 'eval-enter', sequence: ++this.#state.sequence, offset: command.offset };
          }
          if (frame.phase === 'callback-body') {
            frame.phase = 'assign';
            return { kind: 'before-array-assignment', ...event, sequence: ++this.#state.sequence, key, value: valueFromBytes(Uint8Array.from(frame.bytes)) };
          }
          if (frame.phase === 'assign') {
            const variable = variables[name];
            if (!frame.detached && isArrayVariable(variable) && variable.kind === 'associative') {
              await this.#diagnostic(`${frame.builtin}: ${this.#literalVariable(name) ? frame.name : name}: not an indexed array\n`); frame.status = 1; frame.phase = 'finish'; continue;
            }
            if (!frame.detached) {
              const value = this.#integerValue(frame, name, valueFromBytes(Uint8Array.from(frame.bytes)));
              if (value === null) continue;
              this.#writeElement(state.variables, name, key, value, 'indexed', amount => this.#patternWork(amount));
              this.#autoexport(name);
            }
            frame.written++; frame.phase = 'next';
          }
          if (frame.phase === 'next') {
            frame.bytes = []; frame.present = false; frame.truncated = false;
            if (frame.eof || frame.count > 0 && frame.written === frame.count) frame.phase = 'finish';
            else { frame.phase = 'input'; return { kind: 'before-read', ...event, sequence: ++this.#state.sequence, fd: frame.fd }; }
          }
          if (frame.phase === 'finish') {
            const id = state.fds[String(frame.fd)], description = id === undefined ? undefined : this.#state.descriptions[id];
            if (description?.kind === 'file' && this.#file(id!).file.attr.type === 'file') { description.bytes = []; description.cursor = 0; }
            this.#leaveCall(frame); state.status = negate ? Number(frame.status === 0) : frame.status;
            state.frames.pop(); return this.#completed(frame);
          }
          continue;
        }
        if (frame.kind === "read") {
          if (frame.phase === "input") {
            if (frame.timeout === 0) {
              const id = frame.probe?.descriptor ?? state.fds[String(frame.fd)], description = id === undefined ? undefined : this.#state.descriptions[id];
              const pipe = description?.kind === 'pipe' ? this.#state.pipes[description.pipe]! : undefined;
              if (!description) {
                await this.#diagnostic(`read: ${frame.fd}: invalid file descriptor\n`); frame.status = 1;
              } else {
                let ready = description.kind === 'pipe' ? description.mode !== 'w'
                  ? pipe!.position < pipe!.bytes.length || pipe!.writers === 0 : pipe!.readers === 0
                  : description.kind !== 'stdout' && description.kind !== 'stderr' && description.kind !== 'capture';
                if (description.kind === 'file' && (frame.probe || description.cursor === description.bytes.length)) {
                  const result = this.#probeFile(frame, id!);
                  if (typeof result !== 'boolean') return result;
                  ready = result;
                }
                frame.status = ready ? 0 : 1;
              }
              state.status = negate ? Number(frame.status === 0) : frame.status;
              state.frames.pop(); return this.#completed(frame);
            }
            let done = frame.count === frame.characters && frame.continuation === 0;
            if (!done && frame.deadline !== undefined && Date.now() >= frame.deadline) { frame.status = 142; done = true; }
            if (!done) {
              const buffered = state.frames.reduce((sum, entry) => sum + (entry.kind === 'printf' ? entry.output.length : entry.kind === "read" || entry.kind === 'mapfile' ? entry.bytes.length : entry.kind === 'source' && entry.stream ? entry.stream.bytes.length : 0), 0);
              const consumed = await this.#input(frame.fd, (bytes, start, end) => {
                const result = consumeRead(frame, bytes, start, end, this.#state.limits.maxReadBytes! - buffered);
                done = result.done;
                return result.consumed;
              }, frame.deadline);
              if (typeof consumed !== 'number') return consumed;
              if (consumed === -2) { frame.status = 142; done = true; }
              else if (consumed < 0) return;
              if (consumed === 0 && !done) { frame.status = frame.continuation > 0 && frame.count === frame.characters + 1 ? 0 : 1; done = true; }
            }
            if (done) frame.phase = "assign";
            return { kind: done ? "before-read-assignment" : "before-read", sequence: ++this.#state.sequence, offset: command.offset, fd: frame.fd };
          }
          if (frame.array !== undefined) {
            let name = frame.array;
            if (typeof name === 'string' && !Object.hasOwn(frame.assignments, name) && (state.namerefs.includes(name) || frame.binding)) {
              const target = frame.binding?.target ?? await this.#resolveNameref(name, state.variables) ?? name;
              if (typeof target !== 'string' || !identifier(target) && !this.#literalVariable(target)) {
                await this.#diagnostic(joinValues(['read: `', target, "': not a valid identifier\n"]));
                state.status = 1; state.frames.pop(); return this.#completed(frame);
              }
              const binding = await this.#binding(frame, name, state.variables);
              if (binding === null) { state.status = Number(!negate); state.frames.pop(); return this.#completed(frame); }
              if ('sequence' in binding) return binding;
              name = binding.name;
            }
            if (typeof name !== 'string' || !identifier(name) && !this.#literalVariable(name)) {
              await this.#diagnostic(joinValues(['read: ', name, ': not a valid identifier\n'])); frame.status = 1;
            } else if (this.#readonlyAttribute(name, false, frame.binding?.local)) {
              await this.#diagnostic(joinValues([frame.array, ': readonly variable\n'])); frame.status = 1;
            } else if (!Object.hasOwn(frame.assignments, name)) {
              const local = frame.binding?.local === undefined ? undefined : state.frames[frame.binding.local];
              const variable = local && 'locals' in local ? Object.hasOwn(state.globalWrites, name) ? state.globalWrites[name]!.value : local.locals[name]!.value ?? undefined : Object.hasOwn(state.variables, name) ? state.variables[name] : undefined;
              if (isArrayVariable(variable) && variable.kind === 'associative') {
                await this.#diagnostic(joinValues(['read: ', frame.array, ': not an indexed array\n'])); frame.status = 1;
              } else if (isArrayVariable(variable) && variable.callStack) { frame.status = 1;
              } else if (frame.phase === 'assign') {
                frame.values = readValues(frame, frame.ifs); frame.index = 0; frame.phase = 'array-clear';
                return { kind: 'before-array-assignment', sequence: ++this.#state.sequence, offset: command.offset, name, key: null, value: null };
              } else {
                if (frame.phase === 'array-clear') {
                  if (state.namerefs.includes(name) && frame.binding?.local === undefined) {
                    if (readVariable(state.variables, name, amount => this.#patternWork(amount), [], this.#task) === undefined) await this.#diagnostic(`warning: ${frame.array}: removing nameref attribute\n`);
                    this.#setNameref(name, false);
                  }
                  this.#writeVariable(state.variables, name, { kind: 'indexed', elements: [] }, amount => this.#patternWork(amount));
                }
                else {
                  const value = this.#integerValue(frame, name, frame.values![frame.index!]!);
                  if (value === null) continue;
                  this.#writeElement(state.variables, name, String(frame.index!), value, 'indexed', amount => this.#patternWork(amount));
                  frame.index!++;
                }
                if (frame.index! < frame.values!.length) {
                  frame.phase = 'array-write';
                  return { kind: 'before-array-assignment', sequence: ++this.#state.sequence, offset: command.offset, name, key: String(frame.index!), value: frame.values![frame.index!]! };
                }
              }
            }
          } else {
            frame.values ??= readValues(frame, frame.ifs); frame.index ??= 0;
            if (frame.phase !== 'assign') throw new Error('Invalid read assignment continuation');
            if (frame.index < frame.names.length) {
              let name = frame.names[frame.index]!;
              if (typeof name === 'string' && identifier(name) && !Object.hasOwn(frame.assignments, name) && (state.namerefs.includes(name) || frame.binding)) {
                const binding = await this.#binding(frame, name, state.variables);
                if (binding === null) { frame.status = 1; frame.index = frame.names.length; continue; }
                if ('sequence' in binding) return binding;
                name = binding.name;
              }
              if (typeof name === 'string' && (identifier(name) || this.#literalVariable(name))) {
                if (this.#readonlyAttribute(name, false, frame.binding?.local)) {
                  await this.#diagnostic(joinValues([variableSpelling(name), ': readonly variable\n'])); frame.status = 1; frame.index = frame.names.length; continue;
                }
                if (frame.binding?.unreadable) { frame.status = 1; frame.index = frame.names.length; continue; }
                const selected = Object.hasOwn(frame.assignments, name) ? frame.assignments[name] : state.variables[name];
                if (isArrayVariable(selected) && selected.callStack) { frame.status = 1; frame.index = frame.names.length; continue; }
                const value = this.#integerValue(frame, name, frame.values[frame.index]!);
                if (value === null) continue;
                if (!Object.hasOwn(frame.assignments, name) && state.namerefs.includes(name) && frame.binding?.local === undefined && !identifier(value) && !this.#compileReference(value)) {
                  await this.#diagnostic(joinValues(['read: `', value, "': not a valid identifier\n"])); frame.status = 1; frame.index = frame.names.length; continue;
                }
                if (frame.binding?.key !== undefined && frame.binding.key !== null) {
                  if (isArrayVariable(selected) && selected.kind === 'associative' && frame.binding.arrayKind === 'indexed') this.#writeVariable(state.variables, name, { kind: 'indexed', elements: [] }, amount => this.#patternWork(amount));
                  this.#writeElement(state.variables, name, frame.binding.key, value, frame.binding.arrayKind!, amount => this.#patternWork(amount));
                }
                else this.#writeVariable(Object.hasOwn(frame.assignments, name) ? frame.assignments : state.variables, name, value, amount => this.#patternWork(amount));
                if (!Object.hasOwn(frame.assignments, name)) this.#autoexport(name);
                frame.index++; delete frame.binding;
                if (frame.index < frame.names.length) return { kind: 'before-read-assignment', sequence: ++this.#state.sequence, offset: command.offset, fd: frame.fd };
              } else {
                if (!await this.#builtinReference(name)) {
                  await this.#diagnostic(joinValues(["read: `", name, "': not a valid identifier\n"])); frame.status = 1;
                  frame.index = frame.names.length; continue;
                }
                const bracket = indexValue(name, '['), root = sliceValue(name, 0, bracket);
                const selected = bracket > 0 && typeof root === 'string' && state.namerefs.includes(root) ? await this.#resolveNameref(root, { ...state.variables, ...frame.assignments }) : root;
                const local = typeof selected === 'string' && state.namerefs.includes(selected) ? state.frames.findIndex(entry => 'locals' in entry && Object.hasOwn(entry.locals, selected) && !entry.locals[selected]!.nameref) : -1;
                const destination = selected === null || this.#literalVariable(selected) ? name : joinValues([selected, sliceValue(name, bracket)]);
                const target = await this.#builtinReference(destination);
                if (!target) {
                  await this.#diagnostic(joinValues(["read: `", name, "': not a valid identifier\n"])); frame.status = 1;
                } else {
                  frame.phase = 'target';
                  state.frames.push({ kind: 'read-target', script: frame.script, list: frame.list, command: frame.command, phase: 'expand',
                    reference: target.reference, name: selected !== null && this.#literalVariable(selected) ? selected : target.name, ...(!equalValues(destination, name) ? { readReference: destination } : {}),
                    ...(local < 0 ? {} : { binding: { local, name: target.name, target: target.name, reference: null, key: null, arrayKind: null, ready: true, unreadable: false } }),
                    prefix: true, expression: '', key: null, arrayKind: null, evaluation: null });
                  return { kind: 'before-read-subscript', sequence: ++this.#state.sequence, offset: command.offset, destination: name };
                }
              }
            }
          }
          state.status = negate ? Number(frame.status === 0) : frame.status;
          state.frames.pop();
          return this.#completed(frame);
        }
        if (frame.kind === 'printf') {
          if (frame.phase === 'format') {
            const arguments_ = createCommandArguments(frame.args.map(value => typeof value === 'string' ? value : shellValueFromBytes(valueBytes(value))));
            const env: Record<string, string> = {};
            for (const [name, value] of Object.entries(frame.env)) setEnvironmentValue(env, name, typeof value === 'string' ? value : shellValueFromBytes(valueBytes(value)));
            let event: Awaited<ReturnType<typeof advancePrintf>>;
            try {
              event = await advancePrintf({ command: 'printf', args: arguments_.args, argumentValues: arguments_, env, cwd: state.cwd, fs: this.#options.fs,
                signal: this.#options.signal ?? new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
                checkBudget: () => this.#patternWork(1),
                stdout: { write: async bytes => {
                  if (frame.destination === null) { await this.#write(1, bytes); return; }
                  this.#chargeOutput(bytes.length);
                  const buffered = state.frames.reduce((sum, entry) => sum + (entry.kind === 'printf' ? entry.output.length : entry.kind === 'read' || entry.kind === 'mapfile' ? entry.bytes.length : entry.kind === 'source' && entry.stream ? entry.stream.bytes.length : 0), 0);
                  if (bytes.length > this.#state.limits.maxReadBytes! - Math.max(frame.bytes, buffered)) throw new Error('Printf assignment limit exceeded');
                  frame.bytes += bytes.length;
                  if (frame.terminated) return;
                  const nul = bytes.indexOf(0);
                  for (const byte of nul < 0 ? bytes : bytes.subarray(0, nul)) frame.output.push(byte);
                  frame.terminated = nul >= 0;
                } }, stderr: { write: bytes => this.#write(2, bytes) } }, frame.cursor, this.#state.startedAt, frame.limits);
            } catch (reason) {
              if (this.#failure || !(reason instanceof UsageError) && !(reason instanceof FsError && reason.code === 'EBADF')) throw reason;
              await this.#diagnostic(`printf: ${reason instanceof UsageError ? reason.message : 'write error: bad file descriptor'}\n`);
              frame.cursor.stopped = true; frame.cursor.exitCode = 1; event = { kind: 'done', exitCode: 1 };
            }
            frame.status = frame.cursor.exitCode;
            if (event.kind === 'count') frame.target = { name: frame.args[frame.cursor.argument - 1 + Number(frame.args[0] === '--')]!, value: String(event.count), count: true };
            else if (event.kind === 'done') {
              if (frame.destination !== null) frame.target = { name: frame.destination, value: valueFromBytes(Uint8Array.from(frame.output)), count: false };
              else frame.phase = 'finish';
            }
            if (frame.target) {
              frame.phase = 'assign';
              return { kind: 'before-printf-assignment', sequence: ++this.#state.sequence, offset: command.offset, name: frame.target.name, value: frame.target.value };
            }
            if (frame.phase === 'format') return { kind: 'before-printf-format', sequence: ++this.#state.sequence, offset: command.offset, position: frame.cursor.offset, argument: frame.cursor.argument };
          }
          if (frame.phase === 'assign') {
            const target = frame.target!, bracket = indexValue(target.name, '[');
            const suppliedName = bracket < 0 ? target.name : sliceValue(target.name, 0, bracket);
            if (target.count && (typeof target.name !== 'string' || !identifier(target.name))) {
              await this.#diagnostic(joinValues(['printf: `', target.name, "': not a valid identifier\n"]));
              frame.status = 1; frame.cursor.exitCode = 1; frame.cursor.stopped = true;
              frame.phase = 'format'; frame.target = null; continue;
            }
            if (!frame.binding && bracket >= 0) {
              const name = await this.#resolveNameref(suppliedName as string, { ...state.variables, ...frame.assignments }, false, false, true);
              if (name === null || typeof name !== 'string' || !identifier(name) && !this.#literalVariable(name)) {
                await this.#diagnostic(joinValues(['printf: `', name ?? target.name, "': not a valid identifier\n"]));
                frame.status = 1; frame.phase = 'finish'; continue;
              }
              const local = state.namerefs.includes(name) ? state.frames.findIndex(entry => 'locals' in entry && Object.hasOwn(entry.locals, name) && !entry.locals[name]!.nameref) : -1;
              const destination = joinValues([this.#literalVariable(name) ? suppliedName : name, sliceValue(target.name, bracket)]), reference = await this.#builtinReference(destination);
              if (!reference) { await this.#diagnostic(joinValues(['printf: `', destination, "': not a valid identifier\n"])); frame.status = 1; frame.phase = 'finish'; continue; }
              reference.name = name;
              frame.binding = { ...reference, ...(local < 0 ? {} : { local }), target: destination, key: null, arrayKind: null, ready: false, unreadable: false };
              const subscript = sliceValue(target.name, bracket + 1, -1);
              state.frames.push({ kind: 'binding-reference', script: frame.script, list: frame.list, command: frame.command, phase: 'expand', ...reference,
                subscript, prefix: true, expression: '', key: null, arrayKind: null, unreadable: false, evaluation: null });
              return { kind: 'before-arithmetic-reference', sequence: ++this.#state.sequence, offset: command.offset, name, subscript };
            }
            const binding = await this.#binding(frame, suppliedName as string, { ...state.variables, ...frame.assignments });
            if (binding && 'sequence' in binding) return binding;
            if (!binding) {
              if (!target.count) { frame.status = 1; frame.phase = 'finish'; continue; }
              frame.target = null; frame.phase = 'format';
              return { kind: 'before-printf-format', sequence: ++this.#state.sequence, offset: command.offset, position: frame.cursor.offset, argument: frame.cursor.argument };
            }
            frame.phase = 'write';
            return { kind: 'before-array-assignment', sequence: ++this.#state.sequence, offset: command.offset, name: binding.name, key: binding.key, value: target.value };
          }
          if (frame.phase === 'write') {
            const target = frame.target!, binding = frame.binding!, name = binding.name;
            const bracket = indexValue(target.name, '['), suppliedName = bracket < 0 ? target.name : sliceValue(target.name, 0, bracket);
            const temporary = binding.key === null && Object.hasOwn(frame.assignments, name) && suppliedName !== name;
            if (this.#readonlyAttribute(name, false, binding.local)) {
              await this.#diagnostic(joinValues([variableSpelling(name), ': readonly variable\n']));
              if (!target.count) frame.status = 1;
            } else if (!temporary && isArrayVariable(state.variables[name]) && state.variables[name].callStack) { if (!target.count) frame.status = 1; }
            else if (binding.unreadable) frame.status = 1;
            else {
              const value = this.#integerValue(frame, name, target.value);
              if (value === null) continue;
              if (state.namerefs.includes(name) && binding.local === undefined && !identifier(value) && !this.#compileReference(value)) {
                await this.#diagnostic(joinValues(['printf: `', value, "': not a valid identifier\n"])); frame.status = 1;
              } else {
                if (binding.key === null) this.#writeVariable(temporary ? frame.assignments : state.variables, name, value, amount => this.#patternWork(amount));
                else {
                  const previous = state.variables[name];
                  if (Object.hasOwn(frame.assignments, name) && isArrayVariable(previous) && previous.kind === 'associative' && binding.arrayKind === 'indexed') this.#writeVariable(state.variables, name, { kind: 'indexed', elements: [] }, amount => this.#patternWork(amount));
                  this.#writeElement(state.variables, name, binding.key, value, binding.arrayKind!, amount => this.#patternWork(amount));
                }
                if (!temporary) { delete frame.assignments[name]; this.#autoexport(name); }
              }
            }
            frame.phase = target.count ? 'format' : 'finish'; frame.target = null; delete frame.binding;
            if (frame.phase === 'format') return { kind: 'before-printf-format', sequence: ++this.#state.sequence, offset: command.offset, position: frame.cursor.offset, argument: frame.cursor.argument };
          }
          if (frame.phase === 'finish') {
            if (Object.hasOwn(frame.assignments, 'OPTIND')) this.#syncGetopts();
            state.status = negate ? Number(frame.status === 0) : frame.status;
            state.frames.pop(); return this.#completed(frame);
          }
        }
        if (frame.kind !== "simple" || command.kind !== "simple") throw new Error("Invalid command frame");
        if (frame.phase === "arguments" || frame.phase === "assignments") {
          const prefix = frame.phase === 'assignments';
          if (frame.word < command.words.length && (!prefix || command.words[frame.word]!.assignment !== null)) {
            const word = command.words[frame.word]!;
            const assigned = word.assignment?.endsWith('+') ? word.assignment.slice(0, -1) : word.assignment;
            let temporary: Frame['binding'];
            if (prefix && assigned && frame.args.length > 0 && !word.array && state.namerefs.includes(assigned)) {
              const resolved = await this.#resolveNameref(assigned, state.variables, false, false, true);
              const name = typeof resolved === 'string' && identifier(resolved) ? resolved : assigned;
              const local = resolved === name && state.namerefs.includes(name) ? state.frames.findIndex(entry => 'locals' in entry && Object.hasOwn(entry.locals, name) && !entry.locals[name]!.nameref) : -1;
              temporary = { name, target: name, reference: null, key: null, arrayKind: null, ready: true, unreadable: false, ...(local >= 0 ? { local } : {}) };
            }
            if (prefix && assigned && this.#readonlyAttribute(temporary?.name ?? assigned, false, temporary?.local) && (frame.args.length > 0 || word.array?.compound)) {
              if (frame.args.length === 0) { await this.#readonlyExit(frame, assigned); continue; }
              await this.#diagnostic(`${assigned}: readonly variable\n`); frame.word++; continue;
            }
            if (word.array && (prefix || this.#builtin(frame.args[0] ?? '')) && !(!prefix && !word.array.compound && word.braces && state.braceexpand)) {
              if (!prefix && word.array.compound) {
                let arrayKind: 'indexed' | 'associative' | null = null;
                let scope: 'local' | 'visible' | 'global' = frame.args[0] !== 'readonly' && frame.args[0] !== 'export' && state.frames.some(entry => entry.kind === 'call') ? 'local' : 'visible';
                for (const argument of frame.args.slice(1)) {
                  if (typeof argument !== 'string' || !argument.startsWith('-') && !argument.startsWith('+') || argument === '-' || argument === '+' || argument === '--') break;
                  for (const option of argument.slice(1)) {
                    if (option === 'a' && argument[0] === '-' && arrayKind !== 'associative') arrayKind = 'indexed';
                    else if (option === 'A' && argument[0] === '-') arrayKind = 'associative';
                    else if (option === 'g' && argument[0] === '-' && scope !== 'visible') scope = 'global';
                  }
                }
                state.frames.push({ kind: 'array-assignment', script: frame.script, list: frame.list, command: frame.command, word: frame.word,
                  phase: 'values', arrayKind, scope, values: [], keys: [], index: 0, field: 0, next: '0', key: null, expression: '', evaluation: null });
                continue;
              }
              if (!prefix) {
                state.frames.push({ kind: 'declaration-operand', script: frame.script, list: frame.list, command: frame.command,
                  word: frame.word, phase: 'key', key: null, value: '' });
                continue;
              }
              if (prefix && frame.args.length > 0 && !word.array.compound) {
                await this.#diagnostic(joinValues([word.array.label, ': not a valid identifier\n'])); frame.word++; continue;
              }
              state.frames.push({ kind: 'array-assignment', script: frame.script, list: frame.list, command: frame.command, word: frame.word,
                phase: 'values', arrayKind: null, values: [], keys: [], index: 0, field: 0, next: '0', key: null, expression: '', evaluation: null });
              continue;
            }
            const appendName = prefix && word.assignment!.endsWith('+') ? temporary?.name ?? word.assignment!.slice(0, -1) : null;
            state.frames.push({ kind: "word", phase: "expand", script: frame.script, list: frame.list, command: frame.command,
              word: frame.word, part: 0, prefix, mode: prefix || this.#builtin(frame.args[0] ?? '') && (frame.args[0] === "local" || frame.args[0] === "export" || frame.args[0] === "readonly" || frame.args[0] === "declare" || frame.args[0] === "typeset") && word.assignment !== null ? "assignment" : "fields",
              ...(appendName !== null && frame.args.length > 0 && !Object.hasOwn(frame.assignments, appendName) && !Object.hasOwn(state.variables, appendName) ? { appendUnset: true } : {}),
              ...(temporary ? { binding: temporary } : {}),
              redirect: false, fields: [], patterns: [], pattern: "", value: "", present: false, whitespace: false });
            continue;
          }
          if (!prefix) { frame.phase = 'assignments'; frame.word = 0; continue; }
          frame.phase = "dispatch";
          return { kind: "before-dispatch", sequence: ++this.#state.sequence, offset: command.offset, args: [...frame.args] };
        }
        if (frame.phase === "complete") { state.frames.pop(); continue; }
        if (frame.phase === 'dispatch' || frame.phase === 'resolve') {
          let failed: string | undefined;
          for (const name of Object.keys(frame.assignments)) {
            const local = frame.assignmentTargets?.findLast(target => target.name === name)?.local;
            if (!this.#readonlyAttribute(name, false, local)) continue;
            if (frame.args.length === 0) { failed = name; break; }
            await this.#diagnostic(joinValues([variableSpelling(name), ': readonly variable\n'])); delete frame.assignments[name];
          }
          if (failed !== undefined) { await this.#readonlyExit(frame, failed); continue; }
        }
        if (frame.phase === 'dispatch') { this.#admitCommand(); frame.phase = 'resolve'; }
        if (frame.phase === 'resolve') {
          const name = frame.args[0];
          const builtin = name !== undefined && this.#builtin(name);
          if (frame.resolution === 'builtin' && frame.args.length && !builtin) {
            await this.#diagnostic(joinValues(['builtin: ', name!, ': not a shell builtin\n']));
            if (Object.hasOwn(frame.assignments, 'OPTIND')) this.#syncGetopts();
            state.status = negate ? 0 : 1; frame.phase = 'complete'; return this.#completed(frame);
          }
          if (builtin && (name === 'command' || name === 'builtin' || name === 'type') && (frame.resolution || !this.#function(name))) {
            const options = parseResolution(frame.args, amount => this.#patternWork(amount));
            if ('error' in options) {
              if (options.help) {
                try { await this.#write(1, valueBytes(options.error)); }
                catch (reason) { if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason; }
              } else await this.#diagnostic(options.error);
              if (Object.hasOwn(frame.assignments, 'OPTIND')) this.#syncGetopts();
              state.status = negate ? 0 : 2; frame.phase = 'complete'; return this.#completed(frame, false, [2]);
            }
            if ('mode' in options) {
              if (Object.hasOwn(frame.assignments, 'OPTIND')) this.#syncGetopts();
              if (options.index < frame.args.length) {
                state.frames[state.frames.length - 1] = { kind: 'lookup', script: frame.script, list: frame.list, command: frame.command,
                  args: frame.args, options, index: options.index, status: Number(name === 'command'), failed: false };
                return { kind: 'before-command-lookup', sequence: ++this.#state.sequence, offset: command.offset, name: frame.args[options.index]! };
              }
            } else if (options.index < frame.args.length) {
              frame.args = frame.args.slice(options.index); frame.resolution = name as 'command' | 'builtin';
              return { kind: 'before-command-resolution', sequence: ++this.#state.sequence, offset: command.offset, args: [...frame.args] };
            }
            if (Object.hasOwn(frame.assignments, 'OPTIND')) this.#syncGetopts();
            state.status = negate ? 1 : 0; frame.phase = 'complete'; return this.#completed(frame);
          }
        }
        if (frame.phase === 'resolve') {
          const action = this.#jobShorthand(frame, frame.args[0], frame.resolution !== undefined);
          if (action) {
            if (Object.hasOwn(frame.assignments, 'OPTIND')) this.#syncGetopts();
            if (!state.jobControl) {
              await this.#diagnostic(action + ': no job control\n');
              state.status = negate ? 0 : 1; frame.phase = 'complete'; return this.#completed(frame, false, [1]);
            }
            state.frames[state.frames.length - 1] = { script: frame.script, list: frame.list, command: frame.command,
              phase: 'select', args: [frame.args[0]!], index: 0, selected: null, status: 0,
              ...(action === 'bg' ? { kind: 'bg' } : { kind: 'fg', background: frame.args.at(-1) === '&', resume: false }) };
            return { kind: action === 'bg' ? 'before-bg' : 'before-fg', sequence: ++this.#state.sequence, offset: command.offset };
          }
        }
        if (frame.phase === 'resolve' && frame.args.length > 0 && Object.hasOwn(frame.assignments, 'OPTIND')) {
          const index = getoptsIndex(readVariable(frame.assignments, 'OPTIND', amount => this.#patternWork(amount), [], this.#task), amount => this.#patternWork(amount));
          const name = frame.args[0];
          if (typeof name === 'string' && this.#builtin(name) && ['getopts', 'eval', 'source', '.', 'mapfile', 'readarray'].includes(name) || !frame.resolution && this.#function(name!))
            state.getopts = { index: Math.max(0, index <= 1 ? 0 : index), active: null };
          else this.#syncGetopts();
        }
        if (frame.phase === 'resolve' && frame.args[0] === 'exec' && this.#builtin('exec') && (frame.resolution || !this.#function('exec'))) {
          frame.phase = 'execute';
          return { kind: 'before-exec', sequence: ++this.#state.sequence, offset: command.offset, args: [...frame.args] };
        }
        if (frame.phase === 'execute') {
          const task = this.#state.tasks[this.#taskId];
          if (frame.close !== undefined) {
            const description = this.#state.descriptions[frame.close];
            if (!task || description?.kind !== 'pipe') throw new Error('Invalid exec pipe endpoint');
            releasePipe(this.#state.pipes[description.pipe]!, description.mode === 'r' ? 'read' : 'write');
            task.endpoints.splice(task.endpoints.indexOf(frame.close), 1); delete frame.close; this.#notify();
          }
          if (wrapper?.kind === 'redirect') {
            const backups = new Set(state.frames.flatMap(entry => entry.kind === 'redirect' ? entry.undo.flatMap(change => change.backup === null ? [] : [change.backup]) : []));
            for (const change of [...wrapper.undo].reverse()) {
              if (change.backup === null) continue;
              if (backups.has(change.fd) || change.execRestore) {
                const id = state.fds[String(change.backup)];
                this.#bindDescriptor(change.fd, id, change.closeOnExec);
              }
              this.#bindDescriptor(change.backup, undefined);
            }
            wrapper.undo = [];
          }
          const endpoint = task?.endpoints.find(id => !pipeEndpoints(this.#state, Object.values(state.fds)).has(id));
          if (endpoint !== undefined) {
            frame.close = endpoint;
            return { kind: 'before-pipe-close', sequence: ++this.#state.sequence, offset: command.offset, descriptor: endpoint };
          }
          const options = parseExec(frame.args, amount => this.#patternWork(amount));
          if ('error' in options || options.index === frame.args.length) {
            if ('error' in options) {
              if (options.help) {
                try { await this.#write(1, valueBytes(options.error)); }
                catch (reason) { if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason; }
              } else await this.#diagnostic(options.error);
            }
            const status = 'error' in options ? 2 : 0;
            state.status = negate ? Number(status === 0) : status;
            frame.phase = 'complete'; return this.#completed(frame, false, [status]);
          }
          frame.exec = { ...options, traps: state.traps, exitTrapFired: state.exitTrapFired };
        }
        let exitCode = frame.args.length === 0 ? frame.substitutionStatus ?? 0 : 0;
        let unwind: Extract<Frame, { kind: "unwind" }> | undefined;
        let invoke = false, implicitFailure = false;
        if (frame.exec) invoke = true;
        else if (frame.args.length === 0) for (const [name, value] of Object.entries(frame.assignments)) this.#writeVariable(state.variables, name, value, amount => this.#patternWork(amount));
        else if (!frame.resolution && this.#function(frame.args[0]!)) {
          const name = frame.args[0]!, body = this.#function(name)!.body, definition = this.#program[body]!;
          const task = this.#state.tasks[this.#taskId], group = definition.functionBody;
          const tail = group?.kind === 'group' ? this.#program[group.body]!.lists.at(-1) : undefined;
          const replacement = task && processTrapsAllowReplacement(state.traps) && definition.functionBody?.kind === 'group' &&
            tail && !tail.background && tail.commands.at(-1)?.kind === 'simple' && !tail.commands.at(-1)!.negate &&
            (processReplacesCommand(this.#program, task, state.frames.length - 1) || functionReplacesCommand(this.#program, task, state.frames.length - 1));
          state.frames[state.frames.length - 1] = { kind: "call", script: frame.script, list: frame.list, command: frame.command,
            phase: "enter", name, traced: this.#function(name)!.traced, body, args: frame.args.slice(1), assignments: frame.assignments,
            positional: [...state.positional], locals: {}, ...(replacement ? { replacement: true as const } : {}) };
          return { kind: "function-enter", sequence: ++this.#state.sequence, offset: command.offset, name };
        }
        else if (!this.#builtin(frame.args[0]!)) invoke = true;
        else if (frame.args[0] === 'alias' || frame.args[0] === 'unalias') {
          const options = parseAlias(frame.args, amount => this.#patternWork(amount));
          if ('error' in options) {
            if (options.help) {
              try { await this.#write(1, valueBytes(options.error)); }
              catch (reason) { if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason; }
            } else await this.#diagnostic(options.error);
            exitCode = 2;
          } else {
            const rows = frame.args[0] === 'alias' && (options.print || options.index === frame.args.length)
              ? [...state.aliases].sort((left, right) => {
                  this.#patternWork(left.name.length + right.name.length + 1);
                  const a = valueBytes(left.name), b = valueBytes(right.name);
                  for (let index = 0; index < Math.min(a.length, b.length); index++) if (a[index] !== b[index]) return a[index]! - b[index]!;
                  return a.length - b.length;
                }) : [];
            if (rows.length || !options.print && options.index < frame.args.length || options.all) {
              const alias: Extract<Frame, { kind: 'alias' }> = { kind: 'alias', script: frame.script, list: frame.list, command: frame.command,
                phase: rows.length ? 'list' : 'apply', args: frame.args, options, rows, index: rows.length ? 0 : options.index, status: 0 };
              state.frames[state.frames.length - 1] = alias;
              return this.#aliasBoundary(alias);
            }
          }
        }
        else if (frame.args[0] === 'enable') {
          const options = parseEnable(frame.args, amount => this.#patternWork(amount));
          if ('error' in options) {
            if (options.help) {
              try { await this.#write(1, valueBytes(options.error)); }
              catch (reason) { if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason; }
            } else await this.#diagnostic(options.error);
            exitCode = 2;
          } else {
            const names = options.print || options.index === frame.args.length
              ? [...builtinNames, ...[...hostedBuiltinNames].filter(name => this.#options.commands.has(name))].sort()
                  .filter(name => (!options.special || specialBuiltinNames.has(name)) && (options.all || state.disabledBuiltins.includes(name) === options.disable))
                  .map(name => ({ name, disabled: state.disabledBuiltins.includes(name) })) : null;
            if (names === null || names.length) {
              state.frames[state.frames.length - 1] = { kind: 'enable', script: frame.script, list: frame.list, command: frame.command,
                phase: 'apply', args: frame.args, options, names, index: names ? 0 : options.index, status: 0 };
              return names
                ? { kind: 'before-builtin-listing', sequence: ++this.#state.sequence, offset: command.offset, name: names[0]!.name, enabled: !names[0]!.disabled }
                : { kind: 'before-builtin-change', sequence: ++this.#state.sequence, offset: command.offset, name: frame.args[options.index]!, enabled: !options.disable };
            }
          }
        }
        else if (frame.args[0] === 'printf' && this.#options.commands.get('printf') && printfCommandLimits.has(this.#options.commands.get('printf')!.execute)) {
          let index = 1, destination: Value | null = null;
          while (frame.args[index] !== undefined && indexValue(frame.args[index]!, '-v') === 0) {
            const option = frame.args[index++]!;
            destination = option.length > 2 ? sliceValue(option, 2) : frame.args[index++] ?? null;
            if (destination === null) { await this.#diagnostic('printf: -v: option requires an argument\n'); exitCode = 2; break; }
            if (!identifier(destination) && !await this.#builtinReference(destination)) {
              await this.#diagnostic(joinValues(['printf: `', destination, "': not a valid identifier\n"])); exitCode = 2; break;
            }
          }
          const format = frame.args[index === frame.args.length ? index : frame.args[index] === '--' ? index + 1 : index];
          if (!exitCode && frame.args[index] === '--help') {
            try { await this.#write(1, valueBytes('printf: printf [-v var] format [arguments]\nFormat arguments, repeating the format as needed. -v assigns the output to a shell variable; %n assigns the byte count. Supports byte strings, numeric and time formats, quoting, and escapes.\n')); }
            catch (reason) { if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason; }
            exitCode = 2;
          }
          if (!exitCode && (format === undefined || frame.args[index] !== '--' && indexValue(format, '-') === 0 && format !== '-')) {
            if (format !== undefined) await this.#diagnostic(joinValues(['printf: ', sliceValue(format, 0, 2), ': invalid option\n']));
            await this.#diagnostic('printf: usage: printf [-v var] format [arguments]\n'); exitCode = 2;
          }
          if (!exitCode) {
            const variables = { ...state.variables, ...frame.assignments }, env: Record<string, Value> = {};
            for (const name of ['LC_ALL', 'LC_CTYPE', 'LC_NUMERIC', 'LC_TIME', 'LANG', 'TZ']) {
              const value = readVariable(variables, name, amount => this.#patternWork(amount), state.namerefs.filter(name => !Object.hasOwn(frame.assignments, name)), this.#task);
              if (value !== undefined) env[name] = value;
            }
            state.frames[state.frames.length - 1] = { kind: 'printf', script: frame.script, list: frame.list, command: frame.command, phase: 'format', prefix: true,
              args: frame.args.slice(index), assignments: frame.assignments, env, limits: { ...printfCommandLimits.get(this.#options.commands.get('printf')!.execute)! },
              cursor: { offset: 0, argument: 1, passStart: 1, count: 0, exitCode: 0, stopped: false }, destination, output: [], bytes: 0, terminated: false, target: null, status: 0 };
            return { kind: 'before-printf-format', sequence: ++this.#state.sequence, offset: command.offset, position: 0, argument: 1 };
          }
        }
        else if (frame.args[0] === 'bg' || frame.args[0] === 'fg') {
          const name = frame.args[0], argument = frame.args[1], usage = name === 'bg' ? 'bg [job_spec ...]' : 'fg [job_spec]';
          if (argument === '--help') {
            try { await this.#write(1, valueBytes(name + ': ' + usage + '\nResume jobs in the ' + (name === 'bg' ? 'background' : 'foreground') + '. With no operand, resume the current job.\n')); }
            catch (reason) { if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason; }
            exitCode = 2;
          }
          else if (!state.jobControl) { await this.#diagnostic(name + ': no job control\n'); exitCode = 1; }
          else if (argument !== undefined && indexValue(argument, '-') === 0 && argument !== '-' && argument !== '--') {
            await this.#diagnostic(joinValues([name + ': ', sliceValue(argument, 0, 2), ': invalid option\nusage: ' + usage + '\n'])); exitCode = 2;
          } else {
            const args = frame.args.slice(argument === '--' ? 2 : 1);
            state.frames[state.frames.length - 1] = { script: frame.script, list: frame.list, command: frame.command,
              phase: 'select', args: name === 'fg' ? args.slice(0, 1) : args, index: 0, selected: null, status: 0,
              ...(name === 'bg' ? { kind: 'bg' } : { kind: 'fg', background: args.at(-1) === '&', resume: false }) };
            return { kind: name === 'bg' ? 'before-bg' : 'before-fg', sequence: ++this.#state.sequence, offset: command.offset };
          }
        }
        else if (frame.args[0] === 'jobs') {
          const options = parseJobs(frame.args, amount => this.#patternWork(amount));
          if ('error' in options) { await this.#diagnostic(options.error); exitCode = options.status; }
          else {
            state.frames[state.frames.length - 1] = { kind: 'jobs', script: frame.script, list: frame.list, command: frame.command,
              phase: 'enter', args: frame.args, options, index: 0, selected: [], transformed: [], assignments: frame.assignments, word: frame.word, status: 0 };
            return { kind: 'before-jobs', sequence: ++this.#state.sequence, offset: command.offset };
          }
        }
        else if (frame.args[0] === 'wait') {
          const options = parseWait(frame.args.slice(1), amount => this.#patternWork(amount));
          if ('error' in options) { await this.#diagnostic(options.error); exitCode = options.status; }
          else {
            state.frames[state.frames.length - 1] = { kind: 'wait', script: frame.script, list: frame.list, command: frame.command,
              phase: 'clear', args: options.operands, index: 0, selected: [], status: 0, next: options.next, force: options.force, all: !options.next && options.operands.length === 0, variable: options.variable, result: null };
            return { kind: 'before-wait', sequence: ++this.#state.sequence, offset: command.offset };
          }
        }
        else if (frame.args[0] === 'kill') {
          this.#patternWork(frame.args.reduce((size, argument) => size + argument.length + 1, 0));
          const options = killOptions(frame.args);
          if ('error' in options) {
            if (options.help) {
              try { await this.#write(1, valueBytes(options.error)); }
              catch (reason) { if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason; }
            } else await this.#diagnostic(options.error);
            exitCode = options.status;
          } else if (options.list && options.start === frame.args.length) {
            state.frames[state.frames.length - 1] = { kind: 'signal-list', script: frame.script, list: frame.list, command: frame.command,
              phase: 'write', args: frame.args, index: 0, status: 0 };
            const signal = signalNames[0]!;
            return { kind: 'before-signal-list', sequence: ++this.#state.sequence, offset: command.offset, signal, number: signalNumbers[signal] };
          } else {
            state.frames[state.frames.length - 1] = { kind: 'kill', script: frame.script, list: frame.list, command: frame.command,
              phase: 'select', args: frame.args, index: options.start, selected: [], cursor: 0, status: options.list ? 0 : 1 };
            return { kind: 'before-kill', sequence: ++this.#state.sequence, offset: command.offset, operand: frame.args[options.start]! };
          }
        }
        else if (frame.args[0] === "trap") {
          const options = trapOptions(frame.args);
          if ('error' in options) { await this.#diagnostic(options.error); exitCode = 2; }
          else if ('list' in options) {
            state.frames[state.frames.length - 1] = { kind: 'signal-list', script: frame.script, list: frame.list, command: frame.command,
              phase: 'write', args: frame.args, index: 0, status: 0 };
            const signal = signalNames[0]!;
            return { kind: 'before-signal-list', sequence: ++this.#state.sequence, offset: command.offset, signal, number: signalNumbers[signal] };
          } else {
            const names = options.action === null && options.start === frame.args.length
              ? (Object.keys(state.inheritedTraps ?? state.traps) as (Signal | 'EXIT' | 'ERR' | 'RETURN' | 'DEBUG')[]).sort((left, right) => (left === 'EXIT' ? 0 : left === 'DEBUG' ? 65 : left === 'ERR' ? 66 : left === 'RETURN' ? 67 : signalNumbers[left]) - (right === 'EXIT' ? 0 : right === 'DEBUG' ? 65 : right === 'ERR' ? 66 : right === 'RETURN' ? 67 : signalNumbers[right])) : null;
            if (names === null || names.length) {
              const index = names ? 0 : options.start;
              state.frames[state.frames.length - 1] = { kind: 'trap-command', script: frame.script, list: frame.list, command: frame.command,
                phase: 'apply', args: frame.args, index, action: options.action, names, status: 0 };
              const event = { sequence: ++this.#state.sequence, offset: command.offset, signal: (names ?? frame.args)[index]! };
              return options.action === null ? { kind: 'before-trap-list', ...event } : { kind: 'before-trap-change', ...event, action: options.action };
            }
          }
        }
        else if (frame.args[0] === "eval") {
          const args = frame.args.slice(frame.args[1] === "--" ? 2 : 1);
          if (frame.args[1] !== "--" && args[0] !== undefined && indexValue(args[0], "-") === 0 && args[0] !== "-") {
            await this.#diagnostic(joinValues(['eval: ', args[0]!, ': invalid option\n']));
            exitCode = 2;
          } else {
            state.frames[state.frames.length - 1] = { kind: "eval", currentCommand: state.currentCommand, script: frame.script, list: frame.list, command: frame.command,
              phase: "enter", source: joinValues(args, " "), body: null, assignments: frame.assignments, locals: {} };
            return { kind: "eval-enter", sequence: ++this.#state.sequence, offset: command.offset };
          }
        }
        else if (frame.args[0] === "source" || frame.args[0] === ".") {
          const args = frame.args.slice(frame.args[1] === "--" ? 2 : 1);
          if (!args.length || frame.args[1] !== "--" && indexValue(args[0]!, "-") === 0 && args[0] !== "-") {
            await this.#diagnostic(`${frame.args[0]}: expected a file and optional arguments\n`);
            exitCode = 2;
          } else {
            state.frames[state.frames.length - 1] = { kind: "source", script: frame.script, list: frame.list, command: frame.command,
              phase: "read", name: args[0]!, path: args[0]!, source: null, body: null, args: args.slice(1), assignments: frame.assignments, positional: null, locals: {} };
            return { kind: "before-source-read", sequence: ++this.#state.sequence, offset: command.offset, path: args[0]! };
          }
        }
        else if (frame.args[0] === 'let') {
          if (frame.args[1] === '--help') {
            try { await this.#write(1, new TextEncoder().encode('let: let arg [arg ...]\nEvaluate arithmetic expressions in order. Return 1 when the last value is zero, otherwise 0.\n')); }
            catch (reason) { if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason; }
            exitCode = 2;
          } else {
            const args = frame.args.slice(frame.args[1] === '--' ? 2 : 1);
            if (!args.length) { await this.#diagnostic('let: expression expected\n'); exitCode = 1; }
            else {
              state.frames[state.frames.length - 1] = { kind: 'let', script: frame.script, list: frame.list, command: frame.command,
                phase: 'evaluate', args, index: 0, prefix: true, assignments: frame.assignments, evaluation: null, status: 0 };
              return { kind: 'before-arithmetic', sequence: ++this.#state.sequence, offset: command.offset, expression: args[0]! };
            }
          }
        }
        else if (frame.args[0] === 'getopts') {
          const offset = frame.args[1] === '--' ? 2 : 1;
          if (frame.args[1] === '--help') {
            try { await this.#write(1, valueBytes('getopts: getopts optstring name [arg ...]\nParse options from positional parameters or explicit arguments.\n')); }
            catch (reason) { if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason; }
            exitCode = 2;
          } else if (offset === 1 && frame.args[1] !== '-' && frame.args[1] !== undefined && indexValue(frame.args[1], '-') === 0) {
            await this.#diagnostic(joinValues(['getopts: ', frame.args[1], ': invalid option\n'])); exitCode = 2;
          } else if (frame.args.length < offset + 2) { await this.#diagnostic('getopts: usage: getopts optstring name [arg ...]\n'); exitCode = 2; }
          else {
            const error = readVariable(Object.hasOwn(frame.assignments, 'OPTERR') ? frame.assignments : state.variables, 'OPTERR', amount => this.#patternWork(amount), [], this.#task);
            state.frames[state.frames.length - 1] = { kind: 'getopts', script: frame.script, list: frame.list, command: frame.command,
              phase: 'scan', spec: frame.args[offset]!, name: frame.args[offset + 1]!, input: frame.args.length > offset + 2 ? frame.args.slice(offset + 2) : [...state.positional],
              report: error === undefined || error === '' || getoptsIndex(error, amount => this.#patternWork(amount)) !== 0, reset: Object.hasOwn(frame.assignments, 'OPTIND'), start: null, result: null, status: 0 };
            return { kind: 'before-getopts', sequence: ++this.#state.sequence, offset: command.offset };
          }
          if (Object.hasOwn(frame.assignments, 'OPTIND')) this.#syncGetopts();
        }
        else if (frame.args[0] === 'caller') {
          const variables = { ...state.variables, ...frame.assignments };
          for (const name of Object.keys(frame.assignments)) {
            const value = state.variables[name];
            if (isArrayVariable(value) && value.callStack) variables[name] = value;
          }
          const result = callerContext(frame.args, variables, state.namerefs.filter(name => !Object.hasOwn(frame.assignments, name)), amount => this.#patternWork(amount));
          exitCode = result.status;
          if (result.error !== undefined) await this.#diagnostic(result.error);
          else if (result.output !== undefined) {
            try { await this.#write(1, valueBytes(result.output)); }
            catch (reason) {
              if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason;
            }
          }
        }
        else if (frame.args[0] === 'umask') {
          state.frames[state.frames.length - 1] = { kind: 'umask', script: frame.script, list: frame.list, command: frame.command, args: frame.args };
          return { kind: 'before-umask', sequence: ++this.#state.sequence, offset: command.offset, args: [...frame.args] };
        }
        else if (frame.args[0] === 'mapfile' || frame.args[0] === 'readarray') {
          const options = mapfileOptions(frame.args, state.fds);
          if (options === 'help') {
            await this.#write(1, new TextEncoder().encode(`${frame.args[0]}: ${frame.args[0]} [-d delim] [-n count] [-O origin] [-s count] [-t] [-u fd] [-C callback] [-c quantum] [array]\nRead input records into an indexed array.\n`)); exitCode = 2;
          } else if ('error' in options) { await this.#diagnostic(options.error); exitCode = options.status; }
          else {
            state.frames[state.frames.length - 1] = { ...options, kind: 'mapfile', script: frame.script, list: frame.list, command: frame.command,
              phase: 'enter', bytes: [], present: false, truncated: false, eof: false, detached: false, skipped: 0, written: 0, assignments: frame.assignments, locals: {}, status: 0 };
            return { kind: 'before-mapfile', sequence: ++this.#state.sequence, offset: command.offset, name: options.name };
          }
        }
        else if (frame.args[0] === "read") {
          const options = readOptions(frame.args.slice(1), state.fds);
          if ("error" in options) { await this.#diagnostic(options.error); exitCode = options.status; }
          else if (options.timeout !== 0 && options.array === undefined && !identifier(options.names[0]!) && !await this.#builtinReference(options.names[0]!)) {
            await this.#diagnostic(joinValues(["read: `", options.names[0]!, "': not a valid identifier\n"])); exitCode = 1;
          }
          else {
            const id = state.fds[String(options.fd)];
            const description = id === undefined ? undefined : this.#state.descriptions[id];
            if (!description || options.timeout !== 0 && (description.kind !== "empty" && description.kind !== "document" && description.kind !== "input" && !(description.kind === "file" || description.kind === "pipe") ||
              description.kind === "file" && description.mode !== "r" && description.mode !== "rw" || description.kind === "pipe" && description.mode === "w")) {
              await this.#diagnostic(`read: ${options.fd}: invalid file descriptor\n`);
              exitCode = 1;
            } else {
              const variables = { ...state.variables, ...frame.assignments };
              if (options.timeout === undefined) {
                const timeout = readTimeout(readVariable(variables, 'TMOUT', amount => this.#patternWork(amount), [], this.#task) ?? '');
                if (timeout) options.timeout = timeout;
              }
              if (description.kind === 'file' && options.timeout && this.#file(id!).file.attr.type === 'file') delete options.timeout;
              state.frames[state.frames.length - 1] = { kind: "read", script: frame.script, list: frame.list, command: frame.command,
                phase: "input", ...options, ifs: readVariable(variables, 'IFS', amount => this.#patternWork(amount), state.namerefs.filter(name => !Object.hasOwn(frame.assignments, name)), this.#task) ?? " \t\n", assignments: frame.assignments,
                ...(options.timeout ? { deadline: Math.min(Number.MAX_SAFE_INTEGER, Date.now() + options.timeout) } : {}),
                unicode: !['C', 'POSIX'].some(locale => locale === (readVariable(variables, 'LC_ALL', amount => this.#patternWork(amount), this.#task.namerefs, this.#task) || readVariable(variables, 'LC_CTYPE', amount => this.#patternWork(amount), this.#task.namerefs, this.#task) || readVariable(variables, 'LANG', amount => this.#patternWork(amount), this.#task.namerefs, this.#task))), bytes: [], protected: [], escaped: false, continuation: 0, characters: 0, status: 0 };
              return { kind: "before-read", sequence: ++this.#state.sequence, offset: command.offset, fd: options.fd };
            }
          }
        }
        else if (frame.args[0] === 'readonly' || frame.args[0] === 'declare' || frame.args[0] === 'typeset' || frame.args[0] === 'local' || frame.args[0] === 'set' && frame.args.length === 1) {
          const builtin = valueString(frame.args[0]!);
          if (builtin === 'local' && frame.args[1] !== '--help' && !state.frames.some(entry => entry.kind === 'call')) {
            await this.#diagnostic('local: can only be used in a function\n');
            state.status = negate ? 0 : 1; frame.phase = 'complete'; return this.#completed(frame, false, [1]);
          }
          let invalid: Value | null = null, help = false;
          for (const argument of frame.args.slice(1)) {
            if (argument === '--' || argument === '-' || argument === '+' || indexValue(argument, '-') !== 0 && (builtin === 'readonly' || indexValue(argument, '+') !== 0)) break;
            const bytes = valueBytes(argument); this.#patternWork(bytes.length + 1);
            for (let index = 1; index < bytes.length; index++) {
              const option = valueFromBytes(bytes.subarray(index, index + 1));
              if (typeof option !== 'string' || !(builtin === 'readonly' ? 'aAfpn' : 'aApgxfFirnItluc').includes(option)) {
                invalid = joinValues([sliceValue(argument, 0, 1), option]); help = argument === '--help'; break;
              }
            }
            if (invalid !== null) break;
          }
          if (invalid !== null) {
            const usage = builtin === 'readonly' ? 'readonly [-aAf] [name[=value] ...] or readonly -p'
              : builtin === 'local' ? 'local [option] name[=value] ...'
              : builtin === 'typeset' ? 'typeset [-aAfFgiIlnrtux] name[=value] ... or typeset -p [-aAfFilnrtux] [name ...]'
              : 'declare [-aAfFgiIlnrtux] [name[=value] ...] or declare -p [-aAfFilnrtux] [name ...]';
            if (help) {
              const description = builtin === 'readonly'
                ? 'Protect variables or functions from later assignment or removal. Assign values before marking them readonly; use -a for indexed arrays, -A for associative arrays, -f for functions, and -p to list attributes.'
                : (builtin === 'local' ? 'Create variables in the current function; their previous bindings return when the function ends. ' : 'Declare variables, assign values, and set or remove attributes. ')
                  + 'Use -a/-A for indexed/associative arrays, -i for integers, -n for name references, -r for readonly, -x for export, -t for tracing, -l/-u/-c for case conversion, -I to inherit attributes, and -g for global bindings. Use -p to inspect declarations, -f/-F for functions, and + before a flag to remove an attribute.';
              try { await this.#write(1, valueBytes(`${builtin}: ${usage}\n${description}\n`)); }
              catch (reason) { if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason; }
            } else {
              await this.#diagnostic(joinValues([builtin, ': ', invalid, ': invalid option\n']));
              await this.#diagnostic(`${builtin}: usage: ${usage}\n`);
            }
            state.status = negate ? 0 : 2; frame.phase = 'complete'; return this.#completed(frame, false, [2]);
          }
          state.frames[state.frames.length - 1] = { kind: 'declaration', script: frame.script, list: frame.list, command: frame.command,
            phase: 'next', args: frame.args, arrays: frame.arrays ?? [], ...(frame.emptyArrays ? { emptyArrays: frame.emptyArrays } : {}), index: 1, word: 0, arrayKind: null,
            local: frame.args[0] !== 'set' && frame.args[0] !== 'readonly' && (frame.args[0] === 'local' || state.frames.some(entry => entry.kind === 'call')), global: false, inherit: false, caseSet: 0, caseUnset: 0, traceSet: false, traceUnset: false, exportSet: false, exportUnset: false, integerSet: false, integerUnset: false, readonlySet: frame.args[0] === 'readonly', readonlyUnset: false, namerefSet: false, namerefUnset: false, options: true, listing: false, functionMode: null, functionUnset: false, names: null, assignments: frame.assignments, pending: {}, status: 0 };
          continue;
        }
        else if (frame.args[0] === 'export') {
          let index = 1, remove = false, functions = false, indexedSet = false;
          let arrayKind: 'indexed' | 'associative' | null = null;
          for (; index < frame.args.length; index++) {
            const option = frame.args[index]!;
            if (option === '--') { index++; break; }
            if (indexValue(option, '-') !== 0 || option === '-') break;
            const bytes = valueBytes(option); this.#patternWork(bytes.length + 1);
            if (option === '--help') {
              try { await this.#write(1, valueBytes('export: export [-fn] [name[=value] ...] or export -p\nPass variables to commands through their environment. Assign values with name=value, use -n to remove the export attribute, -f to select functions, and -p to list exported declarations.\n')); }
              catch (reason) { if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason; }
              exitCode = 2; break;
            }
            for (let offset = 1; offset < bytes.length; offset++) {
              const letter = bytes[offset];
              if (letter === 102) functions = true;
              else if (letter === 110) remove = true;
              else if (letter === 97) { indexedSet = true; arrayKind ??= 'indexed'; }
              else if (letter === 65) arrayKind = 'associative';
              else if (letter !== 112) {
                await this.#diagnostic(joinValues(['export: -', valueFromBytes(bytes.subarray(offset, offset + 1)), ': invalid option\nexport: usage: export [-fn] [name[=value] ...] or export -p\n']));
                exitCode = 2; break;
              }
            }
            if (exitCode) break;
          }
          if (!exitCode) {
            const names = index === frame.args.length ? (functions ? state.functions.filter(entry => entry.exported && !arrayKind).map(entry => entry.name) : Object.keys(state.variables).filter(name => {
              const value = state.variables[name];
              this.#patternWork(name.length + 1); return identifier(name) && state.exported.includes(name) &&
                (!arrayKind || isArrayVariable(value) && value.kind === arrayKind && (!indexedSet || value.kind === 'indexed'));
            })).sort((left, right) => { this.#patternWork(left.length + right.length + 1); return compareValues(left, right); }) : null;
            if (names === null || names.length) {
              if (names) index = 0;
              state.frames[state.frames.length - 1] = { kind: 'export', script: frame.script, list: frame.list, command: frame.command,
                phase: names ? 'listing' : 'apply', args: frame.args, index, remove, functions, arrayKind, ...(indexedSet ? { indexedSet: true } : {}), names, assignments: frame.assignments, status: 0 };
              return { kind: names ? 'before-declaration-list' : 'before-declaration', sequence: ++this.#state.sequence, offset: command.offset, name: 'export', argument: (names ?? frame.args)[index]! };
            }
          }
        }
        else if (frame.args[0] === 'unset') {
          state.frames[state.frames.length - 1] = { kind: 'unset', script: frame.script, list: frame.list, command: frame.command, phase: 'next',
            args: frame.args.slice(1), index: 0, mode: null, options: true, assignments: frame.assignments, status: 0,
            reference: null, name: null, key: null, expression: '', evaluation: null };
          continue;
        }
        else if (frame.args[0] === 'cd') {
          state.frames[state.frames.length - 1] = { kind: 'directory-change', script: frame.script, list: frame.list, command: frame.command,
            phase: 'prepare', name: 'cd', args: frame.args.slice(1), assignments: frame.assignments,
            plan: null, candidate: 0, segment: 0, parts: [], path: null, error: null, status: 0 };
          return { kind: 'before-directory-change', sequence: ++this.#state.sequence, offset: command.offset };
        }
        else if (frame.args[0] === 'pushd' || frame.args[0] === 'popd' || frame.args[0] === 'dirs') {
          const name = frame.args[0], args = frame.args.slice(1);
          state.frames[state.frames.length - 1] = { kind: 'directory-stack', script: frame.script, list: frame.list, command: frame.command,
            phase: 'apply', name, args, assignments: frame.assignments };
          return { kind: 'before-directory-stack', sequence: ++this.#state.sequence, offset: command.offset, name, args: [...args] };
        }
        else if (frame.args[0] === 'shopt') {
          const options = parseShopt(frame.args, amount => this.#patternWork(amount));
          if ('error' in options) { await this.#diagnostic(options.error); exitCode = options.status; }
          else if (options.names.length) {
            state.frames[state.frames.length - 1] = { kind: 'shopt', script: frame.script, list: frame.list, command: frame.command,
              phase: 'apply', args: frame.args, options, index: 0, status: 0 };
            return { kind: 'before-shell-option', sequence: ++this.#state.sequence, offset: command.offset,
              name: options.names[0]!, action: !options.named || options.change === null ? 'query' : options.change ? 'set' : 'unset' };
          }
        }
        else if (frame.args[0] === "set") {
          const actions = parseSet(frame.args, amount => this.#patternWork(amount));
          if ('error' in actions) { await this.#diagnostic(actions.error); exitCode = 2; }
          else if (actions.length) {
            state.frames[state.frames.length - 1] = { kind: 'set', script: frame.script, list: frame.list, command: frame.command,
              phase: 'apply', args: frame.args, actions, index: 0, status: 0 };
            const next = actions[0]!;
            if (next.kind === 'status') continue;
            return next.kind !== 'positional'
              ? { kind: 'before-shell-option', sequence: ++this.#state.sequence, offset: command.offset, name: next.name, action: next.kind === 'listing' ? 'query' : next.enabled ? 'set' : 'unset' }
              : { kind: 'before-positional-assignment', sequence: ++this.#state.sequence, offset: command.offset, args: [...next.values] };
          }
        }
        else if (frame.args[0] === ":") exitCode = 0;
        else if (frame.args[0] === "break" || frame.args[0] === "continue" || frame.args[0] === "exit" || frame.args[0] === "return" || frame.args[0] === "shift") {
          const result = await this.#control(frame);
          if (typeof result === "number") exitCode = result;
          else { unwind = result; exitCode = result.status; }
        }
        else invoke = true;
        if (invoke) {
          const name = frame.args[frame.exec?.index ?? 0]!;
          const external = frame.exec !== undefined || !this.#builtin(name);
          const definition = typeof name === 'string' ? this.#options.commands.get(name) : undefined;
          if (external && definition) {
            const language = state.exported.includes('LANGUAGE') && !isArrayVariable(state.variables.LANGUAGE) ? readVariable(state.variables, 'LANGUAGE', amount => this.#patternWork(amount), [], this.#task) : '';
            state.messageLanguage = typeof language === 'string' ? language : '';
          }
          if (!definition) {
            const task = this.#state.tasks[this.#taskId];
            implicitFailure = !frame.exec && external && (frame.replacementScope !== undefined || !!task && (processReplacesCommand(this.#program, task, state.frames.length - 1) || functionReplacesCommand(this.#program, task, state.frames.length - 1)));
            if (external) this.#cleanupJobs();
            await this.#diagnostic(joinValues([name, ': command not found\n']));
            if (!frame.exec) this.#childChanged(state, state.frames.length - 1);
            exitCode = 127;
            const target = state.frames.findLastIndex(entry => (entry.kind === 'subshell' || entry.kind === 'substitution') && (entry.phase === 'body' || entry.phase === 'finish') || (entry.kind === 'pipeline' || entry.kind === 'background'));
            if (frame.exec && (!state.execfail || target >= 0)) {
              if (indexValue(name, '/') >= 0) state.exitTrapFired = true;
              unwind = { kind: 'unwind', script: frame.script, list: frame.list, command: frame.command,
              phase: 'before', action: 'exit', status: 127, interrupt: null,
              target };
            }
            delete frame.exec;
          } else if (state.jobControl && !frame.exec && external) {
            const selected = this.#forkJob(frame);
            return { kind: 'foreground-started', sequence: ++this.#state.sequence, offset: command.offset, job: selected };
          } else {
            const id = crypto.randomUUID();
            const env: Record<string, Value> = {};
            for (const key of state.exported) {
              const variable = state.variables[key];
              const value = isArrayVariable(variable) || variable !== undefined && typeof variable === 'object' && !Array.isArray(variable) && ('unassigned' in variable && variable.unassigned || variable.kind === 'random' && variable.value === '' || (variable.kind === 'srandom' || variable.kind === 'epoch-seconds' || variable.kind === 'epoch-realtime') && variable.value === undefined) ? undefined : variable !== undefined && typeof variable === 'object' && !Array.isArray(variable) && (variable.kind === 'random' || variable.kind === 'srandom' || variable.kind === 'seconds' || variable.kind === 'epoch-seconds' || variable.kind === 'epoch-realtime' || variable.kind === 'command' || variable.kind === 'subshell' || variable.kind === 'pid') ? variable.kind === 'pid' ? variable.exported ??= variable.value : variable.value : readVariable(state.variables, key, amount => this.#patternWork(amount), [], this.#task);
              if (value !== undefined) Object.defineProperty(env, key, { value, enumerable: true, writable: true, configurable: true });
            }
            const environment = Object.entries(frame.exec?.clear ? {} : { ...env, ...frame.assignments, ...state.inheritedEnvironment }).filter((entry): entry is [string, Value] => typeof entry[1] === 'string' || Array.isArray(entry[1])).map(([name, value]) => ({ name: variableSpelling(name), value }));
            if (!frame.exec?.clear) for (const { name, body, exported } of state.functions) {
              this.#patternWork(name.length + 12);
              if (!exported) continue;
              const key = joinValues(['BASH_FUNC_', name, '%%']), equals = indexValue(key, '=');
              const value = formatShell({ name: null, body }, this.#program, amount => this.#patternWork(amount));
              environment.push(equals < 0 ? { name: key, value } : { name: sliceValue(key, 0, equals), value: joinValues([sliceValue(key, equals + 1), '=', value]) });
            }
            const fds = { ...state.fds };
            if (external) for (const fd of state.closeOnExec) delete fds[String(fd)];
            frame.phase = 'invoke'; frame.external = external;
            frame.invocation = { id, started: false, checkpoint: { issued: 0, completed: 0, requests: [], handles: [] }, announced: [],
              context: { cwd: state.cwd, umask: state.umask, env: environment, fds } };
            return { kind: 'before-invocation', sequence: ++this.#state.sequence, offset: command.offset, invocation: id };
          }
        }
        state.status = negate && unwind?.action !== "exit" && unwind?.action !== "return" ? Number(exitCode === 0) : exitCode;
        frame.phase = "complete";
        if (implicitFailure) this.#exitReplacedShell(frame);
        else if (unwind) { unwind.status = state.status; state.frames.push(unwind); }
        return this.#completed(frame, false, [exitCode]);
      }
      state.status &= 255;
      this.#eventSource = this.#state.source;
      state.signals = []; state.shellSignals = []; state.childSignals = 0;
      state.jobs = []; state.inheritedJobs = []; state.currentJob = null; state.previousJob = null;
      state.fds = {}; state.closeOnExec = [];
      const released = await this.#collectDescriptors(); if (released !== undefined) return released || undefined;
      if (this.#state.retained.length || Object.keys(this.#state.directories).length) return;
      return { kind: "finished", sequence: this.#state.sequence, exitCode: state.status };

  }

  async #reportTime(frame: Extract<Frame, { kind: 'time' }>): Promise<void> {
    const command = this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!;
    if (command.kind !== 'time') throw new Error('Invalid timing owner');
    const elapsed = frame.elapsed! / 1000;
    let output: Value;
    if (command.portable) output = `real ${elapsed.toFixed(2)}\nuser 0.00\nsys 0.00\n`;
    else {
      const format = readVariable(this.#task.variables, 'TIMEFORMAT', amount => this.#patternWork(amount), this.#task.namerefs, this.#task) ?? '\nreal\t%3lR\nuser\t%3lU\nsys\t%3lS';
      this.#patternWork(format.length + 1); output = formatTime(format, elapsed);
    }
    frame.phase = 'finish';
    if (output.length) await this.#diagnostic(output);
  }

  #debugActive(): boolean {
    const frames = this.#task.frames;
    const exiting = frames.findIndex(entry => entry.kind === 'trap' && entry.signal === 'EXIT');
    for (let index = frames.length - 1; index >= 0; index--) {
      const entry = frames[index]!;
      if (entry.kind === 'trap' && entry.signal === 'DEBUG' || entry.kind === 'unwind' && entry.cleanup?.debug) return true;
      // An explicit subshell resets DEBUG execution except inside EXIT cleanup.
      if (entry.kind === 'subshell' && (entry.phase === 'body' || entry.phase === 'finish') && (exiting === -1 || index < exiting)) return false;
    }
    return false;
  }

  #startDebugTrap(frame: Frame & { command: number }): FrameBoundary | undefined {
    const state = this.#task;
    if (frame.debugged) return;
    if (frame.kind === 'simple') {
      const target = subshellTailScope(this.#program, state.frames, state.frames.indexOf(frame));
      const body = this.#program[frame.script]!;
      if (target !== null && (body.lists.length === 1 && body.lists[0]!.commands.length === 1 || processTrapsAllowReplacement(state.traps))) frame.replacementScope = target;
    }
    const task = this.#state.tasks[this.#taskId];
    if (frame.kind === 'simple' && task) {
      const environment = processTailEnvironment(this.#program, task, state.frames.indexOf(frame));
      if (environment && processTrapsAllowReplacement(environment.traps)) frame.replacement = true;
    }
    const scope = state.frames.findLastIndex(entry => (entry.kind === 'subshell' || entry.kind === 'substitution') && (entry.phase === 'body' || entry.phase === 'finish') || entry.kind === 'pipeline' || entry.kind === 'background');
    const child = state.frames[scope];
    const lastpipe = state.frames.findLast(entry => entry.kind === 'pipeline-join' && entry.last?.phase === 'body');
    if (frame.kind === 'simple' && lastpipe?.kind === 'pipeline-join' && lastpipe.debugged && frame.list === 0 && frame.command === 0) {
      const pipeline = this.#program[lastpipe.script]!.lists[lastpipe.list]!.commands[lastpipe.command]!;
      if (pipeline.kind === 'pipeline' && pipeline.stages.at(-1) === frame.script) { frame.debugged = true; return; }
    }
    if (frame.kind === 'simple' && child?.kind === 'background' && child.debugged && frame.script === child.script && frame.list === child.list && frame.command === child.command) { frame.debugged = true; return; }

    if (frame.kind === 'simple' && child?.kind === 'pipeline' && child.debugged && frame.list === 0 && frame.command === 0) {
      const pipeline = this.#program[child.script]!.lists[child.list]!.commands[child.command]!;
      if (pipeline.kind === 'pipeline' && pipeline.stages[child.index] === frame.script) { frame.debugged = true; return; }
    }
    if (!state.frames.some(entry => entry.kind === 'trap')) {
      const command = this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!;
      const target = frame.kind === 'pipeline-join' && command.kind === 'pipeline'
        ? { script: command.stages[frame.index]!, list: 0, command: 0, observation: true as const }
        : { script: frame.script, list: frame.list, command: frame.command, observation: frame.kind === 'arithmetic-for' ? frame.word : true as const };
      state.currentCommand = formatShell(target, this.#program, amount => this.#patternWork(amount));
      const variable = state.variables.BASH_COMMAND;
      if (variable !== undefined && typeof variable === 'object' && !Array.isArray(variable) && variable.kind === 'command') variable.current = state.currentCommand;
    }
    frame.debugged = true;
    const trap = state.traps.DEBUG;
    if (!trap?.source.length || this.#debugActive()) return;
    state.frames.push({ ...trap, kind: 'trap', signal: 'DEBUG', phase: 'enter', body: null, status: state.status, pipelineStatus: structuredClone(state.variables.PIPESTATUS ?? null) });
    this.#eventSource = this.#source(trap.script);
    return { kind: 'trap-enter', sequence: ++this.#state.sequence, offset: this.#program[trap.script]!.lists[trap.list]!.commands[trap.command]!.offset, signal: 'DEBUG' };
  }

  #syntaxFailure(grammar: boolean, source?: Extract<Frame, { kind: 'source' | 'eval' }>): void {
    const state = this.#task;
    if (source && state.errexit) {
      const tested = this.#errorContext().tested;
      const command = this.#program[source.script]!.lists[source.list]!.commands[source.command]!;
      if (!tested && !(command.negate && !subshellInvertsBody(this.#program, this.#task.frames, source.script))) {
        state.status = 2;
        const target = state.frames.findLastIndex(entry => (entry.kind === 'subshell' || entry.kind === 'substitution') && (entry.phase === 'body' || entry.phase === 'finish') ||
          entry.kind === 'pipeline' || entry.kind === 'background' || entry.kind === 'trap' && entry.signal === 'EXIT');
        state.frames.push({ kind: 'unwind', script: source.script, list: source.list, command: source.command, phase: 'before', action: 'exit', status: 2, target, interrupt: 'syntax' });
        return;
      }
    }
    if (source?.kind === 'source') source.returning = { status: 2, prior: grammar ? 257 : state.status || 2, handled: false };
    state.status = grammar ? 257 : 2;
    const previous = state.variables.PIPESTATUS;
    if (grammar && (previous === undefined || isArrayVariable(previous) && previous.kind === 'indexed' && !previous.unassigned)) {
      this.#patternWork(2);
      Object.defineProperty(state.variables, 'PIPESTATUS', { value: { kind: 'indexed', elements: [['0', '257']] }, enumerable: true, writable: true, configurable: true });
    }
  }

  #startReturnTrap(frame: Extract<Frame, { kind: 'call' | 'source' }>): FrameBoundary | undefined {
    if (frame.kind === 'source') {
      this.#leaveCallStack(frame);
      if (frame.args.length === 0) this.#leaveArgumentStack(frame);
    }
    if (frame.returning?.handled) return;
    const state = this.#task;
    frame.returning ??= { status: state.status, prior: frame.kind === "source" ? frame.emptyStatus ?? state.status : state.status, handled: false };
    state.status = frame.returning.status;
    frame.returning.handled = true;
    const scope = state.frames.findLastIndex(entry => (entry.kind === 'subshell' || entry.kind === 'substitution') && (entry.phase === 'body' || entry.phase === 'finish') || entry.kind === 'pipeline' || entry.kind === 'background');
    const trap = state.traps.RETURN;
    if (!trap?.source.length || state.frames.slice(scope + 1).some(entry => entry.kind === 'trap' && entry.signal === 'RETURN')) return;
    state.frames.push({ ...trap, kind: 'trap', signal: 'RETURN', phase: 'enter', body: null, status: frame.returning.status, pipelineStatus: structuredClone(state.variables.PIPESTATUS ?? null) });
    state.status = frame.returning.prior;
    this.#eventSource = this.#source(trap.script);
    return { kind: 'trap-enter', sequence: ++this.#state.sequence, offset: this.#program[trap.script]!.lists[trap.list]!.commands[trap.command]!.offset, signal: 'RETURN' };
  }

  #errorContext(): { tested: boolean; evaluating: boolean } {
    let tested = false, evaluating = false;
    for (const entry of this.#task.frames) {
      if (entry.kind === 'trap' || entry.kind === 'eval' && entry.callback) { tested = evaluating; continue; }
      // A tested eval/source disables error handling throughout nested execution,
      // including trap handlers which otherwise start a new error context.
      if (entry.kind === 'eval' || entry.kind === 'source') { evaluating ||= tested; continue; }
      if ((entry.kind === 'if' || entry.kind === 'while' || entry.kind === 'until') && entry.phase === 'condition') tested = true;
      if (entry.kind === 'and-or' && entry.command !== 0 &&
        (entry.command < this.#program[entry.script]!.lists[entry.list]!.commands.length || entry.invertedErrexit === true)) tested = true;
    }
    return { tested, evaluating };
  }

  #completed(frame: { kind?: Frame["kind"]; script: number; list: number; command: number; status?: number | null }, redirectFailure = false, statuses?: number[], errorHandled = false): FrameBoundary {
    const state = this.#task;
    const command = this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!;
    if (this.#redirectedChildCommand(frame))
      return { kind: 'after-command', sequence: ++this.#state.sequence, offset: command.offset, exitCode: state.status };
    if (command.kind === 'simple') state.diagnosticName = '';
    else if (command.kind === 'arithmetic-command') state.diagnosticName = '((';
    else if (command.kind === 'conditional') state.diagnosticName = '[[';
    const control = state.frames.at(-1);
    if (frame.kind === "read" && command.kind === "select" && control?.kind === "select" && control.phase === "input") {
      const exitCode = state.status;
      control.phase = exitCode === 0 ? "reply" : "eof";
      state.status = control.status;
      return { kind: 'select-input', sequence: ++this.#state.sequence, offset: command.offset, exitCode };
    }
    if (redirectFailure && command.kind !== 'simple') state.status = 1;
    if (!(control?.kind === 'unwind' && control.interrupt === null && (control.action === 'exit' || control.action === 'return')) &&
      (redirectFailure ? command.kind === 'simple' || command.kind === 'subshell' : ['simple', 'subshell', 'pipeline', 'conditional', 'arithmetic-command'].includes(command.kind))) {
      const list = this.#program[frame.script]!.lists[frame.list]!;
      const negate = command.negate && !subshellInvertsBody(this.#program, this.#task.frames, frame.script) && !(list.background && list.commands.length === 1);
      const previous = state.variables.PIPESTATUS;
      if (previous === undefined || isArrayVariable(previous) && previous.kind === 'indexed' && !previous.unassigned) {
        const values = statuses ?? [redirectFailure ? Number(!(command.kind === 'subshell' && negate)) : frame.status ?? (negate ? Number(state.status === 0) : state.status)];
        this.#patternWork(values.length + 1);
        Object.defineProperty(state.variables, 'PIPESTATUS', { value: { kind: 'indexed', elements: values.map((status, index) => [String(index), String(status)]) }, enumerable: true, writable: true, configurable: true });
      }
    }
    const tested = this.#errorContext().tested;
    const stage = this.#state.tasks[this.#taskId];
    const scope = stage?.frames[stage.scope];
    const pipeline = scope?.kind === 'pipeline' ? this.#program[scope.script]!.lists[scope.list]!.commands[scope.command] : null;
    const stageCommand = pipeline?.kind === 'pipeline' && scope?.kind === 'pipeline' && pipeline.stages[scope.index] === frame.script && frame.list === 0 && frame.command === 0;
    const backgroundCommand = scope?.kind === 'background' && !scope.coprocess && !scope.substitution && scope.script === frame.script && scope.list === frame.list && frame.command === 0 && this.#program[frame.script]!.lists[frame.list]!.commands.length === 1;
    const errorScope = state.frames.findLastIndex(entry => (entry.kind === 'subshell' || entry.kind === 'substitution') && (entry.phase === 'body' || entry.phase === 'finish') || entry.kind === 'pipeline' || entry.kind === 'background');
    const selected = state.frames.findLast(entry => entry.kind === 'and-or' && entry.script === frame.script && entry.list === frame.list && entry.command === frame.command + 1);
    if (!errorHandled && selected?.kind === 'and-or' && selected.errorTrapped && state.traps.ERR?.source.length && !stageCommand && !backgroundCommand && !state.frames.slice(errorScope + 1).some(entry => entry.kind === 'trap' && entry.signal === 'ERR') &&
      state.status !== 0 && !tested && !(command.negate && !subshellInvertsBody(this.#program, this.#task.frames, frame.script)) && state.frames.at(-1)?.kind !== 'unwind' &&
      (redirectFailure || ['simple', 'conditional', 'arithmetic-command', 'subshell', 'pipeline'].includes(command.kind))) {
      const trap = state.traps.ERR;
      this.#eventSource = this.#source(trap.script);
      state.frames.push({ ...trap, kind: 'trap', signal: 'ERR', phase: 'enter', body: null, status: state.status,
        pipelineStatus: structuredClone(state.variables.PIPESTATUS ?? null), failure: { script: frame.script, list: frame.list, command: frame.command, redirectFailure,
          ...(frame.status === undefined ? {} : { status: frame.status }), ...(statuses === undefined ? {} : { statuses }) } });
      return { kind: 'trap-enter', sequence: ++this.#state.sequence, offset: this.#program[trap.script]!.lists[trap.list]!.commands[trap.command]!.offset, signal: 'ERR' };
    }
    if (state.errexit && state.status !== 0 && !tested && !(command.negate && !subshellInvertsBody(this.#program, this.#task.frames, frame.script)) && state.frames.at(-1)?.kind !== "unwind" &&
      (redirectFailure || command.kind === "function" || command.kind === "simple" || command.kind === 'conditional' || command.kind === 'arithmetic-command' || command.kind === "subshell" || command.kind === "pipeline")) {
      const target = state.frames.findLastIndex(entry => (entry.kind === "subshell" || entry.kind === "substitution") && (entry.phase === "body" || entry.phase === "finish") ||
        (entry.kind === "pipeline" || entry.kind === "background") || entry.kind === "trap" && entry.signal === "EXIT");
      let fds = state.fds, saved = state.fds, closeOnExec = state.closeOnExec, savedCloseOnExec = state.closeOnExec, positional = state.positional;
      for (let index = state.frames.length - 1; index > target; index--) {
        const entry = state.frames[index]!;
        if (entry.kind !== 'redirect') continue;
        saved = { ...saved };
        for (const change of entry.undo) {
          const id = entry.saved[String(change.fd)];
          if (id === undefined) delete saved[String(change.fd)]; else saved[String(change.fd)] = id;
          if (change.backup !== null) delete saved[String(change.backup)];
          savedCloseOnExec = savedCloseOnExec.filter(fd => fd !== change.fd && fd !== change.backup);
          if (id !== undefined && entry.savedCloseOnExec.includes(change.fd)) savedCloseOnExec = [...savedCloseOnExec, change.fd];
        }
        const owner = this.#program[entry.script]!.lists[entry.list]!.commands[entry.command]!;
        if (command.kind === 'simple' && owner.kind === 'simple' ||
          (redirectFailure || command.kind === 'subshell') && entry.script === frame.script && entry.list === frame.list && entry.command === frame.command) {
          fds = { ...saved }; closeOnExec = savedCloseOnExec;
          const call = state.frames[index + 1];
          if ((call?.kind === 'call' || call?.kind === 'source') && call.positional !== null) positional = call.positional;
        }
      }
      if (!state.frames.some(entry => entry.kind === 'call')) { fds = saved; closeOnExec = savedCloseOnExec; }
      const destination = state.frames[target];
      const outer = destination?.kind === 'subshell' ? this.#program[destination.script]!.lists[destination.list]!.commands[destination.command] : undefined;
      const status = outer?.kind === 'subshell' && subshellInvertsBody(this.#program, state.frames, outer.body) ? Number(state.status === 0) : state.status;
      const debug = this.#debugActive();
      state.frames.push({ kind: "unwind", script: frame.script, list: frame.list, command: frame.command,
        phase: "before", action: "exit", status, target, interrupt: "errexit",
        cleanup: { phase: state.childSignals ? 'children' : 'unwind', ...(debug ? { debug: true as const } : {}), fds: { ...fds }, closeOnExec: [...closeOnExec], saved: { ...saved }, savedCloseOnExec: [...savedCloseOnExec], positional: [...positional],
          ...(!state.frames.slice(target + 1).some(entry => entry.kind === 'eval' || entry.kind === 'source') ? { calls: [] } : {}) } });
    }
    return { kind: "after-command", sequence: ++this.#state.sequence, offset: command.offset, exitCode: state.status };
  }

  async #control(frame: Extract<Frame, { kind: "simple" }>): Promise<number | Extract<Frame, { kind: "unwind" }>> {
    const state = this.#task;
    let action = frame.args[0] as "break" | "continue" | "exit" | "return" | "shift";
    const args = frame.args.slice(frame.args[1] === "--" ? 2 : 1);
    const loops: number[] = [];
    const child = state.frames.findLastIndex(entry => (entry.kind === "substitution" || entry.kind === "subshell") && (entry.phase === "body" || entry.phase === "finish") || (entry.kind === "pipeline" || entry.kind === "background"));
    let caller = -1;
    let inheritedLoops = true;
    for (let index = state.frames.length - 1; index >= 0; index--) {
      const entry = state.frames[index]!;
      if (entry.kind === "call") { if (caller === -1) caller = index; break; }
      if (entry.kind === "source" && ['start', 'input', 'parse', 'body'].includes(entry.phase) && caller === -1) caller = index;
      if (entry.kind === "subshell" && (entry.phase === "body" || entry.phase === "finish") || (entry.kind === "pipeline" || entry.kind === "background") || entry.kind === "trap" && entry.signal === "EXIT") inheritedLoops = false;
      if (inheritedLoops && ["for", "select", "arithmetic-for", "while", "until"].includes(state.frames[index]!.kind)) loops.push(index);
    }
    const diagnostic = async (message: Value): Promise<void> => {
      await this.#diagnostic(joinValues([frame.args[0]!, ': ', message, '\n']));
    };
    if (frame.args[1] === "--help") {
      await diagnostic(`usage: ${action} [${action === "exit" || action === "return" ? "status" : "n"}]`);
      return 2;
    }
    if (action === "return" && caller === -1) {
      await diagnostic("can only `return' from a function or sourced script");
      return 2;
    }
    if ((action === "break" || action === "continue") && loops.length === 0) {
      await diagnostic("only meaningful in a `for', `while', or `until' loop");
      return 0;
    }
    let status = action === "exit" || action === "return" ? state.status : 0;
    let target = action === "exit" ? -1 : action === "return" ? caller : loops[0]!;
    if (args.length > 0) {
      const argument = typeof args[0] === 'string' ? args[0] : '';
      let start = 0;
      let end = argument.length;
      while (start < end && " \t\n\r\v\f".includes(argument[start]!)) start++;
      while (end > start && " \t\n\r\v\f".includes(argument[end - 1]!)) end--;
      const text = argument.slice(start, end);
      const digits = text[0] === "+" || text[0] === "-" ? text.slice(1) : text;
      const numeric = digits.length > 0 && [...digits].every(character => character >= "0" && character <= "9");
      const value = numeric ? BigInt(text) : 0n;
      if (!numeric || value < -(1n << 63n) || value >= 1n << 63n) {
        await diagnostic(joinValues([args[0]!, ': numeric argument required']));
        if (action === "shift") return 1;
        status = action === "exit" || action === "return" ? 2 : 128;
        if (action !== "return") { action = "exit"; target = -1; }
      } else if (args.length > 1) {
        await diagnostic("too many arguments");
        action = "exit"; target = -1; status = 1;
      } else if (action === "shift") {
        if (value < 0n) { await diagnostic(`${args[0]}: shift count out of range`); return 1; }
        if (value > BigInt(state.positional.length)) return 1;
        state.positional = state.positional.slice(Number(value));
        return 0;
      } else if (action === "exit" || action === "return") status = Number((value % 256n + 256n) % 256n);
      else if (value <= 0n) {
        await diagnostic(`${args[0]}: loop count out of range`);
        action = "break"; target = loops.at(-1)!; status = 1;
      } else target = loops[value > BigInt(loops.length) ? loops.length - 1 : Number(value) - 1]!;
    }
    if (action === "shift") {
      if (state.positional.length === 0) return 1;
      state.positional = state.positional.slice(1);
      return 0;
    }
    if (child > target) target = child;
    const trap = state.frames.findLastIndex(entry => entry.kind === "trap" && entry.signal === "EXIT");
    if (trap > target) target = trap;
    if (action === 'break' || action === 'continue') {
      const owner = state.frames.slice(state.frames.findLastIndex(entry => entry.kind === 'signal' && !entry.shell) + 1)
        .find((entry): entry is Extract<Frame, { kind: 'script' }> => entry.kind === 'script' && entry.loopFlow !== undefined);
      if (owner?.loopFlow && loops.includes(target)) {
        if (action === 'break') owner.loopFlow.breaks = loops.indexOf(target) + 1;
        else owner.loopFlow.continues = loops.indexOf(target) + 1;
        return status;
      }
    }
    if (action === 'return') {
      const destination = state.frames[target];
      const outer = destination?.kind === 'subshell' ? this.#program[destination.script]!.lists[destination.list]!.commands[destination.command] : undefined;
      if (outer?.kind === 'subshell' && subshellInvertsBody(this.#program, state.frames, outer.body)) status = Number(status === 0);
    }
    const handler = state.frames.findLastIndex(entry => entry.kind === "trap");
    const active = state.frames[handler];
    const interrupt = handler > target && active?.kind === "trap" && active.signal !== "EXIT" ? "handler" : null;
    return { kind: "unwind", script: frame.script, list: frame.list, command: frame.command, phase: "before", action, target, status, interrupt, ...(action === "return" ? { returnStatus: state.status } : {}) };
  }

  #integerValue(frame: Frame & { command: number }, name: string, value: Value, base?: Value): Value | null {
    if (frame.integer) {
      const result = frame.integer.value;
      if (result === null) throw new Error('Unfinished integer value');
      delete frame.integer; return result;
    }
    const parent = this.#task.frames.at(-2);
    const global = frame.kind === 'declaration' && frame.visible ? frame.visible.local !== undefined
      : frame.kind === 'declaration' && frame.global || frame.kind === 'array-assignment' && (frame.scope === 'global' || parent && 'compound' in parent && parent.compound !== undefined && (parent.kind === 'export' || parent.kind === 'declaration' && (parent.global || parent.args[0] === 'readonly') || parent.binding?.local !== undefined)) || frame.binding?.local !== undefined ||
        frame.kind === 'for' && this.#task.namerefs.includes(name) && readVariable(this.#task.variables, name, amount => this.#patternWork(amount), [], this.#task) === name;
    if (frame.kind === 'for' && this.#task.namerefs.includes(name) && !global) return base === undefined ? value : joinValues([base, value]);
    const temporary = frame.kind === 'read-target' && parent?.kind === 'read' && Object.hasOwn(parent.assignments, name) ||
      frame.kind === 'word' && frame.prefix && parent?.kind === 'simple' && parent.args.length > 0 ||
      'assignments' in frame && frame.kind !== 'directory-change' && frame.kind !== 'export' && Object.hasOwn(frame.assignments, name) && !(frame.kind === 'printf' && frame.binding?.key !== null || frame.kind === 'printf' && frame.target && (indexValue(frame.target.name, '[') < 0 ? frame.target.name : sliceValue(frame.target.name, 0, indexValue(frame.target.name, '['))) === name) && !(frame.kind === 'declaration' && (frame.local || frame.global));
    const variable = (global ? this.#globalVariables() : this.#task.variables)[name];
    if (!temporary && frame.binding?.key !== undefined && frame.binding.key !== null && variable !== undefined && typeof variable === 'object' && !Array.isArray(variable) && (variable.kind === 'random' || variable.kind === 'srandom' || variable.kind === 'seconds')) {
      sampleDynamic(variable, this.#task); this.#setInteger(name, true, global);
    }
    if (!temporary && variable !== undefined && typeof variable === 'object' && !Array.isArray(variable) && (variable.kind === 'seconds' || variable.kind === 'epoch-seconds' || variable.kind === 'epoch-realtime') &&
      (frame.kind === 'parameter' || frame.kind === 'printf' && frame.target?.name === name && frame.binding?.key === null ||
        frame.binding === undefined && (frame.kind === 'export' || frame.kind === 'read' || frame.kind === 'getopts' || frame.kind === 'declaration' && frame.args[0] === 'readonly' || frame.kind === 'word' && parent?.kind === 'simple'))) return base === undefined ? value : joinValues([base, value]);
    if (!temporary && variable !== undefined && typeof variable === 'object' && !Array.isArray(variable) && variable.kind === 'shell-name') return value;
    if (!temporary && variable !== undefined && typeof variable === 'object' && !Array.isArray(variable) && variable.kind === 'subshell') return base === undefined ? value : joinValues([base, value]);
    const integer = frame.kind === 'declaration' && frame.retaining ? this.#integerAttribute(name, global) : temporary ? frame.kind === 'declaration' && frame.integerSet && !frame.integerUnset : this.#integerAttribute(name, global);
    if (!integer) return base === undefined ? value : joinValues([base, value]);
    frame.integer = { source: value, ...(base === undefined ? {} : { base }), value: null };
    this.#task.frames.push({ kind: 'integer-value', script: frame.script, list: frame.list, command: frame.command, phase: 'enter', prefix: true, evaluation: null });
    return null;
  }

  #integerAttribute(name: string, global = false): boolean {
    const variable = (global ? this.#globalVariables() : this.#task.variables)[name];
    if (variable !== undefined && typeof variable === 'object' && !Array.isArray(variable) && (variable.kind === 'random' || variable.kind === 'srandom' || variable.kind === 'seconds')) return variable.integer !== false;
    const owner = global ? this.#task.frames.find(entry => 'locals' in entry && Object.hasOwn(entry.locals, name)) : undefined;
    return owner && 'locals' in owner ? Object.hasOwn(this.#task.globalWrites, name) ? this.#task.globalWrites[name]!.integer : owner.locals[name]!.integer : this.#task.integers.includes(name);
  }

  #setInteger(name: string, integer: boolean, global = false): void {
    const current = (global ? this.#globalVariables() : this.#task.variables)[name];
    if (current !== undefined && typeof current === 'object' && !Array.isArray(current) && (current.kind === 'random' || current.kind === 'srandom' || current.kind === 'seconds')) { if (integer) delete current.integer; else current.integer = false; }
    if (!integer && current !== undefined && typeof current === 'object' && !Array.isArray(current) && current.kind === 'pid') return;
    const owner = global ? this.#task.frames.find(entry => 'locals' in entry && Object.hasOwn(entry.locals, name)) : undefined;
    if (owner && 'locals' in owner) {
      const previous = Object.hasOwn(this.#task.globalWrites, name) ? this.#task.globalWrites[name]! : owner.locals[name]!;
      Object.defineProperty(this.#task.globalWrites, name, { value: { value: previous.value ?? { kind: 'unset' }, exported: previous.exported, readonly: previous.readonly, traced: previous.traced, caseAttribute: previous.caseAttribute, nameref: previous.nameref, integer }, enumerable: true, writable: true, configurable: true });
    }
    else {
      this.#task.integers = this.#task.integers.filter(entry => entry !== name);
      if (integer) this.#task.integers.push(name);
    }
  }
  #readonlyAttribute(name: string, global = false, local?: number): boolean {
    if (local !== undefined) {
      const saved = this.#task.frames[local];
      if (!saved || !('locals' in saved) || !saved.locals[name]) throw new Error('Invalid readonly reference destination');
      return Object.hasOwn(this.#task.globalWrites, name) ? this.#task.globalWrites[name]!.readonly : saved.locals[name]!.readonly;
    }
    const owner = global ? this.#task.frames.find(entry => 'locals' in entry && Object.hasOwn(entry.locals, name)) : undefined;
    return owner && 'locals' in owner ? Object.hasOwn(this.#task.globalWrites, name) ? this.#task.globalWrites[name]!.readonly : owner.locals[name]!.readonly : this.#task.readonlyVariables.includes(name);
  }

  #setReadonly(name: string, readonly: boolean, global = false): void {
    const owner = global ? this.#task.frames.find(entry => 'locals' in entry && Object.hasOwn(entry.locals, name)) : undefined;
    if (owner && 'locals' in owner) {
      const previous = Object.hasOwn(this.#task.globalWrites, name) ? this.#task.globalWrites[name]! : owner.locals[name]!;
      Object.defineProperty(this.#task.globalWrites, name, { value: { value: previous.value ?? { kind: 'unset' }, exported: previous.exported, integer: previous.integer, nameref: previous.nameref, traced: previous.traced, caseAttribute: previous.caseAttribute, readonly }, enumerable: true, writable: true, configurable: true });
    } else {
      this.#task.readonlyVariables = this.#task.readonlyVariables.filter(entry => entry !== name);
      if (readonly) this.#task.readonlyVariables.push(name);
    }
  }

  #caseAttribute(name: string, global = false): CaseAttribute | null {
    const owner = global ? this.#task.frames.find(entry => 'locals' in entry && Object.hasOwn(entry.locals, name)) : undefined;
    return owner && 'locals' in owner ? Object.hasOwn(this.#task.globalWrites, name) ? this.#task.globalWrites[name]!.caseAttribute : owner.locals[name]!.caseAttribute : Object.hasOwn(this.#task.caseAttributes, name) ? this.#task.caseAttributes[name]! : null;
  }

  #setCase(name: string, caseAttribute: CaseAttribute | null, global = false): void {
    const owner = global ? this.#task.frames.find(entry => 'locals' in entry && Object.hasOwn(entry.locals, name)) : undefined;
    if (owner && 'locals' in owner) {
      const previous = Object.hasOwn(this.#task.globalWrites, name) ? this.#task.globalWrites[name]! : owner.locals[name]!;
      Object.defineProperty(this.#task.globalWrites, name, { value: { value: previous.value ?? { kind: 'unset' }, exported: previous.exported, integer: previous.integer, readonly: previous.readonly, traced: previous.traced, nameref: previous.nameref, caseAttribute }, enumerable: true, writable: true, configurable: true });
    } else {
      this.#task.caseAttributes = { ...this.#task.caseAttributes };
      delete this.#task.caseAttributes[name];
      if (caseAttribute) Object.defineProperty(this.#task.caseAttributes, name, { value: caseAttribute, enumerable: true, writable: true, configurable: true });
    }
  }

  #declarationCase(name: string, set: number, unset: number, global: boolean): void {
    const previous = this.#caseAttribute(name, global);
    const selected = (caseAttributes.indexOf(previous ?? null) | set) & ~unset & ~(set & 1 ? 6 : 0) & ~(set & 2 ? 5 : 0) & ~(set & 4 ? 3 : 0);
    this.#setCase(name, caseAttributes[selected]!, global);
  }

  #setTraced(name: string, traced: boolean, global = false): void {
    const owner = global ? this.#task.frames.find(entry => 'locals' in entry && Object.hasOwn(entry.locals, name)) : undefined;
    if (owner && 'locals' in owner) {
      const previous = Object.hasOwn(this.#task.globalWrites, name) ? this.#task.globalWrites[name]! : owner.locals[name]!;
      Object.defineProperty(this.#task.globalWrites, name, { value: { value: previous.value ?? { kind: 'unset' }, exported: previous.exported, integer: previous.integer, readonly: previous.readonly, nameref: previous.nameref, caseAttribute: previous.caseAttribute, traced }, enumerable: true, writable: true, configurable: true });
    } else {
      this.#task.tracedVariables = this.#task.tracedVariables.filter(entry => entry !== name);
      if (traced) this.#task.tracedVariables.push(name);
    }
  }

  #literalVariable(name: Value): name is string {
    return typeof name === 'string' && !identifier(name) && this.#task.frames.some(frame => 'locals' in frame && Object.hasOwn(frame.locals, name));
  }

  async #binding(frame: Frame & { command: number }, name: string, variables: Variables, global = false): Promise<NonNullable<Frame['binding']> | FrameBoundary | null> {
    if (frame.binding?.ready) return frame.binding;
    const array = frame.kind === 'array-assignment' || frame.kind === 'mapfile' || frame.kind === 'read' && frame.array !== undefined;
    const removal = frame.kind === 'declaration' && frame.namerefUnset && !frame.local && this.#namerefAttribute(name, global)
      ? frame.namerefRemoval ??= { name, applied: false } : undefined;
    let target = this.#namerefAttribute(name, global) ? await this.#resolveNameref(name, variables, global, false, frame.kind !== 'directory-change', undefined, removal) ?? (array ? name : null) : name;
    if (target === null || !array && typeof target === 'string' && target !== name && this.#namerefAttribute(target, global) && readVariable(variables, target, amount => this.#patternWork(amount), [], this.#task) === undefined) return null;
    const parent = this.#task.frames.at(-2);
    const localDeclaration = frame.kind === 'declaration' && frame.local || frame.kind === 'array-assignment' && (frame.scope === 'local' || parent?.kind === 'declaration' && parent.local);
    if (typeof target !== 'string' && (!global && this.#literalVariable(variableKey(target)) || localDeclaration && this.#compileReference(target))) target = variableKey(target);
    if (typeof target === 'string' && (identifier(target) || !global && this.#literalVariable(target) || localDeclaration && this.#compileReference(variableSpelling(target)))) {
      const scalar = target;
      const local = this.#task.namerefs.includes(scalar) ? this.#task.frames.findIndex(entry => 'locals' in entry && Object.hasOwn(entry.locals, scalar) && !entry.locals[scalar]!.nameref) : -1;
      return frame.binding = { ...(local >= 0 ? { local } : {}), name: scalar, target: scalar, reference: null, key: null, arrayKind: null, ready: true, unreadable: false };
    }
    if (frame.kind === 'array-assignment') {
      frame.phase = 'nameref-error'; frame.expression = target;
      const command = this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!;
      return { kind: 'before-array-error', sequence: ++this.#state.sequence, offset: command.offset, name, message: joinValues(['`', target, "': not a valid identifier\n"]) };
    }
    let local = -1, rejectedRoot: Value | null | undefined, literalRoot: string | undefined;
    const attributes = frame.kind === 'declaration' && (frame.arrayKind !== null || frame.caseSet || frame.caseUnset || frame.traceSet || frame.traceUnset || frame.exportSet || frame.exportUnset || frame.integerSet || frame.integerUnset || frame.readonlySet || frame.readonlyUnset || frame.namerefSet || frame.namerefUnset || frame.indexedUnset || frame.associativeUnset);
    const declaration = attributes && frame.kind === 'declaration' && frame.args[0] !== 'readonly' && indexValue(frame.args[frame.index]!, '=') < 0;
    const bracket = indexValue(target, '['), root = sliceValue(target, 0, bracket);
    if (frame.kind !== 'conditional' && frame.kind !== 'descriptor-binding' && (!global || declaration) && bracket > 0 && typeof root === 'string' && identifier(root) &&
      this.#namerefAttribute(root, global) && (declaration || this.#task.frames.some(entry => 'locals' in entry && entry.locals[name]?.declared))) {
      const selected = await this.#resolveNameref(root, variables, global, false, frame.kind !== 'declaration');
      if (typeof selected === 'string' && identifier(selected)) {
        target = joinValues([selected, sliceValue(target, bracket)]);
        if (this.#task.namerefs.includes(selected)) local = this.#task.frames.findIndex(entry => 'locals' in entry && Object.hasOwn(entry.locals, selected) && !entry.locals[selected]!.nameref);
        if (frame.kind === 'declaration' && frame.args[0] !== 'readonly' && local >= 0) return null;
      } else if (selected !== null && this.#literalVariable(selected)) {
        literalRoot = selected;
      } else {
        if (frame.kind === 'declaration' && (selected === null || frame.args[0] !== 'readonly' || indexValue(frame.args[frame.index]!, '=') < 0)) return null;
        rejectedRoot = selected;
      }
    }
    const reference = this.#compileReference(target);
    if (!reference) {
      const builtin = frame.kind === 'declaration' ? frame.args[0]! : ['export', 'read', 'printf', 'getopts'].includes(frame.kind) ? frame.kind : '';
      const argument = frame.kind === 'declaration' ? frame.args[frame.index]! : '';
      const equals = indexValue(argument, '=');
      const label = frame.kind === 'declaration' && builtin !== 'readonly' && equals >= 0 ? joinValues([target, sliceValue(argument, equals > 0 && sliceValue(argument, equals - 1, equals) === '+' ? equals - 1 : equals)]) : target;
      const message = joinValues([builtin ? builtin + ': ' : '', '`', label, "': not a valid identifier\n"]);
      if (frame.kind === 'export' && frame.remove && indexValue(frame.args[frame.index]!, '=') < 0) return null;
      await this.#diagnostic(message);
      if (frame.kind === 'export' && indexValue(frame.args[frame.index]!, '=') >= 0 || builtin === 'readonly' && equals >= 0) await this.#diagnostic(message);
      if ('status' in frame && (frame.kind !== 'declaration' || equals >= 0)) frame.status = 1;
      return null;
    }
    if (removal && !removal.applied) { this.#setNameref(removal.name, false, global); removal.applied = true; }
    const subscript = sliceValue(target, reference.name.length + 1, -1);
    if (literalRoot !== undefined) reference.name = literalRoot;
    if (frame.kind !== 'conditional' && frame.kind !== 'redirect' && frame.kind !== 'simple' && (frame.kind !== 'select' || frame.phase === 'assign') &&
      (frame.kind !== 'export' && !(frame.kind === 'declaration' && frame.args[0] === 'readonly') || indexValue(frame.args[frame.index]!, '=') >= 0) && rejectedRoot === undefined && local < 0 && this.#namerefAttribute(reference.name, global) &&
      !(frame.kind === 'descriptor-binding' && this.#task.frames.some(entry => 'locals' in entry && entry.locals[name]?.declared))) {
      await this.#diagnostic(`warning: ${reference.name}: removing nameref attribute\n`);
      this.#setNameref(reference.name, false, global);
      if (global) this.#writeGlobal(reference.name, { kind: 'unset' });
      else this.#writeVariable(this.#task.variables, reference.name, { kind: 'unset' }, amount => this.#patternWork(amount));
      if (variables !== this.#task.variables) this.#writeVariable(variables, reference.name, { kind: 'unset' }, amount => this.#patternWork(amount));
    }
    if (frame.kind === 'declaration') {
      const assigning = indexValue(frame.args[frame.index]!, '=') >= 0, builtin = valueString(frame.args[0]!);
      const current = variables[reference.name];
      const arrayKind = builtin === 'readonly' && frame.indexedSet ? 'indexed' : frame.arrayKind;
      let failed = false;
      if (assigning && this.#readonlyAttribute(reference.name, global)) {
        await this.#diagnostic(`${builtin !== 'readonly' || arrayKind ? builtin + ': ' : ''}${reference.name}: readonly variable\n`); frame.status = 1; failed = true;
      } else if ((assigning || builtin !== 'readonly') && arrayKind && isArrayVariable(current) && current.kind !== arrayKind) {
        await this.#diagnostic(`${builtin}: ${reference.name}: cannot convert ${current.kind} to ${arrayKind} array\n`); frame.status = 1; failed = true;
      }
      if (failed || builtin === 'readonly' && !assigning) {
        if (builtin === 'readonly') await this.#diagnostic(joinValues(['readonly: `', target, "': not a valid identifier\n"]));
        return null;
      }
      const kind = arrayKind ?? (isArrayVariable(current) ? current.kind : 'indexed');
      const bare = !assigning && !attributes;
      if (builtin !== 'readonly' || arrayKind) {
        if (!isArrayVariable(current) || bare) {
          const value: Variable = { kind, elements: bare ? [] : orderedElements(current, amount => this.#patternWork(amount), this.#task),
            ...(!assigning && (bare || current === undefined) ? { unassigned: true } : {}), ...(kind === 'associative' && current !== undefined ? { buckets: 128 } : {}) };
          if (global) this.#writeGlobal(reference.name, value);
          else this.#writeVariable(variables, reference.name, value, amount => this.#patternWork(amount));
        }
        if (builtin === 'readonly') this.#setReadonly(reference.name, true, global);
      }
      if (!assigning) return frame.binding = { name: reference.name, target: reference.name, reference: null, key: null, arrayKind: null, ready: true, unreadable: false };
    }
    if (frame.kind === 'export') {
      const assigning = indexValue(frame.args[frame.index]!, '=') >= 0;
      const arrayKind = frame.indexedSet ? 'indexed' : frame.arrayKind, current = variables[reference.name];
      let failed = false;
      if (assigning && this.#readonlyAttribute(reference.name, global)) {
        await this.#diagnostic(`${arrayKind ? 'export: ' : ''}${reference.name}: readonly variable\n`); frame.status = 1; failed = true;
      } else if (assigning && arrayKind && isArrayVariable(current) && current.kind !== arrayKind) {
        await this.#diagnostic(`export: ${reference.name}: cannot convert ${current.kind} to ${arrayKind} array\n`); frame.status = 1; failed = true;
      } else if (assigning) {
        if (arrayKind && !isArrayVariable(current)) this.#writeVariable(variables, reference.name,
          { kind: arrayKind, elements: orderedElements(current, amount => this.#patternWork(amount), this.#task) }, amount => this.#patternWork(amount));
        if (arrayKind && !frame.remove && !this.#task.exported.includes(reference.name)) this.#task.exported.push(reference.name);
      }
      if (!assigning || failed) {
        if (!frame.remove) await this.#diagnostic(joinValues(['export: `', target, "': not a valid identifier\n"]));
        return null;
      }
    }
    if (frame.kind === 'descriptor-binding') {
      if (this.#task.frames.some(entry => 'locals' in entry && entry.locals[name]?.declared)) {
        this.#task.frames[this.#task.frames.length - 1] = { kind: 'descriptor-target', script: frame.script, list: frame.list, command: frame.command,
          ...reference, descriptorReference: target, phase: 'expand', prefix: false, fd: frame.fd, expression: '', key: null, arrayKind: null, evaluation: null };
        const command = this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!;
        return { kind: 'before-arithmetic-reference', sequence: ++this.#state.sequence, offset: command.offset, name: reference.name, subscript };
      }
    }
    frame.binding = { ...reference, ...(local >= 0 ? { local } : {}), target, key: null, arrayKind: null, ready: false, unreadable: false };
    const prefix = 'prefix' in frame && frame.prefix;
    this.#task.frames.push({ kind: 'binding-reference', script: frame.script, list: frame.list, command: frame.command, phase: 'expand',
      ...reference, ...(frame.kind === 'read' && typeof root === 'string' && identifier(root) ? { readRoot: root } : {}), ...(rejectedRoot === undefined ? {} : { rejectedRoot }), subscript, prefix, expression: '', key: null, arrayKind: null, unreadable: false, evaluation: null });
    const command = this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!;
    return { kind: 'before-arithmetic-reference', sequence: ++this.#state.sequence, offset: command.offset, name: reference.name, subscript };
  }

  #unboundStatus(): number {
    return this.#task.errexit && !this.#errorContext().evaluating || this.#task.frames.some(frame => {
      if ((frame.kind === 'declaration' || frame.kind === 'export') && frame.phase === 'compound') return true;
      if ((frame.kind === 'subshell' && !frame.redirecting && !frame.externalRedirection || frame.kind === 'substitution') && (frame.phase === 'body' || frame.phase === 'finish')) return true;
      if (frame.kind !== 'pipeline' && frame.kind !== 'background') return false;
      if (frame.kind === 'background' && (frame.substitution || !frame.foreground && this.#program[frame.script]!.lists[frame.list]!.commands.length > 1)) return true;
      const command = this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!;
      return frame.kind === 'pipeline' && command.kind === 'pipeline'
        ? this.#program[command.stages[frame.index]!]!.lists[0]?.commands[0]?.kind !== 'simple'
        : command.kind !== 'simple';
    }) ? 1 : 127;
  }

  async #resolveNameref(name: string, variables: Variables, global = false, raw = false, initialize = false, arithmeticWarnings?: string[], removal?: { name: string; applied: boolean }): Promise<Value | null> {
    const visited = new Set<string>(), origin = name;
    while (this.#namerefAttribute(name, global)) {
      this.#patternWork(name.length + 1);
      if (visited.has(name)) {
        const descriptor = this.#task.frames.at(-1);
        if (descriptor?.kind === 'descriptor-binding' || descriptor?.kind === 'descriptor-target') {
          if (origin === name && descriptor.kind === 'descriptor-target' && descriptor.phase === 'expand') descriptor.descriptorCircular = 'warn';
          else if (origin === name) await this.#diagnostic(`warning: ${name}: circular name reference\nwarning: ${name}: circular name reference\n`);
        } else if (!arithmeticWarnings || origin === name) {
          await this.#diagnostic(`warning: ${name}: circular name reference\n`);
          arithmeticWarnings?.push(name);
          if (origin !== name) { await this.#diagnostic(`warning: ${origin}: circular name reference\n`); arithmeticWarnings?.push(origin); }
        }
        const local = !global && this.#task.frames.find(entry => 'locals' in entry && Object.hasOwn(entry.locals, name) &&
          (raw || !entry.locals[name]!.nameref || entry.locals[name]!.value !== name));
        if (!local || !('locals' in local)) return null;
        const value = Object.hasOwn(this.#task.globalWrites, name) ? this.#task.globalWrites[name]!.value : local.locals[name]!.value;
        if (value === null && !initialize) return null;
        if (raw || !local.locals[name]!.nameref) return name;
        const target = readVariable({ [name]: value ?? { kind: 'unset' } }, name, amount => this.#patternWork(amount), [], this.#task);
        if (target === undefined || typeof target === 'string' && visited.has(target)) return null;
        if (typeof target !== 'string' || !identifier(target)) return !global && this.#literalVariable(variableKey(target)) ? variableKey(target) : target;
        name = target; continue;
      }
      visited.add(name);
      if (removal && !removal.applied) removal.name = name;
      const target = readVariable(variables, name, amount => this.#patternWork(amount), [], this.#task);
      if (target === undefined) return initialize ? name : arithmeticWarnings ? '' : null;
      if (typeof target !== 'string' || !identifier(target)) return !global && this.#literalVariable(variableKey(target)) ? variableKey(target) : target;
      name = target;
    }
    return name;
  }

  #namerefAttribute(name: string, global = false): boolean {
    const owner = global ? this.#task.frames.find(entry => 'locals' in entry && Object.hasOwn(entry.locals, name)) : undefined;
    return owner && 'locals' in owner ? Object.hasOwn(this.#task.globalWrites, name) ? this.#task.globalWrites[name]!.nameref : owner.locals[name]!.nameref : this.#task.namerefs.includes(name);
  }

  #setNameref(name: string, nameref: boolean, global = false): void {
    const owner = global ? this.#task.frames.find(entry => 'locals' in entry && Object.hasOwn(entry.locals, name)) : undefined;
    if (owner && 'locals' in owner) {
      const previous = Object.hasOwn(this.#task.globalWrites, name) ? this.#task.globalWrites[name]! : owner.locals[name]!;
      Object.defineProperty(this.#task.globalWrites, name, { value: { value: previous.value ?? { kind: 'unset' }, exported: previous.exported, integer: previous.integer, readonly: previous.readonly, traced: previous.traced, caseAttribute: previous.caseAttribute, nameref }, enumerable: true, writable: true, configurable: true });
    } else {
      this.#task.namerefs = this.#task.namerefs.filter(entry => entry !== name);
      if (nameref) this.#task.namerefs.push(name);
    }
  }

  async #invalidName(frame: Frame & { command: number }, value?: Value): Promise<void> {
    const state = this.#task;
    const declaration = frame.kind === 'array-assignment' && frame.scope !== undefined ? state.frames.at(state.frames.at(-1) === frame ? -2 : -1) : undefined;
    if (value !== undefined) {
      const message = joinValues(['`', value, "': not a valid identifier\n"]);
      await this.#diagnostic(message);
      if (frame.kind === 'array-assignment' && frame.arrayKind === null && declaration?.kind === 'simple' && declaration.args[0] !== 'readonly') await this.#diagnostic(message);
    }
    const target = state.frames.findLastIndex(entry => (entry.kind === 'substitution' || entry.kind === 'subshell') && (entry.phase === 'body' || entry.phase === 'finish') || entry.kind === 'pipeline' || entry.kind === 'background' || entry.kind === 'trap' && entry.signal === 'EXIT');
    const owner = state.frames[target];
    state.status = frame.kind === 'array-assignment' && (frame.arrayKind !== null || declaration?.kind === 'simple' && declaration.args[0] === 'readonly') && frame.scope !== undefined && (owner?.kind === 'subshell' || owner?.kind === 'background') ? 4 : 1;
    state.frames.push({ kind: 'unwind', script: frame.script, list: frame.list, command: frame.command, phase: 'before', action: 'exit', status: state.status, target, interrupt: frame.kind === 'parameter' ? 'parameter' : 'nameref' });
  }

  async #readonlyExit(frame: Frame & { command: number }, name: string): Promise<void> {
    await this.#diagnostic(joinValues([variableSpelling(name), ': readonly variable\n']));
    const state = this.#task;
    const owner = this.#arithmeticOwner(frame);
    if (owner.kind === 'simple' && owner.args.length === 0) for (const [assigned, value] of Object.entries(owner.assignments)) {
      if (assigned === name || state.readonlyVariables.includes(assigned)) break;
      this.#writeVariable(state.variables, assigned, value, amount => this.#patternWork(amount));
    }
    let target = state.frames.findLastIndex(entry => (entry.kind === 'substitution' || entry.kind === 'subshell') && (entry.phase === 'body' || entry.phase === 'finish') || entry.kind === 'pipeline' || entry.kind === 'background' || entry.kind === 'trap' && entry.signal === 'EXIT');
    let action: 'exit' | 'discard' = 'exit';
    if (target < 0 && (!state.errexit || this.#errorContext().evaluating) && state.frames.some(entry => entry.kind === 'trap' && entry.phase === 'body')) {
      target = state.frames.findLastIndex(entry => (entry.kind === 'eval' || entry.kind === 'source' || entry.kind === 'trap') && entry.phase === 'body') + 1;
      action = 'discard';
    }
    state.status = 1;
    state.frames.push({ kind: 'unwind', script: frame.script, list: frame.list, command: frame.command, phase: 'before', action, status: 1, target, interrupt: 'readonly', ...('reference' in frame && frame.reference !== undefined && frame.reference !== null ? { reference: frame.reference } : {}) });
  }

  #syncGlobIgnore(): void {
    const state = this.#task;
    const value = readVariable(state.variables, 'GLOBIGNORE', amount => this.#patternWork(amount), state.namerefs, this.#task);
    state.globignore = globIgnorePatterns(value ?? '', amount => this.#patternWork(amount), state.extglob);
    if (value === undefined) state.dotglob = false;
    else if (value.length) state.dotglob = true;
  }

  #syncGetopts(): void {
    const index = getoptsIndex(readVariable(this.#task.variables, 'OPTIND', amount => this.#patternWork(amount), [], this.#task), amount => this.#patternWork(amount));
    this.#task.getopts = index <= 1 ? { index: 0, active: null } : { ...this.#task.getopts, index };
  }

  #writeVariable(variables: Variables, name: string, value: Variable, work: (amount: number) => void): void {
    const active = this.#task.frames.at(-1);
    const local = active?.kind === 'declaration' && active.visible?.name === name ? active.visible.local : active?.binding?.name === name ? active.binding.local : active?.kind === 'simple' ? active.assignmentTargets?.findLast(target => target.name === name)?.local : undefined;
    const parent = this.#task.frames.at(-2);
    const temporary = active?.kind === 'word' && active.prefix && parent?.kind === 'simple' && parent.args.length > 0;
    const declaration = active?.kind === 'declaration' && !active.local && !active.global && variables === active.assignments ? active : undefined;
    const selectedCase = declaration ? declaration.caseSet & ~declaration.caseUnset & ~(declaration.caseSet & 1 ? 6 : 0) & ~(declaration.caseSet & 2 ? 5 : 0) & ~(declaration.caseSet & 4 ? 3 : 0) : 0;
    const attribute = temporary ? null : declaration ? selectedCase === 1 ? 'l' : selectedCase === 2 ? 'u' : selectedCase === 4 ? 'c' : null : this.#caseAttribute(name, local !== undefined || active?.kind === 'declaration' && active.global || active?.kind === 'array-assignment' && (active.scope === 'global' || parent && 'compound' in parent && parent.compound !== undefined && (parent.kind === 'export' || parent.kind === 'declaration' && (parent.global || parent.args[0] === 'readonly') || parent.binding?.local !== undefined)));
    if (attribute && (typeof value === 'string' || Array.isArray(value))) {
      const locale = readVariable(this.#task.variables, 'LC_ALL', work, this.#task.namerefs, this.#task) || readVariable(this.#task.variables, 'LC_CTYPE', work, this.#task.namerefs, this.#task) || readVariable(this.#task.variables, 'LANG', work, this.#task.namerefs, this.#task);
      if (attribute.includes('c')) value = transformParameter(value, '@L', locale !== 'C' && locale !== 'POSIX', work);
      value = transformParameter(value, attribute.includes('c') ? '@u' : attribute.includes('u') ? '@U' : '@L', locale !== 'C' && locale !== 'POSIX', work);
    }
    const previous = variables[name];
    if (isArrayVariable(value) && previous !== undefined && typeof previous === 'object' && !Array.isArray(previous) && (previous.kind === 'random' || previous.kind === 'srandom' || previous.kind === 'seconds')) {
      sampleDynamic(previous, this.#task); sampleDynamic(previous, this.#task);
      this.#setInteger(name, true, local !== undefined || active?.kind === 'declaration' && active.global || active?.kind === 'array-assignment' && (active.scope === 'global' || parent && 'compound' in parent && parent.compound !== undefined && (parent.kind === 'export' || parent.kind === 'declaration' && (parent.global || parent.args[0] === 'readonly') || parent.binding?.local !== undefined)));
    }
    if (variables === this.#task.variables && local !== undefined) {
      const owner = this.#task.frames[local];
      if (!owner || !('locals' in owner) || !owner.locals[name]) throw new Error('Invalid local reference destination');
      const values = { [name]: Object.hasOwn(this.#task.globalWrites, name) ? this.#task.globalWrites[name]!.value : owner.locals[name]!.value ?? { kind: 'unset' as const } };
      writeVariable(values, name, value, work, this.#task); this.#writeGlobal(name, values[name]!);
      return;
    }
    const invisible = active?.kind === 'parameter' && previous !== undefined && typeof previous === 'object' && !Array.isArray(previous) && (previous.kind === 'random' || (previous.kind === 'seconds' || previous.kind === 'epoch-seconds' || previous.kind === 'epoch-realtime')) && previous.unassigned;
    writeVariable(variables, name, value, work, this.#task);
    if (invisible) previous.unassigned = true;
    const selected = variables[name];
    if (variables === this.#task.variables && selected !== undefined && typeof selected === 'object' && !Array.isArray(selected) && selected.kind === 'shell-name') this.#task.argv0 = selected.value;
    if (variables === this.#task.variables && selected !== undefined && typeof selected === 'object' && !Array.isArray(selected) && selected.kind === 'subshell') this.#task.subshellLevel = selected.level;
    if (active?.kind === 'getopts' || active?.kind === 'mapfile' || active?.kind === 'read-target' || active?.kind === 'read' && active.array !== undefined) return;
    if (name === 'OPTIND' && variables === this.#task.variables) this.#syncGetopts();
    if (name === 'GLOBIGNORE' && variables === this.#task.variables && active?.kind !== 'wait') this.#syncGlobIgnore();
  }

  #writeElement(variables: Variables, name: string, key: Value, value: Value, kind: 'indexed' | 'associative', work: (amount: number) => void): void {
    const active = this.#task.frames.at(-1), local = active?.kind === 'declaration' && active.visible?.name === name ? active.visible.local : active?.binding?.name === name ? active.binding.local : undefined;
    const parent = this.#task.frames.at(-2);
    const temporary = active?.kind === 'word' && active.prefix && parent?.kind === 'simple' && parent.args.length > 0;
    const declaration = active?.kind === 'declaration' && !active.local && !active.global && variables === active.assignments ? active : undefined;
    const selectedCase = declaration ? declaration.caseSet & ~declaration.caseUnset & ~(declaration.caseSet & 1 ? 6 : 0) & ~(declaration.caseSet & 2 ? 5 : 0) & ~(declaration.caseSet & 4 ? 3 : 0) : 0;
    const attribute = temporary ? null : declaration ? selectedCase === 1 ? 'l' : selectedCase === 2 ? 'u' : selectedCase === 4 ? 'c' : null : this.#caseAttribute(name, active?.kind === 'declaration' && active.visible ? local !== undefined : local !== undefined || active?.kind === 'declaration' && active.global || active?.kind === 'array-assignment' && (active.scope === 'global' || parent && 'compound' in parent && parent.compound !== undefined && (parent.kind === 'export' || parent.kind === 'declaration' && (parent.global || parent.args[0] === 'readonly') || parent.binding?.local !== undefined)));
    if (attribute) {
      const locale = readVariable(this.#task.variables, 'LC_ALL', work, this.#task.namerefs, this.#task) || readVariable(this.#task.variables, 'LC_CTYPE', work, this.#task.namerefs, this.#task) || readVariable(this.#task.variables, 'LANG', work, this.#task.namerefs, this.#task);
      if (attribute.includes('c')) value = transformParameter(value, '@L', locale !== 'C' && locale !== 'POSIX', work);
      value = transformParameter(value, attribute.includes('c') ? '@u' : attribute.includes('u') ? '@U' : '@L', locale !== 'C' && locale !== 'POSIX', work);
    }
    if (variables === this.#task.variables && local !== undefined) {
      const owner = this.#task.frames[local];
      if (!owner || !('locals' in owner) || !owner.locals[name]) throw new Error('Invalid local reference destination');
      const values = { [name]: Object.hasOwn(this.#task.globalWrites, name) ? this.#task.globalWrites[name]!.value : owner.locals[name]!.value ?? { kind: 'unset' as const } };
      writeElement(values, name, key, value, kind, work, this.#task);
      this.#writeVariable(variables, name, values[name]!, work); return;
    }
    writeElement(variables, name, key, value, kind, work, this.#task);
    if (active?.kind === 'getopts' || active?.kind === 'mapfile' || active?.kind === 'read-target' || active?.kind === 'read' && active.array !== undefined) return;
    if (name === 'OPTIND' && variables === this.#task.variables && key === '0') this.#syncGetopts();
    if (name === 'GLOBIGNORE' && variables === this.#task.variables && this.#task.frames.at(-1)?.kind !== 'wait-target') this.#syncGlobIgnore();
  }

  #saveLocal(frame: Extract<Frame, { kind: "call" | "eval" | "source" | "substitution" | "subshell" | "pipeline" | "background" | "mapfile" }>, name: string): void {
    if (Object.hasOwn(frame.locals, name)) return;
    const state = this.#task;
    Object.defineProperty(frame.locals, name, { value: {
      value: Object.hasOwn(state.variables, name) ? state.variables[name]! : null,
      exported: state.exported.includes(name), integer: this.#integerAttribute(name), readonly: state.readonlyVariables.includes(name), traced: state.tracedVariables.includes(name), caseAttribute: this.#caseAttribute(name), nameref: state.namerefs.includes(name),
      ...(name === 'OPTIND' ? { getopts: structuredClone(state.getopts) } : {}),
    }, enumerable: true, writable: true, configurable: true });
    const value = state.variables[name];
    if (value !== undefined && typeof value === 'object' && !Array.isArray(value) && (value.kind === 'random' || value.kind === 'srandom' || value.kind === 'seconds' || value.kind === 'epoch-seconds' || value.kind === 'epoch-realtime' || value.kind === 'shell-name' || value.kind === 'command' || value.kind === 'line' || value.kind === 'subshell' || value.kind === 'pid')) delete state.variables[name];
  }

  #localOptionScope(): Extract<Frame, { kind: 'call' | 'subshell' | 'substitution' | 'pipeline' | 'background' }> | undefined {
    for (let index = this.#task.frames.length - 1; index >= 0; index--) {
      const frame = this.#task.frames[index]!;
      if (frame.kind === 'call' && frame.phase !== 'enter' ||
        (frame.kind === 'subshell' || frame.kind === 'substitution') && (frame.phase === 'body' || frame.phase === 'finish') || frame.kind === 'pipeline' || frame.kind === 'background') return frame;
    }
  }

  #inheritedLocals(end: number): Record<string, { value: Variable | null; exported: boolean; declared?: true; getopts?: GetoptsState; integer: boolean; readonly: boolean; traced: boolean; caseAttribute: CaseAttribute | null; nameref: boolean }> {
    let locals: Record<string, { value: Variable | null; exported: boolean; declared?: true; getopts?: GetoptsState; integer: boolean; readonly: boolean; traced: boolean; caseAttribute: CaseAttribute | null; nameref: boolean }> = {};
    for (let index = end; index >= 0; index--) {
      const frame = this.#task.frames[index]!;
      if (frame.kind === "eval" || frame.kind === "source" || frame.kind === "mapfile") locals = { ...frame.locals, ...locals };
      else if (frame.kind === "call" || (frame.kind === "substitution" || frame.kind === "subshell") && (frame.phase === "body" || frame.phase === "finish") || frame.kind === "pipeline" || frame.kind === "background") return { ...frame.locals, ...locals };
    }
    return locals;
  }

  #globalVariables(): Variables {
    const state = this.#task, variables = { ...state.variables };
    for (let index = state.frames.length - 1; index >= 0; index--) {
      const frame = state.frames[index]!;
      if (!('locals' in frame)) continue;
      for (const [name, previous] of Object.entries(frame.locals)) {
        this.#patternWork(name.length + 1);
        if (previous.value === null) delete variables[name];
        else Object.defineProperty(variables, name, { value: previous.value, enumerable: true, writable: true, configurable: true });
      }
    }
    for (const [name, saved] of Object.entries(state.globalWrites)) Object.defineProperty(variables, name, { value: saved.value, enumerable: true, writable: true, configurable: true });
    for (const name of ['RANDOM', 'SRANDOM', 'SECONDS', 'EPOCHSECONDS', 'EPOCHREALTIME']) {
      const random = variables[name];
      if (random !== undefined && typeof random === 'object' && !Array.isArray(random) && (random.kind === 'random' || random.kind === 'srandom' || (random.kind === 'seconds' || random.kind === 'epoch-seconds' || random.kind === 'epoch-realtime')) && !Object.hasOwn(state.globalWrites, name)) {
        const owner = state.frames.find(frame => 'locals' in frame && Object.hasOwn(frame.locals, name));
        if (owner && 'locals' in owner) {
          // A synchronous child shares inherited local frames, but owns its global writes.
          const saved = owner.locals[name]!;
          state.globalWrites[name] = { value: { ...random }, exported: saved.exported, integer: saved.integer, readonly: saved.readonly, traced: saved.traced, caseAttribute: saved.caseAttribute, nameref: saved.nameref };
          variables[name] = state.globalWrites[name]!.value;
        }
      }
    }
    const currentCommand = variables.BASH_COMMAND;
    const shellName = variables.BASH_ARGV0;
    if (shellName !== undefined && typeof shellName === 'object' && !Array.isArray(shellName) && shellName.kind === 'shell-name') variables.BASH_ARGV0 = { ...shellName, value: state.argv0 };
    if (currentCommand !== undefined && typeof currentCommand === 'object' && !Array.isArray(currentCommand) && currentCommand.kind === 'command') variables.BASH_COMMAND = { ...currentCommand, current: state.currentCommand };
    const lineNumber = variables.LINENO, frame = state.frames.at(-1);
    if (lineNumber !== undefined && typeof lineNumber === 'object' && !Array.isArray(lineNumber) && lineNumber.kind === 'line' && frame && 'command' in frame)
      variables.LINENO = { ...lineNumber, value: String(this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!.line) };
    const process = variables.BASHPID;
    if (process !== undefined && typeof process === 'object' && !Array.isArray(process) && process.kind === 'pid') variables.BASHPID = { ...process, pid: state.processId };
    const subshell = variables.BASH_SUBSHELL;
    if (subshell !== undefined && typeof subshell === 'object' && !Array.isArray(subshell) && subshell.kind === 'subshell') variables.BASH_SUBSHELL = { ...subshell, level: state.subshellLevel };
    return variables;
  }

  #writeGlobal(name: string, value: Variable, exported?: boolean): void {
    const state = this.#task;
    if (typeof value === 'object' && !Array.isArray(value) && value.kind === 'shell-name') state.argv0 = value.value;
    if (typeof value === 'object' && !Array.isArray(value) && value.kind === 'subshell') state.subshellLevel = value.level;
    const owner = state.frames.find(frame => 'locals' in frame && Object.hasOwn(frame.locals, name));
    if (owner && 'locals' in owner) {
      exported ??= Object.hasOwn(state.globalWrites, name) ? state.globalWrites[name]!.exported : owner.locals[name]!.exported;
      Object.defineProperty(state.globalWrites, name, { value: { value, exported, caseAttribute: this.#caseAttribute(name, true), traced: Object.hasOwn(state.globalWrites, name) ? state.globalWrites[name]!.traced : owner.locals[name]!.traced, integer: this.#integerAttribute(name, true), readonly: this.#readonlyAttribute(name, true), nameref: this.#namerefAttribute(name, true) }, enumerable: true, writable: true, configurable: true });
    } else {
      Object.defineProperty(state.variables, name, { value, enumerable: true, writable: true, configurable: true });
      if (exported !== undefined) {
        state.exported = state.exported.filter(key => key !== name);
        if (exported) state.exported.push(name);
      }
    }
  }

  #autoexport(name: string): void {
    const state = this.#task;
    if (!state.allexport) return;
    const active = state.frames.at(-1);
    const variable = state.variables[name];
    if (variable !== undefined && typeof variable === 'object' && !Array.isArray(variable) && (variable.kind === 'random' || variable.kind === 'seconds' || variable.kind === 'epoch-seconds' || variable.kind === 'epoch-realtime' || variable.kind === 'shell-name' || variable.kind === 'command' || variable.kind === 'line' || variable.kind === 'subshell' || variable.kind === 'pid') && (active?.kind !== 'declaration' || active.args[0] === 'readonly')) return;
    const local = active?.binding?.name === name ? active.binding.local : active?.kind === 'simple' ? active.assignmentTargets?.findLast(target => target.name === name)?.local : undefined;
    if (local !== undefined) {
      const value = this.#globalVariables()[name] ?? { kind: 'unset' as const };
      if (!isArrayVariable(value)) this.#writeGlobal(name, value, true);
    } else if (!state.exported.includes(name)) state.exported.push(name);
  }

  #declarationExport(frame: Extract<Frame, { kind: 'declaration' }>, name: string): void {
    if (!frame.exportSet && !frame.exportUnset) return;
    const state = this.#task, exported = frame.exportSet && !frame.exportUnset;
    if (frame.global) this.#writeGlobal(name, this.#globalVariables()[name]!, exported);
    else if (frame.local || frame.exportSet || !Object.hasOwn(frame.assignments, name)) {
      if (!frame.local && frame.exportUnset && Object.hasOwn(frame.assignments, name)) return;
      state.exported = state.exported.filter(key => key !== name);
      if (exported) state.exported.push(name);
    }
  }

  #patternWork(amount: number): void {
    if (amount > this.#state.limits.maxPatternSteps! - this.#state.patternSteps) throw new Error("Pattern work limit exceeded");
    this.#state.patternSteps += amount;
  }

  #globRetain(path: Value): void {
    const bytes = valueBytes(path).byteLength;
    if (bytes > this.#state.limits.maxGlobBytes! - this.#state.globBytes) throw new Error('Glob byte limit exceeded');
    this.#state.globBytes += bytes;
  }

  #arithmeticWork(amount: number): void {
    if (amount > this.#state.limits.maxArithmeticSteps! - this.#state.arithmeticSteps) throw new Error('Arithmetic work limit exceeded');
    this.#state.arithmeticSteps += amount;
  }

  #openShellPipe(description: Extract<Description, { kind: 'pipe' }>, mode: 'r' | 'w' | 'rw'): string {
    const state = this.#state, id = description.pipe + ':' + mode, task = state.tasks[this.#taskId];
    const frames = this.#task.frames.slice(task?.scope ?? 0);
    for (const endpoint of mode === 'rw' ? ['r', 'w'] : [mode]) {
      const descriptor = description.pipe + ':' + endpoint;
      if (task?.endpoints.includes(descriptor) || state.retainedEndpoints.some(entry => entry.owner === this.#taskId && entry.descriptor === descriptor) ||
        frames.some(frame => (frame.kind === 'and-or' || frame.kind === 'background') && frame.processes?.some(resource => resource.descriptor === descriptor))) continue;
      const pipe = state.pipes[description.pipe]!, count = endpoint === 'r' ? 'readers' : 'writers';
      if (pipe[count] === Number.MAX_SAFE_INTEGER) throw new RangeError('Pipe endpoint count exceeded');
      pipe[count]++;
      state.retainedEndpoints.push({ owner: this.#taskId, descriptor });
    }
    state.descriptions[id] ??= { ...description, mode };
    this.#notify(); return id;
  }

  async #openDescriptorFile(id: string, mode: 'r' | 'w' | 'a' | 'rw', exclusive: boolean, signal = this.#options.signal, cleanupFailures?: unknown[]): Promise<FileBinding['file']> {
    const { fs, file } = this.#file(id);
    const controls = signal ? { signal } : {};
    const attr = await fs.getattr(file.ino, file.fh, controls);
    if (exclusive && attr.type === 'file') throw new FsError('EEXIST');
    if (attr.type === 'directory') throw new FsError('EISDIR');
    signal?.throwIfAborted();
    const fh = await fs.open(file.ino, { ...controls, access: mode === 'r' ? 'read' : mode === 'rw' ? 'readwrite' : 'write',
      ...(mode === 'r' ? {} : { writeOperation: mode === 'a' ? 'append' as const : 'write' as const }), ...(attr.type === 'character' ? { special: 'character' as const } : {}) });
    let releasing: Promise<void> | undefined;
    const release: FileBinding['file']['release'] = options => releasing ??= fs.release(file.ino, fh, options);
    try {
      let opened = await fs.getattr(file.ino, fh, controls);
      signal?.throwIfAborted();
      if (exclusive && opened.type === 'file') throw new FsError('EEXIST');
      if (opened.type === 'directory') throw new FsError('EISDIR');
      if (mode === 'w' && opened.type === 'file') {
        if (!fs.setattr) throw new FsError('ENOTSUP');
        opened = await fs.setattr(file.ino, { size: 0n }, fh, controls);
      }
      signal?.throwIfAborted();
      return { ino: file.ino, fh, attr: opened, release };
    } catch (reason) {
      try { await release({ discard: true }); }
      catch (cleanup) { if (cleanupFailures) { cleanupFailures.push(cleanup); throw new AggregateError([reason, cleanup], 'Descriptor acquisition and cleanup failed'); } this.#failure = { reason: new AggregateError([reason, cleanup], 'Descriptor acquisition and cleanup failed') }; }
      throw reason;
    }
  }

  async #openExistingOutput(path: string | BytePath, exists: FsError, signal = this.#options.signal, cleanupFailures?: unknown[]): Promise<FileBinding['file']> {
    const { fs } = this.#options;
    const controls = signal ? { signal } : {};
    let target: Awaited<ReturnType<typeof resolveFusePath>>;
    try { target = await resolveFusePath(fs, path, controls); }
    catch (reason) {
      signal?.throwIfAborted();
      if (reason instanceof FsError && (reason.code === 'ENOENT' || reason.code === 'ELOOP')) throw exists;
      throw reason;
    }
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
    let releasing: Promise<void> | undefined;
    const release: FileBinding['file']['release'] = options => {
      if (releasing) return releasing;
      return releasing = (async () => {
        const results = await Promise.allSettled([
          ...(handle === undefined ? [] : [Promise.resolve().then(() => fs.release(target.ino, handle!, options))]),
          Promise.resolve().then(() => target.forget()),
        ]);
        const failures = results.filter(result => result.status === 'rejected').map(result => result.reason);
        if (failures.length === 1) throw failures[0];
        if (failures.length) throw new AggregateError(failures, 'Output cleanup failed');
      })();
    };
    try {
      if (target.attr.type === 'file') throw exists;
      if (target.attr.type === 'directory') throw new FsError('EISDIR');
      signal?.throwIfAborted();
      // Open the retained object, never re-resolve a pathname with truncation.
      handle = await fs.open(target.ino, { ...controls, access: 'write', writeOperation: 'write', ...(target.attr.type === 'character' ? { special: 'character' } : {}) });
      const attr = await fs.getattr(target.ino, handle, controls);
      signal?.throwIfAborted();
      if (attr.type === 'file') throw exists;
      if (attr.type === 'directory') throw new FsError('EISDIR');
      return { ino: target.ino, attr, fh: handle, release };
    } catch (reason) {
      try { await release({ discard: true }); }
      catch (cleanup) { if (cleanupFailures) cleanupFailures.push(cleanup); else this.#failure = { reason }; }
      throw reason;
    }
  }

  #advanceGlobStat(frame: GlobState, path: Value): GlobStatResult | FrameBoundary | undefined {
    if (!frame.stat) {
      this.#admitPending(valueBytes(path).length);
      const id = crypto.randomUUID(); this.#state.globStats[id] = { path, followFinal: sliceValue(path, -1) === '/', cancelled: false, phase: 'prepared' }; frame.stat = id;
      return { kind: 'before-glob-inspect', sequence: ++this.#state.sequence, operation: id };
    }
    const id = frame.stat, pending = this.#state.globStats[id]!;
    if (pending.phase === 'done') {
      delete frame.stat; delete this.#state.globStats[id]; this.#state.pendingOperations--; this.#state.pendingBytes -= valueBytes(pending.path).length;
      return pending.result;
    }
    const binding = this.globStats.get(id);
    if (binding) {
      if (DurableExecution.#owners.get(binding) !== this.#owner) throw new Error(`Pathname inspection was transferred: ${id}`);
      return;
    }
    return this.#startGlobStat(id);
  }

  #startGlobStat(id: string): FrameBoundary {
    const pending = this.#state.globStats[id]!, recovery = this.#globStatRecoveries.get(id), fs = this.#options.fs;
    if (pending.phase === 'started' && !recovery) throw new Error(`Missing pathname inspection recovery: ${id}`);
    const tasks: [string, Snapshot | Snapshot['tasks'][string]][] = [['0', this.#state], ...Object.entries(this.#state.tasks)];
    const owner = tasks.find(([, task]) => task.frames.slice(('scope' in task ? task.scope : -1) + 1).some(frame => frame.kind === 'glob' && frame.stat === id));
    if (!owner) throw new Error(`Missing pathname inspection owner: ${id}`);
    const directoryOwner: { task: string; stat?: GlobStatBinding } = { task: owner[0] };
    const observation = new GlobStat(id, pending, async (signal, cleanupFailures) => {
      if (recovery) return recovery({ fs, signal }, { id, path: typeof pending.path === 'string' ? pending.path : valueBytes(pending.path), followFinal: pending.followFinal });
      signal.throwIfAborted();
      const scoped = this.#descriptorFileSystem(owner[1].fds, undefined, directoryOwner);
      let resolved: Awaited<ReturnType<typeof resolveFusePath>> | undefined, failed = false;
      try {
        resolved = await resolveFusePath(scoped, typeof pending.path === 'string' ? pending.path : new BytePath(valueBytes(pending.path)), { signal, followFinal: pending.followFinal });
        signal.throwIfAborted(); return resolved.attr.type;
      } catch (reason) { failed = true; throw reason; }
      finally {
        if (resolved) try { await resolved.forget(); } catch (reason) { cleanupFailures.push(reason); }
        try { await scoped.destroy(); } catch (reason) { cleanupFailures.push(reason); }
        if (!failed && cleanupFailures.length) throw cleanupFailures[0];
      }
    }, () => { const host = DurableExecution.#globStatHosts.get(binding); if (host) host.#notify(); });
    const binding: GlobStatBinding = { fs, observation }; directoryOwner.stat = binding;
    this.globStats.set(id, binding); DurableExecution.#owners.set(binding, this.#owner); DurableExecution.#globStatHosts.set(binding, this);
    pending.phase = 'started'; this.#globStatRecoveries.delete(id);
    return { kind: 'glob-inspect-started', sequence: ++this.#state.sequence, operation: id };
  }

  #finishGlobStat(): FrameBoundary | undefined {
    for (const [id, pending] of Object.entries(this.#state.globStats)) {
      if (pending.phase !== 'started') continue;
      const binding = this.globStats.get(id);
      if (!binding) return this.#startGlobStat(id);
      if (DurableExecution.#owners.get(binding) !== this.#owner) throw new Error(`Pathname inspection was transferred: ${id}`);
      const observation = binding.observation, reason = observation.failure?.reason;
      if (observation.failure && (observation.failure.fatal || !(pending.cancelled && reason === observation.controller.signal.reason) &&
        (!(reason instanceof FsError) || !['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(reason.code)))) throw reason;
      if (!observation.failure && observation.result === undefined) continue;
      this.#state.globStats[id] = { ...pending, phase: 'done', result: observation.result ?? null };
      this.globStats.delete(id); DurableExecution.#owners.delete(binding); DurableExecution.#globStatHosts.delete(binding); DurableExecution.#released.add(binding);
      this.#eventSource = this.#state.source;
      return { kind: 'after-glob-inspect', sequence: ++this.#state.sequence, operation: id };
    }
  }

  #cancelGlobStat(frame: GlobState): FrameBoundary | false | undefined {
    const id = frame.stat!, pending = this.#state.globStats[id]!;
    if (pending.phase === 'started') {
      if (!pending.cancelled) {
        pending.cancelled = true; this.globStats.get(id)?.observation.controller.abort(new Error('Pathname inspection cancelled'));
        return { kind: 'glob-inspect-cancelled', sequence: ++this.#state.sequence, operation: id };
      }
      return false;
    }
    delete frame.stat; delete this.#state.globStats[id]; this.#globStatRecoveries.delete(id);
    this.#state.pendingOperations--; this.#state.pendingBytes -= valueBytes(pending.path).length;
  }

  #advanceDirectoryOpen(frame: GlobState, path: Value): boolean | FrameBoundary | undefined {
    if (!frame.opening) {
      this.#admitPending(valueBytes(path).length);
      const id = crypto.randomUUID(); this.#state.directoryOpenings[id] = { path, cancelled: false, phase: 'prepared' }; frame.opening = id;
      return { kind: 'before-directory-open', sequence: ++this.#state.sequence, operation: id };
    }
    const id = frame.opening, pending = this.#state.directoryOpenings[id]!;
    if (pending.phase === 'done') {
      delete frame.opening; delete this.#state.directoryOpenings[id]; this.#state.pendingOperations--; this.#state.pendingBytes -= valueBytes(pending.path).length;
      if (pending.error) return false;
      frame.directory = id; return true;
    }
    const binding = this.directoryOpenings.get(id);
    if (binding) {
      if (DurableExecution.#owners.get(binding) !== this.#owner) throw new Error(`Directory opening was transferred: ${id}`);
      return;
    }
    return this.#startDirectoryOpen(id);
  }

  #startDirectoryOpen(id: string): FrameBoundary {
    const pending = this.#state.directoryOpenings[id]!, recovery = this.#directoryOpenRecoveries.get(id), fs = this.#options.fs;
    if (pending.phase === 'started' && !recovery) throw new Error(`Missing directory open recovery: ${id}`);
    const tasks: [string, Snapshot | Snapshot['tasks'][string]][] = [['0', this.#state], ...Object.entries(this.#state.tasks)];
    const owner = tasks.find(([, task]) => task.frames.slice(('scope' in task ? task.scope : -1) + 1).some(frame => frame.kind === 'glob' && frame.opening === id));
    if (!owner) throw new Error(`Missing directory opening owner: ${id}`);
    const directoryOwner: { task: string; opening?: DirectoryOpenBinding } = { task: owner[0] };
    const opening = new DirectoryOpen(id, pending, async (signal, cleanupFailures) => {
      if (recovery) return recovery({ fs, signal }, { id, path: typeof pending.path === 'string' ? pending.path : valueBytes(pending.path) });
      signal.throwIfAborted();
      const scoped = this.#descriptorFileSystem(owner[1].fds, undefined, directoryOwner);
      let resolved: Awaited<ReturnType<typeof resolveFusePath>> | undefined;
      let handle: Awaited<ReturnType<typeof scoped.opendir>> | undefined;
      try {
        resolved = await resolveFusePath(scoped, typeof pending.path === 'string' ? pending.path : new BytePath(valueBytes(pending.path)), { signal, followFinal: true });
        signal.throwIfAborted(); handle = await scoped.opendir(resolved.ino, { signal });
        const retained = resolved, dh = handle;
        let released: Promise<void> | undefined;
        return { fs: scoped, directory: { ino: retained.ino, dh, release: () => released ??= (async () => {
          let failure: { reason: unknown } | undefined;
          try { await scoped.releasedir(retained.ino, dh); } catch (reason) { failure = { reason }; }
          try { await retained.forget(); } catch (reason) { failure ??= { reason }; }
          try { await scoped.destroy(); } catch (reason) { failure ??= { reason }; }
          if (failure) throw failure.reason;
        })() } };
      } catch (reason) {
        if (handle !== undefined && resolved) try { await scoped.releasedir(resolved.ino, handle); } catch (cleanup) { cleanupFailures.push(cleanup); }
        if (resolved) try { await resolved.forget(); } catch (cleanup) { cleanupFailures.push(cleanup); }
        try { await scoped.destroy(); } catch (cleanup) { cleanupFailures.push(cleanup); }
        throw reason;
      }
    }, () => { const host = DurableExecution.#directoryOpenHosts.get(binding); if (host) host.#notify(); });
    const binding: DirectoryOpenBinding = { fs, opening }; directoryOwner.opening = binding;
    this.directoryOpenings.set(id, binding); DurableExecution.#owners.set(binding, this.#owner); DurableExecution.#directoryOpenHosts.set(binding, this);
    pending.phase = 'started'; this.#directoryOpenRecoveries.delete(id);
    return { kind: 'directory-open-started', sequence: ++this.#state.sequence, operation: id };
  }

  #finishDirectoryOpen(): FrameBoundary | undefined {
    for (const [id, pending] of Object.entries(this.#state.directoryOpenings)) {
      if (pending.phase !== 'started') continue;
      const binding = this.directoryOpenings.get(id);
      if (!binding) return this.#startDirectoryOpen(id);
      if (DurableExecution.#owners.get(binding) !== this.#owner) throw new Error(`Directory opening was transferred: ${id}`);
      const opening = binding.opening, reason = opening.failure?.reason;
      if (opening.failure && (opening.failure.fatal || !(pending.cancelled && reason === opening.controller.signal.reason) &&
        (!(reason instanceof FsError) || !['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(reason.code)))) throw reason;
      if (!opening.failure && !opening.result) continue;
      if (opening.result) {
        const acquired = opening.result;
        this.directories.set(id, acquired); DurableExecution.#owners.set(acquired, this.#owner);
        DurableExecution.#directoryHosts.set(acquired, this); DurableExecution.#directoryAuthorities.set(acquired, binding.fs);
        this.#state.directories[id] = { offset: '0', anchor: '0', distance: '0', power: '1', pageSize: 128, phase: 'read' };
      }
      this.#state.directoryOpenings[id] = { ...pending, phase: 'done', error: opening.failure ? { message: reason instanceof Error ? reason.message : String(reason), ...(reason instanceof FsError ? { code: reason.code } : {}) } : null };
      this.directoryOpenings.delete(id); DurableExecution.#owners.delete(binding); DurableExecution.#directoryOpenHosts.delete(binding); DurableExecution.#released.add(binding);
      this.#eventSource = this.#state.source;
      return { kind: 'after-directory-open', sequence: ++this.#state.sequence, operation: id };
    }
  }

  #cancelDirectoryOpen(frame: GlobState): FrameBoundary | false | undefined {
    const id = frame.opening!, pending = this.#state.directoryOpenings[id]!;
    if (pending.phase === 'started') {
      if (!pending.cancelled) {
        pending.cancelled = true; this.directoryOpenings.get(id)?.opening.controller.abort(new Error('Directory acquisition cancelled'));
        return { kind: 'directory-open-cancelled', sequence: ++this.#state.sequence, operation: id };
      }
      return false;
    }
    delete frame.opening; delete this.#state.directoryOpenings[id]; this.#directoryOpenRecoveries.delete(id);
    this.#state.pendingOperations--; this.#state.pendingBytes -= valueBytes(pending.path).length;
  }

  async #advanceGlobDirectory(frame: GlobState, offset: number, path: Value): Promise<FrameBoundary | undefined> {
    const id = frame.directory!, directory = this.#state.directories[id]!;
    if (directory.phase === 'close') {
      const closed = this.#advanceDirectoryClose(id); if (closed !== true) return closed;
      delete frame.directory; frame.phase = 'match';
      return { kind: 'after-glob-directory', sequence: ++this.#state.sequence, offset, path };
    }
    const pending = directory.read;
    if (pending?.phase === 'done') {
      delete directory.read; this.#state.pendingBytes -= pending.bytes; this.#state.pendingOperations--;
      if (pending.page) {
        let anchor = BigInt(directory.anchor), distance = BigInt(directory.distance), power = BigInt(directory.power);
        for (const entry of pending.page.entries) {
          const next = BigInt(entry.nextOffset);
          if (next === anchor) throw new FsError('EIO');
          if (++distance === power) { anchor = next; distance = 0n; power *= 2n; }
          if (this.#state.globEntries === this.#state.limits.maxGlobEntries || entry.name.length > this.#state.limits.maxGlobBytes! - this.#state.globBytes) throw new FsError('EFBIG');
          this.#state.globEntries++; this.#state.globBytes += entry.name.length;
          frame.entries.push(valueFromBytes(Uint8Array.from(entry.name))); directory.offset = entry.nextOffset;
        }
        directory.anchor = String(anchor); directory.distance = String(distance); directory.power = String(power);
        directory.pageSize = Math.min(directory.pageSize * 2, 1000); frame.readPage = true;
      } else directory.error = pending.error!;
      if (!pending.page || pending.page.eof) {
        directory.phase = 'close';
        return { kind: 'before-directory-close', sequence: ++this.#state.sequence, binding: id };
      }
    } else if (pending) {
      const binding = this.#directoryBinding(id);
      if (DurableExecution.#directoryReads.has(binding)) return;
      return this.#startDirectoryRead(id);
    }
    const bytes = Math.min(Number.MAX_SAFE_INTEGER, this.#state.limits.maxGlobBytes! - this.#state.globBytes + 1);
    this.#admitPending(bytes);
    const operation = crypto.randomUUID();
    directory.read = { id: operation, offset: directory.offset, maximum: Math.min(directory.pageSize, this.#state.limits.maxGlobEntries! - this.#state.globEntries + 1), bytes, phase: 'prepared' };
    return { kind: 'before-directory-read', sequence: ++this.#state.sequence, binding: id, operation };
  }

  #directoryBinding(id: string): DirectoryBinding {
    const binding = this.directories.get(id);
    if (!binding || DurableExecution.#owners.get(binding) !== this.#owner) throw new Error(`Missing or transferred directory binding: ${id}`);
    return binding;
  }

  #startDirectoryRead(id: string): FrameBoundary {
    const binding = this.#directoryBinding(id), pending = this.#state.directories[id]!.read!;
    const recovery = this.#directoryReadRecoveries.get(pending.id);
    if (pending.phase === 'started' && !recovery) throw new Error(`Missing directory read recovery: ${pending.id}`);
    const { fs, directory } = binding;
    const read = new DirectoryRead(pending, signal => {
      if (recovery) return recovery({ fs, directory, signal }, { id: pending.id, offset: pending.offset, maximum: pending.maximum, bytes: pending.bytes });
      signal.throwIfAborted(); return fs.readdir(directory.ino, directory.dh, BigInt(pending.offset), pending.maximum, { signal });
    }, () => { const host = DurableExecution.#directoryHosts.get(binding); if (host) host.#notify(); });
    DurableExecution.#directoryReads.set(binding, read); pending.phase = 'started'; this.#directoryReadRecoveries.delete(pending.id);
    return { kind: 'directory-read-started', sequence: ++this.#state.sequence, binding: id, operation: pending.id };
  }

  #finishDirectoryRead(): FrameBoundary | undefined {
    for (const [id, directory] of Object.entries(this.#state.directories)) {
      if (directory.close || directory.read?.phase !== 'started') continue;
      const binding = this.#directoryBinding(id), read = DurableExecution.#directoryReads.get(binding);
      if (!read) continue;
      if (read.failure) {
        const reason = read.failure.reason;
        if (read.failure.invalid || !(reason instanceof FsError) || !['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(reason.code)) throw reason;
        DurableExecution.#directoryFailures.set(binding, reason);
        directory.read = { ...directory.read, phase: 'done', page: null, error: { code: reason.code, message: reason.message } };
      } else {
        if (!read.result) continue;
        directory.read = { ...directory.read, phase: 'done', page: read.result };
      }
      DurableExecution.#directoryReads.delete(binding); this.#eventSource = this.#state.source;
      return { kind: 'after-directory-read', sequence: ++this.#state.sequence, binding: id, operation: read.request.id };
    }
  }

  #advanceDirectoryClose(id: string): true | FrameBoundary | undefined {
    const directory = this.#state.directories[id]!;
    if (directory.close === 'done') { delete this.#state.directories[id]; return true; }
    const binding = this.#directoryBinding(id);
    if (DurableExecution.#directoryCloses.has(binding)) return;
    return this.#startDirectoryClose(id);
  }

  #startDirectoryClose(id: string): FrameBoundary {
    const binding = this.#directoryBinding(id), directory = this.#state.directories[id]!, recovery = this.#directoryCloseRecoveries.get(id);
    if (directory.close === 'started' && !recovery) throw new Error(`Missing directory close recovery: ${id}`);
    const read = DurableExecution.#directoryReads.get(binding), cancelled = new Error('Directory read closed');
    const closing = new DirectoryClose(id, async () => {
      if (read) { read.controller.abort(cancelled); await read.finished; }
      if (recovery) return recovery(binding, { id });
      const error = directory.error ?? (directory.read?.phase === 'done' ? directory.read.error : undefined);
      const primary = DurableExecution.#directoryFailures.get(binding) ?? read?.failure?.reason ?? (error ? new FsError(error.code, { message: error.message }) : undefined);
      try { await binding.directory.release(); } catch (reason) { throw primary ?? reason; }
      if (read?.failure && read.failure.reason !== cancelled && read.failure.reason !== this.#failure?.reason) throw read.failure.reason;
    }, () => { const host = DurableExecution.#directoryHosts.get(binding); if (host) host.#notify(); });
    DurableExecution.#directoryCloses.set(binding, closing); directory.close = 'started'; this.#directoryCloseRecoveries.delete(id);
    return { kind: 'directory-close-started', sequence: ++this.#state.sequence, binding: id };
  }

  #retireDirectory(id: string, binding: DirectoryBinding): void {
    const directory = this.#state.directories[id]!;
    if (directory.read) {
      this.#state.pendingBytes -= directory.read.bytes; this.#state.pendingOperations--;
      this.#directoryReadRecoveries.delete(directory.read.id); delete directory.read;
    }
    DurableExecution.#directoryCloses.delete(binding); DurableExecution.#directoryReads.delete(binding); DurableExecution.#directoryHosts.delete(binding); DurableExecution.#directoryFailures.delete(binding);
    this.directories.delete(id); DurableExecution.#released.add(binding); DurableExecution.#owners.delete(binding);
  }

  #finishDirectoryClose(): FrameBoundary | undefined {
    for (const [id, directory] of Object.entries(this.#state.directories)) {
      if (directory.close !== 'started') continue;
      const binding = this.#directoryBinding(id), closing = DurableExecution.#directoryCloses.get(binding);
      if (!closing) return this.#startDirectoryClose(id);
      if (closing.failure) throw closing.failure.reason;
      if (!closing.done) continue;
      this.#retireDirectory(id, binding); directory.close = 'done'; this.#eventSource = this.#state.source;
      return { kind: 'after-directory-close', sequence: ++this.#state.sequence, binding: id };
    }
  }

  async #releaseDirectory(id: string): Promise<void> {
    if (this.#state.directories[id]!.close === 'done') { delete this.#state.directories[id]; return; }
    const binding = this.#directoryBinding(id);
    if (!DurableExecution.#directoryCloses.has(binding)) this.#startDirectoryClose(id);
    const closing = DurableExecution.#directoryCloses.get(binding)!; await closing.finished;
    this.#retireDirectory(id, binding); delete this.#state.directories[id];
    if (closing.failure) throw closing.failure.reason;
  }

  #compileReference(argument: Value, sourceSyntax = false, indexed: boolean | 'literal' = false): { reference: number; name: string } | null {
    let reference: number;
    try { reference = this.#compile(joinValues([argument, '=']), indexed === 'literal' ? 'literal' : indexed ? sourceSyntax ? 'indexed-source' : 'indexed' : !sourceSyntax); }
    catch (reason) { if (reason instanceof SyntaxError) return null; throw reason; }
    const script = this.#program[reference]!, command = script.lists[0]?.commands[0], word = command?.kind === 'simple' ? command.words[0] : undefined;
    const element = word?.array?.elements[0];
    if (script.lists.length !== 1 || script.lists[0]!.commands.length !== 1 || command?.kind !== 'simple' || command.redirects.length || command.words.length !== 1 ||
      !word?.assignment || word.assignment.endsWith('+') || !word.array || !equalValues(word.array.label, argument) || word.array.compound || word.array.elements.length !== 1 || !element || element.subscript === null) return null;
    const parts = word.array.words[element.value]!.parts;
    if (parts.length !== 1 || parts[0]?.kind !== 'text' || parts[0].value !== '') return null;
    return { reference, name: word.assignment };
  }

  async #builtinReference(argument: Value): Promise<{ reference: number; name: string } | null> {
    const state = this.#task, bracket = indexValue(argument, '['), root = sliceValue(argument, 0, bracket);
    if (!state.assoc_expand_once || bracket < 1 || typeof root !== 'string' || !identifier(root)) return this.#compileReference(argument);
    const name = await this.#resolveNameref(root, state.variables);
    const local = typeof name === 'string' && state.namerefs.includes(name) ? state.frames.find(entry => 'locals' in entry && Object.hasOwn(entry.locals, name) && !entry.locals[name]!.nameref) : undefined;
    const variable = typeof name !== 'string' ? undefined : local && 'locals' in local
      ? Object.hasOwn(state.globalWrites, name) ? state.globalWrites[name]!.value : local.locals[name]!.value ?? undefined : state.variables[name];
    return this.#compileReference(argument, false, isArrayVariable(variable) && variable.kind === 'associative' ? 'literal' : false);
  }

  #arithmeticOwner(frame: Frame): Frame {
    let index = this.#task.frames.indexOf(frame);
    while (index > 0 && ['word', 'parameter', 'arithmetic', 'arithmetic-subscript', 'arithmetic-reference', 'indirect-reference', 'binding-reference', 'integer-value', 'array-assignment', 'declaration-operand', 'read-target', 'descriptor-target'].includes(this.#task.frames[index]!.kind)) index--;
    return this.#task.frames[index]!;
  }

  async #advanceArithmetic(frame: Frame & { command: number }, evaluation: ArithmeticState): Promise<ReturnType<typeof advanceArithmetic>> {
    if (evaluation.error) return { kind: 'error' };
    const state = this.#task, owner = this.#arithmeticOwner(frame);
    const pendingWrite = evaluation.frames.at(-1);
    if (pendingWrite?.kind === 'node' && pendingWrite.phase === 'write' && pendingWrite.selected &&
      !(pendingWrite.selected.unreadable && (pendingWrite.selected.key === '@' || pendingWrite.selected.key === '*')) && this.#readonlyAttribute(pendingWrite.selected.name, false, pendingWrite.selected.local)) {
      const variable = state.variables[pendingWrite.selected.name];
      evaluation.error = { message: joinValues([variableSpelling(isArrayVariable(variable) && variable.kind === 'indexed' ? pendingWrite.selected.origin ?? pendingWrite.selected.name : pendingWrite.selected.name), ': readonly variable']), name: null };
      return { kind: 'error' };
    }
    const prefix = frame.kind === 'array-assignment' || 'prefix' in frame && frame.prefix;
    const assignments = prefix && (owner.kind === 'simple' || owner.kind === 'declaration' || owner.kind === 'export' || owner.kind === 'read' || owner.kind === 'printf' || owner.kind === 'let') ? owner.assignments : undefined;
    const pending = prefix && owner.kind === 'declaration' ? owner.pending : undefined;
    const variables = assignments ? { ...state.variables, ...assignments, ...pending } : state.variables;
    if (pendingWrite?.kind === 'node' && pendingWrite.phase === 'write' && pendingWrite.selected) {
      const selected = variables[pendingWrite.selected.name];
      if (isArrayVariable(selected) && selected.callStack) pendingWrite.written = '0';
    }
    const work = (amount: number): void => this.#patternWork(amount);
    let diagnostic: Value | undefined;
    const write = (variables: Variables, reference: ArithmeticReference, value: string): void => {
      if (reference.unreadable && (reference.key === '@' || reference.key === '*')) { diagnostic = `${reference.name}[${reference.key}]: bad array subscript\n`; return; }
      if (reference.key === null) {
        this.#writeVariable(variables, reference.name, value, work);
        if (variables === state.variables && !isArrayVariable(variables[reference.name])) this.#autoexport(reference.name);
      }
      else {
        const variable = Object.hasOwn(variables, reference.name) ? variables[reference.name] : undefined;
        const associative = isArrayVariable(variable) && variable.kind === 'associative';
        let valid = reference.key.length > 0;
        if (valid && !associative) {
          try { valid = typeof reference.key === 'string' && String(BigInt.asIntN(64, BigInt(reference.key))) === reference.key && !reference.key.startsWith('-'); }
          catch { valid = false; }
        }
        if (!valid) diagnostic = joinValues([reference.name, '[', reference.key, ']: bad array subscript\n']);
        else writeElement(variables, reference.name, reference.key, value, 'indexed', work, this.#task);
      }
    };
    let ancestors = 0;
    for (const parent of state.frames) {
      if (parent === frame) break;
      const saved = parent.kind === 'parameter' ? parent.indexEvaluation : 'evaluation' in parent ? parent.evaluation : null;
      if (saved) ancestors += saved.frames.filter(entry => entry.kind === 'program').length;
    }
    const maxDepth = this.#state.limits.maxArithmeticDepth! - ancestors;
    if (maxDepth < 1) throw new RangeError('Arithmetic depth limit exceeded');
    const event = advanceArithmetic(evaluation, {
      literal: name => {
        if (!state.assoc_expand_once || !state.arithmeticExpanded) return false;
        const seen = new Set<string>();
        while (state.namerefs.includes(name) && !seen.has(name)) {
          seen.add(name);
          const target = readVariable(variables, name, work, [], state);
          if (typeof target !== 'string' || !identifier(target)) return false;
          if (target === name) {
            const local = state.frames.find(entry => 'locals' in entry && Object.hasOwn(entry.locals, name) && !entry.locals[name]!.nameref);
            const value = local && 'locals' in local ? Object.hasOwn(state.globalWrites, name) ? state.globalWrites[name]!.value : local.locals[name]!.value ?? undefined : undefined;
            return isArrayVariable(value) && value.kind === 'associative';
          }
          name = target;
        }
        const value = variables[name];
        return isArrayVariable(value) && value.kind === 'associative';
      }, work: amount => this.#arithmeticWork(amount),
      nounset: state.nounset, maxDepth, nameref: name => state.namerefs.includes(name) && !Object.hasOwn(assignments ?? {}, name),
      read: reference => {
        let selected = variables;
        if (reference.local !== undefined) {
          const local = state.frames[reference.local];
          if (!local || !('locals' in local)) throw new Error('Invalid arithmetic local binding');
          selected = { [reference.name]: Object.hasOwn(state.globalWrites, reference.name) ? state.globalWrites[reference.name]!.value : local.locals[reference.name]!.value ?? { kind: 'unset' } };
        }
        else if (reference.origin === reference.name && state.namerefs.includes(reference.name)) return '';
        if (!Object.hasOwn(selected, reference.name)) return undefined;
        const variable = selected[reference.name]!;
        if (typeof variable === 'object' && !Array.isArray(variable) && (variable.kind === 'unset' || isArrayVariable(variable) && variable.unassigned)) return undefined;
        if (reference.unreadable) return '';
        if (reference.key === null) return readVariable(selected, reference.name, work, [], this.#task) ?? '';
        return (isArrayVariable(variable) ? readElement(variable, reference.key, work)
          : reference.key === '0' ? readVariable(selected, reference.name, work, [], this.#task) : undefined) ?? '';
      },
      write: (reference, value) => {
        if (reference.local !== undefined) {
          const local = state.frames[reference.local];
          if (!local || !('locals' in local)) throw new Error('Invalid arithmetic local binding');
          const variables = { [reference.name]: Object.hasOwn(state.globalWrites, reference.name) ? state.globalWrites[reference.name]!.value : local.locals[reference.name]!.value ?? { kind: 'unset' as const } };
          write(variables, reference, value);
          if (diagnostic === undefined) this.#writeGlobal(reference.name, variables[reference.name]!, state.allexport && !isArrayVariable(variables[reference.name]) ? true : undefined);
          return;
        }
        if (reference.origin === reference.name && state.namerefs.includes(reference.name)) {
          if (readVariable(variables, reference.name, work, [], this.#task) === undefined) diagnostic = joinValues(["((: `", value, "': not a valid identifier\n"]);
          return;
        }
        if (owner.kind === 'export' && assignments && Object.hasOwn(assignments, reference.name) && reference.key !== null) {
          const current = state.variables[reference.name];
          if (!isArrayVariable(current) || current.kind !== 'indexed') this.#writeVariable(state.variables, reference.name, { kind: 'indexed', elements: [] }, work);
          write(state.variables, reference, value);
          return;
        }
        if (owner.kind !== 'read' && owner.kind !== 'printf' || !assignments || !Object.hasOwn(assignments, reference.name)) write(state.variables, reference, value);
        if (assignments && Object.hasOwn(assignments, reference.name)) write(assignments, reference, value);
        if (pending && Object.hasOwn(pending, reference.name)) write(pending, reference, value);
        if (variables !== state.variables) write(variables, reference, value);
      },
    });
    if (diagnostic !== undefined) await this.#diagnostic(diagnostic);
    if (event.kind === 'select') {
      const pending = evaluation.frames.at(-1)!;
      if (pending.kind !== 'node') throw new Error('Invalid arithmetic binding');
      const origin = state.namerefs.includes(event.name) && !Object.hasOwn(assignments ?? {}, event.name) ? event.name : undefined;
      const target = origin ? await this.#resolveNameref(event.name, variables) ?? event.name : event.name;
      if (event.subscript !== null && (typeof target !== 'string' || !identifier(target) && !this.#literalVariable(target))) {
        evaluation.error = { message: joinValues(["((: `", target, "': not a valid identifier"]), name: null }; return { kind: 'error' };
      }
      let local = origin && typeof target === 'string' && state.namerefs.includes(target) ? state.frames.findIndex(entry => 'locals' in entry && Object.hasOwn(entry.locals, target) && !entry.locals[target]!.nameref) : -1;
      if (state.nounset && pending.phase === 'select' && typeof target === 'string' && identifier(target) && event.subscript !== null) {
        const owner = local >= 0 ? state.frames[local] : undefined;
        const variable = owner && 'locals' in owner ? Object.hasOwn(state.globalWrites, target) ? state.globalWrites[target]!.value : owner.locals[target]!.value : Object.hasOwn(variables, target) ? variables[target] : undefined;
        if (variable === undefined || variable === null || typeof variable === 'object' && !Array.isArray(variable) && (variable.kind === 'unset' || isArrayVariable(variable) && variable.unassigned)) {
          evaluation.error = { message: `${target}: unbound variable`, name: target }; return { kind: 'error' };
        }
      }
      if (event.subscript === null && typeof target === 'string' && (identifier(target) || this.#literalVariable(target))) {
        pending.selected = { name: target, key: null, ...(origin ? { origin } : {}), ...(local >= 0 ? { local } : {}) };
        if (pending.phase === 'select') pending.phase = 'selected';
        return event;
      }
      const literalTarget = this.#literalVariable(target);
      let source = joinValues([literalTarget ? event.name : target, ...(event.subscript === null ? [] : ['[', event.subscript, ']']), '=']);
      let rejectedRoot: Value | null | undefined;
      const rootWarnings: string[] = [];
      let initializeRoot = false;
      const bracket = indexValue(source, '[');
      let root = literalTarget ? target : sliceValue(source, 0, bracket);
      if (origin && typeof root === 'string' && identifier(root) && state.namerefs.includes(root) &&
        (pending.phase === 'select' || state.frames.some(entry => 'locals' in entry && entry.locals[origin]?.declared))) {
        const selected = await this.#resolveNameref(root, variables, false, false, false, rootWarnings);
        if (typeof selected === 'string' && identifier(selected)) {
          source = joinValues([selected, sliceValue(source, bracket)]); root = selected;
          local = state.namerefs.includes(selected) ? state.frames.findIndex(entry => 'locals' in entry && Object.hasOwn(entry.locals, selected) && !entry.locals[selected]!.nameref) : -1;
        } else if (event.subscript === null) {
          rejectedRoot = selected;
          initializeRoot = selected === null && pending.phase === 'write-select' && !state.frames.some(entry => 'locals' in entry && typeof root === 'string' && Object.hasOwn(entry.locals, root));
          if (selected === null && pending.phase === 'select') for (const name of rootWarnings) await this.#diagnostic(`warning: ${name}: circular name reference\n`);
        }
      }
      if (origin && pending.phase === 'write-select' && rejectedRoot === undefined && local < 0 && typeof root === 'string' && state.namerefs.includes(root)) {
        await this.#diagnostic(`warning: ${root}: removing nameref attribute\n`);
        this.#setNameref(root, false);
        this.#writeVariable(state.variables, root, { kind: 'unset' }, work);
        if (variables !== state.variables) this.#writeVariable(variables, root, { kind: 'unset' }, work);
      }
      const saved = local >= 0 ? state.frames[local] : undefined;
      const variable = typeof root === 'string' ? saved && 'locals' in saved ? Object.hasOwn(state.globalWrites, root) ? state.globalWrites[root]!.value : saved.locals[root]!.value ?? undefined : Object.hasOwn(variables, root) ? variables[root] : undefined : undefined;
      const arrayKind = isArrayVariable(variable) && variable.kind === 'associative' ? 'associative' : 'indexed';
      if (state.nounset && pending.phase === 'select' && arrayKind === 'indexed' && typeof root === 'string' &&
        (variable === undefined || typeof variable === 'object' && !Array.isArray(variable) && variable.kind === 'unset' || rejectedRoot !== undefined) &&
        (sliceValue(source, bracket + 1, -2) === '@' || sliceValue(source, bracket + 1, -2) === '*')) {
        evaluation.error = { message: `${root}: unbound variable`, name: root }; return { kind: 'error' };
      }
      const literal = state.assoc_expand_once && state.arithmeticExpanded && arrayKind === 'associative';
      const closing = indexValue(source, ']');
      const truncated = state.assoc_expand_once && state.arithmeticExpanded && arrayKind === 'indexed' && pending.phase === 'select' && closing < source.length - 2;
      if (truncated) source = joinValues([sliceValue(source, 0, closing + 1), '=']);
      let reference: number;
      try { reference = this.#compile(source, literal ? 'literal' : truncated ? 'indexed' : true); }
      catch (reason) {
        if (!(reason instanceof SyntaxError)) throw reason;
        if (pending.phase === 'write-select') {
          await this.#diagnostic(joinValues([owner.kind === 'let' ? 'let' : '((', ": `", sliceValue(source, 0, -1), "': not a valid identifier\n"]));
          pending.phase = 'written'; return event;
        }
        evaluation.error = { message: `${event.name}: bad array subscript`, name: null }; return { kind: 'error' };
      }
      const script = this.#program[reference]!, command = script.lists[0]?.commands[0], word = command?.kind === 'simple' ? command.words[0] : undefined;
      if (script.lists.length !== 1 || script.lists[0]!.commands.length !== 1 || command?.kind !== 'simple' || command.redirects.length || command.words.length !== 1 ||
        !word?.assignment || !word.array || word.array.compound || word.array.elements.length !== 1 || word.array.elements[0]!.subscript === null) {
        evaluation.error = { message: `${event.name}: bad array subscript`, name: null }; return { kind: 'error' };
      }
      if (arrayKind === 'indexed') reference = this.#compile(source, 'indexed');
      state.frames.push({ kind: 'arithmetic-reference', ...(initializeRoot ? { initializeRoot } : {}), ...(rejectedRoot === undefined ? {} : { rejectedRoot }), ...(rejectedRoot === null && pending.phase === 'write-select' && rootWarnings.length ? { rootWarnings } : {}), ...(truncated ? { arithmeticTruncated: true } : {}), script: frame.script, list: frame.list, command: frame.command, phase: 'expand',
        name: literalTarget ? target : word.assignment, subscript: sliceValue(source, word.assignment.length + 1, -2), ...(origin ? { origin } : {}), ...(local >= 0 ? { local } : {}), reference, prefix, expression: '', key: null, arrayKind, unreadable: false, evaluation: null });
    }
    return event;
  }

  #createArithmetic(source: Value, expanded = false): ArithmeticState {
    this.#task.arithmeticExpanded = expanded;
    return createArithmetic(source);
  }

  #selectJob(argument: Value, environment: Environment): { job: TaskState['jobs'][number] | undefined; ambiguous: boolean } {
    if (argument === '') return { job: undefined, ambiguous: false };
    const jobs = [...environment.inheritedJobs, ...environment.jobs];
    const spec = indexValue(argument, '%') === 0 ? sliceValue(argument, 1) : argument;
    this.#patternWork(spec.length + jobs.length + 1);
    const listed = jobs.filter(job => job.listed);
    if (spec === '' || spec === '%' || spec === '+') return { job: listed.find(job => job.id === environment.currentJob), ambiguous: false };
    if (spec === '-') return { job: listed.find(job => job.id === environment.previousJob), ambiguous: false };
    if (typeof spec === 'string' && [...spec].every(unit => unit >= '0' && unit <= '9')) return { job: listed.find(job => job.number === Number(spec)), ambiguous: false };
    const substring = indexValue(spec, '?') === 0, pattern = substring ? sliceValue(spec, 1) : spec;
    const matches = listed.filter(candidate => {
      const text = formatShell(candidate, this.#program, amount => this.#patternWork(amount));
      this.#patternWork(text.length + pattern.length + 1);
      const offset = indexValue(text, pattern);
      return substring ? offset >= 0 : offset === 0;
    });
    return { job: matches.length === 1 ? matches[0] : undefined, ambiguous: matches.length > 1 };
  }

  #resetCurrentJobs(environment: Environment): void {
    const running = [...environment.inheritedJobs, ...environment.jobs].filter(job => job.listed && !job.lastpipe && job.status === null)
      .sort((a, b) => Number(Boolean(a.stopped)) - Number(Boolean(b.stopped)) || (a.stopped && b.stopped ? a.stopped.sequence - b.stopped.sequence : 0));
    environment.currentJob = running.at(-1)?.id ?? null;
    environment.previousJob = running.at(-2)?.id ?? environment.currentJob;
  }

  #hideJob(job: Snapshot['jobs'][number], environment: Environment = this.#task): void {
    if (this.#task.frames.some(frame => frame.kind === 'trap' && frame.signal === 'CHLD')) return;
    job.listed = false;
    if (environment.currentJob === job.id || environment.previousJob === job.id) this.#resetCurrentJobs(environment);
  }

  #cleanupJobs(environment: Environment = this.#task): void {
    for (const job of [...environment.inheritedJobs, ...environment.jobs]) if (job.notified && job.status !== null) this.#hideJob(job, environment);
  }

  #notifyCompletedJobs(): void {
    const state = this.#task;
    // Forked tasks retain their ancestor frames. Descendants of substitutions
    // keep Bash's notification mode even after the parent scope has finished.
    let substitution = -1, scope = -1;
    for (let index = 0; index < state.frames.length; index++) {
      const frame = state.frames[index]!;
      if ((frame.kind === 'substitution' || frame.kind === 'subshell') && (frame.phase === 'body' || frame.phase === 'finish')) {
        scope = index; if (frame.kind === 'substitution') substitution = index;
      } else if (frame.kind === 'background' || frame.kind === 'pipeline') scope = index;
    }
    if (substitution < 0) return;
    for (const job of [...state.inheritedJobs, ...state.jobs]) if (job.status !== null && (scope !== substitution || (job.processes?.at(-1)?.id ?? job.id) !== state.lastBackground)) job.notified = true;
    this.#cleanupJobs();
  }

  #environment(): Environment {
    const state = this.#task;
    return { seconds: { ...state.seconds }, random: { ...state.random }, argv0: state.argv0, diagnosticName: state.diagnosticName, currentCommand: state.currentCommand, processId: state.processId, subshellLevel: state.subshellLevel, aliases: state.aliases, expand_aliases: state.expand_aliases, disabledBuiltins: state.disabledBuiltins, jobs: state.jobs, inheritedJobs: state.inheritedJobs, currentJob: state.currentJob, previousJob: state.previousJob, lastBackground: state.lastBackground, variables: state.variables, globalWrites: state.globalWrites, inheritedEnvironment: state.inheritedEnvironment, exported: state.exported, functions: state.functions,
      positional: state.positional, integers: state.integers, readonlyVariables: state.readonlyVariables, tracedVariables: state.tracedVariables, caseAttributes: state.caseAttributes, namerefs: state.namerefs, getopts: state.getopts, cwd: state.cwd, umask: state.umask, directoryStack: state.directoryStack, fds: state.fds, closeOnExec: state.closeOnExec, traps: state.traps, inheritedTraps: state.inheritedTraps, exitTrapFired: state.exitTrapFired, functrace: state.functrace, errtrace: state.errtrace, errexit: state.errexit, pipefail: state.pipefail, nounset: state.nounset, noglob: state.noglob, braceexpand: state.braceexpand, nocasematch: state.nocasematch, patsub_replacement: state.patsub_replacement, nullglob: state.nullglob, dotglob: state.dotglob, nocaseglob: state.nocaseglob, globskipdots: state.globskipdots, globignore: state.globignore, failglob: state.failglob, globstar: state.globstar, noclobber: state.noclobber, varredir_close: state.varredir_close, execfail: state.execfail, extdebug: state.extdebug, extglob: state.extglob, lastpipe: state.lastpipe, localvar_inherit: state.localvar_inherit, localvar_unset: state.localvar_unset, promptvars: state.promptvars, arithmeticExpanded: state.arithmeticExpanded, assoc_expand_once: state.assoc_expand_once, noexpand_translation: state.noexpand_translation, messageLanguage: state.messageLanguage, physical: state.physical, allexport: state.allexport, monitor: state.monitor, notify: state.notify, jobControl: state.jobControl, inherit_errexit: state.inherit_errexit, signals: state.signals, shellSignals: state.shellSignals, childSignals: state.childSignals };
  }

  #ownedJob(id: string): { job: Snapshot['jobs'][number]; environment: Environment; owner: TaskState; scope: number } | undefined {
    for (const owner of [this.#state, ...Object.values(this.#state.tasks)]) {
      const environments: Environment[] = [owner], scope = 'scope' in owner ? owner.scope : -1;
      for (const frame of owner.frames.slice(scope + 1)) if ((frame.kind === 'subshell' || frame.kind === 'substitution') && (frame.phase === 'body' || frame.phase === 'finish') && frame.saved) environments.push(frame.saved);
      for (const environment of environments) {
        const job = environment.jobs.find(job => job.id === id || job.lastpipe && job.processes?.some(process => process.id === id)); if (job) return { job, environment, owner, scope: environment === owner ? owner.frames.length - 1 : owner.frames.findIndex(frame => 'saved' in frame && frame.saved === environment) - 1 };
      }
    }
  }

  #aliasBoundary(frame: Extract<Frame, { kind: 'alias' }>): FrameBoundary {
    const offset = this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!.offset;
    const sequence = ++this.#state.sequence;
    if (frame.phase === 'list') return { kind: 'before-alias-listing', sequence, offset, ...frame.rows[frame.index]! };
    if (frame.options.all) return { kind: 'before-alias-change', sequence, offset, action: 'clear', name: null, value: null };
    const argument = frame.args[frame.index]!;
    if (frame.args[0] === 'unalias') return { kind: 'before-alias-change', sequence, offset, action: 'remove', name: argument, value: null };
    const equals = indexValue(argument, '=');
    return equals > 0
      ? { kind: 'before-alias-change', sequence, offset, action: 'set', name: sliceValue(argument, 0, equals), value: sliceValue(argument, equals + 1) }
      : { kind: 'before-alias-listing', sequence, offset, name: argument, value: null };
  }

  #function(name: Value): Snapshot['functions'][number] | undefined {
    for (const entry of this.#task.functions) {
      this.#patternWork(name.length + entry.name.length + 1);
      if (equalValues(entry.name, name)) return entry;
    }
  }

  #builtin(name: Value): boolean {
    return typeof name === 'string' && !this.#task.disabledBuiltins.includes(name) &&
      (builtinNames.has(name) || hostedBuiltinNames.has(name) && this.#options.commands.has(name));
  }

  #jobShorthand(frame: Extract<Frame, { kind: 'simple' }>, name: Value | undefined, resolved: boolean): 'fg' | 'bg' | null {
    if (name === undefined || indexValue(name, '%') !== 0 || frame.resolution === 'builtin') return null;
    for (let index = this.#task.frames.indexOf(frame) - 1; index >= 0; index--) {
      this.#patternWork(1);
      const owner = this.#task.frames[index]!;
      if (owner.kind === 'script' || owner.kind === 'and-or' || owner.kind === 'redirect') continue;
      if (owner.kind === 'pipeline') {
        const command = this.#program[owner.script]!.lists[owner.list]!.commands[owner.command]!;
        if (command.kind === 'pipeline' && command.stages[owner.index] === frame.script && frame.list === 0 && frame.command === 0) return null;
      }
      if (owner.kind === 'background' && !owner.foreground && !owner.coprocess && !owner.substitution &&
        owner.script === frame.script && owner.list === frame.list) {
        const list = this.#program[frame.script]!.lists[frame.list]!;
        if (list.commands.length === 1) return list.commands[0]!.negate && !owner.saved.jobControl && !resolved ? 'bg' : null;
      }
      break;
    }
    return 'fg';
  }

  #redirectedChildCommand(frame: { script: number; list: number; command: number }): boolean {
    for (let index = this.#task.frames.length - 1; index >= 0; index--) {
      const owner = this.#task.frames[index]!;
      if (owner === frame) continue;
      if ((owner.kind === 'subshell' || owner.kind === 'substitution') && (owner.phase === 'body' || owner.phase === 'finish') || owner.kind === 'pipeline' || owner.kind === 'background')
        return owner.script === frame.script && owner.list === frame.list && owner.command === frame.command &&
          (owner.kind === 'subshell' && owner.externalRedirection === true || owner.kind === 'background' && owner.foreground === true && this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!.redirects.length > 0);
    }
    return false;
  }

  #externalCommand(frame: Extract<Frame, { kind: 'simple' }>): boolean {
    if (frame.external !== undefined) return frame.external;
    let args = frame.args, resolved = frame.resolution !== undefined;
    while (args.length) {
      const name = args[0]!;
      if (this.#jobShorthand(frame, name, resolved)) return false;
      if (!resolved && this.#function(name)) return false;
      if (typeof name !== 'string') return true;
      if (name !== 'command' || !this.#builtin(name)) return !this.#builtin(name);
      const options = parseResolution(args, amount => this.#patternWork(amount));
      if ('error' in options || 'mode' in options) return false;
      args = args.slice(options.index); resolved = true;
    }
    return false;
  }

  #childChanged(owner: TaskState, scope: number, origin = owner.frames.slice(0, scope + 1)): void {
    // A task can be executing a nested shell while its parent's child changes state.
    // Select the environment containing the original owner frame, not the active one.
    let start = 0, end = owner.frames.length;
    let environment: Environment = owner;
    for (let index = 0; index < owner.frames.length; index++) {
      const frame = owner.frames[index]!;
      const isolated = (frame.kind === 'subshell' || frame.kind === 'substitution') && (frame.phase === 'body' || frame.phase === 'finish');
      if (index <= scope && (isolated || frame.kind === 'background' || frame.kind === 'pipeline')) start = index + 1;
      else if (index > scope && isolated && frame.saved) { environment = frame.saved; end = index; break; }
    }
    const originScope = origin.findLastIndex(frame => (frame.kind === 'subshell' || frame.kind === 'substitution') && (frame.phase === 'body' || frame.phase === 'finish') || frame.kind === 'background' || frame.kind === 'pipeline');
    if (!environment.traps.CHLD?.source || start >= end ||
      owner.frames.slice(start, end).some(frame => (frame.kind === 'trap' || frame.kind === 'signal') && frame.signal === 'CHLD') ||
      origin.slice(originScope + 1).some(frame => frame.kind === 'trap' && frame.signal === 'CHLD')) return;
    environment.childSignals++;
    for (const frame of owner.frames.slice(start, end)) if (frame.kind === 'trap') delete frame.deferredSignals;
  }

  #jobGroup(id: string): Set<string> {
    const group = new Set([id]);
    const tasks = Object.entries(this.#state.tasks);
    this.#patternWork(tasks.length + 1);
    for (const [child, task] of tasks) {
      const scope = task.frames[task.scope];
      if ((scope?.kind === 'background' || scope?.kind === 'pipeline') && scope.group === id) group.add(child);
    }
    return group;
  }

  #updateJobStopped(id: string): void {
    const task = this.#state.tasks[id];
    if (!task) return;
    const owned = this.#ownedJob(id) ?? (task.kind === 'pipeline' ? this.#ownedJob(task.parent) : undefined);
    if (!owned) return;
    const { job, environment } = owned;
    const process = job.processes?.find(process => process.id === id);
    if (task.stopped && environment.jobControl && (process ? !process.stopped && process.status === null : !job.processes && !job.stopped)) {
      const origin = process && !job.lastpipe ? this.#state.tasks[task.parent]! : task;
      this.#childChanged(owned.owner, owned.scope, origin.frames.slice(0, origin.scope));
    }
    if (process && process.stopped !== task.stopped) {
      if (task.stopped && process.status === null) process.stopped = task.stopped;
      else delete process.stopped;
      job.notified = false;
    }
    const stopped = (job.lastpipe ? undefined : this.#state.tasks[job.id]?.stopped) ??
      (job.processes?.every(process => process.status !== null || process.stopped) ? job.processes.find(process => process.stopped)?.stopped : undefined);
    if (job.stopped?.signal === stopped) return;
    if (stopped) job.stopped = { signal: stopped, sequence: this.#state.sequence };
    else delete job.stopped;
    job.notified = false;
    this.#resetCurrentJobs(environment);
  }

  #forkCoprocess(frame: Extract<Frame, { kind: 'coproc' }>): string {
    const state = this.#task;
    if (Object.keys(this.#state.tasks).length >= this.#state.limits.maxTasks!) throw new Error('Task limit exceeded');
    if (state.jobs.length + state.inheritedJobs.length >= this.#state.limits.maxJobs!) throw new Error('Job limit exceeded');
    if (!this.#state.limits.maxPipelineBytes) throw new Error('Invalid pipe capacity');
    const command = this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!;
    if (command.kind !== 'coproc' || typeof frame.name !== 'string') throw new Error('Invalid coprocess body');
    const occupied = new Set(Object.keys(state.fds).map(Number)), slots: number[] = [];
    for (let pair = 0; pair < 2; pair++) {
      const ends: number[] = [];
      for (let end = 0; end < 2; end++) {
        let fd = 0; while (occupied.has(fd)) { this.#patternWork(1); fd++; }
        occupied.add(fd); ends.push(fd);
      }
      for (const fd of ends) {
        let high = 63; while (high >= 0 && occupied.has(high)) { this.#patternWork(1); high--; }
        if (high < 0) high = fd;
        else { occupied.delete(fd); occupied.add(high); }
        slots.push(high);
      }
    }
    const id = String(this.#state.nextTask++), output = 'p' + this.#state.nextPipe++, input = 'p' + this.#state.nextPipe++;
    const saved = structuredClone(this.#environment());
    const fds: Record<string, string> = { ...saved.fds, '0': input + ':r', '1': output + ':w' };
    for (const pipe of [output, input]) {
      this.#state.pipes[pipe] = createPipe(this.#state.limits.maxPipelineBytes!);
      const stat = this.#streamStat();
      this.#state.descriptions[pipe + ':r'] = { kind: 'pipe', pipe, mode: 'r', stat };
      this.#state.descriptions[pipe + ':w'] = { kind: 'pipe', pipe, mode: 'w', stat };
      this.#state.retainedPipes.push(pipe);
    }
    for (const job of [...saved.jobs, ...saved.inheritedJobs]) if (job.coprocess) { delete fds[String(job.coprocess.read)]; delete fds[String(job.coprocess.write)]; }
    const endpoints: string[] = [];
    for (const descriptor of pipeEndpoints(this.#state, Object.values(fds))) {
      const description = this.#state.descriptions[descriptor];
      if (description?.kind !== 'pipe') continue;
      if (descriptor !== input + ':r' && descriptor !== output + ':w') retainPipe(this.#state.pipes[description.pipe]!, description.mode === 'r' ? 'read' : 'write');
      endpoints.push(descriptor);
    }
    const frames = structuredClone(state.frames), scope = frames.length - 1;
    for (const inherited of frames) {
      if (inherited.kind === 'redirect') inherited.resources = [];
      if (inherited.kind === 'and-or' || inherited.kind === 'background') delete inherited.processes;
      if (inherited.kind === 'source' && inherited.loading) { delete inherited.loading; inherited.phase = 'read'; }
      if (inherited.kind === 'prompt') delete inherited.loading;
      if (inherited.kind === 'glob') { delete inherited.directory; delete inherited.opening; delete inherited.stat; }
      if (inherited.kind === 'read') delete inherited.probe;
      if (inherited.kind === 'conditional') delete inherited.predicate;
      if (inherited.kind === 'directory-change') delete inherited.check;
      if (inherited.kind === 'redirect' || inherited.kind === 'source') delete inherited.descriptorResolution;
      if (inherited.kind === 'redirect' || inherited.kind === 'source' || inherited.kind === 'prompt' || inherited.kind === 'script') delete inherited.opening;
      if (inherited.kind === 'script') delete inherited.catalogue;
      if (inherited.kind === 'source' && inherited.stream?.translationRequest) delete inherited.stream.translationRequest.catalogue;
    }
    const localOptions = this.#localOptionScope()?.localOptions;
    const parent = this.#state.tasks[this.#taskId], parentScope = parent?.frames[parent.scope];
    const group = saved.jobControl ? id : parentScope && (parentScope.kind === 'background' || parentScope.kind === 'pipeline') ? parentScope.group : '0';
    frames[scope] = { kind: 'background', coprocess: true, group, script: frame.script, list: frame.list, command: frame.command, phase: 'body', saved,
      locals: this.#inheritedLocals(scope - 1), ...(localOptions ? { localOptions } : {}) };
    frames.push({ kind: 'script', script: command.body, list: 0 });
    this.#state.tasks[id] = { ...structuredClone(saved), random: { seed: crypto.getRandomValues(new Uint32Array(1))[0]!, last: 0 }, processId: id, subshellLevel: (saved.subshellLevel + 1) | 0, kind: 'background', jobControl: false, jobs: [], inheritedJobs: [], currentJob: null, previousJob: null,
      fds, closeOnExec: saved.closeOnExec.filter(fd => Object.hasOwn(fds, String(fd))), status: state.status, frames, signals: [], shellSignals: [], childSignals: 0, writes: [], boundary: null, parent: this.#taskId, scope, endpoints,
      traps: Object.fromEntries(Object.entries(saved.traps).filter(([name, trap]) => trap.source === '' || name === 'ERR' && saved.errtrace || (name === 'RETURN' || name === 'DEBUG') && saved.functrace)), inheritedTraps: saved.inheritedTraps ?? saved.traps, exitTrapFired: false };
    for (const job of [...state.jobs, ...state.inheritedJobs]) delete job.coprocess;
    state.jobs.push({ id, script: frame.script, list: frame.list, command: frame.command, coprocess: { name: frame.name, read: slots[0]!, write: slots[3]!, ready: false },
      number: [...state.inheritedJobs, ...state.jobs].reduce((maximum, job) => job.listed ? Math.max(maximum, job.number) : maximum, 0) + 1,
      controlled: state.jobControl, listed: true, notified: false, status: null, completed: null });
    state.lastBackground = id;
    this.#bindDescriptor(slots[0]!, output + ':r', true); this.#bindDescriptor(slots[3]!, input + ':w', true);
    this.#state.retainedEndpoints.push({ owner: this.#taskId, descriptor: output + ':r' }, { owner: this.#taskId, descriptor: input + ':w' });
    this.#resetCurrentJobs(state); this.#notify(); return id;
  }

  #forkProcess(frame: Extract<Frame, { kind: 'process-start' }>): { child: string; fd: number } {
    const state = this.#task;
    if (Object.keys(this.#state.tasks).length >= this.#state.limits.maxTasks!) throw new Error('Task limit exceeded');
    if (state.jobs.length + state.inheritedJobs.length >= this.#state.limits.maxJobs!) throw new Error('Job limit exceeded');
    const owner = state.frames.slice(this.#state.tasks[this.#taskId]?.scope ?? 0).findLast(entry => entry.kind === 'and-or' || entry.kind === 'background' && entry.foreground);
    if (owner?.kind !== 'and-or' && owner?.kind !== 'background') throw new Error('Missing process substitution command scope');
    const read = this.#availableDescriptor(0), write = this.#availableDescriptor(0, read);
    let fd = 63; while (fd >= 0 && (Object.hasOwn(state.fds, String(fd)) || fd === read || fd === write)) fd--;
    if (fd < 0) fd = frame.mode === 'r' ? read : write;
    const deferred = this.#program[frame.body]!.backtick;
    const body = deferred ? this.#compile(this.#source(frame.body), false, deferred.offsets[0]!, frame.body) : frame.body;
    const child = String(this.#state.nextTask++), pipe = 'p' + this.#state.nextPipe++;
    const saved = structuredClone(this.#environment()), fds = { ...saved.fds };
    const expansion = state.frames.at(-2)!;
    if (expansion.kind !== 'word' && expansion.kind !== 'parameter' && expansion.kind !== 'arithmetic' && expansion.kind !== 'arithmetic-subscript') throw new Error('Invalid process substitution expansion');
    const command = this.#arithmeticOwner(expansion);
    const variables = { ...saved.variables, ...(expansion.prefix && (command.kind === 'simple' || command.kind === 'declaration' || command.kind === 'read' || command.kind === 'let')
      ? { ...command.assignments, ...(command.kind === 'declaration' ? command.pending : {}) } : {}) };
    this.#state.pipes[pipe] = createPipe(this.#state.limits.maxPipelineBytes!);
    this.#state.descriptions[pipe + ':r'] = { kind: 'pipe', pipe, mode: 'r', stat: this.#streamStat() };
    this.#state.descriptions[pipe + ':w'] = { kind: 'pipe', pipe, mode: 'w', stat: (this.#state.descriptions[pipe + ':r'] as Extract<Description, { kind: 'pipe' }>).stat };
    this.#state.retainedPipes.push(pipe);
    const endpoint = pipe + (frame.mode === 'r' ? ':w' : ':r');
    fds[frame.mode === 'r' ? '1' : '0'] = endpoint;
    for (const job of [...saved.jobs, ...saved.inheritedJobs]) if (job.coprocess) { delete fds[String(job.coprocess.read)]; delete fds[String(job.coprocess.write)]; }
    const endpoints: string[] = [];
    for (const descriptor of pipeEndpoints(this.#state, Object.values(fds))) {
      const description = this.#state.descriptions[descriptor];
      if (description?.kind !== 'pipe') continue;
      if (descriptor !== endpoint) retainPipe(this.#state.pipes[description.pipe]!, description.mode === 'r' ? 'read' : 'write');
      endpoints.push(descriptor);
    }
    const frames = structuredClone(state.frames), scope = frames.length - 1;
    for (const inherited of frames) {
      if (inherited.kind === 'redirect') inherited.resources = [];
      if (inherited.kind === 'and-or' || inherited.kind === 'background') delete inherited.processes;
      if (inherited.kind === 'source' && inherited.loading) { delete inherited.loading; inherited.phase = 'read'; }
      if (inherited.kind === 'prompt') delete inherited.loading;
      if (inherited.kind === 'glob') { delete inherited.directory; delete inherited.opening; delete inherited.stat; }
      if (inherited.kind === 'read') delete inherited.probe;
      if (inherited.kind === 'conditional') delete inherited.predicate;
      if (inherited.kind === 'directory-change') delete inherited.check;
      if (inherited.kind === 'redirect' || inherited.kind === 'source') delete inherited.descriptorResolution;
      if (inherited.kind === 'redirect' || inherited.kind === 'source' || inherited.kind === 'prompt' || inherited.kind === 'script') delete inherited.opening;
      if (inherited.kind === 'script') delete inherited.catalogue;
      if (inherited.kind === 'source' && inherited.stream?.translationRequest) delete inherited.stream.translationRequest.catalogue;
    }
    const localOptions = this.#localOptionScope()?.localOptions;
    const parent = this.#state.tasks[this.#taskId], parentScope = parent?.frames[parent.scope];
    const group = parentScope && (parentScope.kind === 'background' || parentScope.kind === 'pipeline') ? parentScope.group : '0';
    frames[scope] = { kind: 'background', group, substitution: { body: frame.body, pipe, mode: frame.mode }, script: frame.script, list: frame.list, command: frame.command,
      phase: 'body', saved, locals: this.#inheritedLocals(scope - 1), ...(localOptions ? { localOptions } : {}) };
    frames.push({ kind: 'script', script: body, list: 0 });
    this.#state.tasks[child] = { ...structuredClone(saved), random: { seed: crypto.getRandomValues(new Uint32Array(1))[0]!, last: 0 }, processId: child, subshellLevel: (saved.subshellLevel + 1) | 0, variables: structuredClone(variables),
      exported: [...new Set([...saved.exported, ...(expansion.prefix && command.kind === 'simple' && command.args.length ? Object.keys(command.assignments) : [])])], kind: 'background', jobControl: false, jobs: [], inheritedJobs: [], currentJob: null, previousJob: null,
      fds, closeOnExec: saved.closeOnExec.filter(fd => Object.hasOwn(fds, String(fd))), status: state.status, frames, signals: [], shellSignals: [], childSignals: 0, writes: [], boundary: null, parent: this.#taskId, scope, endpoints,
      traps: Object.fromEntries(Object.entries(saved.traps).filter(([name, trap]) => trap.source === '' || name === 'ERR' && saved.errtrace || (name === 'RETURN' || name === 'DEBUG') && saved.functrace)), inheritedTraps: saved.inheritedTraps ?? saved.traps, exitTrapFired: false };
    state.jobs.push({ id: child, script: frame.script, list: frame.list, command: frame.command, substitution: frame.body,
      number: [...state.inheritedJobs, ...state.jobs].reduce((maximum, job) => Math.max(maximum, job.number), 0) + 1,
      controlled: false, listed: false, notified: true, status: null, completed: null });
    state.lastBackground = child;
    const descriptor = pipe + ':' + frame.mode;
    (owner.processes ??= []).push({ fd, descriptor }); this.#bindDescriptor(fd, descriptor);
    this.#notify(); return { child, fd };
  }

  #releaseProcesses(frame: Extract<Frame, { kind: 'and-or' | 'background' }>): FrameBoundary | undefined {
    while (frame.processes?.length) {
      const resource = frame.processes.at(-1)!;
      if (!resource.closing) {
        resource.closing = true;
        return { kind: 'before-process-release', sequence: ++this.#state.sequence, offset: this.#program[frame.script]!.lists[frame.list]!.commands[frame.command - Number(frame.kind === 'and-or')]!.offset, fd: resource.fd };
      }
      if (this.#task.fds[String(resource.fd)] === resource.descriptor) this.#bindDescriptor(resource.fd, undefined);
      this.#state.retainedEndpoints.push({ owner: this.#taskId, descriptor: resource.descriptor }); frame.processes.pop();
    }
    delete frame.processes;
  }

  #forkJob(frame: Extract<Frame, { kind: 'background-start' | 'pipeline-join' | 'subshell' | 'simple' }>): string {
    if (Object.keys(this.#state.tasks).length >= this.#state.limits.maxTasks!) throw new Error('Task limit exceeded');
    if (this.#task.jobs.length + this.#task.inheritedJobs.length >= this.#state.limits.maxJobs!) throw new Error('Job limit exceeded');
    const foreground = frame.kind !== 'background-start';
    if (!foreground) this.#admitCommand();
    this.#cleanupJobs();
    const id = String(this.#state.nextTask++);
    const list = this.#program[frame.script]!.lists[frame.list]!, command = list.commands[frame.command]!;
    const processes = (foreground || list.commands.length === 1) && command.kind === 'pipeline' ? command.stages.map(() => ({ id: String(this.#state.nextTask++), status: null })) : undefined;
    const saved = structuredClone(this.#environment());
    const fds: Record<string, string> = foreground || saved.jobControl ? { ...saved.fds } : { ...saved.fds, '0': 'stdin' };
    if (!(foreground && frame.kind === 'simple' && command.redirects.length)) for (const job of [...saved.jobs, ...saved.inheritedJobs]) if (job.coprocess) { delete fds[String(job.coprocess.read)]; delete fds[String(job.coprocess.write)]; }
    const endpoints: string[] = [];
    for (const descriptor of pipeEndpoints(this.#state, Object.values(fds))) {
      const description = this.#state.descriptions[descriptor];
      if (description?.kind !== 'pipe') continue;
      retainPipe(this.#state.pipes[description.pipe]!, description.mode === 'r' ? 'read' : 'write'); endpoints.push(descriptor);
    }
    const frames = structuredClone(this.#task.frames);
    for (const inherited of frames) {
      if (inherited.kind === 'redirect') inherited.resources = [];
      if (inherited.kind === 'and-or' || inherited.kind === 'background') delete inherited.processes;
      if (inherited.kind === 'source' && inherited.loading) { delete inherited.loading; inherited.phase = 'read'; }
      if (inherited.kind === 'prompt') delete inherited.loading;
      if (inherited.kind === 'glob') { delete inherited.directory; delete inherited.opening; delete inherited.stat; }
      if (inherited.kind === 'read') delete inherited.probe;
      if (inherited.kind === 'conditional') delete inherited.predicate;
      if (inherited.kind === 'directory-change') delete inherited.check;
      if (inherited.kind === 'redirect' || inherited.kind === 'source') delete inherited.descriptorResolution;
      if (inherited.kind === 'redirect' || inherited.kind === 'source' || inherited.kind === 'prompt' || inherited.kind === 'script') delete inherited.opening;
      if (inherited.kind === 'script') delete inherited.catalogue;
      if (inherited.kind === 'source' && inherited.stream?.translationRequest) delete inherited.stream.translationRequest.catalogue;
    }
    const scope = frames.length - 1;
    const localOptions = this.#localOptionScope()?.localOptions;
    const parent = this.#state.tasks[this.#taskId], parentScope = parent?.frames[parent.scope];
    const group = saved.jobControl ? id : parentScope && (parentScope.kind === 'background' || parentScope.kind === 'pipeline') ? parentScope.group : '0';
    frames[scope] = { kind: 'background', group, ...(frame.debugged ? { debugged: true } as const : {}), ...(foreground ? { foreground: true } as const : {}), script: frame.script, list: frame.list, command: frame.command, phase: 'body', saved,
      locals: this.#inheritedLocals(scope - 1), ...(localOptions ? { localOptions } : {}) };
    frames.push(foreground ? structuredClone(frame) : { kind: 'and-or', script: frame.script, list: frame.list, command: 0 });
    this.#state.tasks[id] = { ...structuredClone(saved), random: { seed: crypto.getRandomValues(new Uint32Array(1))[0]!, last: 0 }, processId: id, subshellLevel: (saved.subshellLevel + Number(processes === undefined)) | 0, kind: 'background', jobControl: false, jobs: [], inheritedJobs: [], currentJob: null, previousJob: null, fds, closeOnExec: saved.closeOnExec.filter(fd => Object.hasOwn(fds, String(fd))), status: this.#task.status, frames, signals: [], shellSignals: [], childSignals: 0, writes: [], boundary: null,
      parent: this.#taskId, scope, endpoints, traps: Object.fromEntries(Object.entries(saved.traps).filter(([name, trap]) => trap.source === '' || name === 'ERR' && saved.errtrace || (name === 'RETURN' || name === 'DEBUG') && saved.functrace)),
      inheritedTraps: saved.inheritedTraps ?? saved.traps, exitTrapFired: false };
    this.#task.jobs.push({ id, script: frame.script, list: frame.list, ...(foreground ? { command: frame.command } : {}), number: [...this.#task.inheritedJobs, ...this.#task.jobs].reduce((maximum, job) => job.listed ? Math.max(maximum, job.number) : maximum, 0) + 1, controlled: this.#task.jobControl, listed: true, notified: false, status: null, completed: null, ...(processes ? { processes } : {}) });
    if (foreground) this.#task.frames[this.#task.frames.length - 1] = { kind: 'foreground-wait', script: frame.script, list: frame.list, command: frame.command, phase: 'wait', selected: id, status: 0, statuses: null };
    else this.#task.lastBackground = processes?.at(-1)?.id ?? id;
    this.#resetCurrentJobs(this.#task); this.#notify(); return id;
  }

  #finishLastpipe(frame: Extract<Frame, { kind: 'pipeline-join' }>): FrameBoundary | undefined {
    const last = frame.last;
    if (!last || last.phase === 'pending' || last.phase === 'done') return;
    const state = this.#task;
    if (last.phase === 'body') {
      last.status = state.status & 255; last.phase = 'leave';
      this.#eventSource = this.#source(frame.script);
      return { kind: 'pipeline-stage-leave', sequence: ++this.#state.sequence,
        offset: this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!.offset, index: frame.index - 1 };
    }
    if (last.stdin === null) delete state.fds['0']; else state.fds['0'] = last.stdin;
    last.stdin = null; last.phase = 'done'; this.#notify();
  }

  #forkPipelineStage(frame: Extract<Frame, { kind: 'pipeline-join' }>, script: number): void {
    if (Object.keys(this.#state.tasks).length >= this.#state.limits.maxTasks!) throw new Error('Task limit exceeded');
    this.#cleanupJobs();
    const job = this.#ownedJob(this.#taskId)?.job;
    const id = job?.processes && !job.lastpipe && job.script === frame.script && job.list === frame.list && frame.command === (job.command ?? 0) ? job.processes[frame.index]!.id : String(this.#state.nextTask++);
    const saved = structuredClone(this.#environment());
    const input = frame.index === 0 ? null : frame.pipes[frame.index - 1]! + ':r';
    const output = frame.index === frame.pipes.length ? null : frame.pipes[frame.index]! + ':w';
    const fds = { ...saved.fds }; if (input) fds['0'] = input; if (output) fds['1'] = output;
    for (const job of [...saved.jobs, ...saved.inheritedJobs]) if (job.coprocess) { delete fds[String(job.coprocess.read)]; delete fds[String(job.coprocess.write)]; }
    const endpoints: string[] = [];
    for (const descriptor of pipeEndpoints(this.#state, Object.values(fds))) {
      const description = this.#state.descriptions[descriptor];
      if (description?.kind !== 'pipe') continue;
      if (descriptor !== input && descriptor !== output) retainPipe(this.#state.pipes[description.pipe]!, description.mode === 'r' ? 'read' : 'write');
      endpoints.push(descriptor);
    }
    const frames = structuredClone(this.#task.frames);
    for (const inherited of frames) {
      if (inherited.kind === 'redirect') inherited.resources = [];
      if (inherited.kind === 'and-or' || inherited.kind === 'background') delete inherited.processes;
      if (inherited.kind === 'source' && inherited.loading) { delete inherited.loading; inherited.phase = 'read'; }
      if (inherited.kind === 'prompt') delete inherited.loading;
      if (inherited.kind === 'glob') { delete inherited.directory; delete inherited.opening; delete inherited.stat; }
      if (inherited.kind === 'read') delete inherited.probe;
      if (inherited.kind === 'conditional') delete inherited.predicate;
      if (inherited.kind === 'directory-change') delete inherited.check;
      if (inherited.kind === 'redirect' || inherited.kind === 'source') delete inherited.descriptorResolution;
      if (inherited.kind === 'redirect' || inherited.kind === 'source' || inherited.kind === 'prompt' || inherited.kind === 'script') delete inherited.opening;
      if (inherited.kind === 'script') delete inherited.catalogue;
      if (inherited.kind === 'source' && inherited.stream?.translationRequest) delete inherited.stream.translationRequest.catalogue;
    }
    const scope = frames.length - 1;
    const localOptions = this.#localOptionScope()?.localOptions;
    const parent = this.#state.tasks[this.#taskId], parentScope = parent?.frames[parent.scope];
    const group = saved.jobControl ? frame.stages[0]?.id ?? id : parentScope && (parentScope.kind === 'background' || parentScope.kind === 'pipeline') ? parentScope.group : '0';
    const expanding = this.#program[script]!.lists[0]?.commands[0]?.kind === 'simple' && !(job?.processes && this.#program[job.script]!.lists[job.list]!.background && job.script === frame.script && job.list === frame.list);
    frames[scope] = { kind: 'pipeline', ...(frame.debugged ? { debugged: true } as const : {}), ...(expanding ? { expanding: true } as const : {}), group, script: frame.script, list: frame.list, command: frame.command, phase: 'body', index: frame.index,
      input, output, saved, locals: this.#inheritedLocals(scope - 1), ...(localOptions ? { localOptions } : {}) };
    frames.push({ kind: 'script', script, list: 0 });
    this.#state.tasks[id] = { ...structuredClone(saved), random: { seed: crypto.getRandomValues(new Uint32Array(1))[0]!, last: 0 }, processId: id, subshellLevel: (saved.subshellLevel + Number(!expanding)) | 0, kind: 'pipeline', jobControl: false, jobs: [], inheritedJobs: [], currentJob: null, previousJob: null, fds, closeOnExec: saved.closeOnExec.filter(fd => Object.hasOwn(fds, String(fd))), status: frame.status, frames, signals: [], shellSignals: [], childSignals: 0, writes: [], boundary: null, parent: this.#taskId, scope, endpoints,
      traps: Object.fromEntries(Object.entries(saved.traps).filter(([name, trap]) => trap.source === '' || name === 'ERR' && saved.errtrace || (name === 'RETURN' || name === 'DEBUG') && saved.functrace)), inheritedTraps: saved.inheritedTraps ?? saved.traps, exitTrapFired: false };
    frame.stages.push({ id, status: null }); delete frame.debugged; this.#notify();
  }

  async #readSource(frame: Extract<Frame, { kind: "source" }>): Promise<true | FrameBoundary | undefined> {
    const state = this.#task;
    if (typeof frame.path === 'string') validatePath(frame.path);
    else new BytePath(valueBytes(frame.path));
    if (!frame.path.length) throw new FsError("ENOENT");
    const search = frame.search ??= { value: readVariable({ ...state.variables, ...frame.assignments }, 'PATH', amount => this.#patternWork(amount), [], state) ?? null, index: 0 };
    const paths = sourcePaths(frame.path, search.value);
    while (search.index < paths.length) {
      const candidate = paths[search.index]!;
      const path = indexValue(candidate, '/') === 0 ? candidate : joinValues([state.cwd, '/', candidate]);
      let id: string;
      const pending = frame.opening && this.#state.openings[frame.opening.id];
      let inherited = pending?.descriptor ?? undefined;
      try {
        if (!pending) {
          const alias = this.#advanceDescriptorResolution(frame, path, false);
          if (alias === undefined || typeof alias === 'object' && alias !== null) return alias;
          inherited = alias === null ? undefined : state.fds[String(alias)];
        }
        const description = inherited === undefined ? undefined : this.#state.descriptions[inherited];
        if (description && description.kind !== 'file') {
          if (!['empty', 'input', 'document', 'pipe'].includes(description.kind)) throw new FsError('EACCES');
          frame.name = candidate; frame.path = path; frame.source = []; delete frame.search;
          frame.stream = { descriptor: description.kind === 'pipe' ? this.#openShellPipe(description, 'r') : inherited!, bytes: [], eof: false, offset: 0, origin: null, byteLocale: null, extglob: null, disabledBuiltins: null, aliases: null, translation: null }; return true;
        }
        const opened = this.#advanceFileOpen(frame, { path, mode: 'r', permissions: 0o666 & ~state.umask, exclusive: false, descriptor: inherited ?? null });
        if (typeof opened !== 'string') return opened;
        id = opened;
      } catch (reason) {
        if (this.#failure) throw this.#failure.reason;
        this.#options.signal?.throwIfAborted();
        if (!(reason instanceof FsError) || !['ENOENT', 'ENOTDIR', 'EACCES', 'EISDIR'].includes(reason.code) || search.index + 1 === paths.length) { delete frame.search; throw reason; }
        search.index++; continue;
      }
      const file = this.#file(id).file;
      if (file.attr.type === 'directory') {
        // Retained ownership also covers an unsuccessful directory operand.
        frame.loading = { descriptor: id, bytes: [], error: new FsError('EISDIR').message };
        frame.name = candidate; frame.path = path; frame.phase = 'release'; delete frame.search;
        return { kind: 'before-close', sequence: ++this.#state.sequence, offset: this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!.offset, binding: id };
      }
      frame.name = candidate; frame.path = path; delete frame.search;
      if (inherited !== undefined || file.attr.type !== 'file') {
        frame.source = [];
        frame.stream = { descriptor: id, bytes: [], eof: false, offset: 0, origin: null, byteLocale: null, extglob: null, disabledBuiltins: null, aliases: null, translation: null };
      } else frame.loading = { descriptor: id, bytes: [] };
      return true;
    }
    throw new Error('Invalid source search');
  }

  #source(script: number): Value {
    const entry = this.#state.sources.findLast(entry => entry.script <= script);
    if (entry?.origin === undefined) return entry?.source ?? this.#state.source;
    return entry.origin === 0 ? this.#state.source : this.#state.sources.find(source => source.script === entry.origin)!.source!;
  }

  #translationLocale(): TranslationLocale & Translation {
    const variable = (name: string): string => {
      const value = readVariable(this.#task.variables, name, amount => this.#patternWork(amount), this.#task.namerefs, this.#task);
      return typeof value === 'string' ? value : '';
    };
    return { locale: variable('LC_ALL') || variable('LC_MESSAGES') || variable('LANG'), language: this.#task.messageLanguage, domain: readVariable(this.#task.variables, 'TEXTDOMAIN', amount => this.#patternWork(amount), this.#task.namerefs, this.#task) ?? '',
      directory: readVariable(this.#task.variables, 'TEXTDOMAINDIR', amount => this.#patternWork(amount), this.#task.namerefs, this.#task) ?? '', cwd: this.#task.cwd, literal: this.#task.noexpand_translation, values: [] };
  }

  async #readCatalogue(path: Value, request: { message: Value; offset: number }, frame: Extract<Frame, { kind: 'script' | 'source' }>): Promise<Value | null | FrameBoundary | undefined> {
    const owner = frame.kind === 'script' ? frame : frame.stream!.translationRequest!;
    if (!owner.catalogue) {
      let id: string;
      try {
        const opened = this.#advanceFileOpen(frame, { path, mode: 'r', permissions: 0o666 & ~this.#task.umask, exclusive: false, descriptor: null });
        if (typeof opened !== 'string') return opened;
        id = opened;
      } catch (reason) {
        if (this.#failure) throw this.#failure.reason;
        this.#options.signal?.throwIfAborted();
        if (!(reason instanceof FsError) || !['ENOENT', 'ENOTDIR', 'EACCES', 'EISDIR'].includes(reason.code)) throw reason;
        return null;
      }
      const file = this.#file(id).file;
      owner.catalogue = { descriptor: id, bytes: [], phase: file.attr.type === 'file' ? 'input' : 'release' };
      if (owner.catalogue.phase === 'release') return { kind: 'before-close', sequence: ++this.#state.sequence, offset: request.offset, binding: id };
    }
    const loading = owner.catalogue;
    if (loading.phase === 'input') {
      for (;;) {
        const remaining = Math.min(this.#state.limits.maxReadBytes! - loading.bytes.length,
          this.#state.limits.maxInputBytes === undefined ? Infinity : this.#state.limits.maxInputBytes - this.#state.inputBytes);
        const consumed = await this.#input(loading.descriptor, (bytes, start, end) => {
          if (end - start > remaining) throw new Error('Translation input byte limit exceeded');
          for (let cursor = start; cursor < end; cursor++) loading.bytes.push(bytes[cursor]!);
          return end - start;
        });
        if (typeof consumed !== 'number') return consumed;
        if (consumed < 0) return;
        if (consumed > 0) continue;
        loading.phase = 'release';
        return { kind: 'before-close', sequence: ++this.#state.sequence, offset: request.offset, binding: loading.descriptor };
      }
    }
    const closed = this.#advanceFileClose(loading.descriptor); if (closed !== true) return closed;
    this.#state.retained.splice(this.#state.retained.indexOf(loading.descriptor), 1); delete owner.catalogue;
    return catalogueTranslation(Uint8Array.from(loading.bytes), request.message, amount => this.#patternWork(amount));
  }

  async #translateUnit(frame: Extract<Frame, { kind: 'script' }>): Promise<FrameBoundary | undefined> {
    const request = this.#program[frame.script]!.translation!;
    const entry = this.#state.sources.find(entry => entry.script === frame.script);
    const settings = entry?.translation ?? this.#state.rootTranslation!;
    const paths = request.message.length ? cataloguePaths(settings, amount => this.#patternWork(amount)) : [];
    if (frame.translating === undefined) {
      frame.translating = 0;
      return { kind: 'before-translation', sequence: ++this.#state.sequence, offset: request.offset, message: request.message, path: paths[0] ?? null };
    }
    if (frame.translating % 2) {
      frame.translating++;
      return { kind: 'before-translation', sequence: ++this.#state.sequence, offset: request.offset, message: request.message, path: paths[frame.translating / 2] ?? null };
    }
    const path = paths[frame.translating / 2] ?? null;
    const translated = path === null ? null : await this.#readCatalogue(path, request, frame);
    if (translated === undefined || translated !== null && typeof translated === 'object' && !Array.isArray(translated)) return translated;
    if (translated === null && frame.translating / 2 + 1 < paths.length) frame.translating++;
    else {
      const translation = { ...settings, values: [...settings.values, { message: request.message, value: translated }] };
      const original: Snapshot['sources'][number] = entry ?? { script: 0, source: this.#state.source, lineOffset: 0, filename: null, offset: 0, byteLocale: this.#state.rootLocale,
        aliasLocale: this.#state.rootLocale, extglob: false, disabledBuiltins: [], aliases: [] };
      let script = this.#state.sources.find(unit => unit.translatedFrom === frame.script && JSON.stringify(unit.translation) === JSON.stringify(translation))?.script;
      if (script === undefined) {
        const source = this.#source(frame.script); script = this.#program.length;
        this.#patternWork(source.length + 1);
        const { backtick, ...options } = original;
        parse(source, this.#state.limits.maxSyntaxDepth, this.#program, false, { ...options, translation, work: amount => this.#patternWork(amount),
          ...(backtick === undefined ? {} : { backtick: this.#program[backtick]!.backtick! }) });
        this.#state.sources.push({ ...original, script, translation, translatedFrom: frame.script });
      }
      frame.origin ??= frame.script; frame.script = script; delete frame.translating;
    }
    return { kind: 'after-translation', sequence: ++this.#state.sequence, offset: request.offset, message: request.message, path };
  }

  async #prompt(input: Value, frame: Extract<Frame, { kind: 'prompt' }>): Promise<Value | undefined> {
    const state = this.#task, work = (amount: number): void => this.#patternWork(amount);
    const read = (name: string): Value => readVariable(state.variables, name, work, state.namerefs, this.#task) ?? '';
    const parts: Value[] = [frame.value];
    frame.now ??= Date.now();
    const append = (value: Value, literal = false): void => {
      work(value.length + 1);
      if (literal && state.promptvars) {
        for (const unit of valueCharacters(value, true)) {
          if (unit === '$' || unit === '`' || unit === '\\') parts.push('\\');
          parts.push(unit);
        }
      } else parts.push(value);
    };
    for (let index = frame.cursor; index < input.length; index++) {
      work(1);
      const unit = sliceValue(input, index, index + 1);
      if (unit !== '\\' || index + 1 === input.length) { append(unit); continue; }
      const escape = sliceValue(input, ++index, index + 1);
      const uidValue = read('EUID') || read('UID');
      const uid = this.#options.predicateIdentity?.effectiveUid ?? (typeof uidValue === 'string' && uidValue.length > 0 && [...uidValue].every(character => character >= '0' && character <= '9') && Number.isSafeInteger(Number(uidValue)) ? Number(uidValue) : null);
      const path = escape === 'u' && uid !== null && frame.identity.passwd === undefined ? '/etc/passwd' : (escape === 'h' || escape === 'H') && frame.identity.hostname === undefined ? '/etc/hostname' : undefined;
      if (path) { frame.cursor = index - 1; frame.value = joinValues(parts); frame.reading = path; frame.phase = 'read'; return; }
      if (escape === 'a') append('\x07');
      else if (escape === 'e') append('\x1b');
      else if (escape === 'n') append('\n');
      else if (escape === 'r') append('\r');
      else if (escape === '\\') append('\\');
      else if (escape === '[' || escape === ']') continue;
      else if (escape === '#') append('0');
      else if (escape === '!') append('1');
      else if (escape === 'j') append(String(state.jobs.length));
      else if (escape === 's') {
        const slash = typeof state.argv0 === 'string' ? state.argv0.lastIndexOf('/') : state.argv0.lastIndexOf(47);
        const name = sliceValue(state.argv0, slash + 1);
        append(sliceValue(name, indexValue(name, '-') === 0 ? 1 : 0), true);
      }
      else if (escape === '$') append(uid === 0 ? '#' : '$', true);
      else if (escape === 'u') {
        let name: Value | undefined;
        const passwd = frame.identity.passwd;
        if (passwd) for (let start = 0; start < passwd.length;) {
          let end = indexValue(passwd, '\n', start); if (end < 0) end = passwd.length;
          const row = sliceValue(passwd, start, end); start = end + 1; work(row.length + 1);
          if (sliceValue(row, 0, 1) === '#') continue;
          const first = indexValue(row, ':'), second = indexValue(row, ':', first + 1), third = indexValue(row, ':', second + 1);
          if (first > 0 && second > first && third > second && equalValues(sliceValue(row, second + 1, third), String(uid))) { name = sliceValue(row, 0, first); break; }
        }
        append(name ?? (uid === 0 ? 'root' : uid === 65534 ? 'nobody' : uid === 1 ? 'daemon' : uid !== null ? String(uid) : read('USER') || read('LOGNAME') || 'sandbox'), true);
      }
      else if (escape === 'h' || escape === 'H') {
        const file = frame.identity.hostname, newline = file ? indexValue(file, '\n') : -1;
        const host = (file && (newline < 0 ? file : sliceValue(file, 0, newline))) || read('HOSTNAME') || 'localhost';
        append(escape === 'h' && indexValue(host, '.') >= 0 ? sliceValue(host, 0, indexValue(host, '.')) : host, true);
      } else if (escape === 'l') {
        const tty = read('TTY'); const separator = typeof tty === 'string' ? tty.lastIndexOf('/') : tty.lastIndexOf(47);
        append(tty.length ? sliceValue(tty, separator + 1) : 'tty', true);
      } else if (escape === 'v' || escape === 'V') {
        let version = read('BASH_VERSION') || '5.2.0';
        if (typeof version === 'string') {
          let end = 0; while (end < version.length && (version[end] === '.' || version[end]! >= '0' && version[end]! <= '9')) end++;
          version = version.slice(0, end).split('.').slice(0, escape === 'v' ? 2 : 3).join('.');
        }
        append(version, true);
      } else if (escape === 'w' || escape === 'W') {
        let directory: Value = state.cwd;
        const home = read('HOME');
        if (home.length && home !== '/' && (equalValues(directory, home) || indexValue(directory, joinValues([home, '/'])) === 0)) directory = joinValues(['~', sliceValue(directory, home.length)]);
        if (escape === 'W' && directory !== '/' && directory !== '~') {
          const separator = typeof directory === 'string' ? directory.lastIndexOf('/') : directory.lastIndexOf(47);
          directory = sliceValue(directory, separator + 1);
        } else if (escape === 'w') {
          const length = decimalInteger(read('PROMPT_DIRTRIM'), work);
          if (length !== null && length > 0n && typeof directory === 'string') {
            const components = directory.split('/');
            if (BigInt(components.length - 1) > length) directory = (components[0] === '~' ? '~/' : '') + '.../' + components.slice(-Number(length)).join('/');
          }
        }
        append(directory, true);
      } else if (typeof escape === 'string' && escape >= '0' && escape <= '7') {
        let octal = escape;
        while (octal.length < 3 && index + 1 < input.length) {
          const next = sliceValue(input, index + 1, index + 2);
          if (typeof next !== 'string' || next < '0' || next > '7') break;
          octal += next; index++;
        }
        if (octal.length !== 3) { append(joinValues(['\\', octal])); continue; }
        const byte = Number.parseInt(octal, 8) & 255;
        if (byte) append(valueFromBytes(Uint8Array.of(byte)));
      } else if (escape === 'd' || escape === 't' || escape === 'T' || escape === '@' || escape === 'A' || escape === 'D' && sliceValue(input, index + 1, index + 2) === '{') {
        let format: Value = escape === 'd' ? '%a %b %d' : escape === 't' ? '%H:%M:%S' : escape === 'T' ? '%I:%M:%S' : escape === '@' ? '%I:%M %p' : '%H:%M';
        if (escape === 'D') {
          const end = indexValue(input, '}', index + 2);
          const stop = end < 0 ? input.length : end;
          format = sliceValue(input, index + 2, stop); if (!format.length) format = '%X'; index = stop;
        }
        const env: Record<string, string> = {};
        for (const name of ['LC_ALL', 'LC_TIME', 'LANG', 'TZ']) { const value = read(name); setEnvironmentValue(env, name, typeof value === 'string' ? value : shellValueFromBytes(valueBytes(value))); }
        append(await promptTime(format, BigInt(Math.floor(frame.now / 1000)), env, this.#options.signal ?? new AbortController().signal, work), true);
      } else append(joinValues(['\\', escape]));
    }
    frame.cursor = input.length; return joinValues(parts);
  }

  #startCompound(frame: Extract<Frame, { kind: 'declaration' | 'export' }>, kind: 'indexed' | 'associative'): FrameBoundary | null {
    const script = this.#program[frame.compound!]!;
    const source = this.#source(frame.compound!);
    const equals = indexValue(source, '='), name = valueString(sliceValue(source, 0, sliceValue(source, equals - 1, equals) === '+' ? equals - 1 : equals));
    frame.phase = 'compound';
    if (frame.kind === 'declaration') frame.word = 0;
    else frame.pending ??= {};
    if (script.translation) { this.#task.frames.push({ kind: 'script', script: frame.compound!, list: 0, compoundKind: kind }); return null; }
    const command = this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!;
    if (script.error !== undefined) {
      frame.phase = 'compound-error';
      return { kind: 'before-array-error', sequence: ++this.#state.sequence, offset: command.offset, name, message: joinValues([script.error, '\n']) };
    }
    this.#task.frames.push({ kind: 'array-assignment', script: frame.script, list: frame.list, command: frame.command, word: 0,
      reference: frame.compound!, phase: 'values', arrayKind: kind, values: [], keys: [], index: 0, field: 0, next: '0', key: null, expression: '', evaluation: null });
    return null;
  }

  #compile(source: Value, syntax: boolean | 'indexed' | 'indexed-source' | 'literal' | 'compound' = false, offset = 0, backtick?: number, filename?: Value | null, lineOffset?: number, prompt = false): number {
    const frame = this.#task.frames.at(-1);
    const file = syntax === false && !prompt && backtick === undefined && (offset > 0
      ? this.#state.sources.findLast(entry => entry.script <= (frame?.script ?? 0))?.file === true
      : frame?.kind === 'source' && !frame.stream && frame.phase === 'start');
    const compound = syntax === 'compound', literal = syntax === 'literal', indexed = syntax === 'indexed' || syntax === 'indexed-source', reference = syntax === true || syntax === 'indexed' || literal;
    lineOffset ??= offset > 0 || backtick !== undefined ? this.#state.sources.findLast(entry => entry.script <= (backtick ?? this.#task.frames.at(-1)?.script ?? 0))?.lineOffset ?? 0 : 0;
    filename ??= this.#state.sources.findLast(entry => entry.script <= (this.#task.frames.at(-1)?.script ?? 0))?.filename ?? null;
    const locale = readVariable(this.#task.variables, 'LC_ALL', amount => this.#patternWork(amount), this.#task.namerefs, this.#task) || readVariable(this.#task.variables, 'LC_CTYPE', amount => this.#patternWork(amount), this.#task.namerefs, this.#task) || readVariable(this.#task.variables, 'LANG', amount => this.#patternWork(amount), this.#task.namerefs, this.#task);
    const aliasLocale = locale === 'C' || locale === 'POSIX';
    const byteLocale = (backtick === undefined ? undefined : this.#program[backtick]!.backtick!.byteLocale) ?? aliasLocale;
    const aliases = this.#task.expand_aliases ? [...this.#task.aliases] : [];
    let translation: (TranslationLocale & Translation) | undefined;
    const existing = this.#state.sources.find(entry => (entry.compound === true) === compound && (entry.file === true) === file && (entry.literal === true) === literal && (entry.indexed === true) === indexed && (entry.prompt === true) === prompt && entry.translatedFrom === undefined && (entry.translation === undefined || JSON.stringify(entry.translation) === JSON.stringify(translation ??= this.#translationLocale())) && entry.lineOffset === lineOffset && (filename === null ? entry.filename === null : entry.filename !== null && equalValues(entry.filename, filename!)) && JSON.stringify(entry.aliases) === JSON.stringify(aliases) && entry.end === undefined && (entry.reference === true) === reference && entry.offset === offset && entry.byteLocale === byteLocale && entry.aliasLocale === aliasLocale && entry.extglob === this.#task.extglob && JSON.stringify(entry.disabledBuiltins) === JSON.stringify(this.#task.disabledBuiltins) && entry.backtick === backtick && equalValues(this.#source(entry.script), source));
    if (existing) return existing.script;
    const script = this.#program.length;
    parse(source, this.#state.limits.maxSyntaxDepth, this.#program, reference, { work: amount => this.#patternWork(amount), ...(compound ? { compound: true } : {}), ...(file ? { file: true } : {}), ...(literal ? { literal: true } : {}), ...(indexed ? { indexed: true } : {}), ...(prompt ? { prompt: true } : {}), lineOffset, offset, byteLocale, aliasLocale, extglob: this.#task.extglob, disabledBuiltins: [...this.#task.disabledBuiltins], aliases, ...(backtick === undefined ? {} : { backtick: this.#program[backtick]!.backtick! }) });
    const origin = offset > 0 || backtick !== undefined ? lineOffset === 0 && filename === null && equalValues(source, this.#state.source) ? 0 : this.#state.sources.find(entry => (backtick !== undefined || (entry.file === true) === file) && entry.lineOffset === lineOffset && entry.source !== undefined && (filename === null ? entry.filename === null : entry.filename !== null && equalValues(entry.filename, filename!)) && equalValues(entry.source, source))?.script : undefined;
    this.#state.sources.push({ ...(compound ? { compound: true } : {}), ...(file ? { file: true } : {}), ...(literal ? { literal: true } : {}), ...(indexed ? { indexed: true } : {}), ...(prompt ? { prompt: true } : {}), lineOffset, filename, ...(origin === undefined ? { source } : { origin }), script, offset, byteLocale, aliasLocale, extglob: this.#task.extglob, disabledBuiltins: [...this.#task.disabledBuiltins], aliases, ...(reference ? { reference: true } : {}), ...(backtick === undefined ? {} : { backtick }) });
    if (this.#program[script]!.translation) this.#state.sources.at(-1)!.translation = translation ?? this.#translationLocale();
    return script;
  }

  #startExitTrap(): FrameBoundary | undefined {
    const state = this.#task;
    if (!state.traps.EXIT || state.exitTrapFired) return;
    state.exitTrapFired = true;
    const trap = state.traps.EXIT;
    if (!trap.source) return;
    state.frames.push({ ...trap, kind: "trap", signal: "EXIT", phase: "enter", body: null, status: state.status, pipelineStatus: structuredClone(state.variables.PIPESTATUS ?? null) });
    this.#eventSource = this.#source(trap.script);
    const command = this.#program[trap.script]!.lists[trap.list]!.commands[trap.command]!;
    return { kind: "trap-enter", sequence: ++this.#state.sequence, offset: command.offset, signal: "EXIT" };
  }

  async #local(args: Value[], assignments: Variables, arrayKind: 'indexed' | 'associative' | null, inherit: boolean): Promise<number> {
    const state = this.#task;
    const scope = state.frames.findLastIndex(entry => entry.kind === "call" || (entry.kind === "substitution" || entry.kind === "subshell") && (entry.phase === "body" || entry.phase === "finish") || (entry.kind === "pipeline" || entry.kind === "background"));
    const frame = state.frames[scope];
    if (!frame || frame.kind !== "call" && frame.kind !== "substitution" && frame.kind !== "subshell" && frame.kind !== "pipeline" && frame.kind !== "background" || !state.frames.some(entry => entry.kind === "call")) {
      await this.#diagnostic("local: can only be used in a function\n");
      return 1;
    }
    if (args[0] === "--") args = args.slice(1);
    if (args.length === 0 || args.some(argument => indexValue(argument, "-") === 0)) throw new SyntaxError("Unsupported local listing or attributes");
    let status = 0;
    for (const argument of args) {
      const equals = state.frames.at(-1)?.binding?.name === argument ? -1 : indexValue(argument, "=");
      const append = equals > 0 && sliceValue(argument, equals - 1, equals) === '+';
      const name = equals === -1 ? argument : sliceValue(argument, 0, append ? equals - 1 : equals);
      if (typeof name !== 'string' || !identifier(name) && state.frames.at(-1)?.binding?.name !== name) {
        await this.#diagnostic(joinValues(['local: ', name, ': not a valid identifier\n']));
        status = 1; continue;
      }
      if (isArrayVariable(state.variables[name]) && state.variables[name].callStack) {
        const active = state.frames.at(-1);
        const label = active?.kind === 'array-assignment' ? state.diagnosticName : 'local';
        await this.#diagnostic(joinValues([label, label.length ? ': ' : '', name, ': variable may not be assigned value\n'])); status = 1; continue;
      }
      if (state.readonlyVariables.includes(name) && (!state.frames.some(entry => 'locals' in entry && entry.locals[name]?.declared) || Object.hasOwn(this.#inheritedLocals(state.frames.length - 2), name))) { await this.#diagnostic(joinValues(['local: ', variableSpelling(name), ': readonly variable\n'])); status = 1; continue; }
      const temporary = state.frames.slice(scope + 1).findLast(entry => (entry.kind === "eval" || entry.kind === "source" || entry.kind === "mapfile") && Object.hasOwn(entry.locals, name));
      const owner = temporary?.kind === "eval" || temporary?.kind === "source" || temporary?.kind === "mapfile" ? temporary : frame;
      const saved = Object.hasOwn(owner.locals, name);
      const prefixed = Object.hasOwn(assignments, name);
      const binding = prefixed ? assignments[name] : saved || inherit ? state.variables[name] : undefined;
      if (arrayKind && isArrayVariable(binding) && binding.kind !== arrayKind) {
        await this.#diagnostic(`local: ${name}: ${inherit && !saved && !prefixed ? `cannot convert ${binding.kind} to ${arrayKind} array` : 'cannot convert array type'}\n`); status = 1; continue;
      }
      const current = state.variables[name];
      if (current !== undefined && typeof current === 'object' && !Array.isArray(current) && current.kind === 'command') current.value = current.current;
      if (current !== undefined && typeof current === 'object' && !Array.isArray(current) && (current.kind === 'random' || current.kind === 'srandom' || (current.kind === 'seconds' || current.kind === 'epoch-seconds' || current.kind === 'epoch-realtime'))) {
        for (let count = 0; count < 4; count++) sampleDynamic(current, state);
      }
      this.#saveLocal(owner, name);
      if (!saved) {
        if (!inherit) { this.#setInteger(name, false); this.#setTraced(name, false); this.#setCase(name, null); }
        this.#setReadonly(name, false); this.#setNameref(name, false);
        if (inherit && binding !== undefined) Object.defineProperty(state.variables, name, { value: structuredClone(binding), enumerable: true, writable: true, configurable: true });
      }
      owner.locals[name] = { ...owner.locals[name]!, ...(name === 'OPTIND' && !owner.locals[name]!.getopts ? { getopts: structuredClone(state.getopts) } : {}), declared: true };
      const convert = arrayKind !== null && !isArrayVariable(binding);
      if (convert) Object.defineProperty(state.variables, name, { value: { kind: arrayKind, elements: state.localvar_inherit && !prefixed ? orderedElements(binding, amount => this.#patternWork(amount), this.#task) : [],
        ...(typeof binding === 'string' || Array.isArray(binding) ? {} : { unassigned: true }) }, enumerable: true, writable: true, configurable: true });
      if (equals !== -1 || prefixed && !convert) {
        const base = convert ? '' : prefixed ? readVariable(assignments, name, amount => this.#patternWork(amount), [], this.#task) ?? '' : saved ? readVariable(state.variables, name, amount => this.#patternWork(amount), [], this.#task) ?? '' : '';
        const value = equals === -1 ? base : joinValues([append ? base : '', sliceValue(argument, equals + 1)]);
        if (arrayKind || saved && !prefixed) this.#writeVariable(state.variables, name, value, amount => this.#patternWork(amount));
        else Object.defineProperty(state.variables, name, { value, enumerable: true, writable: true, configurable: true });
      }
      else if (!saved && !arrayKind && (!inherit || binding === undefined)) Object.defineProperty(state.variables, name, { value: { kind: 'unset' }, enumerable: true, writable: true, configurable: true });
      if (name === 'OPTIND') this.#syncGetopts();
      if (name === 'GLOBIGNORE') this.#syncGlobIgnore();
      if (prefixed && !state.exported.includes(name)) state.exported.push(name);
    }
    return status;
  }

  #argumentStack(force = false): void {
    const state = this.#task, counts = state.variables.BASH_ARGC, arguments_ = state.variables.BASH_ARGV;
    if (!isArrayVariable(counts) || !isArrayVariable(arguments_) || !counts.argumentStack || !arguments_.argumentStack) return;
    const read = counts.argumentStack.read ? counts.argumentStack : arguments_.argumentStack.read ? arguments_.argumentStack : undefined;
    const initial = read?.values ?? (force || !state.frames.some(frame => frame.kind === 'call' && frame.stacked) ? state.positional : null);
    counts.argumentStack.values = initial; arguments_.argumentStack.values = initial;
    if (force || read) {
      const rebase = !read && counts.elements.length > 0;
      orderedElements(counts, amount => this.#patternWork(amount), this.#task); orderedElements(arguments_, amount => this.#patternWork(amount), this.#task);
      if (rebase) {
        let index = 0;
        for (const frame of state.frames.toReversed()) if (frame.kind === 'source' && frame.argumentCount !== undefined) {
          frame.argumentCount = Number(counts.elements[index++]![1]); frame.argumentRebased = true;
        }
      }
      delete counts.argumentStack; delete arguments_.argumentStack;
    }
  }

  #enterCallStack(frame: Extract<Frame, { kind: 'call' | 'source' }>, name: Value): void {
    if (frame.kind === 'call') this.#task.diagnosticName = name;
    const stacked = frame.kind === 'call' || Boolean(frame.stream || !sourceInput(frame.source!).empty);
    if (stacked) for (const variable of ['FUNCNAME', 'BASH_SOURCE', 'BASH_LINENO']) {
      const value = this.#task.variables[variable];
      if (!isArrayVariable(value) || !value.callStack) continue;
      const entry = variable === 'FUNCNAME' ? name : variable === 'BASH_LINENO' ? String(this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!.endLine) : frame.kind === 'source' ? frame.name
        : this.#state.sources.findLast(entry => entry.script <= frame.body)?.filename ?? 'environment';
      const elements = orderedElements({ kind: value.kind, elements: value.elements }, amount => this.#patternWork(amount), this.#task).map(([key, value]) => [String(BigInt(key as string) + 1n), value] as [Value, Value]);
      elements.unshift(['0', entry]);
      this.#patternWork(entry.length + 1);
      const active = frame.kind === 'call' || this.#task.frames.some(entry => { this.#patternWork(1); return entry.kind === 'call' && entry.stacked; });
      this.#task.variables[variable] = { kind: 'indexed', elements, callStack: true, ...(!active && variable === 'FUNCNAME' ? { unassigned: true } as const : {}) };
    }
    if ((this.#task.extdebug || frame.kind === 'source' && frame.args.length === 0) && (stacked || frame.args.length > 0)) {
      const args = frame.kind === 'source' && frame.args.length === 0 ? [frame.name] : frame.args;
      this.#patternWork(args.reduce((size, value) => size + value.length + 1, 1));
      for (const name of ['BASH_ARGC', 'BASH_ARGV']) {
        const variable = this.#task.variables[name];
        if (!isArrayVariable(variable) || !variable.callStack) continue;
        const values: Value[] = name === 'BASH_ARGC' ? [String(args.length)] : args.toReversed();
        variable.elements = [...values, ...orderedElements(variable, amount => this.#patternWork(amount), this.#task).map(([, value]) => value)].map((value, index) => [String(index), value]);
      }
      this.#argumentStack();
      frame.argumentCount = args.length;
    }
    if (stacked) frame.stacked = true;
  }

  #leaveCallStack(frame: { stacked?: true }): void {
    if (!frame.stacked) return;
    delete frame.stacked;
    const state = this.#task;
    for (const name of ['FUNCNAME', 'BASH_SOURCE', 'BASH_LINENO']) {
      const value = state.variables[name];
      if (!isArrayVariable(value) || !value.callStack) continue;
      const elements = orderedElements({ kind: value.kind, elements: value.elements }, amount => this.#patternWork(amount), this.#task).slice(1).map(([key, value]) => [String(BigInt(key as string) - 1n), value] as [Value, Value]);
      const active = state.frames.some(entry => { this.#patternWork(1); return entry.kind === 'call' && entry.stacked; });
      state.variables[name] = { kind: 'indexed', elements, callStack: true, ...(!active && name === 'FUNCNAME' ? { unassigned: true } as const : {}) };
    }
  }

  #leaveArgumentStack(frame: { kind: 'call' | 'source'; argumentCount?: number; argumentRebased?: true }): void {
    if (frame.argumentCount === undefined) return;
    for (const name of ['BASH_ARGC', 'BASH_ARGV']) {
      const variable = this.#task.variables[name];
      if (!isArrayVariable(variable) || !variable.callStack) continue;
      variable.elements = orderedElements(variable, amount => this.#patternWork(amount), this.#task).slice(name === 'BASH_ARGC' ? 1 : frame.argumentCount).map(([, value], index) => [String(index), value]);
    }
    delete frame.argumentCount;
    if (frame.kind === 'source') delete frame.argumentRebased;
  }

  #leaveCall(frame: Extract<Frame, { kind: "call" | "eval" | "source" | "mapfile" }>): void {
    const state = this.#task;
    if (frame.kind === 'eval') state.currentCommand = frame.currentCommand;
    if (frame.kind === 'call' && frame.errorTrap && !state.traps.ERR) state.traps.ERR = frame.errorTrap;
    if ((frame.kind === 'call' || frame.kind === 'source') && frame.debugTrap && !state.traps.DEBUG) state.traps.DEBUG = frame.debugTrap;
    if (frame.kind === 'call' && frame.returnTrap && !state.traps.RETURN) state.traps.RETURN = frame.returnTrap;
    if (frame.kind === 'call' || frame.kind === 'source') {
      this.#leaveArgumentStack(frame);
      this.#leaveCallStack(frame);
    }

    if ((frame.kind === "call" || frame.kind === "source") && frame.positional !== null) state.positional = frame.positional;
    for (const [name, previous] of Object.entries(frame.locals)) {
      let exported = previous.exported, integer = previous.integer, readonly = previous.readonly, traced = previous.traced, caseAttribute = previous.caseAttribute, nameref = previous.nameref;
      if (Object.hasOwn(state.globalWrites, name) && !state.frames.some(entry => entry !== frame && 'locals' in entry && Object.hasOwn(entry.locals, name))) {
        Object.defineProperty(state.variables, name, { value: state.globalWrites[name]!.value, enumerable: true, writable: true, configurable: true });
        exported = state.globalWrites[name]!.exported; integer = state.globalWrites[name]!.integer; readonly = state.globalWrites[name]!.readonly; traced = state.globalWrites[name]!.traced; caseAttribute = state.globalWrites[name]!.caseAttribute; nameref = state.globalWrites[name]!.nameref;
        delete state.globalWrites[name];
      }
      else if (previous.value === null) delete state.variables[name];
      else Object.defineProperty(state.variables, name, {value:previous.value, enumerable:true, writable:true, configurable:true});
      this.#setInteger(name, integer); this.#setReadonly(name, readonly); this.#setTraced(name, traced); this.#setCase(name, caseAttribute); this.#setNameref(name, nameref);
      if (previous.getopts) state.getopts = previous.getopts;
      state.exported = state.exported.filter(key => key !== name);
      if (exported) state.exported.push(name);
    }
    if (Object.hasOwn(frame.locals, 'GLOBIGNORE')) this.#syncGlobIgnore();
  }

  #restoreRemovedLocals(frame: Extract<Frame, { kind: 'subshell' | 'substitution' }>): void {
    for (const { index, name, binding } of frame.removedLocals ?? []) {
      const owner = this.#task.frames[index]!;
      if ('locals' in owner) Object.defineProperty(owner.locals, name, { value: binding, enumerable: true, writable: true, configurable: true });
    }
    delete frame.removedLocals;
  }

  async #unset(args: Value[], assignments: Variables): Promise<number> {
    let mode: "v" | "f" | "n" | undefined;
    let variables = false;
    let index = 0;
    for (; index < args.length && indexValue(args[index]!, "-") === 0; index++) {
      const option = args[index]!;
      if (option === "--") { index++; break; }
      if (typeof option !== 'string' || !option.slice(1).length || [...option.slice(1)].some(value => !'vfn'.includes(value))) {
        await this.#diagnostic(joinValues(['unset: ', option, ': invalid option\n'])); return 2;
      }
      if (option.includes('f') && (variables || option.includes('v')) || option.includes('v') && mode === 'f') {
        await this.#diagnostic('unset: cannot simultaneously unset a function and a variable\n'); return 1;
      }
      variables ||= option.includes('v');
      mode = option.includes('f') || mode === 'f' ? 'f' : option.includes('n') || mode === 'n' ? 'n' : 'v';
    }
    const names = args.slice(index);
    const state = this.#task;
    let status = 0;
    for (const name of names) {
      if (mode === 'v' && (typeof name !== 'string' || !identifier(name) && !this.#literalVariable(name))) {
        await this.#diagnostic(joinValues(['unset: ', name, ': not a valid identifier\n'])); status = 1; continue;
      }
      if (mode === 'n' && (typeof name !== 'string' || !state.namerefs.includes(name))) continue;
      if (mode !== 'f' && typeof name === 'string' && Object.hasOwn(assignments, name)) continue;
      const local = typeof name === 'string' && state.frames.some(frame => 'locals' in frame && Object.hasOwn(frame.locals, name));
      if (mode === 'f' || mode === undefined && (typeof name !== 'string' || !Object.hasOwn(state.variables, name) && !state.exported.includes(name) && !local)) {
        if (this.#function(name)?.readonly) { await this.#diagnostic(joinValues(['unset: ', name, ': cannot unset: readonly function\n'])); status = 1; continue; }
        state.functions = state.functions.filter(entry => !equalValues(entry.name, name));
      } else if (typeof name === 'string') {
        const dynamic = state.variables[name];
        if (dynamic !== undefined && typeof dynamic === 'object' && !Array.isArray(dynamic) && (dynamic.kind === 'random' || dynamic.kind === 'srandom' || (dynamic.kind === 'seconds' || dynamic.kind === 'epoch-seconds' || dynamic.kind === 'epoch-realtime'))) sampleDynamic(dynamic, state);
        if (name === 'BASH_ARGC' || name === 'BASH_ARGV' || name === 'BASH_SOURCE' || name === 'BASH_LINENO') { await this.#diagnostic(`unset: ${name}: cannot unset\n`); status = 1; continue; }
        if (state.readonlyVariables.includes(name)) { await this.#diagnostic(joinValues(['unset: ', variableSpelling(name), ': cannot unset: readonly variable\n'])); status = 1; continue; }
        for (let index = state.frames.length - 1; index >= 0; index--) {
          const owner = state.frames[index]!;
          if ((owner.kind === 'subshell' || owner.kind === 'substitution') && owner.saved || owner.kind === 'pipeline' || owner.kind === 'background') break;
          if (owner.kind === 'mapfile' && (owner.binding?.name ?? owner.name) === name && owner.phase !== 'enter' && owner.phase !== 'clear') owner.detached = true;
          if ('locals' in owner && Object.hasOwn(owner.locals, name)) break;
        }
        const owner = state.frames.findLast(entry => 'locals' in entry && Object.hasOwn(entry.locals, name));
        const scope = this.#localOptionScope();
        const local = owner && 'locals' in owner ? owner.locals[name] : undefined;
        const own = owner && scope && state.frames.indexOf(owner) >= state.frames.indexOf(scope);
        if (owner && 'locals' in owner && local && (!local.declared || !own && !state.localvar_unset)) {
          // Child scopes copy the current function's local restoration table.
          // Remove that copy and its original together, retaining parent undo data
          // when the removal crosses a synchronous child-shell boundary.
          for (let index = state.frames.indexOf(owner); index >= 0;) {
            const selected = state.frames[index]!;
            if (!('locals' in selected) || !Object.hasOwn(selected.locals, name)) break;
            const boundary = state.frames.findLast((entry, position) => position > index &&
              (entry.kind === 'subshell' || entry.kind === 'substitution') && entry.saved);
            if (boundary?.kind === 'subshell' || boundary?.kind === 'substitution') {
              (boundary.removedLocals ??= []).push({ index, name, binding: selected.locals[name]! });
            }
            delete selected.locals[name];
            if (selected.kind !== 'subshell' && selected.kind !== 'substitution' && selected.kind !== 'pipeline' && selected.kind !== 'background') break;
            for (index--; index >= 0; index--) {
              const prior = state.frames[index]!;
              if ('locals' in prior && Object.hasOwn(prior.locals, name)) break;
              if (prior.kind === 'call' || prior.kind === 'subshell' || prior.kind === 'substitution' || prior.kind === 'pipeline' || prior.kind === 'background') { index = -1; break; }
            }
          }
          const global = Object.hasOwn(state.globalWrites, name) && !state.frames.some(entry => 'locals' in entry && Object.hasOwn(entry.locals, name));
          const previous = global ? state.globalWrites[name]! : local;
          if (previous.value === null) delete state.variables[name];
          else Object.defineProperty(state.variables, name, { value: previous.value, enumerable: true, writable: true, configurable: true });
          if (global) delete state.globalWrites[name];
          this.#setInteger(name, previous.integer); this.#setReadonly(name, previous.readonly); this.#setTraced(name, previous.traced); this.#setCase(name, previous.caseAttribute); this.#setNameref(name, previous.nameref);
          state.exported = state.exported.filter(key => key !== name);
          if (previous.exported) state.exported.push(name);
          if (local.getopts) state.getopts = local.getopts;
          if (name === 'GLOBIGNORE') this.#syncGlobIgnore();
          continue;
        }
        if (local?.declared) {
          const previous = state.variables[name];
          this.#writeVariable(state.variables, name, previous !== undefined && typeof previous === 'object' && !Array.isArray(previous) &&
            (previous.kind === 'pid' || previous.kind === 'random' || previous.kind === 'srandom' || previous.kind === 'seconds' || previous.kind === 'epoch-seconds' || previous.kind === 'epoch-realtime' || previous.kind === 'shell-name' || previous.kind === 'command' || previous.kind === 'line' || previous.kind === 'subshell') ? { ...previous, unassigned: true } : { kind: 'unset' }, amount => this.#patternWork(amount));
        } else delete state.variables[name];
        this.#setInteger(name, false); this.#setNameref(name, false); this.#setTraced(name, false); this.#setCase(name, null);
        if (name === 'OPTIND') this.#syncGetopts();
        if (!(local?.declared && owner && 'assignments' in owner && Object.hasOwn(owner.assignments, name))) state.exported = state.exported.filter(key => key !== name);
      }
      if (name === 'GLOBIGNORE' && mode !== 'f') this.#syncGlobIgnore();
    }
    return status;
  }

  async #directoryStack(frame: Extract<Frame, { kind: 'directory-stack' }>): Promise<number | FrameBoundary> {
    const state = this.#task, { name, args, assignments } = frame;
    if (frame.phase === 'change') {
      if (state.status !== 0) return state.status;
      if (frame.change!.stack !== null) state.directoryStack = frame.change!.stack;
      return this.#directoryStackOutput(name, assignments, false, false, false);
    }

    let noChange = false, clear = false, full = false, lines = false, numbered = false;
    let selection: string | undefined, target: string | undefined;
    for (let index = 0; index < args.length; index++) {
      const argument = valueString(args[index]!);
      if (argument === '--') {
        if (name === 'pushd' && selection === undefined) {
          if (args.length > index + 2) { await this.#diagnostic(`${name}: too many arguments\n`); return 1; }
          target = args[index + 1] === undefined ? undefined : valueString(args[index + 1]!);
        }
        break;
      }
      if (name !== 'dirs' && argument === '-n') { noChange = true; continue; }
      if (name === 'popd' && argument === '') { selection = '-0'; break; }
      if (name === 'dirs') {
        if (argument === '-c') { clear = true; continue; }
        if (argument === '-l') { full = true; continue; }
        if (argument === '-p') { lines = true; continue; }
        if (argument === '-v') { numbered = true; continue; }
      }
      if (argument[0] === '+' || argument[0] === '-' && (name !== 'pushd' || argument !== '-')) {
        if (argument.length === 1 || ![...argument.slice(1)].every(character => character >= '0' && character <= '9') || BigInt(argument.slice(1)) > 9223372036854775807n) {
          await this.#diagnostic(`${name}: ${argument}: invalid number\n`); return 2;
        }
        if (name === 'pushd' && BigInt(argument.slice(1)) > BigInt(state.directoryStack.length)) {
          await this.#diagnostic(state.directoryStack.length === 0 ? `${name}: directory stack empty\n` : `${name}: ${argument}: directory stack index out of range\n`);
          return 1;
        }
        selection = argument;
      } else if (name === 'pushd') {
        if (selection !== undefined) break;
        if (args.length > index + 1) { await this.#diagnostic(`${name}: too many arguments\n`); return 1; }
        target = argument; break;
      } else { await this.#diagnostic(`${name}: ${argument}: invalid ${name === 'dirs' ? 'option' : 'argument'}\n`); return 2; }
    }
    if (clear) { state.directoryStack = []; return 0; }
    const stack = [state.cwd, ...state.directoryStack];
    const index = selection === undefined ? 0 : selection[0] === '-' ? stack.length - 1 - Number(selection.slice(1)) : Number(selection.slice(1));
    if (index < 0 || index >= stack.length || name === 'popd' && stack.length === 1 || name === 'pushd' && target === undefined && selection === undefined && !noChange && stack.length === 1) {
      await this.#diagnostic(stack.length === 1 ? `${name}: directory stack empty\n` : `${name}: ${selection}: directory stack index out of range\n`);
      return 1;
    }
    if (name === 'pushd') {
      if (target !== undefined && selection === undefined) {
        if (noChange) { validatePath(target); state.directoryStack = [target, ...state.directoryStack]; }
        else {
          frame.phase = 'change'; frame.change = { stack };
          state.frames.push({ kind: 'directory-change', script: frame.script, list: frame.list, command: frame.command,
            phase: 'prepare', name, args: ['--', target], assignments, plan: null, candidate: 0, segment: 0, parts: [], path: null, error: null, status: 0 });
          return { kind: 'before-directory-change', sequence: ++this.#state.sequence, offset: this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!.offset };
        }
      } else {
        if (noChange && selection === undefined) return 0;
        const rotated = selection === undefined ? [stack[1]!, stack[0]!, ...stack.slice(2)] : [...stack.slice(index), ...stack.slice(0, index)];
        state.directoryStack = rotated.slice(1);
        if (noChange) return 0;
        frame.phase = 'change'; frame.change = { stack: null };
        state.frames.push({ kind: 'directory-change', script: frame.script, list: frame.list, command: frame.command,
          phase: 'prepare', name, args: ['--', rotated[0]!], assignments, plan: null, candidate: 0, segment: 0, parts: [], path: null, error: null, status: 0 });
        return { kind: 'before-directory-change', sequence: ++this.#state.sequence, offset: this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!.offset };
      }
    } else if (name === 'popd') {
      if (index === 0) {
        if (!noChange) {
          frame.phase = 'change'; frame.change = { stack: stack.slice(2) };
          state.frames.push({ kind: 'directory-change', script: frame.script, list: frame.list, command: frame.command,
            phase: 'prepare', name, args: ['--', stack[1]!], assignments, plan: null, candidate: 0, segment: 0, parts: [], path: null, error: null, status: 0 });
          return { kind: 'before-directory-change', sequence: ++this.#state.sequence, offset: this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!.offset };
        }
        state.directoryStack = stack.slice(2);
      } else state.directoryStack = state.directoryStack.filter((_, position) => position !== index - 1);
    }
    return this.#directoryStackOutput(name, assignments, full, lines, numbered, name === 'dirs' && selection !== undefined ? { path: stack[index]!, index } : undefined);
  }

  async #directoryStackOutput(name: string, assignments: Variables, full: boolean, lines: boolean, numbered: boolean, selected?: { path: string; index: number }): Promise<number> {
    const state = this.#task;
    const home = readVariable(assignments, 'HOME', amount => this.#patternWork(amount), [], this.#task) ?? readVariable(state.variables, 'HOME', amount => this.#patternWork(amount), this.#task.namerefs, this.#task);
    const entries = selected ? [selected]
      : [state.cwd, ...state.directoryStack].map((path, index) => ({ path, index }));
    const output = entries.map(({ path, index }) => {
      const display = !full && home && home !== '/' && (path === home || path.startsWith(home + '/')) ? '~' + path.slice(home.length) : path;
      return (numbered ? String(index).padStart(2) + '  ' : '') + display;
    }).join(lines || numbered ? '\n' : ' ') + '\n';
    try { await this.#write(1, new TextEncoder().encode(output)); }
    catch (reason) {
      if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason;
      await this.#diagnostic(`${name}: write error: ${reason.message}\n`); return 1;
    }
    return 0;
  }

  async #advanceDirectoryChange(frame: DirectoryChangeState & Frame): Promise<FrameBoundary | undefined> {
    const state = this.#task, { name, args, assignments } = frame;
    const offset = this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!.offset;
    if (frame.phase === 'prepare') {
      let physical = state.physical, index = 0;
      for (; index < args.length && indexValue(args[index]!, '-') === 0 && args[index] !== '-'; index++) {
        const option = args[index]!;
        if (option === '--') { index++; break; }
        for (const flag of option.slice(1)) {
          if (flag !== 'L' && flag !== 'P') {
            await this.#diagnostic(`${name}: ${option}: invalid option\n`); frame.status = 2; frame.phase = 'complete';
            return { kind: 'after-directory-change', sequence: ++this.#state.sequence, offset };
          }
          physical = flag === 'P';
        }
      }
      if (args.length - index > 1) {
        await this.#diagnostic(`${name}: too many arguments\n`); frame.status = 1; frame.phase = 'complete';
        return { kind: 'after-directory-change', sequence: ++this.#state.sequence, offset };
      }
      const variables = { ...state.variables, ...assignments }, operand = args[index];
      const variable = operand === undefined ? 'HOME' : operand === '-' ? 'OLDPWD' : null;
      if (variable !== null && readVariable(variables, variable, amount => this.#patternWork(amount), state.namerefs.filter(name => !Object.hasOwn(assignments, name)), state) === undefined) {
        await this.#diagnostic(`${name}: ${variable} not set\n`); frame.status = 1; frame.phase = 'complete';
        return { kind: 'after-directory-change', sequence: ++this.#state.sequence, offset };
      }
      const target = valueString(variable === null ? operand! : readVariable(variables, variable, amount => this.#patternWork(amount), state.namerefs.filter(name => !Object.hasOwn(assignments, name)), state)!);
      const first = target.split('/')[0];
      const search = operand !== undefined && operand !== '-' && target !== '' && !target.startsWith('/') && first !== '.' && first !== '..' &&
        readVariable(variables, 'CDPATH', amount => this.#patternWork(amount), state.namerefs.filter(name => !Object.hasOwn(assignments, name)), state) !== undefined;
      const candidates = search ? valueString(readVariable(variables, 'CDPATH', amount => this.#patternWork(amount), state.namerefs.filter(name => !Object.hasOwn(assignments, name)), state)!).split(':')
        .map(prefix => ({ path: prefix ? `${prefix}${prefix.endsWith('/') ? '' : '/'}${target}` : target, print: prefix !== '' })) : [];
      if (!candidates.some(candidate => candidate.path === target)) candidates.push({ path: target, print: false });
      frame.plan = { physical, origin: state.cwd, target, print: operand === '-', candidates }; frame.phase = 'resolve';
      return { kind: 'before-directory-change-candidate', sequence: ++this.#state.sequence, offset };
    }
    const plan = frame.plan!;
    if (frame.phase === 'resolve') {
      if (frame.candidate === plan.candidates.length) {
        await this.#diagnostic(`${name}: ${plan.target}: ${frame.error!.message}\n`); frame.status = 1; frame.phase = 'complete';
        return { kind: 'after-directory-change', sequence: ++this.#state.sequence, offset };
      }
      const candidate = plan.candidates[frame.candidate]!;
      try {
        validatePath(candidate.path);
        const raw = candidate.path.startsWith('/') ? candidate.path : `${plan.origin}/${candidate.path}`;
        if (plan.physical) {
          const checked = this.#advanceDirectoryCheck(frame, raw); if (typeof checked !== 'string') return checked;
          frame.path = checked;
        } else {
          const segments = raw.split('/');
          while (frame.segment < segments.length) {
            const part = segments[frame.segment]!;
            if (part === '..') {
              const checked = this.#advanceDirectoryCheck(frame, `/${frame.parts.join('/')}`); if (typeof checked !== 'string') return checked;
              frame.parts.pop();
            } else if (part && part !== '.') frame.parts.push(part);
            frame.segment++;
          }
          const path = resolvePath('/', frame.parts.join('/'));
          const checked = this.#advanceDirectoryCheck(frame, path); if (typeof checked !== 'string') return checked;
          frame.path = path;
        }
      } catch (reason) {
        this.#options.signal?.throwIfAborted();
        if (this.#failure || !(reason instanceof FsError)) throw reason;
        frame.error = { code: reason.code, message: reason.message }; frame.candidate++; frame.segment = 0; frame.parts = [];
        return { kind: 'before-directory-change-candidate', sequence: ++this.#state.sequence, offset };
      }
      frame.phase = 'commit';
      return { kind: 'before-directory-change-commit', sequence: ++this.#state.sequence, offset };
    }
    if (frame.phase === 'commit') {
      state.cwd = frame.path!;
      const variables = { ...state.variables, ...assignments };
      frame.previous = readVariable(variables, 'PWD', amount => this.#patternWork(amount), state.namerefs.filter(name => !Object.hasOwn(assignments, name)), state) ?? null;
      frame.phase = 'oldpwd';
      return { kind: 'before-directory-assignment', sequence: ++this.#state.sequence, offset, name: 'OLDPWD' };
    }
    if (frame.phase === 'oldpwd' || frame.phase === 'pwd') {
      const variable = frame.phase === 'oldpwd' ? 'OLDPWD' : 'PWD';
      const binding = Object.hasOwn(assignments, variable) && state.namerefs.includes(variable) ? null : await this.#binding(frame, variable, state.variables);
      if (binding && 'sequence' in binding) return binding;
      if (binding && !(binding.name !== variable && Object.hasOwn(assignments, binding.name))) {
        const name = binding.name;
        if (this.#readonlyAttribute(name, false, binding.local)) { await this.#diagnostic(joinValues([variableSpelling(name), ': readonly variable\n'])); frame.status = 1; }
        else if (!binding.unreadable) {
          const source = frame.phase === 'oldpwd' ? frame.previous! : frame.path!;
          const value = source === null ? null : this.#integerValue(frame, name, source);
          if (source !== null && value === null) return;
          const previous = (binding.local === undefined ? state.variables : this.#globalVariables())[name];
          if (binding.key !== null || value === null && isArrayVariable(previous)) {
            const key = binding.key ?? '0', kind = binding.arrayKind ?? (previous as Extract<Variable, { elements: unknown }>).kind;
            this.#writeElement(state.variables, name, key, value ?? '', kind, amount => this.#patternWork(amount));
            if (value === null) {
              const array = (binding.local === undefined ? state.variables : this.#globalVariables())[name];
              if (isArrayVariable(array)) (array.nullElements ??= []).push(key);
            }
          } else this.#writeVariable(state.variables, name, value ?? { kind: 'unset' }, amount => this.#patternWork(amount));
          this.#autoexport(name);
        }
      }
      delete frame.binding;
      if (frame.phase === 'oldpwd') {
        frame.phase = 'pwd';
        return { kind: 'before-directory-assignment', sequence: ++this.#state.sequence, offset, name: 'PWD' };
      }
      frame.phase = 'print';
    }
    if (frame.phase === 'print') {
      const candidate = plan.candidates[frame.candidate]!;
      if (plan.print || candidate.print) {
        try { await this.#write(1, new TextEncoder().encode((plan.physical ? candidate.path : frame.path) + '\n')); }
        catch (reason) {
          if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF') throw reason;
          await this.#diagnostic(`${name}: write error: ${reason.message}\n`); frame.status = 1;
        }
      }
      frame.phase = 'complete';
      return { kind: 'after-directory-change', sequence: ++this.#state.sequence, offset };
    }
    throw new Error('Invalid directory change phase');
  }

  #streamStat(): StreamStat {
    return { created: Date.now(), uid: this.#options.predicateIdentity?.effectiveUid ?? null, gid: this.#options.predicateIdentity?.effectiveGid ?? null };
  }

  async #conditionalTest(operator: string, operands: readonly Value[]): Promise<number> {
    const state = this.#task, left = operands[0]!, right = operands[1];
    if (operator === '-n' || operator === '-z') return Number(operator === '-n' ? left.length === 0 : left.length !== 0);
    if (operator === '=' || operator === '==' || operator === '!=') {
      const locale = readVariable(state.variables, 'LC_ALL', amount => this.#patternWork(amount), this.#task.namerefs, this.#task) || readVariable(state.variables, 'LC_CTYPE', amount => this.#patternWork(amount), this.#task.namerefs, this.#task) || readVariable(state.variables, 'LANG', amount => this.#patternWork(amount), this.#task.namerefs, this.#task);
      const matched = matchPattern(left, right!, amount => this.#patternWork(amount), locale !== 'C' && locale !== 'POSIX', true, state.nocasematch);
      return Number(operator === '!=' ? matched : !matched);
    }
    if (operator === '<' || operator === '>') {
      const a = valueBytes(left), b = valueBytes(right!);
      this.#patternWork(a.length + b.length + 1);
      let order = a.length - b.length;
      for (let index = 0; index < Math.min(a.length, b.length); index++) if (a[index] !== b[index]) { order = a[index]! - b[index]!; break; }
      return Number(!(operator === '<' ? order < 0 : order > 0));
    }
    if (operator === '-v') return Number(typeof left !== 'string' || readVariable(state.variables, left, amount => this.#patternWork(amount), [], this.#task) === undefined);
    if (operator === '-R') return Number(typeof left !== 'string' || !state.namerefs.includes(left));
    if (operator === '-t') return 1;
    if (operator === '-o') {
      const option = setOptionNames.find(name => name === left);
      return Number(option === undefined || !state[option]);
    }
    throw new Error('Invalid shell predicate');
  }

  async #filePredicate(operator: string, operands: readonly Value[], state: Pick<Snapshot, 'cwd' | 'fds'>, signal: AbortSignal,
    owner: { task: string; predicate?: PredicateCheckBinding }, cleanupFailures: unknown[]): Promise<number> {
    const fs = this.#options.fs, options = { signal };
    const entries: ({ attr: Awaited<ReturnType<typeof fs.getattr>>; ino?: FileBinding['file']['ino']; fs?: CommandContext['fs']; descriptor?: string } | null)[] = [];
    const lookups: Awaited<ReturnType<typeof resolveFusePath>>[] = [];
    let view: CommandContext['fs'] | undefined;
    const failures: unknown[] = [];
    try {
      for (const operand of operands) {
        if (entries.length && entries[0] === null && (operator === '-ef' || operator === '-nt')) break;
        if (!operand.length) { entries.push(null); continue; }
        let path = indexValue(operand, '/') === 0 ? operand : joinValues([state.cwd, '/', operand]);
        let alias = descriptorPath(path);
        const link = operator === '-L' || operator === '-h';
        try {
          let entry: Awaited<ReturnType<typeof resolveFusePath>> | undefined;
          if (alias === null) {
            view ??= this.#descriptorFileSystem(state.fds, undefined, owner);
            // Standard aliases remain links even after their target descriptor closes.
            if (link) {
              const bytes = valueBytes(path), slash = bytes.lastIndexOf(47), name = valueFromBytes(bytes.subarray(slash + 1));
              if (name === 'stdin' || name === 'stdout' || name === 'stderr') {
                const parent = await resolveFusePath(view, new BytePath(bytes.subarray(0, slash || 1)), options);
                lookups.push(parent);
                if (equalValues(valueFromBytes(parent.canonicalPath.bytes()), '/dev')) return 0;
              }
            }
            entry = await resolveFusePath(view, typeof path === 'string' ? path : new BytePath(valueBytes(path)), { ...options, followFinal: !link });
            lookups.push(entry);
            path = valueFromBytes(entry.canonicalPath.bytes()); alias = descriptorPath(path);
          }
          const id = alias === null ? undefined : state.fds[String(alias)], description = id === undefined ? undefined : (owner.predicate && DurableExecution.#predicateCheckHosts.get(owner.predicate) || this).#state.descriptions[id];
          if (link && (path === '/dev/stdin' || path === '/dev/stdout' || path === '/dev/stderr' || description)) return 0;
          if (description?.kind === 'file') {
            const { file } = (owner.predicate && DurableExecution.#predicateCheckHosts.get(owner.predicate) || this).#file(id!);
            entries.push({ ino: file.ino, attr: entry?.attr ?? await fs.getattr(file.ino, file.fh, options), descriptor: id! });
          } else if (description) {
            const readable = ['empty', 'input', 'document', 'pipe'].includes(description.kind);
            const writable = ['stdout', 'stderr', 'capture', 'pipe'].includes(description.kind);
            const time = BigInt(description.stat.created) * 1000000n;
            entries.push({ descriptor: id!, attr: { type: 'fifo', size: 0n, mode: 0o010000 | (readable ? 0o400 : 0) | (writable ? 0o200 : 0),
              atimeNs: time, mtimeNs: time, ctimeNs: time, ...(description.stat.uid === null ? {} : { uid: description.stat.uid }), ...(description.stat.gid === null ? {} : { gid: description.stat.gid }) } });
          } else entries.push(alias !== null ? null : { attr: entry!.attr, ino: entry!.ino, fs: view! });
        } catch (reason) {
          signal.throwIfAborted();
          if (!(reason instanceof FsError) || !['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(reason.code)) throw reason;
          entries.push(null);
        }
      }
      signal.throwIfAborted();
      const first = entries[0], second = entries[1];
      if (operator === '-nt' || operator === '-ot') {
        if (first && second && (first.attr.mtimeNs === undefined || second.attr.mtimeNs === undefined)) throw new FsError('ENOTSUP', { message: 'File modification time unavailable' });
        return Number(!(operator === '-nt' ? first && (!second || first.attr.mtimeNs! > second.attr.mtimeNs!) : second && (!first || first.attr.mtimeNs! < second.attr.mtimeNs!)));
      }
      if (!first) return 1;
      if (operator === '-O' || operator === '-G') {
        const caller = operator === '-O' ? this.#options.predicateIdentity?.effectiveUid : this.#options.predicateIdentity?.effectiveGid;
        const owner = operator === '-O' ? first.attr.uid : first.attr.gid;
        if (first.ino === undefined) return Number(caller !== owner);
        if (caller === undefined || owner === undefined) throw new FsError('ENOTSUP', { message: 'Ownership predicate requires caller and filesystem identity' });
        return Number(caller !== owner);
      }
      if (operator === '-ef') {
        if (!second) return 1;
        if (first.ino === undefined || second.ino === undefined) {
          if (first.ino !== undefined || second.ino !== undefined) return 1;
          const a = (owner.predicate && DurableExecution.#predicateCheckHosts.get(owner.predicate) || this).#state.descriptions[first.descriptor!]!, b = (owner.predicate && DurableExecution.#predicateCheckHosts.get(owner.predicate) || this).#state.descriptions[second.descriptor!]!;
          return Number(a.kind === 'pipe' && b.kind === 'pipe' ? a.pipe !== b.pipe : first.descriptor !== second.descriptor);
        }
        const same = await compareFuseInodes(first.fs ?? fs, first.ino, second.fs ?? fs, second.ino, options);
        signal.throwIfAborted();
        if (same === undefined) throw new FsError('ENOTSUP', { message: 'Filesystem cannot compare retained file identity' });
        return Number(!same);
      }
      if (operator === '-r' || operator === '-w' || operator === '-x') {
        if (first.ino === undefined) return Number(!(first.attr.mode! & (operator === '-r' ? 0o400 : operator === '-w' ? 0o200 : 0o100)));
        try { await (first.fs ?? fs).access(first.ino, operator === '-r' ? ACCESS_MODES.R_OK : operator === '-w' ? ACCESS_MODES.W_OK : ACCESS_MODES.X_OK, options); signal.throwIfAborted(); return 0; }
        catch (reason) { signal.throwIfAborted(); if (!(reason instanceof FsError) || !['EACCES', 'EPERM', 'EROFS'].includes(reason.code)) throw reason; return 1; }
      }
      if (operator === '-a' || operator === '-e') return 0;
      if (operator === '-s') return Number(first.attr.size === 0n);
      if (operator === '-N') {
        if (first.attr.mtimeNs === undefined || first.attr.atimeNs === undefined) throw new FsError('ENOTSUP', { message: 'File timestamps unavailable' });
        return Number(first.attr.mtimeNs <= first.attr.atimeNs);
      }
      if (operator === '-u' || operator === '-g' || operator === '-k' || operator === '-b') {
        if (first.attr.mode === undefined) throw new FsError('ENOTSUP', { message: 'File mode unavailable' });
        return operator === '-b' ? Number((first.attr.mode & 0o170000) !== 0o060000)
          : Number(!(first.attr.mode & (operator === '-u' ? 0o4000 : operator === '-g' ? 0o2000 : 0o1000)));
      }
      return Number(first.attr.type !== (operator === '-f' ? 'file' : operator === '-d' ? 'directory' : operator === '-L' || operator === '-h' ? 'symlink'
        : operator === '-c' ? 'character' : operator === '-p' ? 'fifo' : 'socket'));
    } catch (reason) {
      failures.push(reason); throw reason;
    } finally {
      const primary = failures.length;
      for (const entry of lookups) try { await entry.forget(); } catch (reason) { failures.push(reason); }
      if (view) try { await view.destroy(); } catch (reason) { failures.push(reason); }
      if (failures.length > primary) { const reason = failures.length === 1 ? failures[0] : new AggregateError(failures, 'Conditional lookup cleanup failed'); cleanupFailures.push(...failures.slice(primary)); throw reason; }
    }
  }

  #advancePredicateCheck(frame: Extract<Frame, { kind: 'conditional' }>, operator: string, operands: Value[]): number | FrameBoundary | undefined {
    if (!frame.predicate) {
      const cwd = this.#task.cwd;
      this.#admitPending(valueBytes(cwd).length + operands.reduce((size, value) => size + valueBytes(value).length, 0));
      const id = crypto.randomUUID(); this.#state.predicateChecks[id] = { operator, operands: structuredClone(operands), cwd, cancelled: false, phase: 'prepared' }; frame.predicate = id;
      return { kind: 'before-predicate-check', sequence: ++this.#state.sequence, operation: id };
    }
    const id = frame.predicate, pending = this.#state.predicateChecks[id]!;
    if (pending.phase === 'done') {
      delete frame.predicate; delete this.#state.predicateChecks[id]; this.#state.pendingOperations--;
      this.#state.pendingBytes -= valueBytes(pending.cwd).length + pending.operands.reduce((size, value) => size + valueBytes(value).length, 0);
      if (pending.result === null) throw new Error('Cancelled predicate cannot be consumed');
      return pending.result;
    }
    const binding = this.predicateChecks.get(id);
    if (binding) {
      if (DurableExecution.#owners.get(binding) !== this.#owner) throw new Error(`Predicate check was transferred: ${id}`);
      return;
    }
    return this.#startPredicateCheck(id);
  }

  #startPredicateCheck(id: string): FrameBoundary {
    const pending = this.#state.predicateChecks[id]!, recovery = this.#predicateCheckRecoveries.get(id), fs = this.#options.fs;
    if (pending.phase === 'started' && !recovery) throw new Error(`Missing predicate check recovery: ${id}`);
    const tasks: [string, Snapshot | Snapshot['tasks'][string]][] = [['0', this.#state], ...Object.entries(this.#state.tasks)];
    const selected = tasks.find(([, task]) => task.frames.slice(('scope' in task ? task.scope : -1) + 1).some(frame => frame.kind === 'conditional' && frame.predicate === id));
    if (!selected) throw new Error(`Missing predicate check owner: ${id}`);
    const owner: { task: string; predicate?: PredicateCheckBinding } = { task: selected[0] };
    const check = new PredicateCheck(id, pending, (signal, cleanupFailures) => {
      if (recovery) return recovery({ fs, signal }, { id, operator: pending.operator, cwd: pending.cwd, operands: pending.operands.map(value => typeof value === 'string' ? value : valueBytes(value)) });
      signal.throwIfAborted();
      return this.#filePredicate(pending.operator, pending.operands, { cwd: pending.cwd, fds: selected[1].fds }, signal, owner, cleanupFailures);
    }, () => { const host = DurableExecution.#predicateCheckHosts.get(binding); if (host) host.#notify(); });
    const binding: PredicateCheckBinding = { fs, check }; owner.predicate = binding;
    this.predicateChecks.set(id, binding); DurableExecution.#owners.set(binding, this.#owner); DurableExecution.#predicateCheckHosts.set(binding, this);
    pending.phase = 'started'; this.#predicateCheckRecoveries.delete(id);
    return { kind: 'predicate-check-started', sequence: ++this.#state.sequence, operation: id };
  }

  #finishPredicateCheck(): FrameBoundary | undefined {
    for (const [id, pending] of Object.entries(this.#state.predicateChecks)) {
      if (pending.phase !== 'started') continue;
      const binding = this.predicateChecks.get(id);
      if (!binding) return this.#startPredicateCheck(id);
      if (DurableExecution.#owners.get(binding) !== this.#owner) throw new Error(`Predicate check was transferred: ${id}`);
      const check = binding.check, reason = check.failure?.reason;
      if (check.failure && (check.failure.fatal || !(pending.cancelled && reason === check.controller.signal.reason))) throw reason;
      if (!check.failure && check.result === undefined) continue;
      this.#state.predicateChecks[id] = { ...pending, phase: 'done', result: check.result ?? null };
      this.predicateChecks.delete(id); DurableExecution.#owners.delete(binding); DurableExecution.#predicateCheckHosts.delete(binding); DurableExecution.#released.add(binding);
      this.#eventSource = this.#state.source;
      return { kind: 'after-predicate-check', sequence: ++this.#state.sequence, operation: id };
    }
  }

  #cancelPredicateCheck(frame: Extract<Frame, { kind: 'conditional' }>): FrameBoundary | false | undefined {
    if (!frame.predicate) return;
    const id = frame.predicate, pending = this.#state.predicateChecks[id]!;
    if (pending.phase === 'started') {
      if (!pending.cancelled) {
        pending.cancelled = true; this.predicateChecks.get(id)?.check.controller.abort(new Error('Predicate check cancelled'));
        return { kind: 'predicate-check-cancelled', sequence: ++this.#state.sequence, operation: id };
      }
      return false;
    }
    delete frame.predicate; delete this.#state.predicateChecks[id]; this.#predicateCheckRecoveries.delete(id);
    this.#state.pendingOperations--; this.#state.pendingBytes -= valueBytes(pending.cwd).length + pending.operands.reduce((size, value) => size + valueBytes(value).length, 0);
  }

  #advanceDirectoryCheck(frame: DirectoryChangeState, path: string): string | FrameBoundary | undefined {
    if (!frame.check) {
      this.#admitPending(valueBytes(path).length);
      const id = crypto.randomUUID(); this.#state.directoryChecks[id] = { path, cancelled: false, phase: 'prepared' }; frame.check = id;
      return { kind: 'before-directory-check', sequence: ++this.#state.sequence, operation: id };
    }
    const id = frame.check, pending = this.#state.directoryChecks[id]!;
    if (pending.phase === 'done') {
      delete frame.check; delete this.#state.directoryChecks[id]; this.#state.pendingOperations--;
      this.#state.pendingBytes -= valueBytes(pending.path).length + (pending.value === null ? 0 : valueBytes(pending.value).length);
      if (pending.error) {
        const reason = isErrnoCode(pending.error.code) ? new FsError(pending.error.code) : new Error(); reason.message = pending.error.message; throw reason;
      }
      return pending.value!;
    }
    const binding = this.directoryChecks.get(id);
    if (binding) {
      if (DurableExecution.#owners.get(binding) !== this.#owner) {
        const reason = new Error(`Directory check was transferred: ${id}`); this.#failure = { reason }; throw reason;
      }
      return;
    }
    return this.#startDirectoryCheck(id);
  }

  #startDirectoryCheck(id: string): FrameBoundary {
    const pending = this.#state.directoryChecks[id]!, recovery = this.#directoryCheckRecoveries.get(id), fs = this.#options.fs;
    if (pending.phase === 'started' && !recovery) throw new Error(`Missing directory check recovery: ${id}`);
    const tasks: [string, Snapshot | Snapshot['tasks'][string]][] = [['0', this.#state], ...Object.entries(this.#state.tasks)];
    const owner = tasks.find(([, task]) => task.frames.slice(('scope' in task ? task.scope : -1) + 1).some(frame => frame.kind === 'directory-change' && frame.check === id));
    if (!owner) throw new Error(`Missing directory check owner: ${id}`);
    const directoryOwner: { task: string; check?: DirectoryCheckBinding } = { task: owner[0] };
    const check = new DirectoryCheck(id, pending, async (signal, cleanupFailures) => {
      if (recovery) return recovery({ fs, signal }, { id, path: pending.path });
      signal.throwIfAborted();
      const scoped = this.#descriptorFileSystem(owner[1].fds, undefined, directoryOwner);
      let entry: Awaited<ReturnType<typeof resolveFusePath>> | undefined;
      try {
        entry = await resolveFusePath(scoped, pending.path, { signal });
        signal.throwIfAborted();
        if (entry.attr.type !== 'directory') throw new FsError('ENOTDIR');
        await scoped.access(entry.ino, ACCESS_MODES.X_OK, { signal }); signal.throwIfAborted();
        try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(entry.canonicalPath.bytes()); }
        catch (cause) { throw new FsError('ENOTSUP', { cause, message: 'directory path cannot be represented as UTF-8' }); }
      } finally {
        if (entry) try { await entry.forget(); } catch (reason) { cleanupFailures.push(reason); }
        try { await scoped.destroy(); } catch (reason) { cleanupFailures.push(reason); }
        if (cleanupFailures.length) throw cleanupFailures.at(-1);
      }
    }, () => { const host = DurableExecution.#directoryCheckHosts.get(binding); if (host) host.#notify(); });
    const binding: DirectoryCheckBinding = { fs, check }; directoryOwner.check = binding;
    this.directoryChecks.set(id, binding); DurableExecution.#owners.set(binding, this.#owner); DurableExecution.#directoryCheckHosts.set(binding, this);
    pending.phase = 'started'; this.#directoryCheckRecoveries.delete(id);
    return { kind: 'directory-check-started', sequence: ++this.#state.sequence, operation: id };
  }

  #finishDirectoryCheck(): FrameBoundary | undefined {
    for (const [id, pending] of Object.entries(this.#state.directoryChecks)) {
      if (pending.phase !== 'started') continue;
      const binding = this.directoryChecks.get(id);
      if (!binding) return this.#startDirectoryCheck(id);
      if (DurableExecution.#owners.get(binding) !== this.#owner) throw new Error(`Directory check was transferred: ${id}`);
      const check = binding.check, reason = check.failure?.reason;
      if (check.failure && (check.failure.fatal || !(reason instanceof FsError) && !(pending.cancelled && reason === check.controller.signal.reason))) throw reason;
      if (!check.failure && check.result === undefined) continue;
      const value = check.result ?? null, bytes = value === null ? 0 : valueBytes(value).length;
      if (bytes > this.#state.limits.maxPendingBytes! - this.#state.pendingBytes) throw new Error('Pending command IO limit exceeded');
      this.#state.pendingBytes += bytes;
      this.#state.directoryChecks[id] = { ...pending, phase: 'done', value, error: check.failure ? { message: reason instanceof Error ? reason.message : String(reason), ...(reason instanceof FsError ? { code: reason.code } : {}) } : null };
      this.directoryChecks.delete(id); DurableExecution.#owners.delete(binding); DurableExecution.#directoryCheckHosts.delete(binding); DurableExecution.#released.add(binding);
      this.#eventSource = this.#state.source;
      return { kind: 'after-directory-check', sequence: ++this.#state.sequence, operation: id };
    }
  }

  #cancelDirectoryCheck(frame: DirectoryChangeState): FrameBoundary | false | undefined {
    if (!frame.check) return;
    const id = frame.check, pending = this.#state.directoryChecks[id]!;
    if (pending.phase === 'started') {
      if (!pending.cancelled) {
        pending.cancelled = true; this.directoryChecks.get(id)?.check.controller.abort(new Error('Directory check cancelled'));
        return { kind: 'directory-check-cancelled', sequence: ++this.#state.sequence, operation: id };
      }
      return false;
    }
    delete frame.check; delete this.#state.directoryChecks[id]; this.#directoryCheckRecoveries.delete(id);
    this.#state.pendingOperations--; this.#state.pendingBytes -= valueBytes(pending.path).length + (pending.phase === 'done' && pending.value !== null ? valueBytes(pending.value).length : 0);
  }

  #advanceDescriptorResolution(frame: Extract<Frame, { kind: 'redirect' | 'source' }>, path: Value, exclusive: boolean): number | null | FrameBoundary | undefined {
    if (!frame.descriptorResolution) {
      const direct = descriptorPath(path); if (direct !== null) return direct;
      this.#admitPending(valueBytes(path).length);
      const id = crypto.randomUUID(); this.#state.descriptorResolutions[id] = { path, exclusive, cancelled: false, phase: 'prepared' }; frame.descriptorResolution = id;
      return { kind: 'before-descriptor-resolution', sequence: ++this.#state.sequence, operation: id };
    }
    const id = frame.descriptorResolution, pending = this.#state.descriptorResolutions[id]!;
    if (pending.phase === 'done') {
      delete frame.descriptorResolution; delete this.#state.descriptorResolutions[id]; this.#state.pendingOperations--;
      this.#state.pendingBytes -= valueBytes(pending.path).length + (pending.value === null ? 0 : valueBytes(pending.value).length);
      if (pending.error) {
        const reason = isErrnoCode(pending.error.code) ? new FsError(pending.error.code) : new Error(); reason.message = pending.error.message; throw reason;
      }
      return descriptorPath(pending.value!);
    }
    const binding = this.descriptorResolutions.get(id);
    if (binding) {
      if (DurableExecution.#owners.get(binding) !== this.#owner) {
        const reason = new Error(`Descriptor resolution was transferred: ${id}`); this.#failure = { reason }; throw reason;
      }
      return;
    }
    return this.#startDescriptorResolution(id);
  }

  #startDescriptorResolution(id: string): FrameBoundary {
    const pending = this.#state.descriptorResolutions[id]!, recovery = this.#descriptorResolutionRecoveries.get(id), fs = this.#options.fs;
    if (pending.phase === 'started' && !recovery) throw new Error(`Missing descriptor resolution recovery: ${id}`);
    const tasks: [string, Snapshot | Snapshot['tasks'][string]][] = [['0', this.#state], ...Object.entries(this.#state.tasks)];
    const owner = tasks.find(([, task]) => task.frames.slice(('scope' in task ? task.scope : -1) + 1).some(frame => (frame.kind === 'source' || frame.kind === 'redirect') && frame.descriptorResolution === id));
    if (!owner) throw new Error(`Missing descriptor resolution owner: ${id}`);
    const directoryOwner: { task: string; resolution?: DescriptorResolutionBinding } = { task: owner[0] };
    const resolution = new DescriptorResolution(id, pending, async (signal, cleanupFailures) => {
      if (recovery) return recovery({ fs, signal }, { id, path: typeof pending.path === 'string' ? pending.path : valueBytes(pending.path), exclusive: pending.exclusive });
      signal.throwIfAborted();
      const scoped = this.#descriptorFileSystem(owner[1].fds, undefined, directoryOwner);
      let entry: Awaited<ReturnType<typeof resolveFusePublicationTarget>> | undefined, failed = false;
      try {
        entry = await resolveFusePublicationTarget(scoped, typeof pending.path === 'string' ? pending.path : new BytePath(valueBytes(pending.path)), { signal });
        signal.throwIfAborted();
        if (pending.exclusive && entry.entry?.attr.type === 'file') throw new FsError('EEXIST');
        return entry.canonicalPath.bytes();
      } catch (reason) { failed = true; throw reason; }
      finally {
        if (entry) try { await entry.forget(); } catch (reason) { cleanupFailures.push(reason); }
        try { await scoped.destroy(); } catch (reason) { cleanupFailures.push(reason); }
        if (!failed && cleanupFailures.length) throw cleanupFailures.length === 1 ? cleanupFailures[0] : new AggregateError(cleanupFailures, 'Descriptor path cleanup failed');
      }
    }, () => { const host = DurableExecution.#descriptorResolutionHosts.get(binding); if (host) host.#notify(); });
    const binding: DescriptorResolutionBinding = { fs, resolution }; directoryOwner.resolution = binding;
    this.descriptorResolutions.set(id, binding); DurableExecution.#owners.set(binding, this.#owner); DurableExecution.#descriptorResolutionHosts.set(binding, this);
    pending.phase = 'started'; this.#descriptorResolutionRecoveries.delete(id);
    return { kind: 'descriptor-resolution-started', sequence: ++this.#state.sequence, operation: id };
  }

  #finishDescriptorResolution(): FrameBoundary | undefined {
    for (const [id, pending] of Object.entries(this.#state.descriptorResolutions)) {
      if (pending.phase !== 'started') continue;
      const binding = this.descriptorResolutions.get(id);
      if (!binding) return this.#startDescriptorResolution(id);
      if (DurableExecution.#owners.get(binding) !== this.#owner) throw new Error(`Descriptor resolution was transferred: ${id}`);
      const resolution = binding.resolution, reason = resolution.failure?.reason;
      if (resolution.failure && (resolution.failure.fatal || !(reason instanceof FsError) && !(pending.cancelled && reason === resolution.controller.signal.reason))) throw reason;
      if (!resolution.failure && resolution.result === undefined) continue;
      const value = resolution.result ?? null, bytes = value === null ? 0 : valueBytes(value).length;
      if (bytes > this.#state.limits.maxPendingBytes! - this.#state.pendingBytes) throw new Error('Pending command IO limit exceeded');
      this.#state.pendingBytes += bytes;
      this.#state.descriptorResolutions[id] = { ...pending, phase: 'done', value, error: resolution.failure ? { message: reason instanceof Error ? reason.message : String(reason), ...(reason instanceof FsError ? { code: reason.code } : {}) } : null };
      this.descriptorResolutions.delete(id); DurableExecution.#owners.delete(binding); DurableExecution.#descriptorResolutionHosts.delete(binding); DurableExecution.#released.add(binding);
      this.#eventSource = this.#state.source;
      return { kind: 'after-descriptor-resolution', sequence: ++this.#state.sequence, operation: id };
    }
  }

  #cancelDescriptorResolution(frame: Extract<Frame, { kind: 'source' | 'redirect' }>): FrameBoundary | false | undefined {
    if (!frame.descriptorResolution) return;
    const id = frame.descriptorResolution, pending = this.#state.descriptorResolutions[id]!;
    if (pending.phase === 'started') {
      if (!pending.cancelled) {
        pending.cancelled = true; this.descriptorResolutions.get(id)?.resolution.controller.abort(new Error('Descriptor resolution cancelled'));
        return { kind: 'descriptor-resolution-cancelled', sequence: ++this.#state.sequence, operation: id };
      }
      return false;
    }
    delete frame.descriptorResolution; delete this.#state.descriptorResolutions[id]; this.#descriptorResolutionRecoveries.delete(id);
    this.#state.pendingOperations--; this.#state.pendingBytes -= valueBytes(pending.path).length + (pending.phase === 'done' && pending.value !== null ? valueBytes(pending.value).length : 0);
  }

  #admitCommand(): void {
    const state = this.#task;
    const wrapper = state.frames.at(-2);
    if (wrapper?.kind === "redirect" && wrapper.admitted) return;
    if (this.#state.limits.maxCommands !== undefined && this.#state.commands >= this.#state.limits.maxCommands) throw new Error("Command limit exceeded");
    this.#state.commands++;
    if (wrapper?.kind === "redirect") wrapper.admitted = true;
  }

  #admitPending(bytes: number): void {
    const state = this.#state;
    if (state.pendingBytes + bytes > state.limits.maxPendingBytes! || state.pendingOperations >= state.limits.maxPendingOperations!) {
      const reason = new Error('Pending command IO limit exceeded');
      this.#failure ??= { reason }; throw reason;
    }
    state.pendingBytes += bytes; state.pendingOperations++;
  }

  async #cancelInvocation(frame: Extract<Frame, { kind: 'simple' }>): Promise<void> {
    const pending = frame.invocation!;
    if (this.#recoveries.delete(pending.id)) {
      for (const handle of pending.checkpoint.handles) {
        this.#releaseCommandHandle(handle, pending.context.fds); this.#state.pendingOperations--;
      }
      for (const request of pending.checkpoint.requests) {
        if (request.kind !== 'close') this.#state.pendingOperations--;
        if (request.kind === 'write') this.#state.pendingBytes -= request.bytes.length;
      }
    } else if (pending.started) {
      const binding = this.invocations.get(pending.id)!;
      const reason = new Error('Command interrupted'); binding.controller.abort(reason);
      for (const request of [...binding.invocation.requests]) binding.invocation.settle(request.id, { ok: false, reason });
      for (const handle of binding.invocation.releaseHandles()) this.#releaseCommandHandle(handle, binding.fds);
      try { await DurableExecution.#invocationFileSystems.get(binding.invocation)?.destroy(); }
      finally { this.invocations.delete(pending.id); DurableExecution.#owners.delete(binding); }
    }
    delete frame.invocation; delete frame.exec; delete frame.external; delete frame.close; frame.phase = 'complete';
  }

  #descriptorFileSystem(fds: Record<string, string>, getInvocation?: () => Invocation | undefined, directoryOwner?: { task: string; binding?: DirectoryBinding; opening?: DirectoryOpenBinding; stat?: GlobStatBinding; resolution?: DescriptorResolutionBinding; check?: DirectoryCheckBinding; predicate?: PredicateCheckBinding }): CommandContext['fs'] {
    const descriptorSources = new Map<string, FuseDescriptorSource>();
    return createDeviceFuseFileSystem(this.#options.fs, {
      keys: () => {
        const acquired = directoryOwner?.binding ?? directoryOwner?.opening?.opening.result;
        const host = acquired && DurableExecution.#directoryHosts.get(acquired) || directoryOwner?.opening && DurableExecution.#directoryOpenHosts.get(directoryOwner.opening) || directoryOwner?.stat && DurableExecution.#globStatHosts.get(directoryOwner.stat) || directoryOwner?.resolution && DurableExecution.#descriptorResolutionHosts.get(directoryOwner.resolution) || directoryOwner?.check && DurableExecution.#directoryCheckHosts.get(directoryOwner.check) || directoryOwner?.predicate && DurableExecution.#predicateCheckHosts.get(directoryOwner.predicate);
        const current = host ? (directoryOwner!.task === '0' ? host.#state : host.#state.tasks[directoryOwner!.task])?.fds ?? {} : fds;
        return Object.keys(current).map(Number);
      },
      get: fd => {
        const invocation = getInvocation?.();
        const acquired = directoryOwner?.binding ?? directoryOwner?.opening?.opening.result;
        const host = invocation === undefined ? acquired && DurableExecution.#directoryHosts.get(acquired) || directoryOwner?.opening && DurableExecution.#directoryOpenHosts.get(directoryOwner.opening) || directoryOwner?.stat && DurableExecution.#globStatHosts.get(directoryOwner.stat) || directoryOwner?.resolution && DurableExecution.#descriptorResolutionHosts.get(directoryOwner.resolution) || directoryOwner?.check && DurableExecution.#directoryCheckHosts.get(directoryOwner.check) || directoryOwner?.predicate && DurableExecution.#predicateCheckHosts.get(directoryOwner.predicate) || this : DurableExecution.#invocationHosts.get(invocation)!;
        const current = directoryOwner ? (directoryOwner.task === '0' ? host.#state : host.#state.tasks[directoryOwner.task])?.fds ?? {} : fds;
        const id = current[String(fd)];
        const description = id === undefined ? undefined : host.#state.descriptions[id];
        if (!description) return getInvocation ? null : undefined;
        const key = description.kind === 'pipe' ? description.pipe : id!;
        const existing = descriptorSources.get(key);
        if (existing) return existing;
        let source: FuseDescriptorSource;
        if (description.kind === 'file') {
          const { fs, file } = host.#file(id!);
          source = {
            identity: {}, backing: { fs, ino: file.ino },
            getattr: options => fs.getattr(file.ino, file.fh, options),
            access: (mask, options) => fs.access(file.ino, mask, options),
            open: async options => {
              const ino = file.ino, fh = await fs.open(ino, options);
              const opened: Awaited<ReturnType<FuseDescriptorSource['open']>> = {
                getattr: options => fs.getattr(ino, fh, options),
                read: (offset, size, options) => fs.read(ino, fh, offset, size, options),
                release: options => fs.release(ino, fh, options),
              };
              if (fs.fileInfo) opened.fileInfo = options => fs.fileInfo!(ino, fh, options);
              if (fs.seekEnd) opened.seekEnd = options => fs.seekEnd!(ino, fh, options);
              if (fs.probeRead) opened.probeRead = options => fs.probeRead!(ino, fh, options);
              if (fs.write) opened.write = (offset, bytes, options) => fs.write!(ino, fh, offset, bytes, options);
              if (fs.append) opened.append = (bytes, options) => fs.append!(ino, fh, bytes, options);
              if (fs.setattr) opened.setattr = (changes, options) => fs.setattr!(ino, changes, fh, options);
              if (fs.flush) opened.flush = options => fs.flush!(ino, fh, options);
              if (fs.fsync) opened.fsync = (dataOnly, options) => fs.fsync!(ino, fh, dataOnly, options);
              return opened;
            },
          };
        } else {
          const readable = description.kind === 'empty' || description.kind === 'input' || description.kind === 'document' || description.kind === 'pipe' && description.mode !== 'w';
          const writable = description.kind === 'stdout' || description.kind === 'stderr' || description.kind === 'capture' || description.kind === 'pipe' && description.mode !== 'r';
          const time = BigInt(description.stat.created) * 1000000n;
          const attr = { type: 'fifo' as const, size: 0n, mode: 0o010000 | (readable || description.kind === 'pipe' ? 0o400 : 0) | (writable || description.kind === 'pipe' ? 0o200 : 0),
            atimeNs: time, mtimeNs: time, ctimeNs: time, ...(description.stat.uid === null ? {} : { uid: description.stat.uid }), ...(description.stat.gid === null ? {} : { gid: description.stat.gid }) };
          source = {
            identity: {}, getattr: async () => attr,
            access: async mask => { if (mask & 1 || mask & 4 && !readable && description.kind !== 'pipe' || mask & 2 && !writable && description.kind !== 'pipe') throw new FsError('EACCES'); },
            open: async options => {
              const invocation = getInvocation?.();
              if (!invocation) throw new FsError('ENOTSUP', { message: 'Shell stream opens must use the durable descriptor scheduler' });
              if (options?.synchronization) throw new FsError('ENOTSUP');
              const access = options?.access ?? 'read';
              if (description.kind !== 'pipe' && (access !== 'write' && !readable || access !== 'read' && !writable)) throw new FsError('EACCES');
              const handle = description.kind === 'pipe' ? await invocation!.openDescriptor(fd, access === 'read' ? 'r' : access === 'write' ? 'w' : 'rw', options?.signal) : undefined;
              return {
                getattr: async () => attr, fileInfo: async () => ({ seekable: false }),
                probeRead: async () => {
                  if (access === 'write') throw new FsError('EBADF');
                  if (description.kind !== 'pipe') return 'ready';
                  const pipe = DurableExecution.#invocationHosts.get(invocation!)!.#state.pipes[description.pipe]!;
                  return pipe.bytes.length > pipe.position || pipe.writers === 0 ? 'ready' : 'blocked';
                },
                read: async (_offset, size, options) => await (handle ? handle.read(size, options?.signal) : invocation!.readDescriptor(fd, size, options?.signal)) ?? new Uint8Array(),
                ...(access !== 'read' ? { write: async (_offset: bigint, bytes: Uint8Array, options?: { signal?: AbortSignal }) => {
                  if (handle) await handle.write(bytes, options?.signal); else await invocation!.writeDescriptor(fd, bytes, options?.signal); return bytes.length;
                } } : {}),
                release: async () => { if (handle) await handle.close(); },
              };
            },
          };
        }
        descriptorSources.set(key, source); return source;
      },
    });
  }

  #startInvocation(frame: Extract<Frame, { kind: 'simple' }>, definition: CommandDefinition, recovery?: InvocationContinuation): void {
    const pending = frame.invocation!;
    const id = pending.id, controller = new AbortController(), saved = pending.context;
    if (!pending.started && frame.external) this.#cleanupJobs();
    // Saved pending IO is already counted. Construction reserves those same requests again.
    if (recovery) this.#state.pendingOperations -= pending.checkpoint.handles.length;
    if (recovery) for (const request of pending.checkpoint.requests) {
      if (request.kind !== 'close') this.#state.pendingOperations--;
      if (request.kind === 'write') this.#state.pendingBytes -= request.bytes.length;
    }
    if (frame.exec) {
      if (!pending.started) { frame.exec.traps = this.#task.traps; frame.exec.exitTrapFired = this.#task.exitTrapFired; }
      this.#task.traps = Object.fromEntries(Object.entries(frame.exec.traps).filter(([, handler]) => handler.source === ''));
      this.#task.exitTrapFired = true;
    }
    // Construction may synchronously queue IO before this binding is installed.
    let invocation: Invocation | undefined = undefined;
    const arguments_ = createCommandArguments(frame.args.slice((frame.exec?.index ?? 0) + 1).map(value => typeof value === 'string' ? value : shellValueFromBytes(Uint8Array.from(value))));
    const env: Record<string, string> = {};
    const entries: { name: ShellValue; value: ShellValue }[] = [];
    for (const { name, value } of saved.env) {
      const binding = typeof value === 'string' ? value : shellValueFromBytes(Uint8Array.from(value));
      if (typeof name === 'string') setEnvironmentValue(env, name, binding);
      entries.push({ name: typeof name === 'string' ? name : shellValueFromBytes(Uint8Array.from(name)), value: binding });
    }
    invocationEnvironments.set(env, entries);
    const devices = this.#descriptorFileSystem(saved.fds, () => invocation);
    const fs = scopeFuseFileSystem(devices, () => {
      const host = invocation === undefined ? this : DurableExecution.#invocationHosts.get(invocation)!;
      host.#options.signal?.throwIfAborted(); if (host.#failure) throw host.#failure.reason;
    }, controller.signal, { creationMask: saved.umask });
    Object.defineProperty(fs, creationUmask, { value: saved.umask, enumerable: true });
    invocation = new Invocation({ command: valueString(frame.args[frame.exec?.index ?? 0]!), args: arguments_.args, argumentValues: arguments_,
      cwd: saved.cwd, env, ...(frame.exec ? { argv0: valueString(frame.exec.argv0!) } : {}), fs, signal: controller.signal, capabilities: { invocationId: id },
      checkBudget: () => {
        const host = invocation === undefined ? this : DurableExecution.#invocationHosts.get(invocation)!;
        host.#options.signal?.throwIfAborted(); if (host.#failure) throw host.#failure.reason;
      } }, async (context, requests, handles) => {
      let failure: { reason: unknown } | undefined;
      try { return await (recovery ?? definition.execute)(context, requests, handles); }
      catch (reason) { failure = { reason }; throw reason; }
      finally {
        try { await fs.destroy(); }
        catch (cleanup) { throw failure ? new AggregateError([failure.reason, cleanup], 'Command and filesystem cleanup failed') : cleanup; }
      }
    }, () => {
        const host = invocation === undefined ? this : DurableExecution.#invocationHosts.get(invocation)!; host.#notify();
      }, bytes => {
        const host = invocation === undefined ? this : DurableExecution.#invocationHosts.get(invocation)!;
        host.#admitPending(bytes);
        return () => {
          const owner = invocation === undefined ? this : DurableExecution.#invocationHosts.get(invocation)!;
          owner.#state.pendingBytes -= bytes; owner.#state.pendingOperations--;
        };
      }, recovery ? pending.checkpoint : undefined);
    DurableExecution.#invocationHosts.set(invocation, this);
    const binding = { fs: this.#options.fs, command: definition, invocation, controller, fds: { ...saved.fds } };
    DurableExecution.#invocationFileSystems.set(invocation, fs);
    this.invocations.set(id, binding); DurableExecution.#owners.set(binding, this.#owner);
    if (invocation.failure) throw invocation.failure.reason;
    frame.phase = 'invoke';
    frame.invocation = { id, started: true, checkpoint: invocation.checkpoint(), announced: pending.announced, context: saved };
    this.#recoveries.delete(id);
  }

  #exitReplacedShell(frame: { script: number; list: number; command: number; replacementScope?: number }): void {
    const state = this.#task, target = frame.replacementScope ?? this.#state.tasks[this.#taskId]?.scope;
    if (target === undefined) throw new Error('Missing replaced shell');
    state.traps = {}; state.exitTrapFired = true;
    for (const scope of state.frames.slice(target + 1)) if ((scope.kind === 'subshell' || scope.kind === 'substitution') && scope.saved) {
      scope.saved.traps = {}; scope.saved.exitTrapFired = true;
    }
    state.frames.push({ kind: 'unwind', script: frame.script, list: frame.list, command: frame.command,
      phase: 'before', action: 'exit', status: state.status, interrupt: null, target, replacement: true });
  }

  #releaseCommandHandle(handle: InvocationHandleState, fds: Record<string, string>): void {
    const description = this.#state.descriptions[fds[String(handle.fd)]!];
    if (description?.kind !== 'pipe') throw new Error('Invalid command pipe handle');
    const pipe = this.#state.pipes[description.pipe]!;
    if (handle.mode !== 'w') releasePipe(pipe, 'read');
    if (handle.mode !== 'r') releasePipe(pipe, 'write');
    this.#notify();
  }

  async #advanceInvocation(frame: Extract<Frame, { kind: 'simple' }>, offset: number): Promise<FrameBoundary | undefined> {
    this.#eventSource = this.#source(frame.script);
    if (!frame.invocation!.started) {
      const task = this.#state.tasks[this.#taskId];
      if (frame.close !== undefined) {
        const description = this.#state.descriptions[frame.close];
        if (!task || description?.kind !== 'pipe') throw new Error('Invalid replacement pipe endpoint');
        releasePipe(this.#state.pipes[description.pipe]!, description.mode === 'r' ? 'read' : 'write');
        task.endpoints.splice(task.endpoints.indexOf(frame.close), 1); delete frame.close; this.#notify();
      }
      const scope = task?.frames[task.scope], wrapper = this.#task.frames.at(-2);
      const first = task ? task.scope + (task.kind === 'background' ? scope?.kind === 'background' && scope.foreground ? 1 : 2 : 3) : -1;
      const outer = task?.frames[first];
      const replacementScope = frame.replacementScope === undefined ? undefined : this.#task.frames[frame.replacementScope];
      const replaced = replacementScope?.kind === 'subshell' ? this.#program[replacementScope.script]!.lists[replacementScope.list]!.commands[replacementScope.command] : undefined;
      const subshellCommand = outer?.kind === 'subshell' && this.#program[outer.script]!.lists[outer.list]!.commands.length === 1 && subshellReplacesCommand(this.#program,
        this.#program[outer.script]!.lists[outer.list]!.commands[outer.command], replaced ?? this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!);
      const wholeCommand = frame.external && task &&
        (processReplacesCommand(this.#program, task, this.#task.frames.indexOf(frame)) || functionReplacesCommand(this.#program, task, this.#task.frames.indexOf(frame)) ||
          subshellCommand || (task.kind === 'pipeline' || scope?.kind === 'background' && scope.foreground || this.#program[frame.script]!.lists[frame.list]!.commands.length === 1) &&
          this.#task.frames.indexOf(frame) === first + Number(wrapper?.kind === 'redirect'));
      const endpoint = frame.exec || wholeCommand ? task?.endpoints.find(id => !pipeEndpoints(this.#state, Object.values(frame.invocation!.context.fds)).has(id)) : undefined;
      if (endpoint !== undefined) {
        frame.close = endpoint;
        return { kind: 'before-pipe-close', sequence: ++this.#state.sequence, offset, descriptor: endpoint };
      }
      this.#startInvocation(frame, this.#options.commands.get(valueString(frame.args[frame.exec?.index ?? 0]!))!, this.#recoveries.get(frame.invocation!.id));
      return { kind: 'command-started', sequence: ++this.#state.sequence, offset, invocation: frame.invocation!.id };
    }
    const recovery = this.#recoveries.get(frame.invocation!.id);
    if (recovery) this.#startInvocation(frame, this.#options.commands.get(valueString(frame.args[frame.exec?.index ?? 0]!))!, recovery);
    const pending = frame.invocation!;
    const binding = this.invocations.get(pending.id);
    if (!binding || binding.fs !== this.#options.fs || DurableExecution.#owners.get(binding) !== this.#owner) throw new Error(`Missing or transferred invocation: ${pending.id}`);
    const invocation = binding.invocation;
    let failure = invocation.failure;
    if (failure && !invocation.requests.length) throw failure.reason;
    if (invocation.result) {
      if (frame.external) this.#notifyCompletedJobs();
      const command = this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!;
      const task = this.#state.tasks[this.#taskId];
      const implicit = !frame.exec && frame.external && (frame.replacementScope !== undefined || task && (processReplacesCommand(this.#program, task, task.frames.indexOf(frame)) || functionReplacesCommand(this.#program, task, task.frames.indexOf(frame))));
      const replacement = frame.exec;
      const launchFailure = invocation.result.launchFailure === true;
      const target = this.#task.frames.findLastIndex(entry => (entry.kind === 'subshell' || entry.kind === 'substitution') && (entry.phase === 'body' || entry.phase === 'finish') || (entry.kind === 'pipeline' || entry.kind === 'background'));
      const continues = launchFailure && this.#task.execfail && target < 0;
      const owner = this.#task.frames.at(-2);
      this.#task.status = command.negate && !subshellInvertsBody(this.#program, this.#task.frames, frame.script) && !this.#redirectedChildCommand(frame) && !(owner?.kind === 'background' && owner.foreground) && !(this.#program[frame.script]!.lists[frame.list]!.background && this.#program[frame.script]!.lists[frame.list]!.commands.length === 1) && (!replacement || continues) ? Number(invocation.result.exitCode === 0) : invocation.result.exitCode;
      if (replacement && continues) {
        this.#task.traps = replacement.traps; this.#task.exitTrapFired = replacement.exitTrapFired;
      }
      if (!replacement && frame.external) this.#childChanged(this.#task, this.#task.frames.length - 1);
      this.invocations.delete(pending.id); DurableExecution.#owners.delete(binding);
      frame.phase = 'complete'; delete frame.invocation; delete frame.exec; delete frame.external;
      if (replacement && !continues) for (const scope of this.#task.frames.slice(target + 1)) {
        if (scope.kind === 'time' && (scope.phase === 'body' || scope.phase === 'report')) {
          scope.suppressed = true;
        }
      }
      if (replacement && !continues) this.#task.frames.push({ kind: 'unwind', script: frame.script, list: frame.list, command: frame.command,
        phase: 'before', action: 'exit', status: this.#task.status, interrupt: null,
        target });
      if (implicit) this.#exitReplacedShell(frame);
      return this.#completed(frame, false, [invocation.result.exitCode]);
    }
    const blocked = new Set<string>();
    for (const request of invocation.requests) {
      if (request.kind === 'close' && invocation.requests.some(other => (other.kind === 'read' || other.kind === 'write') && other.handle === request.handle)) continue;
      const handle = 'handle' in request && request.handle !== undefined ? invocation.handles.find(handle => handle.id === request.handle) : undefined;
      const inherited = binding.fds[String(handle?.fd ?? (request.kind === 'close' ? -1 : request.fd ?? 0))];
      const description = inherited === undefined ? undefined : this.#state.descriptions[inherited];
      const id = description?.kind === 'pipe' && (request.kind === 'read' || request.kind === 'write')
        ? description.pipe + (request.kind === 'read' ? ':r' : ':w') : inherited;
      if (id !== undefined && blocked.has(id)) continue;
      if (!pending.announced.includes(request.id)) {
        pending.announced.push(request.id); pending.checkpoint = invocation.checkpoint();
        return { kind: `before-command-${request.kind}`, sequence: ++this.#state.sequence, offset, invocation: pending.id, request: request.id };
      }
      invocation.begin(request.id);
      try {
        if (description?.kind === 'pipe' && (request.kind === 'read' && (handle?.mode ?? description.mode) === 'w' ||
          request.kind === 'write' && (handle?.mode ?? description.mode) === 'r')) throw new FsError('EBADF');
        if (request.kind === 'open') {
          if (description?.kind !== 'pipe') throw new FsError('EBADF');
          const pipe = this.#state.pipes[description.pipe]!;
          if (request.mode !== 'w' && pipe.readers === Number.MAX_SAFE_INTEGER || request.mode !== 'r' && pipe.writers === Number.MAX_SAFE_INTEGER) throw new RangeError('Pipe endpoint count exceeded');
          if (request.mode !== 'w') pipe.readers++;
          if (request.mode !== 'r') pipe.writers++;
          invocation.settle(request.id, { ok: true, value: null }); this.#notify();
        } else if (request.kind === 'close') {
          if (!handle) throw new FsError('EBADF');
          this.#releaseCommandHandle(handle, binding.fds);
          invocation.settle(request.id, { ok: true, value: null });
        } else if (request.kind === 'read') {
          let bytes: Uint8Array | null = request.size === 0 ? new Uint8Array() : null;
          const consumed = request.size === 0 ? 0 : await this.#input(id, (input, start, end) => {
            end = Math.min(end, start + (request.size ?? 65536));
            bytes = end === start ? null : Uint8Array.from(input.slice(start, end)); return end - start;
          });
          if (typeof consumed !== 'number') { invocation.defer(request.id); return consumed; }
          if (consumed < 0) { invocation.defer(request.id); if (id !== undefined) blocked.add(id); continue; }
          invocation.settle(request.id, { ok: true, value: bytes });
        } else {
          const description = id === undefined ? undefined : this.#state.descriptions[id];
          if (description?.kind === 'pipe' && description.mode !== 'r') {
            const pipe = this.#state.pipes[description.pipe]!;
            if (!request.charged) {
              this.#chargeOutput(request.bytes.length); request.charged = true;
            }
            const written = writePipe(pipe, Uint8Array.from(request.bytes), request.offset);
            if (written.kind === 'broken') throw new FsError('EPIPE');
            if (written.kind === 'blocked') { invocation.defer(request.id); blocked.add(id!); continue; }
            if (written.kind !== 'written') throw new Error('Invalid pipe write result');
            request.offset += written.count; this.#notify();
            if (request.offset !== request.bytes.length) {
              invocation.defer(request.id);
              pending.checkpoint = invocation.checkpoint();
              return { kind: 'after-command-write', sequence: ++this.#state.sequence, offset, invocation: pending.id, request: request.id };
            }
          } else if (description?.kind === 'file') {
            if (description.mode === 'r') throw new FsError('EBADF');
            if (!request.charged) { this.#chargeOutput(request.bytes.length); request.charged = true; }
            const written = this.#writeFile(id!, request.bytes, request.offset, pending.id + ':' + request.id);
            if (typeof written !== 'number') {
              if (written.kind !== 'file-write-started') invocation.defer(request.id);
              if (!invocation.failure) pending.checkpoint = invocation.checkpoint();
              return written;
            }
            if (written < 0) {
              if (description.write?.owner !== pending.id + ':' + request.id || description.write.phase !== 'started') invocation.defer(request.id);
              blocked.add(id!); continue;
            }
            request.offset += written;
            if (request.offset !== request.bytes.length) {
              invocation.defer(request.id);
              if (!invocation.failure) pending.checkpoint = invocation.checkpoint();
              return { kind: 'after-command-write', sequence: ++this.#state.sequence, offset, invocation: pending.id, request: request.id };
            }
          } else {
            await this.#write(id, Uint8Array.from(request.bytes));
            request.charged = true; request.offset = request.bytes.length;
          }
          invocation.settle(request.id, { ok: true, value: null });
        }
      } catch (reason) {
        if (this.#failure || !(reason instanceof FsError) || reason.code !== 'EBADF' && reason.code !== 'EPIPE') {
          invocation.defer(request.id); failure = invocation.failure; throw failure?.reason ?? reason;
        }
        invocation.settle(request.id, { ok: false, reason });
      }
      failure = invocation.failure;
      if (failure) throw failure.reason;
      pending.announced = pending.announced.filter(id => id !== request.id);
      pending.checkpoint = invocation.checkpoint();
      return { kind: `after-command-${request.kind}`, sequence: ++this.#state.sequence, offset, invocation: pending.id, request: request.id };
    }
    if (!invocation.failure) pending.checkpoint = invocation.checkpoint();
  }

  async #diagnostic(message: Value): Promise<void> {
    const id = this.#task.fds["2"];
    const description = id === undefined ? undefined : this.#state.descriptions[id];
    if (!description || description.kind === "empty" || description.kind === "document" || description.kind === "input" || (description.kind === "file" || description.kind === "pipe") && description.mode === "r") return;
    await this.#write(2, valueBytes(message));
  }

  #file(id: string): FileBinding {
    const binding = this.files.get(id);
    if (!binding || binding.fs !== this.#options.fs) throw new Error(`Missing or incompatible file binding: ${id}`);
    if (DurableExecution.#owners.get(binding) !== this.#owner) throw new Error(`File binding was transferred: ${id}`);
    return binding;
  }

  #descriptorValue(value: Value | undefined): number {
    if (value === undefined || !value.length) throw new Error('ambiguous redirect');
    this.#patternWork(value.length + 1);
    const raw = typeof value === 'string' ? value : '';
    let start = 0, end = raw.length;
    while (start < end && ' \t\r\n\v\f'.includes(raw[start]!)) start++;
    while (end > start && ' \t\r\n\v\f'.includes(raw[end - 1]!)) end--;
    const text = raw.slice(start, end);
    const digits = text.startsWith('-') || text.startsWith('+') ? text.slice(1) : text;
    const parsed = digits.length && [...digits].every(character => character >= '0' && character <= '9') ? BigInt(text) : 0n;
    const fd = parsed < -9223372036854775808n || parsed > 9223372036854775807n ? 0 : Number(BigInt.asIntN(32, parsed));
    if (fd < 0) throw new Error('ambiguous redirect');
    return fd;
  }

  #availableDescriptor(minimum: number, occupied?: number): number {
    while (Object.hasOwn(this.#task.fds, String(minimum)) || minimum === occupied) minimum++;
    return minimum;
  }

  #bindDescriptor(fd: number, descriptor: string | undefined, closeOnExec = false): void {
    const state = this.#task;
    if (descriptor === undefined) delete state.fds[String(fd)]; else state.fds[String(fd)] = descriptor;
    state.closeOnExec = state.closeOnExec.filter(entry => entry !== fd);
    if (descriptor !== undefined && fd > 2 && closeOnExec) state.closeOnExec.push(fd);
  }

  #saveDescriptor(frame: Extract<Frame, { kind: 'redirect' }>, fd: number, minimum = 10, occupied?: number, closing = false): void {
    const id = this.#task.fds[String(fd)];
    const task = this.#state.tasks[this.#taskId];
    // A whole-stage override never restores its pipe to another shell command.
    // Keeping an undo alias here would keep the downstream reader waiting for EOF.
    const stagePipe = task && (task.kind === 'pipeline' || this.#program[frame.script]!.lists[frame.list]!.commands.length === 1) && task.frames.indexOf(frame) === task.scope + (task.kind === 'background' ? 2 : 3) + Number(task.frames[task.frames.indexOf(frame) - 1]?.kind === 'subshell') && id !== undefined && ['pipe', 'capture'].includes(this.#state.descriptions[id]?.kind ?? '');
    const frames = this.#task.frames, index = frames.indexOf(frame);
    const joinIndex = frames.findLastIndex(entry => entry.kind === 'pipeline-join' && entry.last?.phase === 'body');
    const join = frames[joinIndex], child = frames[index - 1];
    const lastPipe = join?.kind === 'pipeline-join' && joinIndex > (task?.scope ?? -1) &&
      index === joinIndex + 3 + Number(child?.kind === 'subshell') && id === join.pipes.at(-1)! + ':r';
    if (lastPipe) {
      frame.saved = { ...frame.saved }; delete frame.saved[String(fd)];
      if (child?.kind === 'subshell' && child.saved) {
        child.saved.fds = { ...child.saved.fds }; delete child.saved.fds[String(fd)];
      }
    }
    const backup = id === undefined || stagePipe || lastPipe ? null : this.#availableDescriptor(minimum, occupied);
    const closeOnExec = this.#task.closeOnExec.includes(fd);
    if (backup !== null) this.#bindDescriptor(backup, id, true);
    frame.undo.push({ fd, backup, closeOnExec, execRestore: fd >= 10 && closeOnExec && !closing });
  }

  async #collectDescriptors(): Promise<FrameBoundary | false | undefined> {
    const state = this.#state;
    if (state.closingDirectory !== null) {
      const closed = this.#advanceDirectoryClose(state.closingDirectory);
      if (closed === true) state.closingDirectory = null;
      else if (closed) return closed;
    }
    const retainedDirectories = Object.keys(state.directories);
    if (retainedDirectories.length && state.closingDirectory === null) {
      const directories = new Set([state, ...Object.values(state.tasks)].flatMap(task => task.frames.slice(('scope' in task ? task.scope : -1) + 1)).flatMap(frame => frame.kind === 'glob' ? [frame.directory, frame.opening].filter((id): id is string => id !== undefined) : []));
      const directory = retainedDirectories.find(id => !directories.has(id));
      if (directory !== undefined) {
        state.closingDirectory = directory;
        return { kind: 'before-directory-close', sequence: ++state.sequence, binding: directory };
      }
    }
    if (state.closingEndpoint !== null) {
      const entry = state.retainedEndpoints.splice(state.closingEndpoint, 1)[0]!;
      const description = state.descriptions[entry.descriptor];
      if (description?.kind !== 'pipe') throw new Error('Missing retained process endpoint');
      releasePipe(state.pipes[description.pipe]!, description.mode === 'r' ? 'read' : 'write');
      state.closingEndpoint = null; this.#notify();
    }
    const endpoint = state.retainedEndpoints.findIndex(entry => !taskDescriptorReferences(state, entry.owner).has(entry.descriptor));
    if (endpoint !== -1) {
      state.closingEndpoint = endpoint;
      return { kind: 'before-pipe-close', sequence: ++state.sequence, offset: 0, descriptor: state.retainedEndpoints[endpoint]!.descriptor };
    }
    if (state.retainedPipes.length) {
      const references = descriptorReferences(state);
      state.retainedPipes = state.retainedPipes.filter(id => {
        if (references.has(id + ':r') || references.has(id + ':w') || state.pipes[id]!.readers || state.pipes[id]!.writers) return true;
        delete state.descriptions[id + ':r']; delete state.descriptions[id + ':w']; delete state.descriptions[id + ':rw']; delete state.pipes[id]; return false;
      });
    }
    if (!state.retained.length) return;
    if (state.closing !== null) {
      const id = state.closing;
      if (state.descriptions[id]?.kind === 'document' || state.descriptions[id]?.kind === 'capture') delete state.descriptions[id];
      else {
        const closed = this.#advanceFileClose(id);
        if (closed !== true) return closed ?? false;
      }
      state.retained.splice(state.retained.indexOf(id), 1); state.closing = null;
    }
    const references = descriptorReferences(state);
    const id = state.retained.find(id => !references.has(id));
    if (id !== undefined) {
      state.closing = id;
      return { kind: 'before-close', sequence: ++state.sequence, offset: 0, binding: id };
    }
  }

  #advanceFileClose(id: string): true | FrameBoundary | undefined {
    const description = this.#state.descriptions[id];
    if (description?.kind !== 'file') throw new Error(`Missing file description: ${id}`);
    if (description.close === 'done') { delete this.#state.descriptions[id]; return true; }
    const binding = this.#file(id);
    if (DurableExecution.#fileCloses.has(binding)) return;
    return this.#startFileClose(id);
  }

  #startFileClose(id: string): FrameBoundary {
    const binding = this.#file(id), description = this.#state.descriptions[id] as Extract<Description, { kind: 'file' }>;
    const recovery = this.#fileCloseRecoveries.get(id);
    if (description.close === 'started' && !recovery) throw new Error(`Missing file close recovery: ${id}`);
    const read = DurableExecution.#fileReads.get(binding), write = DurableExecution.#fileWrites.get(binding), probe = DurableExecution.#fileProbes.get(binding);
    const cancelled = new Error('File IO closed');
    const closing = new FileClose(id, async () => {
      read?.controller.abort(cancelled); write?.controller.abort(cancelled); probe?.controller.abort(cancelled);
      await Promise.all([read?.finished, write?.finished, probe?.finished]);
      if (recovery) return recovery(binding, { id });
      await binding.file.release();
      if (read?.failure && read.failure.reason !== cancelled && read.failure.reason !== this.#failure?.reason) throw read.failure.reason;
      if (write?.failure && write.failure.reason !== cancelled && write.failure.reason !== this.#failure?.reason) throw write.failure.reason;
      if (probe?.failure && probe.failure.reason !== cancelled && probe.failure.reason !== this.#failure?.reason) throw probe.failure.reason;
    }, () => { const host = DurableExecution.#fileHosts.get(binding); if (host) host.#notify(); });
    DurableExecution.#fileCloses.set(binding, closing); description.close = 'started'; this.#fileCloseRecoveries.delete(id);
    return { kind: 'file-close-started', sequence: ++this.#state.sequence, binding: id };
  }

  #retireFile(id: string, binding: FileBinding): void {
    const description = this.#state.descriptions[id] as Extract<Description, { kind: 'file' }>;
    if (description.read) {
      this.#state.pendingBytes -= description.read.size; this.#state.pendingOperations--;
      this.#fileReadRecoveries.delete(description.read.id); delete description.read;
    }
    if (description.write) {
      this.#state.pendingBytes -= description.write.bytes.length; this.#state.pendingOperations--;
      this.#fileWriteRecoveries.delete(description.write.id); delete description.write;
    }
    if (description.probe) {
      this.#state.pendingOperations--; this.#fileProbeRecoveries.delete(description.probe.id); delete description.probe;
    }
    DurableExecution.#fileCloses.delete(binding); DurableExecution.#fileProbes.delete(binding); DurableExecution.#fileWrites.delete(binding); DurableExecution.#fileReads.delete(binding); DurableExecution.#fileHosts.delete(binding);
    this.files.delete(id); DurableExecution.#released.add(binding); DurableExecution.#owners.delete(binding);
  }

  #finishFileClose(): FrameBoundary | undefined {
    for (const [id, description] of Object.entries(this.#state.descriptions)) {
      if (description.kind !== 'file' || description.close !== 'started') continue;
      const binding = this.#file(id), closing = DurableExecution.#fileCloses.get(binding);
      if (!closing) return this.#startFileClose(id);
      if (closing.failure) throw closing.failure.reason;
      if (!closing.done) continue;
      this.#retireFile(id, binding); description.close = 'done'; this.#eventSource = this.#state.source;
      return { kind: 'after-file-close', sequence: ++this.#state.sequence, binding: id };
    }
  }

  async #release(id: string): Promise<void> {
    const description = this.#state.descriptions[id] as Extract<Description, { kind: 'file' }>;
    if (description.close === 'done') { delete this.#state.descriptions[id]; return; }
    const binding = this.#file(id);
    if (!DurableExecution.#fileCloses.has(binding)) this.#startFileClose(id);
    const closing = DurableExecution.#fileCloses.get(binding)!; await closing.finished;
    this.#retireFile(id, binding); delete this.#state.descriptions[id];
    if (closing.failure) throw closing.failure.reason;
  }

  async #fail(reason: unknown): Promise<unknown> {
    this.#failure = { reason };
    this.#owner.busy = true;
    const errors = [reason];
    for (const binding of this.predicateChecks.values()) if (DurableExecution.#owners.get(binding) === this.#owner) binding.check.controller.abort(reason);
    for (const [id, binding] of this.predicateChecks) if (DurableExecution.#owners.get(binding) === this.#owner) {
      await binding.check.finished;
      this.predicateChecks.delete(id); DurableExecution.#owners.delete(binding); DurableExecution.#predicateCheckHosts.delete(binding); DurableExecution.#released.add(binding);
      if (binding.check.failure?.fatal && binding.check.failure.reason !== reason) errors.push(binding.check.failure.reason);
    }
    for (const binding of this.directoryChecks.values()) if (DurableExecution.#owners.get(binding) === this.#owner) binding.check.controller.abort(reason);
    for (const [id, binding] of this.directoryChecks) if (DurableExecution.#owners.get(binding) === this.#owner) {
      await binding.check.finished;
      this.directoryChecks.delete(id); DurableExecution.#owners.delete(binding); DurableExecution.#directoryCheckHosts.delete(binding); DurableExecution.#released.add(binding);
      if (binding.check.failure?.fatal && binding.check.failure.reason !== reason) errors.push(binding.check.failure.reason);
    }
    for (const binding of this.descriptorResolutions.values()) if (DurableExecution.#owners.get(binding) === this.#owner) binding.resolution.controller.abort(reason);
    for (const [id, binding] of this.descriptorResolutions) if (DurableExecution.#owners.get(binding) === this.#owner) {
      await binding.resolution.finished;
      this.descriptorResolutions.delete(id); DurableExecution.#owners.delete(binding); DurableExecution.#descriptorResolutionHosts.delete(binding); DurableExecution.#released.add(binding);
      if (binding.resolution.failure?.fatal && binding.resolution.failure.reason !== reason) errors.push(binding.resolution.failure.reason);
    }
    for (const binding of this.globStats.values()) if (DurableExecution.#owners.get(binding) === this.#owner) binding.observation.controller.abort(reason);
    for (const [id, binding] of this.globStats) if (DurableExecution.#owners.get(binding) === this.#owner) {
      await binding.observation.finished;
      this.globStats.delete(id); DurableExecution.#owners.delete(binding); DurableExecution.#globStatHosts.delete(binding); DurableExecution.#released.add(binding);
      if (binding.observation.failure?.fatal && binding.observation.failure.reason !== reason) errors.push(binding.observation.failure.reason);
    }
    for (const binding of this.directoryOpenings.values()) if (DurableExecution.#owners.get(binding) === this.#owner) binding.opening.controller.abort(reason);
    for (const [id, binding] of this.directoryOpenings) if (DurableExecution.#owners.get(binding) === this.#owner) {
      await binding.opening.finished;
      this.directoryOpenings.delete(id); DurableExecution.#owners.delete(binding); DurableExecution.#directoryOpenHosts.delete(binding); DurableExecution.#released.add(binding);
      if (binding.opening.failure?.fatal && binding.opening.failure.reason !== reason) errors.push(binding.opening.failure.reason);
      if (binding.opening.result) try { await binding.opening.result.directory.release(); } catch (cleanup) { errors.push(cleanup); }
    }
    for (const binding of this.fileOpenings.values()) if (DurableExecution.#owners.get(binding) === this.#owner) binding.opening.controller.abort(reason);
    for (const [id, binding] of this.fileOpenings) if (DurableExecution.#owners.get(binding) === this.#owner) {
      await binding.opening.finished;
      this.fileOpenings.delete(id); DurableExecution.#owners.delete(binding); DurableExecution.#fileOpenHosts.delete(binding); DurableExecution.#released.add(binding);
      if (binding.opening.failure?.fatal && binding.opening.failure.reason !== reason) errors.push(binding.opening.failure.reason);
      if (binding.opening.result) try { await binding.opening.result.release({ discard: true }); } catch (cleanup) { errors.push(cleanup); }
    }
    for (const [id, binding] of this.invocations) if (DurableExecution.#owners.get(binding) === this.#owner) {
      binding.controller.abort(reason);
      for (const request of [...binding.invocation.requests]) binding.invocation.settle(request.id, { ok: false, reason });
      for (const handle of binding.invocation.releaseHandles()) this.#releaseCommandHandle(handle, binding.fds);
      try { await DurableExecution.#invocationFileSystems.get(binding.invocation)?.destroy(); } catch (cleanup) { errors.push(cleanup); }
      this.invocations.delete(id); DurableExecution.#owners.delete(binding);
    }
    for (const binding of this.files.values()) if (DurableExecution.#owners.get(binding) === this.#owner) { DurableExecution.#fileReads.get(binding)?.controller.abort(reason); DurableExecution.#fileWrites.get(binding)?.controller.abort(reason); DurableExecution.#fileProbes.get(binding)?.controller.abort(reason); }
    for (const binding of this.directories.values()) if (DurableExecution.#owners.get(binding) === this.#owner) DurableExecution.#directoryReads.get(binding)?.controller.abort(reason);
    await Promise.all(this.#io.values());
    for (const [id, binding] of this.directories) if (DurableExecution.#owners.get(binding) === this.#owner) {
      try { await this.#releaseDirectory(id); } catch (error) { if (error !== reason) errors.push(error); }
    }
    for (const [id, description] of Object.entries(this.#state.descriptions)) {
      const binding = this.files.get(id);
      if (description.kind === "file" && binding && DurableExecution.#owners.get(binding) === this.#owner) {
        try { await this.#release(id); } catch (error) { if (error !== reason) errors.push(error); }
      }
    }
    this.#owner.busy = false;
    if (errors.length > 1) this.#failure = { reason: new AggregateError(errors, "Execution and file cleanup failed") };
    this.#pauseRequest?.reject(this.#failure.reason);
    return this.#failure.reason;
  }

  #cancelFileOpen(frame: Extract<Frame, { kind: 'redirect' | 'source' | 'prompt' | 'script' }>): FrameBoundary | false | undefined {
    if (frame.opening) {
      const id = frame.opening.id, pending = this.#state.openings[id]!;
      if (pending.phase === 'started') {
        if (!pending.cancelled) {
          pending.cancelled = true;
          this.fileOpenings.get(id)?.opening.controller.abort(new Error('File acquisition cancelled'));
          return { kind: 'file-open-cancelled', sequence: ++this.#state.sequence, operation: id };
        }
        return false;
      }
      this.#state.pendingBytes -= valueBytes(pending.path).length; this.#state.pendingOperations--;
      delete this.#state.openings[id]; delete frame.opening; this.#fileOpenRecoveries.delete(id);
    }
  }

  async #closeRedirect(frame: Extract<Frame, { kind: "redirect" }>): Promise<FrameBoundary | false | undefined> {
    const state = this.#task;
    this.#eventSource = this.#source(frame.script);
    const offset = this.#program[frame.script]!.lists[frame.list]!.commands[frame.command]!.offset;
    const resolution = this.#cancelDescriptorResolution(frame); if (resolution !== undefined) return resolution;
    const opening = this.#cancelFileOpen(frame);
    if (opening !== undefined) return opening;
    const task = this.#state.tasks[this.#taskId];
    if (task && (task.kind === 'pipeline' || this.#program[frame.script]!.lists[frame.list]!.commands.length === 1) && state.frames.indexOf(frame) === task.scope + (task.kind === 'background' ? 2 : 3) && state.frames.at(-1) === frame && frame.phase === 'body') {
      const event = this.#startExitTrap(); if (event) return event;
    }
    if (frame.phase !== "leave" && frame.phase !== "close" && frame.phase !== "release") {
      delete frame.close; delete frame.selected;
      frame.phase = "leave";
      return { kind: "leave-redirections", sequence: ++this.#state.sequence, offset };
    }
    if (frame.phase === "leave") {
      for (const entry of [...frame.undo].reverse()) {
        const id = entry.backup === null ? undefined : state.fds[String(entry.backup)];
        this.#bindDescriptor(entry.fd, id, entry.closeOnExec);
        if (entry.backup !== null) this.#bindDescriptor(entry.backup, undefined);
      }
      frame.phase = "close";
    }
    if (frame.phase === "release") {
      const id = frame.resources.at(-1)!;
      if (this.#state.descriptions[id]?.kind === "document") delete this.#state.descriptions[id];
      else { const closed = this.#advanceFileClose(id); if (closed !== true) return closed ?? false; }
      frame.resources.pop(); frame.phase = "close";
    }
    const referenced = descriptorReferences(this.#state);
    while (frame.resources.length && referenced.has(frame.resources.at(-1)!)) this.#state.retained.push(frame.resources.pop()!);
    if (frame.resources.length) {
      frame.phase = "release";
      return { kind: "before-close", sequence: ++this.#state.sequence, offset, binding: frame.resources.at(-1)! };
    }
  }

  #startFileRead(id: string): FrameBoundary {
    const binding = this.#file(id), description = this.#state.descriptions[id] as Extract<Description, { kind: 'file' }>;
    const pending = description.read!;
    const recovery = this.#fileReadRecoveries.get(pending.id);
    if (pending.phase === 'started' && !recovery) throw new Error(`Missing file read recovery: ${pending.id}`);
    const { fs, file } = binding;
    DurableExecution.#fileHosts.set(binding, this);
    const read = new FileRead(pending, signal => {
      if (recovery) return recovery({ fs, file, signal }, { id: pending.id, position: pending.position, size: pending.size, ...(pending.deadline === undefined ? {} : { deadline: pending.deadline }) });
      signal.throwIfAborted();
      return fs.read(file.ino, file.fh, BigInt(pending.position), pending.size, { signal });
    }, () => { const host = DurableExecution.#fileHosts.get(binding); if (host) host.#notify(); });
    DurableExecution.#fileReads.set(binding, read);
    pending.phase = 'started'; this.#fileReadRecoveries.delete(pending.id);
    return { kind: 'file-read-started', sequence: ++this.#state.sequence, binding: id, operation: pending.id };
  }

  #finishFileRead(): FrameBoundary | undefined {
    for (const [id, description] of Object.entries(this.#state.descriptions)) {
      if (description.kind !== 'file' || description.close || description.read?.phase !== 'started') continue;
      const binding = this.#file(id), read = DurableExecution.#fileReads.get(binding);
      if (!read) continue; // Input or a waiting write starts a deferred recovery.
      if (read.failure) {
        const owner = [this.#state, ...Object.values(this.#state.tasks)].flatMap(task => task.frames.slice(('scope' in task ? task.scope : -1) + 1))
          .find(frame => (frame.kind === 'source' && frame.phase === 'load' || frame.kind === 'prompt' && frame.phase === 'read') && frame.loading?.descriptor === id);
        if (read.failure.invalid || !(read.failure.reason instanceof FsError)) throw read.failure.reason;
        if (owner?.kind === 'source') { owner.loading!.error = `${read.failure.reason.message}`; owner.phase = 'close'; }
        else if (owner?.kind === 'prompt' && ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(read.failure.reason.code)) owner.loading!.unavailable = true;
        else throw read.failure.reason;
        this.#state.pendingBytes -= description.read.size; this.#state.pendingOperations--; delete description.read;
      } else {
        if (read.result === undefined) continue;
        description.read = { ...description.read, phase: 'done', bytes: read.result === null ? null : Array.from(read.result) };
      }
      DurableExecution.#fileReads.delete(binding);
      this.#eventSource = this.#state.source;
      return { kind: 'after-file-read', sequence: ++this.#state.sequence, binding: id, operation: read.request.id };
    }
  }

  async #input(fd: number | string | undefined, consume: (bytes: readonly number[], start: number, end: number) => number, deadline?: number): Promise<number | FrameBoundary> {
    const state = this.#task;
    this.#options.signal?.throwIfAborted();
    if (this.#failure) throw this.#failure.reason;
    const id = typeof fd === 'number' ? state.fds[String(fd)] : fd;
    const description = id === undefined ? undefined : this.#state.descriptions[id];
    if (description?.kind === "empty") return 0;
    if (!description || description.kind !== "document" && description.kind !== "input" && description.kind !== "pipe" && description.kind !== "file" ||
      description.kind === "file" && description.mode !== "r" && description.mode !== "rw" || description.kind === "pipe" && description.mode === "w") throw new FsError("EBADF");
    if (description.kind === 'file' && description.probe) return description.probe.phase === 'prepared' ? this.#startFileProbe(id!) : -1;
    if (description.kind === 'file' && description.write) return -1;
    if (description.kind === 'file' && description.cursor === description.bytes.length) {
      if (description.position === null) throw new FsError('EBADF');
      const pending = description.read;
      if (!pending) {
        const size = Math.min(65536, (this.#state.limits.maxInputBytes === undefined ? Infinity : this.#state.limits.maxInputBytes - this.#state.inputBytes) + 1);
        this.#admitPending(size);
        const operation = crypto.randomUUID();
        description.read = { id: operation, position: description.position, size, phase: 'prepared', ...(deadline === undefined ? {} : { deadline }) };
        return { kind: 'before-file-read', sequence: ++this.#state.sequence, binding: id!, operation };
      }
      if (pending.phase === 'done') {
        delete description.read; this.#state.pendingBytes -= pending.size; this.#state.pendingOperations--;
        if (pending.bytes === null) { this.#notify(); return deadline !== undefined && Date.now() >= deadline ? -2 : -1; }
        if (pending.bytes.length === 0) return 0;
        description.bytes = pending.bytes; description.cursor = 0;
      } else {
        const binding = this.#file(id!);
        if (DurableExecution.#fileReads.has(binding)) return -1;
        return this.#startFileRead(id!);
      }
    }
    return this.#enqueue(id!, async () => {
      if (deadline !== undefined && Date.now() >= deadline) return -2;
      const remaining = this.#state.limits.maxInputBytes === undefined ? Infinity : this.#state.limits.maxInputBytes - this.#state.inputBytes;
      if (description.kind === 'pipe') {
        const pipe = this.#state.pipes[description.pipe]!;
        if (pipe.position === pipe.bytes.length) return pipe.writers === 0 ? 0 : -1;
        const count = consume(pipe.bytes, pipe.position, Math.min(pipe.bytes.length, pipe.position + Math.min(65536, remaining + 1)));
        if (count > remaining) throw new Error('Input byte limit exceeded');
        readPipe(pipe, count); this.#state.inputBytes += count; this.#notify(); return count;
      }
      let start: number;
      if (description.kind === "file") {
        if (description.position === null) throw new FsError("EBADF");
        start = description.cursor;
      } else start = description.position;
      const end = Math.min(description.bytes.length, start + Math.min(65536, remaining + 1));
      const count = consume(description.bytes, start, end);
      if (count > remaining) throw new Error("Input byte limit exceeded");
      this.#state.inputBytes += count;
      if (description.kind === "file") {
        description.position = String(BigInt(description.position!) + BigInt(count));
        description.cursor += count;
        if (description.cursor === description.bytes.length) { description.bytes = []; description.cursor = 0; }
      } else description.position += count;
      return count;
    });
  }

  #enqueue<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.#io.get(id);
    const pending = (async () => {
      await previous;
      if (this.#failure) throw this.#failure.reason;
      try { return await operation(); }
      catch (reason) { this.#failure ??= { reason }; throw reason; }
    })();
    const settled = pending.then(() => {}, () => {}).then(() => {
      if (this.#io.get(id) === settled) this.#io.delete(id);
    });
    this.#io.set(id, settled);
    return pending;
  }

  #chargeOutput(length: number): void {
    if (this.#failure) throw this.#failure.reason;
    if (this.#state.limits.maxOutputBytes !== undefined && this.#state.outputBytes + length > this.#state.limits.maxOutputBytes) {
      const reason = new Error("Output byte limit exceeded");
      this.#failure = { reason };
      throw reason;
    }
    this.#state.outputBytes += length;
  }

  async #write(fd: number | string | undefined, bytes: Uint8Array): Promise<void> {
    const state = this.#task;
    this.#chargeOutput(bytes.length);
    const id = typeof fd === 'number' ? state.fds[String(fd)] : fd;
    const description = id === undefined ? undefined : this.#state.descriptions[id];
    if (!description || description.kind === "empty" || description.kind === "document" || description.kind === "input") throw new FsError("EBADF");
    if (description.kind === "file") {
      if (description.mode === "r") throw new FsError("EBADF");
    }
    if (description.kind === "pipe" || description.kind === 'file') {
      if (description.kind === 'pipe' && description.mode === "r") throw new FsError("EBADF");
      this.#admitPending(bytes.length);
      state.writes.push({ ...(description.kind === 'file' ? { id: crypto.randomUUID() } : {}), descriptor: id!, bytes: Array.from(bytes), offset: 0, announced: false, source: this.#eventSource });
      this.#notify(); return;
    }
    const output = description.kind === "capture" ? description.bytes : this.#state[description.kind];
    for (const byte of bytes) output.push(byte);
  }

  #advanceFileOpen(frame: Extract<Frame, { kind: 'redirect' | 'source' | 'prompt' | 'script' }>, request: Omit<FileOpenCheckpoint, 'phase' | 'error' | 'cancelled'>, fd?: number, occupied?: number): string | FrameBoundary | undefined {
    if (!frame.opening) {
      this.#admitPending(valueBytes(request.path).length);
      const id = crypto.randomUUID();
      this.#state.openings[id] = { ...request, cancelled: false, phase: 'prepared' };
      if (frame.kind === 'redirect') frame.opening = { id, fd: fd!, ...(occupied === undefined ? {} : { occupied }) };
      else frame.opening = { id };
      return { kind: 'before-file-open', sequence: ++this.#state.sequence, operation: id };
    }
    const id = frame.opening.id, pending = this.#state.openings[id]!;
    if (pending.phase === 'done') {
      this.#state.pendingBytes -= valueBytes(pending.path).length; this.#state.pendingOperations--;
      delete this.#state.openings[id]; delete frame.opening;
      if (pending.error) {
        const reason = isErrnoCode(pending.error.code) ? new FsError(pending.error.code) : new Error();
        reason.message = pending.error.message; throw reason;
      }
      return id;
    }
    const binding = this.fileOpenings.get(id);
    if (binding) {
      if (DurableExecution.#owners.get(binding) !== this.#owner) {
        const reason = new Error(`File opening was transferred: ${id}`); this.#failure = { reason }; throw reason;
      }
      return;
    }
    return this.#startFileOpen(id);
  }

  #startFileOpen(id: string): FrameBoundary {
    const pending = this.#state.openings[id]!, recovery = this.#fileOpenRecoveries.get(id);
    if (pending.phase === 'started' && !recovery) throw new Error(`Missing file open recovery: ${id}`);
    const fs = this.#options.fs;
    const source = pending.descriptor === null ? undefined : this.#file(pending.descriptor).file;
    const opening = new FileOpen(id, pending, async (signal, cleanupFailures) => {
      if (recovery) return recovery({ fs, ...(source ? { source } : {}), signal }, {
        id, path: typeof pending.path === 'string' ? pending.path : valueBytes(pending.path), mode: pending.mode, permissions: pending.permissions, exclusive: pending.exclusive,
      });
      signal.throwIfAborted();
      if (pending.descriptor !== null) return this.#openDescriptorFile(pending.descriptor, pending.mode, pending.exclusive, signal, cleanupFailures);
      const path = typeof pending.path === 'string' ? pending.path : new BytePath(valueBytes(pending.path));
      try {
        return await openFuseFile(fs, path, { mode: pending.permissions, ...(pending.mode === 'rw' ? { flag: 'a', access: 'readwrite' } as const : { flag: pending.exclusive ? 'wx' : pending.mode }), signal, cleanupFailures });
      } catch (reason) {
        if (cleanupFailures.length || !pending.exclusive || !(reason instanceof FsError) || reason.code !== 'EEXIST') throw reason;
        return this.#openExistingOutput(path, reason, signal, cleanupFailures);
      }
    }, () => { const host = binding && DurableExecution.#fileOpenHosts.get(binding); if (host) host.#notify(); });
    const binding: FileOpenBinding = { fs, opening }; this.fileOpenings.set(id, binding);
    DurableExecution.#owners.set(binding, this.#owner); DurableExecution.#fileOpenHosts.set(binding, this);
    pending.phase = 'started'; this.#fileOpenRecoveries.delete(id);
    return { kind: 'file-open-started', sequence: ++this.#state.sequence, operation: id };
  }

  #finishFileOpen(): FrameBoundary | undefined {
    for (const [id, pending] of Object.entries(this.#state.openings)) {
      if (pending.phase !== 'started') continue;
      const binding = this.fileOpenings.get(id);
      if (!binding) return this.#startFileOpen(id);
      if (DurableExecution.#owners.get(binding) !== this.#owner) throw new Error(`File opening was transferred: ${id}`);
      const opening = binding.opening;
      if (opening.failure?.fatal) throw opening.failure.reason;
      if (!opening.failure && !opening.result) continue;
      const frame = [this.#state, ...Object.values(this.#state.tasks)].flatMap(task => task.frames.slice(('scope' in task ? task.scope : -1) + 1))
        .find((frame): frame is Extract<Frame, { kind: 'redirect' | 'source' | 'prompt' | 'script' }> => (frame.kind === 'redirect' || frame.kind === 'source' || frame.kind === 'prompt' || frame.kind === 'script') && frame.opening?.id === id);
      if (!frame) throw new Error(`Missing file opening owner: ${id}`);
      if (opening.failure && !(pending.cancelled && opening.controller.signal.reason === opening.failure.reason) &&
        (frame.kind === 'source' && frame.phase === 'read' && !(opening.failure.reason instanceof FsError) || frame.kind === 'prompt' &&
          (!(opening.failure.reason instanceof FsError) || !['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(opening.failure.reason.code)) ||
          (frame.kind === 'script' || frame.kind === 'source' && frame.phase === 'parse') &&
          (!(opening.failure.reason instanceof FsError) || !['ENOENT', 'ENOTDIR', 'EACCES', 'EISDIR'].includes(opening.failure.reason.code)))) throw opening.failure.reason;
      if (opening.result) {
        const acquired = { fs: binding.fs, file: opening.result };
        this.files.set(id, acquired); DurableExecution.#owners.set(acquired, this.#owner); DurableExecution.#fileHosts.set(acquired, this);
        this.#state.descriptions[id] = { kind: 'file', mode: pending.mode, position: '0', bytes: [], cursor: 0 };
        if (frame.kind === 'redirect') frame.resources.push(id); else this.#state.retained.push(id);
      }
      const reason = opening.failure?.reason;
      this.#state.openings[id] = { ...pending, phase: 'done', error: opening.failure ? { message: reason instanceof Error ? reason.message : String(reason), ...(reason instanceof FsError ? { code: reason.code } : {}) } : null };
      this.fileOpenings.delete(id); DurableExecution.#owners.delete(binding); DurableExecution.#fileOpenHosts.delete(binding); DurableExecution.#released.add(binding);
      this.#eventSource = this.#state.source;
      return { kind: 'after-file-open', sequence: ++this.#state.sequence, operation: id };
    }
  }

  #probeFile(frame: Extract<Frame, { kind: 'read' }>, id: string): boolean | FrameBoundary | undefined {
    const description = this.#state.descriptions[id] as Extract<Description, { kind: 'file' }>;
    if (frame.probe) {
      if (frame.probe.readiness !== undefined) {
        const readiness = frame.probe.readiness; delete frame.probe; this.#state.pendingOperations--;
        return readiness === 'ready';
      }
      if (DurableExecution.#fileProbes.has(this.#file(id))) return;
      return this.#startFileProbe(id);
    }
    if (description.probe) return description.probe.phase === 'prepared' ? this.#startFileProbe(id) : undefined;
    if (description.write) return false;
    if (description.read) return description.read.phase === 'done' && description.read.bytes !== null;
    this.#admitPending(0);
    const operation = crypto.randomUUID();
    description.probe = { id: operation, phase: 'prepared' }; frame.probe = { descriptor: id, id: operation };
    return { kind: 'before-file-probe', sequence: ++this.#state.sequence, binding: id, operation };
  }

  #startFileProbe(id: string): FrameBoundary {
    const binding = this.#file(id), pending = (this.#state.descriptions[id] as Extract<Description, { kind: 'file' }>).probe!;
    const recovery = this.#fileProbeRecoveries.get(pending.id);
    if (pending.phase === 'started' && !recovery) throw new Error(`Missing file probe recovery: ${pending.id}`);
    DurableExecution.#fileHosts.set(binding, this);
    const { fs, file } = binding;
    const probe = new FileProbe(pending.id, async signal => {
      if (recovery) return recovery({ fs, file, signal }, { id: pending.id });
      signal.throwIfAborted();
      if (fs.probeRead) {
        try { return await fs.probeRead(file.ino, file.fh, { signal }); }
        catch (reason) { if (!(reason instanceof FsError) || reason.code !== 'ENOTSUP') throw reason; }
      }
      return file.attr.type === 'file' ? 'ready' : 'unknown';
    }, () => { const host = DurableExecution.#fileHosts.get(binding); if (host) host.#notify(); });
    DurableExecution.#fileProbes.set(binding, probe); pending.phase = 'started'; this.#fileProbeRecoveries.delete(pending.id);
    return { kind: 'file-probe-started', sequence: ++this.#state.sequence, binding: id, operation: pending.id };
  }

  #finishFileProbe(): FrameBoundary | undefined {
    for (const [id, description] of Object.entries(this.#state.descriptions)) {
      if (description.kind !== 'file' || description.close || !description.probe) continue;
      const pending = description.probe;
      const owned = [this.#state, ...Object.values(this.#state.tasks)].flatMap(task => task.frames.slice(('scope' in task ? task.scope : -1) + 1))
        .find((frame): frame is Extract<Frame, { kind: 'read' }> => frame.kind === 'read' && frame.probe?.id === pending.id);
      if (pending.phase === 'started') {
        const binding = this.#file(id), probe = DurableExecution.#fileProbes.get(binding);
        if (!probe) return this.#startFileProbe(id);
        if (!owned && !probe.controller.signal.aborted) probe.controller.abort(new Error('Readiness poll abandoned'));
        if (probe.failure && (owned || probe.failure.reason !== probe.controller.signal.reason)) throw probe.failure.reason;
        if (probe.result === undefined && !probe.failure) continue;
        DurableExecution.#fileProbes.delete(binding);
        if (owned) {
          owned.probe!.readiness = probe.result!; delete description.probe; this.#eventSource = this.#state.source;
          return { kind: 'after-file-probe', sequence: ++this.#state.sequence, binding: id, operation: pending.id };
        }
      }
      if (!owned) {
        delete description.probe; this.#state.pendingOperations--; this.#fileProbeRecoveries.delete(pending.id);
      }
    }
  }

  #writeFile(id: string, bytes: readonly number[], offset: number, owner: string): number | FrameBoundary {
    const description = this.#state.descriptions[id] as Extract<Description, { kind: 'file' }>;
    if (description.probe) return description.probe.phase === 'prepared' ? this.#startFileProbe(id) : -1;
    const pending = description.write;
    if (pending) {
      if (pending.owner !== owner) return -1;
      if (pending.phase === 'done') {
        delete description.write; this.#state.pendingBytes -= pending.bytes.length; this.#state.pendingOperations--;
        return pending.result.count;
      }
      if (DurableExecution.#fileWrites.has(this.#file(id))) return -1;
      return this.#startFileWrite(id);
    }
    if (offset === bytes.length) return 0;
    if (description.read?.phase === 'started') return this.#fileReadRecoveries.has(description.read.id) ? this.#startFileRead(id) : -1;
    if (description.read) {
      this.#state.pendingBytes -= description.read.size; this.#state.pendingOperations--;
      this.#fileReadRecoveries.delete(description.read.id); delete description.read;
    }
    if (description.mode !== 'a' && description.position === null) throw new FsError('ENOTSUP');
    const chunk = bytes.slice(offset, offset + 65536);
    this.#admitPending(chunk.length);
    const operation = crypto.randomUUID();
    description.write = { id: operation, owner, position: description.position, append: description.mode === 'a', bytes: chunk, phase: 'prepared' };
    return { kind: 'before-file-write', sequence: ++this.#state.sequence, binding: id, operation };
  }

  #startFileWrite(id: string): FrameBoundary {
    const binding = this.#file(id), pending = (this.#state.descriptions[id] as Extract<Description, { kind: 'file' }>).write!;
    const recovery = this.#fileWriteRecoveries.get(pending.id);
    if (pending.phase === 'started' && !recovery) throw new Error(`Missing file write recovery: ${pending.id}`);
    DurableExecution.#fileHosts.set(binding, this);
    const { fs, file } = binding;
    const write = new FileWrite(pending, async signal => {
      if (recovery) return recovery({ fs, file, signal }, { id: pending.id, position: pending.position === null ? null : BigInt(pending.position), append: pending.append, bytes: Uint8Array.from(pending.bytes) });
      signal.throwIfAborted();
      if (pending.append) {
        if (!fs.append) throw new FsError('ENOTSUP');
        return fs.append(file.ino, file.fh, Uint8Array.from(pending.bytes), { signal });
      }
      if (!fs.write) throw new FsError('ENOTSUP');
      return fs.write(file.ino, file.fh, BigInt(pending.position!), Uint8Array.from(pending.bytes), { signal });
    }, () => { const host = DurableExecution.#fileHosts.get(binding); if (host) host.#notify(); });
    DurableExecution.#fileWrites.set(binding, write); pending.phase = 'started'; this.#fileWriteRecoveries.delete(pending.id);
    return { kind: 'file-write-started', sequence: ++this.#state.sequence, binding: id, operation: pending.id };
  }

  #finishFileWrite(): FrameBoundary | undefined {
    for (const [id, description] of Object.entries(this.#state.descriptions)) {
      if (description.kind !== 'file' || description.close || !description.write) continue;
      const pending = description.write;
      if (pending.phase === 'started') {
        const binding = this.#file(id), write = DurableExecution.#fileWrites.get(binding);
        if (!write) return this.#startFileWrite(id);
        if (write.failure) throw write.failure.reason;
        if (!write.result) continue;
        description.position = pending.append ? write.result.position ?? null : String(BigInt(pending.position!) + BigInt(write.result.count));
        description.bytes = []; description.cursor = 0;
        description.write = { ...pending, phase: 'done', result: write.result };
        DurableExecution.#fileWrites.delete(binding); this.#eventSource = this.#state.source;
        return { kind: 'after-file-write', sequence: ++this.#state.sequence, binding: id, operation: pending.id };
      }
      const owned = [this.#state, ...Object.values(this.#state.tasks)].some(task => task.writes.some(write => write.id === pending.owner) ||
        task.frames.slice(('scope' in task ? task.scope : -1) + 1).some(frame => frame.kind === 'simple' && frame.invocation &&
          (this.invocations.get(frame.invocation.id)?.invocation.requests ?? frame.invocation.checkpoint.requests).some(request => request.kind === 'write' && frame.invocation!.id + ':' + request.id === pending.owner)));
      if (!owned) {
        delete description.write; this.#state.pendingBytes -= pending.bytes.length; this.#state.pendingOperations--; this.#fileWriteRecoveries.delete(pending.id);
      }
    }
  }
}
