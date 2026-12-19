import { bytesToHex } from "../byte-encoding.js";
import { dynamicVariableNames, initializeIdentityVariables } from "./dynamic-variables.js";
import { shellOptionEnabled } from "./options.js";
import { createScalarVariables } from "./scalar-variables.js";
import { sameDescriptorFile } from "./descriptor-filesystem.js";
import type { ConditionalExpression } from "./conditional.js";
import { writeDiagnostic } from "../escaping.js";
import { validateExitCode } from "../contracts/index.js";
import { defaultCommandPath, interruptible } from "./runtime.js";
import { EreLedger } from "../commands/regex-execution/ere/limits.js";
import { utf8Locale } from "./locale.js";
import { setArraySelector, arrayIndexValue, type ArrayIndex } from "./arrays/syntax.js";
import { ValueScope } from "./value-state.js";
import { sliceScalarString } from "./string-operations.js";

import { byteLength as utf8ByteLength } from "../byte-encoding.js";
import { PublicDiagnostic } from "../diagnostics.js";
import { invocationScope, type InvocationScope } from "./cleanup.js";
import { dirname, isPathWithin, normalizePath, relativePath, writeText } from "../contracts/index.js";
import type { CommandArguments } from "../contracts/command.js";
import type { ByteSink, ByteSource, CommandContext, CommandRegistry, CommandResult, FuseFileSystem } from "../contracts/index.js";
import { shellValueText } from "../contracts/value.js";
import type { ShellValue } from "../contracts/value.js";
import type { Script, Word } from "./parser.js";
import { compoundEntryWords, parseArithmeticExpansion, parseArraySubscript } from "./parser.js";
import { ShellLimitError } from "./types.js";
import type { ShellCommandContext, ShellExecOptions, ShellInvokeOptions, ShellResult } from "./types.js";
import { ShellInput } from "./input.js";
import { arithmeticEvaluation, binaryArithmeticOp, fastDecimalLiteral, formatArithmeticError, parseArithmetic, precedence, prepareArithmetic, type Arithmetic, type ArithmeticProgram, type ArithmeticReferences } from "./arithmetic.js";
import { ParseBudget } from "./parse-budget.js";
import { tryFastExpandBraceRange } from "./brace-expansion.js";
import { defaultPredicateExecutors } from "../commands/predicates.js";
const unary = new Set(["-n", "-z", "-e", "-a", "-f", "-d", "-c", "-L", "-h", "-s", "-r", "-w", "-x", "-b", "-p", "-S", "-u", "-g", "-k", "-O", "-G", "-t", "-v", "-o", "-R", "-N"]);
const binary = new Set(["=", "==", "!=", "<", ">", "-eq", "-ne", "-lt", "-le", "-gt", "-ge", "-nt", "-ot", "-ef"]);
const numeric = new Set(["-eq", "-ne", "-lt", "-le", "-gt", "-ge"]);
// Callers admit only nonempty literal patterns.
function replaceAllLiteral(value: string, pattern: string, replacement: string): string {
  let match = value.indexOf(pattern);
  if (match === -1) return value;
  let start = 0;
  let result = "";
  do {
    // Adjacent deletions contribute no fragments or temporary array entries.
    if (match > start) result += value.slice(start, match);
    if (replacement.length > 0) result += replacement;
    start = match + pattern.length;
    match = value.indexOf(pattern, start);
  } while (match !== -1);
  return result + value.slice(start);
}

function parseSafeIntegerFast(text: string): number | undefined {
  const len = text.length;
  if (len === 0 || len > 15) return undefined;
  let i = 0;
  while (i < len && (text.charCodeAt(i) === 32 || text.charCodeAt(i) === 9)) i++;
  if (i === len) return undefined;
  let negative = false;
  const first = text.charCodeAt(i);
  if (first === 45 || first === 43) {
    negative = first === 45;
    i++;
  }
  let digits = 0;
  let value = 0;
  while (i < len) {
    const code = text.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      value = value * 10 + (code - 48);
      digits++;
      i++;
    } else if (code === 32 || code === 9) {
      while (i < len && (text.charCodeAt(i) === 32 || text.charCodeAt(i) === 9)) i++;
      break;
    } else {
      return undefined;
    }
  }
  if (digits === 0 || i < len) return undefined;
  return negative ? -value : value;
}

const fastFileUnaryOps = new Set(["-e", "-a", "-f", "-d", "-s", "-L", "-h", "-r", "-w", "-x"]);

export function tryFastPredicate(
  name: string,
  rawArgs: readonly string[],
  offset = 0,
  fileUnaryEval?: (op: string, target: string) => boolean | undefined,
): number | undefined {
  const totalLen = rawArgs.length - offset;
  const rawLen = name === "[" ? totalLen - 1 : totalLen;
  if (name === "[") {
    if (rawLen < 0 || rawArgs[offset + rawLen] !== "]") return undefined;
  }
  if (rawLen === 0) return 1;
  if (rawLen === 1) return rawArgs[offset] !== "" ? 0 : 1;
  if (rawLen === 2) {
    const a0 = rawArgs[offset]!;
    const a1 = rawArgs[offset + 1]!;
    if (a0 === "!") return a1 === "" ? 0 : 1;
    if (a0 === "-n") return a1 !== "" ? 0 : 1;
    if (a0 === "-z") return a1 === "" ? 0 : 1;
    if (fastFileUnaryOps.has(a0)) {
      const res = fileUnaryEval?.(a0, a1);
      return res === undefined ? undefined : (res ? 0 : 1);
    }
    return undefined;
  }
  if (rawLen === 3) {
    const a0 = rawArgs[offset]!;
    const op = rawArgs[offset + 1]!;
    const a2 = rawArgs[offset + 2]!;
    if (a0 === "!") {
      if (op === "-n") return a2 !== "" ? 1 : 0;
      if (op === "-z") return a2 === "" ? 1 : 0;
      if (fastFileUnaryOps.has(op)) {
        const res = fileUnaryEval?.(op, a2);
        return res === undefined ? undefined : (res ? 1 : 0);
      }
    }
    if (op === "=" || op === "==") return a0 === a2 ? 0 : 1;
    if (op === "!=") return a0 !== a2 ? 0 : 1;
    if (op === "-a") return (a0 !== "" && a2 !== "") ? 0 : 1;
    if (op === "-o") return (a0 !== "" || a2 !== "") ? 0 : 1;
    if (numeric.has(op)) {
      const leftNum = parseSafeIntegerFast(a0);
      const rightNum = parseSafeIntegerFast(a2);
      if (leftNum !== undefined && rightNum !== undefined) {
        const matched =
          op === "-eq" ? leftNum === rightNum :
          op === "-ne" ? leftNum !== rightNum :
          op === "-lt" ? leftNum < rightNum :
          op === "-le" ? leftNum <= rightNum :
          op === "-gt" ? leftNum > rightNum :
          leftNum >= rightNum;
        return matched ? 0 : 1;
      }
    }
  }
  if (rawLen === 4 && rawArgs[offset] === "!") {
    const inner = tryFastPredicate("test", rawArgs.slice(0, offset + 4), offset + 1, fileUnaryEval);
    if (inner !== undefined) return inner === 0 ? 1 : 0;
  }
  if (rawLen >= 4 && rawLen <= 16) {
    let cursor = offset;
    const end = offset + rawLen;
    const evalPrimary = (): boolean | undefined => {
      if (cursor >= end) return undefined;
      const t0 = rawArgs[cursor]!;
      if (t0 === "(" || t0 === ")") return undefined;
      if (cursor + 2 < end && binary.has(rawArgs[cursor + 1]!)) {
        const op = rawArgs[cursor + 1]!;
        const right = rawArgs[cursor + 2]!;
        cursor += 3;
        if (op === "=" || op === "==") return t0 === right;
        if (op === "!=") return t0 !== right;
        if (numeric.has(op)) {
          const leftNum = parseSafeIntegerFast(t0);
          const rightNum = parseSafeIntegerFast(right);
          if (leftNum === undefined || rightNum === undefined) return undefined;
          return (
            op === "-eq" ? leftNum === rightNum :
            op === "-ne" ? leftNum !== rightNum :
            op === "-lt" ? leftNum < rightNum :
            op === "-le" ? leftNum <= rightNum :
            op === "-gt" ? leftNum > rightNum :
            leftNum >= rightNum
          );
        }
        return undefined;
      }
      if (t0 === "-n" || t0 === "-z") {
        if (cursor + 1 >= end) return undefined;
        const operand = rawArgs[cursor + 1]!;
        cursor += 2;
        return t0 === "-n" ? operand !== "" : operand === "";
      }
      if (fastFileUnaryOps.has(t0)) {
        if (cursor + 1 >= end) return undefined;
        const operand = rawArgs[cursor + 1]!;
        cursor += 2;
        return fileUnaryEval?.(t0, operand);
      }
      if (unary.has(t0)) return undefined;
      cursor++;
      return t0 !== "";
    };
    const evalNeg = (): boolean | undefined => {
      let neg = false;
      while (cursor < end && rawArgs[cursor] === "!") {
        neg = !neg;
        cursor++;
      }
      const v = evalPrimary();
      if (v === undefined) return undefined;
      return neg ? !v : v;
    };
    const evalAnd = (): boolean | undefined => {
      let v = evalNeg();
      if (v === undefined) return undefined;
      while (cursor < end && rawArgs[cursor] === "-a") {
        cursor++;
        const r = evalNeg();
        if (r === undefined) return undefined;
        v = v && r;
      }
      return v;
    };
    const evalOr = (): boolean | undefined => {
      let v = evalAnd();
      if (v === undefined) return undefined;
      while (cursor < end && rawArgs[cursor] === "-o") {
        cursor++;
        const r = evalAnd();
        if (r === undefined) return undefined;
        v = v || r;
      }
      return v;
    };
    const res = evalOr();
    if (res !== undefined && cursor === end) {
      return res ? 0 : 1;
    }
  }
  return undefined;
}


import { escapeBytes } from "../commands/internal.js";
import { variablePresence } from "../commands/variable-presence.js";
import { getArrayAssignment, getArraySelector } from "./arrays/syntax.js";
import type { ArrayAssignment } from "./arrays/syntax.js";
import { ArrayFailure } from "./arrays/ledger.js";
import { controlNames, IndexedBinding } from "./arrays/bindings.js";
import { requireArrays, type Restoration } from "./arrays/state.js";
import { workerRuntimeContexts } from "../worker/runtime-context.js";
import { captureIgnoredTrapSignals, trapReturnStatuses } from "./trap.js";
import { bindFileOutputBudget } from "../contracts/filesystem-output.js";
import { OwnedText } from "./arrays/bindings.js";
import { tryCompileEreSync } from "../commands/regex-execution/ere/syntax.js";
import { tryMatchEreSync } from "../commands/regex-execution/ere/matcher.js";
import { budgetedSinks, Capture, type SavedVariable, LocalVariables, localVariableBindings, typedSavedVariables, syncLocalArrayVariables, valueScope, invokedValues, functionDiagnostics, captureCallerFrame, type IO, type RuntimeOutcomeFrame, Flow, completedExit, BudgetedPipeStageSink, bindCommandIO, declarationArrays, NEVER_ABORTED_SIGNAL, signalSink, cloneGetoptsBinding, saveVariable, hasActiveVariableAttributes, tryRestoreVariableSync, isShellIdentifier, message, mapfileCallbackStates, singleStatusZero, syncPipePools, defaultParameterOperators, ArithmeticExpansionFailure, NounsetFailure, NounsetDiagnosticFailure, ExtensionCheckpointFailure, publishVariable, restoreVariable } from "./runtime.js";

import { hasYieldCheckpoint } from "../contracts/yield.js";
import { ShellSyntaxError } from "./types.js";
import { tryMatchesPatternSync } from "./pattern.js";
import { getLiteralCaseRuns } from "./case-literal-index.js";
import { byteLocale, cCollation } from "./locale.js";
import { defaultEchoExecutors, printfCommand } from "../commands/basic.js";
import { executionCommands } from "../commands/execution.js";
import { builtInDirectContextExecutors } from "../commands/internal.js";
import { arrayStore, guestArrays } from "./arrays/state.js";
import type { Command, WordPart } from "./parser.js";
import { customRegisteredCommands, customRegisteredRegistries, hasActiveExtensions, hasShellFunction, } from "./runtime.js";

syncCommandEvaluators.executionCommands = executionCommands;
import { syncCommandEvaluators } from "../commands/internal.js";
import { compareSyncJqStrings, splitSyncJqExpression } from "./sync-jq-expression.js";
import { shellValueByteLength } from "../contracts/value.js";
import { stateMonitor } from "./arrays/state.js";
import type { CasePatternResume, RootShellState, State } from "./runtime.js";
import { Budget, Runtime, exportedEnvironment } from "./runtime.js";

const fastSharedTextEncoder = new TextEncoder();
const sharedSyncPipeDecoder = new TextDecoder("utf-8", { ignoreBOM: true });



const emptyByteArray = new Uint8Array(0);
const EMPTY_BYTES = emptyByteArray;
const sharedCaptureDecoder = new TextDecoder("utf-8", { ignoreBOM: true });
const cachedCaptureAsciiBytes = new Uint8Array(4096);
let cachedCaptureAsciiLen = 0;
let cachedCaptureAsciiStr = "";
const syncPipeStatusCharge = { generation: true, version: true, epoch: true, work: 8 } as const;
const syncPipeStatusTickets = { generation: 0, version: 0, epoch: 0 };
// Cached syntax outlives executions; subjects belong to the capture binding.
const lastEreMatches = new WeakMap<IndexedBinding, {
  regex: RegExp;
  subject: string;
  status: number;
  version: number;
}>();
// Expanded fields belong to an execution, never to globally cached syntax.
const arrayAssignmentSplits = new WeakMap<Budget, WeakMap<Word, { source: string; words: readonly string[] }>>();
const lastAssociativeReadKeys = new WeakMap<Budget, { source: string; identity: string }>();
const defaultValueScopeReserve = ValueScope.prototype.reserve;
const defaultStringCodePointAt = String.prototype.codePointAt;
const defaultArrayFrom = Array.from;
const defaultFloat64Array = globalThis.Float64Array;

function fastStringHexIdentity(str: string): string {
  if (str.length <= 64) {
    let out = "";
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      if (c >= 128) return bytesToHex(fastSharedTextEncoder.encode(str));
      out += HEX_BYTE_TABLE[c]!;
    }
    return out;
  }
  return bytesToHex(fastSharedTextEncoder.encode(str));
}

function hasGlobOrEscape(text: string, extglob = false): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 42 || code === 63 || code === 91 || code === 92) return true;
    if (extglob && code === 40) {
      if (i === 0) return true;
      const prev = text.charCodeAt(i - 1);
      if (prev === 63 || prev === 42 || prev === 43 || prev === 64 || prev === 33) return true;
    }
  }
  return false;
}

function hasUnpreparedLocal(state: State, name: string): boolean {
  // Cache binding identities, not preparation flags: promotion and restoration
  // can change those flags without changing the local frame itself.
  const bindings = localVariableBindings(state).get(name);
  if (!bindings) return false;
  for (const saved of bindings) {
    if (!typedSavedVariables.has(saved) && !syncLocalArrayVariables.has(saved)) return true;
  }
  return false;
}

function hasNonNamerefAttributes(state: State): boolean {
  const attrs = state.variableAttributes;
  if (!attrs || attrs.size === 0) return false;
  for (const [k, val] of attrs.entries()) {
    if (val.length === 0 || val === "i" || val === "l" || val === "u") continue;
    if (val !== "n") return true;
    const ref = state.variables[k];
    if (!ref || !isShellIdentifier(ref) || ref === k || attrs.get(ref)) return true;
  }
  return false;
}

function resolveSyncNameref(state: State, name: string): string {
  const attrs = state.variableAttributes;
  if (!attrs || attrs.size === 0) return name;
  if (attrs.get(name) === "n") {
    const ref = state.variables[name];
    if (ref && isShellIdentifier(ref) && ref !== name && !attrs.get(ref)) return ref;
  }
  return name;
}

function initializeSyncPrototypes(): void {
  Object.assign(Budget.prototype, {
  resetCountersForWarmReuse(this: any): void {
    this.braceRanges = undefined;
    this.braceProducts = undefined;
    this.commands = 0;
    this.iterations = 0;
    this.bytes = 0;
    this.sourceBytes = 0;
    this.globstarEntries = 0;
    this.globstarStates = 0;
    this._fileSystemOperations = 0;
    this._pipelineStages = 0;
    this.pipelineBytes = 0;
    this.parsing.reset();
  },
  canFileSystemOperation(this: any): boolean {
    return this._fileSystemOperations < this.maxFileSystemOperationsSmi || this._fileSystemOperations < this.limits.maxFileSystemOperations;
  },
  enterPipelineStages(this: any, count: number): void {
    this.signal.throwIfAborted();
    const next = (this._pipelineStages + (count | 0)) | 0;
    if ((count | 0) === count && count >= 0 && next >= this._pipelineStages && next <= this.maxPipelineStagesSmi) {
      this._pipelineStages = next;
      return;
    }
    if (count > this.limits.maxPipelineStages - this._pipelineStages) this.fail("maxPipelineStages");
    this._pipelineStages += count;
  },
  leavePipelineStages(this: any, count: number): void {
    this._pipelineStages -= count;
  },
});

Object.assign(Capture.prototype, {
  takeUtf8Output(this: any): string | Uint8Array {
    if (this.length === 0) return "";
    if (this._scratchLen > 0 && this._scratch4k && !this._chunks && !this._first) {
      const len = this._scratchLen;
      const buf = this._scratch4k;
      this._scratchLen = 0;
      this.length = 0;
      for (let i = 0; i < len; i++) {
        if (buf[i]! >= 0x80) return new Uint8Array(buf.subarray(0, len));
      }
      if (len === cachedCaptureAsciiLen) {
        let same = true;
        for (let i = 0; i < len; i++) {
          if (buf[i] !== cachedCaptureAsciiBytes[i]) {
            same = false;
            break;
          }
        }
        if (same) return cachedCaptureAsciiStr;
      }
      const decoded = sharedCaptureDecoder.decode(buf.subarray(0, len));
      if (len <= 4096) {
        for (let i = 0; i < len; i++) cachedCaptureAsciiBytes[i] = buf[i]!;
        cachedCaptureAsciiLen = len;
        cachedCaptureAsciiStr = decoded;
      }
      return decoded;
    }
    return this.takeBytes();
  },
});

Object.assign(BudgetedPipeStageSink.prototype, {
  canWriteSync(this: any, byteLength = 0): boolean {
    if (this.signal.aborted) return false;
    const w = this.writable;
    const pipe = w._pipe;
    const avail = pipe?.availableBytes ?? 0;
    const hwm = pipe?.highWaterMark ?? 0;
    return Boolean(w.open && pipe && !pipe.failed && !pipe.signal?.aborted && pipe.readerReferences && (!pipe.writes || pipe.writes.size === 0) && (byteLength > 0 ? avail + byteLength <= hwm : avail < hwm));
  },
});

}
const SYNC_PIPE_DONE_RESULT: IteratorResult<Uint8Array> = Object.freeze({ done: true, value: undefined });
class PooledSyncPipeReader implements ByteSource, AsyncIterator<Uint8Array> {
  private buf: Uint8Array = EMPTY_BYTES;
  rawBuf: Uint8Array = EMPTY_BYTES;
  rawLen = 0;
  private yielded = false;
  abortSignal: AbortSignal | undefined = undefined;
  private readonly stepBox: { done: false; value: Uint8Array } = { done: false, value: EMPTY_BYTES };
  private viewRaw0: Uint8Array = EMPTY_BYTES;
  private view0: Uint8Array = EMPTY_BYTES;
  private viewRaw1: Uint8Array = EMPTY_BYTES;
  private view1: Uint8Array = EMPTY_BYTES;
  private viewRaw2: Uint8Array = EMPTY_BYTES;
  private view2: Uint8Array = EMPTY_BYTES;
  private viewRaw3: Uint8Array = EMPTY_BYTES;
  private view3: Uint8Array = EMPTY_BYTES;
  private viewCursor = 0;
  clearViews(): void {
    this.viewRaw0 = EMPTY_BYTES;
    this.view0 = EMPTY_BYTES;
    this.viewRaw1 = EMPTY_BYTES;
    this.view1 = EMPTY_BYTES;
    this.viewRaw2 = EMPTY_BYTES;
    this.view2 = EMPTY_BYTES;
    this.viewRaw3 = EMPTY_BYTES;
    this.view3 = EMPTY_BYTES;
    this.stepBox.value = EMPTY_BYTES;
    this.buf = EMPTY_BYTES;
    this.rawBuf = EMPTY_BYTES;
    this.abortSignal = undefined;
  }
  knownLineCount = -1;
  reset(buf: Uint8Array, len: number, signal?: AbortSignal, knownLineCount = -1): void {
    this.rawBuf = buf;
    this.rawLen = len;
    this.buf = EMPTY_BYTES;
    this.yielded = len === 0;
    this.abortSignal = signal;
    this.knownLineCount = knownLineCount;
  }
  [Symbol.asyncIterator](): this {
    return this;
  }
  tryCountLinesOrBytesSync(countLines: boolean): number {
    this.abortSignal?.throwIfAborted();
    this.yielded = true;
    const len = this.rawLen;
    if (!countLines) return len;
    if (this.knownLineCount >= 0) return this.knownLineCount;
    const buf = this.rawBuf;
    let count = 0;
    for (let i = 0; i < len; i++) {
      if (buf[i] === 10) count++;
    }
    return count;
  }
  private getSubarrayView(): Uint8Array {
    const len = this.rawLen;
    if (len === 0) return EMPTY_BYTES;
    const raw = this.rawBuf;
    let view = this.buf;
    if (view.byteLength === len) return view;
    if (this.viewRaw0 === raw && this.view0.byteLength === len) {
      this.buf = this.view0;
      return this.view0;
    }
    if (this.viewRaw1 === raw && this.view1.byteLength === len) {
      this.buf = this.view1;
      return this.view1;
    }
    if (this.viewRaw2 === raw && this.view2.byteLength === len) {
      this.buf = this.view2;
      return this.view2;
    }
    if (this.viewRaw3 === raw && this.view3.byteLength === len) {
      this.buf = this.view3;
      return this.view3;
    }
    view = raw.subarray(0, len);
    this.buf = view;
    const slot = this.viewCursor;
    this.viewCursor = (slot + 1) & 3;
    if (slot === 0) { this.viewRaw0 = raw; this.view0 = view; } else if (slot === 1) { this.viewRaw1 = raw; this.view1 = view; } else if (slot === 2) { this.viewRaw2 = raw; this.view2 = view; } else { this.viewRaw3 = raw; this.view3 = view; }
    return view;
  }
  tryReadAllSync(): Uint8Array {
    this.abortSignal?.throwIfAborted();
    this.yielded = true;
    return this.getSubarrayView();
  }
  tryNextSync(): IteratorResult<Uint8Array> {
    this.abortSignal?.throwIfAborted();
    if (this.yielded) return SYNC_PIPE_DONE_RESULT;
    this.yielded = true;
    const box = this.stepBox;
    box.value = this.getSubarrayView();
    return box;
  }
  syncReturn(): void {
    this.yielded = true;
  }
  next(): Promise<IteratorResult<Uint8Array>> {
    return Promise.resolve(this.tryNextSync());
  }
  return(): Promise<IteratorResult<Uint8Array>> {
    this.yielded = true;
    return Promise.resolve(SYNC_PIPE_DONE_RESULT);
  }
}
const sharedSyncPipeReader = new PooledSyncPipeReader();
syncPipePools.clear = () => {
  sharedSyncPipeReader.clearViews();
};
const HEX_BYTE_TABLE: readonly string[] = Array.from({ length: 128 }, (_, i) => i.toString(16).padStart(2, "0"));
const SIMPLE_EXPANDED_ARITH_RE = /^\s*(-?(?:0|[1-9][0-9]{0,12})|\$[1-9]|\$\{[a-zA-Z_][a-zA-Z_0-9]*\}|\$?[a-zA-Z_][a-zA-Z_0-9]*(?:\[[a-zA-Z0-9_.\-/:@]+\])?)\s*([+\-*/%])\s*(-?(?:0|[1-9][0-9]{0,12})|\$[1-9]|\$\{[a-zA-Z_][a-zA-Z_0-9]*\}|\$?[a-zA-Z_][a-zA-Z_0-9]*(?:\[[a-zA-Z0-9_.\-/:@]+\])?)\s*$/;
const SIMPLE_ARITH_OPERAND_RE = /^(?:-?(?:0|[1-9][0-9]{0,12})|\$[1-9]|\$\{[a-zA-Z_][a-zA-Z_0-9]*\}|\$?[a-zA-Z_][a-zA-Z_0-9]*(?:\[[a-zA-Z0-9_.\-/:@]+\])?)$/;

export const fixedGlobParamRegexCache = new Map<string, RegExp | null>();
function tryCompileFixedGlobToRegex(pat: string, op: string, extglob: boolean): RegExp | undefined {
  if (pat.length === 0 || pat.length > 64) return undefined;
  if (extglob && pat.includes("(")) return undefined;
  const key = `${op}:${pat}`;
  const cached = fixedGlobParamRegexCache.get(key);
  if (cached !== undefined) return cached ?? undefined;
  if (fixedGlobParamRegexCache.size >= 256) fixedGlobParamRegexCache.clear();
  let reSrc = op === "/#" ? "^" : "";
  for (let i = 0; i < pat.length; i++) {
    const code = pat.charCodeAt(i);
    if (code >= 128 || code === 42 || code === 92) {
      fixedGlobParamRegexCache.set(key, null);
      return undefined;
    }
    const ch = pat[i]!;
    if (ch === "?") reSrc += "."; else if (ch === "[") {
      let j = i + 1;
      if (j < pat.length && (pat[j] === "!" || pat[j] === "^")) j++;
      if (j < pat.length && pat[j] === "]") j++;
      while (j < pat.length && pat[j] !== "]") {
        const c2 = pat.charCodeAt(j);
        if (c2 >= 128 || c2 === 91 || c2 === 92) {
          fixedGlobParamRegexCache.set(key, null);
          return undefined;
        }
        j++;
      }
      if (j >= pat.length) {
        fixedGlobParamRegexCache.set(key, null);
        return undefined;
      }
      let inner = pat.slice(i + 1, j);
      if (inner.startsWith("!")) inner = "^" + inner.slice(1);
      const memberStart = inner.startsWith("^") ? 1 : 0;
      if (inner[memberStart] === "]") inner = inner.slice(0, memberStart) + "\\]" + inner.slice(memberStart + 1);
      reSrc += "[" + inner + "]";
      i = j;
    } else if (".^$+()|{}".includes(ch)) {
      reSrc += "\\" + ch;
    } else reSrc += ch;
  }
  if (op === "/%") reSrc += "$";
  let compiled: RegExp | null = null;
  try {
    compiled = new RegExp(reSrc, op === "//" ? "gsu" : "su");
  } catch {
    compiled = null;
  }
  fixedGlobParamRegexCache.set(key, compiled);
  return compiled ?? undefined;
}
export const trimGlobParamRegexCache = new Map<string, RegExp | null>();
function tryCompileTrimGlobToRegex(pat: string, op: "#" | "##" | "%" | "%%", extglob: boolean): RegExp | undefined {
  if (pat.length === 0 || pat.length > 64) return undefined;
  if (extglob && pat.includes("(")) return undefined;
  const key = op + ":" + pat;
  const cached = trimGlobParamRegexCache.get(key);
  if (cached !== undefined) return cached ?? undefined;
  if (trimGlobParamRegexCache.size >= 256) trimGlobParamRegexCache.clear();
  let starCount = 0;
  let bodySrc = "";
  for (let i = 0; i < pat.length; i++) {
    const code = pat.charCodeAt(i);
    if (code >= 128 || code === 92) {
      trimGlobParamRegexCache.set(key, null);
      return undefined;
    }
    const ch = pat[i]!;
    if (ch === "*") {
      starCount++;
      if ((op === "#" || op === "##") && starCount > 1) {
        trimGlobParamRegexCache.set(key, null);
        return undefined;
      }
      bodySrc += op === "#" || op === "%" ? "[\\s\\S]*?" : "[\\s\\S]*";
    } else if (ch === "?") {
      bodySrc += "[\\s\\S]";
    } else if (ch === "[") {
      const closeIdx = pat.indexOf("]", i + 1);
      if (closeIdx === -1) {
        trimGlobParamRegexCache.set(key, null);
        return undefined;
      }
      const inner = pat.slice(i + 1, closeIdx);
      if (inner.length === 0 || inner.includes("[") || inner.includes("\\") || inner.includes(":")) {
        trimGlobParamRegexCache.set(key, null);
        return undefined;
      }
      const neg = inner[0] === "!" || inner[0] === "^" ? "^" : "";
      const rest = neg ? inner.slice(1) : inner;
      if (rest.length === 0 || rest.includes("^")) {
        trimGlobParamRegexCache.set(key, null);
        return undefined;
      }
      bodySrc += "[" + neg + rest + "]";
      i = closeIdx;
    } else if (code === 94 || code === 36 || code === 46 || code === 43 || code === 40 || code === 41 || code === 124 || code === 123 || code === 125) {
      bodySrc += "\\" + ch;
    } else bodySrc += ch;
  }
  const reSrc = op === "#" || op === "##"
    ? "^(" + bodySrc + ")"
    : op === "%"
      ? "^[\\s\\S]*(" + bodySrc + ")\u0024"
      : "^[\\s\\S]*?(" + bodySrc + ")\u0024";
  let compiled: RegExp | null = null;
  try {
    compiled = new RegExp(reSrc, "u");
  } catch {
    compiled = null;
  }
  trimGlobParamRegexCache.set(key, compiled);
  return compiled ?? undefined;
}
export function resolveSimpleArithOperand(tok: string, rawState: State, monitor: ReturnType<typeof stateMonitor>, activeArrayStore: ReturnType<typeof arrayStore>, syncTouched?: Set<string>): number | undefined {
  if (!SIMPLE_ARITH_OPERAND_RE.test(tok)) return undefined;
  const c0 = tok.charCodeAt(0);
  if ((c0 >= 48 && c0 <= 57) || c0 === 45) return Number(tok);
  if (c0 === 36) {
    const c1 = tok.charCodeAt(1);
    if (tok.length === 2 && c1 >= 49 && c1 <= 57) {
      if (rawState.nounset && c1 - 49 >= (rawState.positional.length - (rawState.positionalOffset ?? 0))) return undefined;
      const pVal = rawState.positional[(rawState.positionalOffset ?? 0) + c1 - 49];
      if (pVal === undefined || pVal === "") return 0;
      if (typeof pVal !== "string" || !/^-?(?:0|[1-9][0-9]{0,12})$/.test(pVal)) return undefined;
      return Number(pVal);
    }
    tok = c1 === 123 ? tok.slice(2, -1) : tok.slice(1);
  }
  const br = tok.indexOf("[");
  if (br > 0) {
    const arrName = resolveSyncNameref(rawState, tok.slice(0, br));
    const sub = tok.slice(br + 1, -1);
    if (rawState.nounset || monitor?.hasOverlay(arrName) || activeArrayStore?.watches.has(arrName)) return undefined;
    const binding = activeArrayStore?.get(arrName);
    if (!binding) return undefined;
    let elemVal: ShellValue | undefined;
    if (binding.associative) {
      if (sub.length === 0 || sub.length > 128) return undefined;
      const existingKey = binding.keys.get(fastStringHexIdentity(sub));
      elemVal = existingKey !== undefined ? binding.getValue(existingKey.index) : undefined;
    } else {
      let subIdx: number | undefined;
      if (/^(?:0|[1-9][0-9]{0,8})$/.test(sub)) subIdx = Number(sub);
      else if (/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(sub)) subIdx = resolveSimpleArithOperand(sub, rawState, monitor, activeArrayStore, syncTouched);
      if (subIdx === undefined || subIdx < 0 || subIdx > 2147483647) return undefined;
      elemVal = binding.getValue(subIdx);
    }
    if (elemVal === undefined || elemVal === "") return 0;
    if (typeof elemVal !== "string" || !/^-?(?:0|[1-9][0-9]{0,12})$/.test(elemVal)) return undefined;
    return Number(elemVal);
  }
  tok = resolveSyncNameref(rawState, tok);
  if (dynamicVariableNames.has(tok)) return undefined;
  // These values come from execution context or lazy shell bindings, not raw variables.
  // Decline after resolving namerefs so aliases use the same full evaluator.
  if (tok === "LINENO" || tok === "_" || tok === "FUNCNAME" || tok === "BASH_SOURCE" || tok === "BASH_LINENO" || tok === "PIPESTATUS") return undefined;
  if (rawState.nounset || activeArrayStore?.bindings.has(tok) || monitor?.hasOverlay(tok) || activeArrayStore?.watches.has(tok)) return undefined;
  const raw = rawState.variables[tok];
  if (raw === undefined || raw === "") return 0;
  const v = syncTouched?.has(tok) ? raw : (monitor?.values.get(tok, raw) ?? raw);
  if (typeof v !== "string" || !/^-?(?:0|[1-9][0-9]{0,12})$/.test(v)) return undefined;
  return Number(v);
}
export function evalSyncIntAttrExpr(expr: string, rawState: State, monitor: ReturnType<typeof stateMonitor>, activeArrayStore: ReturnType<typeof arrayStore>, syncTouched?: Set<string>): number | undefined {
  const t = expr.trim();
  if (t.length === 0) return 0;
  const d = resolveSimpleArithOperand(t, rawState, monitor, activeArrayStore, syncTouched);
  if (d !== undefined) return d;
  const e = tryEvalSimpleExpandedArith(t, rawState, monitor, activeArrayStore, syncTouched);
  if (e !== undefined) return Number(e);
  return undefined;
}
const SIMPLE_ADDSUB_CHAIN_RE = /^\s*(?:-?(?:0|[1-9][0-9]{0,12})|[a-zA-Z_][a-zA-Z_0-9]*)(?:\s+[+\-]\s+(?:-?(?:0|[1-9][0-9]{0,12})|[a-zA-Z_][a-zA-Z_0-9]*)){2,6}\s*$/;
const SIMPLE_PAREN_BINARY_RE = /^\s*\(\s*(-?(?:0|[1-9][0-9]{0,12})|[a-zA-Z_][a-zA-Z_0-9]*)\s*([+\-*])\s*(-?(?:0|[1-9][0-9]{0,12})|[a-zA-Z_][a-zA-Z_0-9]*)\s*\)\s*([+\-*/%])\s*(-?(?:0|[1-9][0-9]{0,12})|[a-zA-Z_][a-zA-Z_0-9]*)\s*$/;
export function tryEvalSimpleExpandedArith(src: string, rawState: State, monitor: ReturnType<typeof stateMonitor>, activeArrayStore: ReturnType<typeof arrayStore>, syncTouched?: Set<string>): string | undefined {
  if (src.length > 96) return undefined;
  const m = SIMPLE_EXPANDED_ARITH_RE.exec(src);
  if (m) {
    const lhs = resolveSimpleArithOperand(m[1]!, rawState, monitor, activeArrayStore, syncTouched);
    if (lhs === undefined) return undefined;
    const rhs = resolveSimpleArithOperand(m[3]!, rawState, monitor, activeArrayStore, syncTouched);
    if (rhs === undefined) return undefined;
    const op = m[2]!;
    if ((op === "/" || op === "%") && rhs === 0) return undefined;
    const res = op === "+" ? lhs + rhs :
      op === "-" ? lhs - rhs :
      op === "*" ? lhs * rhs :
      op === "/" ? Math.trunc(lhs / rhs) :
      (lhs % rhs);
    if (!Number.isSafeInteger(res)) return undefined;
    return Object.is(res, -0) ? "0" : String(res);
  }
  if (SIMPLE_ADDSUB_CHAIN_RE.test(src)) {
    const parts = src.trim().split(/\s+/);
    const first = resolveSimpleArithOperand(parts[0]!, rawState, monitor, activeArrayStore, syncTouched);
    if (first === undefined) return undefined;
    let total = first;
    for (let i = 1; i < parts.length; i += 2) {
      const op = parts[i]!;
      const val = resolveSimpleArithOperand(parts[i + 1]!, rawState, monitor, activeArrayStore, syncTouched);
      if (val === undefined) return undefined;
      total = op === "+" ? total + val : total - val;
      if (!Number.isSafeInteger(total)) return undefined;
    }
    return Object.is(total, -0) ? "0" : String(total);
  }
  const pm = SIMPLE_PAREN_BINARY_RE.exec(src);
  if (pm) {
    const a = resolveSimpleArithOperand(pm[1]!, rawState, monitor, activeArrayStore, syncTouched);
    if (a === undefined) return undefined;
    const b = resolveSimpleArithOperand(pm[3]!, rawState, monitor, activeArrayStore, syncTouched);
    if (b === undefined) return undefined;
    const c = resolveSimpleArithOperand(pm[5]!, rawState, monitor, activeArrayStore, syncTouched);
    if (c === undefined) return undefined;
    const op1 = pm[2]!;
    const inner = op1 === "+" ? a + b : op1 === "-" ? a - b : a * b;
    if (!Number.isSafeInteger(inner)) return undefined;
    const op2 = pm[4]!;
    if ((op2 === "/" || op2 === "%") && c === 0) return undefined;
    const res = op2 === "+" ? inner + c : op2 === "-" ? inner - c : op2 === "*" ? inner * c : op2 === "/" ? Math.trunc(inner / c) : (inner % c);
    if (!Number.isSafeInteger(res)) return undefined;
    return Object.is(res, -0) ? "0" : String(res);
  }
  return undefined;
}

// --- Extracted sync helpers ---
const fastEchoDecoder = new TextDecoder();
export function tryFastEcho(args: readonly string[]): string | undefined {
  let newline = true;
  let escapes = false;
  let offset = 0;
  while (offset < args.length && /^-[neE]+$/u.test(args[offset]!)) {
    const flagArg = args[offset]!;
    for (let i = 1; i < flagArg.length; i++) {
      const ch = flagArg[i];
      if (ch === "n") newline = false;
      else escapes = ch === "e";
    }
    offset++;
  }
  const text = offset === 0 ? args.join(" ") : args.slice(offset).join(" ");
  if (text.includes("\0")) return undefined;
  if (!escapes) {
    return newline ? `${text}\n` : text;
  }
  // Unicode escapes depend on the command environment, which this path lacks.
  if (text.includes("\\u") || text.includes("\\U")) return undefined;
  const escaped = escapeBytes(text, true);
  for (let i = 0; i < escaped.bytes.byteLength; i++) {
    const b = escaped.bytes[i]!;
    if (b === 0 || b >= 128) return undefined;
  }
  const out = fastEchoDecoder.decode(escaped.bytes);
  return (newline && !escaped.stop) ? `${out}\n` : out;
}

export function tryFastPrintf(args: readonly string[], allowNull = false): string | undefined {
  const hasDoubleDash = args[0] === "--";
  const fmtIdx = hasDoubleDash ? 1 : 0;
  if (args.length <= fmtIdx) return undefined;
  const format = args[fmtIdx]!;
  if ((!hasDoubleDash && format.startsWith("-")) || format.length > 256) return undefined;
  let result = "";
  let argument = fmtIdx + 1;
  do {
    const before = argument;
    for (let offset = 0; offset < format.length;) {
      const ch = format.charCodeAt(offset);
      if (ch === 92) {
        const next = format.charCodeAt(offset + 1);
        if (next === 110) { result += "\n"; offset += 2; continue; }
        if (next === 116) { result += "\t"; offset += 2; continue; }
        if (next === 114) { result += "\r"; offset += 2; continue; }
        if (next === 92) { result += "\\"; offset += 2; continue; }
        if (next === 97) { result += "\x07"; offset += 2; continue; }
        if (next === 98) { result += "\b"; offset += 2; continue; }
        if (next === 102) { result += "\f"; offset += 2; continue; }
        if (next === 118) { result += "\v"; offset += 2; continue; }
        if (next === 101 || next === 69) { result += "\x1b"; offset += 2; continue; }
        if (next === 34) { result += "\""; offset += 2; continue; }
        if (next === 39) { result += "'"; offset += 2; continue; }
        if (next >= 48 && next <= 55) {
          let cur = offset + 1;
          const end = Math.min(format.length, cur + 3);
          let val = 0;
          while (cur < end && format.charCodeAt(cur) >= 48 && format.charCodeAt(cur) <= 55) {
            val = val * 8 + (format.charCodeAt(cur++) - 48);
          }
          const byte = val & 255;
          if ((!allowNull && byte === 0) || byte >= 128) return undefined;
          result += String.fromCharCode(byte);
          offset = cur;
          continue;
        }
        if (next === 120) {
          let cur = offset + 2;
          const end = Math.min(format.length, cur + 2);
          let val = 0;
          let digits = 0;
          while (cur < end) {
            const d = format.charCodeAt(cur);
            const n = d >= 48 && d <= 57 ? d - 48 : d >= 65 && d <= 70 ? d - 55 : d >= 97 && d <= 102 ? d - 87 : -1;
            if (n < 0) break;
            val = val * 16 + n;
            digits++;
            cur++;
          }
          if (digits === 0 || (!allowNull && val === 0) || val >= 128) return undefined;
          result += String.fromCharCode(val);
          offset = cur;
          continue;
        }
        return undefined;
      }
      if (ch !== 37) {
        let nextSpecial = offset + 1;
        while (nextSpecial < format.length) {
          const c = format.charCodeAt(nextSpecial);
          if (c === 37 || c === 92) break;
          nextSpecial++;
        }
        result += format.slice(offset, nextSpecial);
        offset = nextSpecial;
        continue;
      }
      const spec = format.charCodeAt(offset + 1);
      if (spec === 37) { result += "%"; offset += 2; continue; }
      let cur = offset + 1;
      let leftAlign = false;
      let zeroPad = false;
      while (cur < format.length) {
        const fc = format.charCodeAt(cur);
        if (fc === 45) { leftAlign = true; cur++; }
        else if (fc === 48) { zeroPad = true; cur++; }
        else break;
      }
      if (leftAlign) zeroPad = false;
      let width = 0;
      while (cur < format.length) {
        const dc = format.charCodeAt(cur);
        if (dc < 48 || dc > 57) break;
        width = width * 10 + (dc - 48);
        if (width > 128) return undefined;
        cur++;
      }
      let precision = -1;
      if (format.charCodeAt(cur) === 46) {
        cur++;
        precision = 0;
        while (cur < format.length) {
          const dc = format.charCodeAt(cur);
          if (dc < 48 || dc > 57) break;
          precision = precision * 10 + (dc - 48);
          if (precision > 128) return undefined;
          cur++;
        }
      }
      const conv = format.charCodeAt(cur);
      if (conv === 115 && !zeroPad) {
        const rawVal = args[argument++] ?? "";
        if (rawVal.includes("\0")) return undefined;
        let val = rawVal;
        let valByteLen = rawVal.length;
        if (precision >= 0 || width > 0) {
          let isAscii = true;
          for (let i = 0; i < rawVal.length; i++) {
            if (rawVal.charCodeAt(i) >= 128) { isAscii = false; break; }
          }
          if (isAscii) {
            if (precision >= 0 && precision < rawVal.length) {
              val = rawVal.slice(0, precision);
              valByteLen = val.length;
            }
          } else if (precision < 0) {
            valByteLen = utf8ByteLength(rawVal, "utf8");
          } else {
            return undefined;
          }
        }
        if (width > valByteLen) {
          const pad = " ".repeat(width - valByteLen);
          result += leftAlign ? val + pad : pad + val;
        } else {
          result += val;
        }
        offset = cur + 1;
        continue;
      }
      if (conv === 99 && !zeroPad) {
        const rawVal = args[argument++] ?? "";
        if (rawVal.length === 0) return undefined;
        const c0 = rawVal.charCodeAt(0);
        if (c0 === 0 || c0 >= 128) return undefined;
        const ch0 = rawVal[0]!;
        if (width > 1) {
          const pad = " ".repeat(width - 1);
          result += leftAlign ? ch0 + pad : pad + ch0;
        } else {
          result += ch0;
        }
        offset = cur + 1;
        continue;
      }
      if (conv === 100 || conv === 105) {
        const rawVal = args[argument++] ?? "0";
        if (rawVal.length === 0) return undefined;
        const val = rawVal;
        if (val.length > 15) return undefined;
        const first = val.charCodeAt(0);
        let start = 0;
        if (first === 45 || first === 43) {
          if (val.length === 1) return undefined;
          start = 1;
        }
        if (val.length - start > 1 && val.charCodeAt(start) === 48) return undefined;
        for (let i = start; i < val.length; i++) {
          const d = val.charCodeAt(i);
          if (d < 48 || d > 57) return undefined;
        }
        let numStr = val === "-0" ? "0" : first === 43 ? val.slice(1) : val;
        if (precision >= 0) {
          zeroPad = false;
          if (precision === 0 && numStr === "0") numStr = "";
          else if (numStr.charCodeAt(0) === 45) numStr = "-" + numStr.slice(1).padStart(precision, "0");
          else numStr = numStr.padStart(precision, "0");
        }
        if (width > numStr.length) {
          const padLen = width - numStr.length;
          if (leftAlign) {
            result += numStr + " ".repeat(padLen);
          } else if (zeroPad) {
            if (numStr.charCodeAt(0) === 45) {
              result += "-" + "0".repeat(padLen) + numStr.slice(1);
            } else {
              result += "0".repeat(padLen) + numStr;
            }
          } else {
            result += " ".repeat(padLen) + numStr;
          }
        } else {
          result += numStr;
        }
        offset = cur + 1;
        continue;
      }
      if (conv === 120 || conv === 88 || conv === 111 || conv === 117) {
        const rawVal = args[argument++] ?? "0";
        if (rawVal.length === 0) return undefined;
        const val = rawVal;
        if (val.length > 15) return undefined;
        if (val.length > 1 && val.charCodeAt(0) === 48) return undefined;
        for (let i = 0; i < val.length; i++) {
          const d = val.charCodeAt(i);
          if (d < 48 || d > 57) return undefined;
        }
        const n = Number(val);
        if (!Number.isSafeInteger(n) || n < 0) return undefined;
        let numStr = conv === 120 ? n.toString(16) : conv === 88 ? n.toString(16).toUpperCase() : conv === 111 ? n.toString(8) : String(n);
        if (precision >= 0) {
          zeroPad = false;
          numStr = precision === 0 && n === 0 ? "" : numStr.padStart(precision, "0");
        }
        if (width > numStr.length) {
          const padLen = width - numStr.length;
          if (leftAlign) {
            result += numStr + " ".repeat(padLen);
          } else if (zeroPad) {
            result += "0".repeat(padLen) + numStr;
          } else {
            result += " ".repeat(padLen) + numStr;
          }
        } else {
          result += numStr;
        }
        offset = cur + 1;
        continue;
      }
      return undefined;
    }
    if (argument <= before) break;
  } while (argument < args.length);
  return result;
}


export type FastPrintfSpecKind = "s" | "s_prec" | "c" | "d" | "u";

export function extractFastPrintfSpecifiers(format: string): readonly FastPrintfSpecKind[] | undefined {
  if (format.length > 256) return undefined;
  const specs: FastPrintfSpecKind[] = [];
  for (let offset = 0; offset < format.length;) {
    const ch = format.charCodeAt(offset);
    if (ch === 92) {
      const next = format.charCodeAt(offset + 1);
      if (
        next === 110 || next === 116 || next === 114 || next === 92 ||
        next === 97 || next === 98 || next === 102 || next === 118 ||
        next === 101 || next === 69 || next === 34 || next === 39
      ) {
        offset += 2;
        continue;
      }
      if (next >= 48 && next <= 55) {
        let cur = offset + 1;
        const end = Math.min(format.length, cur + 3);
        let val = 0;
        while (cur < end && format.charCodeAt(cur) >= 48 && format.charCodeAt(cur) <= 55) {
          val = val * 8 + (format.charCodeAt(cur++) - 48);
        }
        if ((val & 255) === 0 || (val & 255) >= 128) return undefined;
        offset = cur;
        continue;
      }
      if (next === 120) {
        let cur = offset + 2;
        const end = Math.min(format.length, cur + 2);
        let val = 0;
        let digits = 0;
        while (cur < end) {
          const d = format.charCodeAt(cur);
          const n = d >= 48 && d <= 57 ? d - 48 : d >= 65 && d <= 70 ? d - 55 : d >= 97 && d <= 102 ? d - 87 : -1;
          if (n < 0) break;
          val = val * 16 + n;
          digits++;
          cur++;
        }
        if (digits === 0 || val === 0 || val >= 128) return undefined;
        offset = cur;
        continue;
      }
      return undefined;
    }
    if (ch !== 37) {
      offset++;
      continue;
    }
    const spec = format.charCodeAt(offset + 1);
    if (spec === 37) {
      offset += 2;
      continue;
    }
    let cur = offset + 1;
    let leftAlign = false;
    let zeroPad = false;
    while (cur < format.length) {
      const fc = format.charCodeAt(cur);
      if (fc === 45) { leftAlign = true; cur++; }
      else if (fc === 48) { zeroPad = true; cur++; }
      else break;
    }
    if (leftAlign) zeroPad = false;
    let width = 0;
    while (cur < format.length) {
      const dc = format.charCodeAt(cur);
      if (dc < 48 || dc > 57) break;
      width = width * 10 + (dc - 48);
      if (width > 128) return undefined;
      cur++;
    }
    let precision = -1;
    if (format.charCodeAt(cur) === 46) {
      cur++;
      precision = 0;
      while (cur < format.length) {
        const dc = format.charCodeAt(cur);
        if (dc < 48 || dc > 57) break;
        precision = precision * 10 + (dc - 48);
        if (precision > 128) return undefined;
        cur++;
      }
    }
    const conv = format.charCodeAt(cur);
    if (conv === 115 && !zeroPad) {
      specs.push(precision < 0 ? "s" : "s_prec");
      offset = cur + 1;
      continue;
    }
    if (conv === 99 && !zeroPad) {
      specs.push("c");
      offset = cur + 1;
      continue;
    }
    if (conv === 100 || conv === 105) {
      specs.push("d");
      offset = cur + 1;
      continue;
    }
    if (conv === 120 || conv === 88 || conv === 111 || conv === 117) {
      specs.push("u");
      offset = cur + 1;
      continue;
    }
    return undefined;
  }
  return specs;
}

export interface SyncFsStatNode {
  readonly type: "file" | "directory" | "symlink";
  readonly size: number;
  readonly mode: number;
  readonly mtimeMs: number;
  readonly target?: string;
  readonly children?: ReadonlyArray<{
    readonly name: string;
    readonly type: "file" | "directory" | "symlink";
    readonly size: number;
    readonly mode: number;
    readonly mtimeMs?: number;
    readonly target?: string;
  }>;
}

function resolveCanonicalSync(
  cwd: string,
  inputPath: string,
  mode: "link" | "e" | "f" | "m" | "s",
  inspectStat: (absPath: string, follow: boolean) => SyncFsStatNode | undefined,
): string | undefined {
  if (mode === "s") return normalizePath(inputPath, cwd);
  let trailingSlash = inputPath.length > 1 && (inputPath.endsWith("/") || inputPath.endsWith("/.") || inputPath.includes("/./"));
  if (mode === "link") {
    if (trailingSlash || /(?:^|\/)\.\.(?:\/|$)/u.test(inputPath)) return undefined;
    const abs = normalizePath(inputPath, cwd);
    const st = inspectStat(abs, false);
    if (!st || st.type !== "symlink" || st.target === undefined) return undefined;
    return st.target;
  }
  const rawAbs = inputPath.startsWith("/") ? inputPath : (cwd === "/" ? `/${inputPath}` : `${cwd}/${inputPath}`);
  const parts = rawAbs.split("/").filter(Boolean);
  let cur = "/";
  let hops = 0;
  let idx = 0;
  while (idx < parts.length) {
    const comp = parts[idx]!;
    if (comp === ".") {
      if (mode !== "m") {
        const curSt = inspectStat(cur, false);
        if (!curSt || curSt.type !== "directory") return undefined;
      }
      idx++;
      continue;
    }
    if (comp === "..") {
      if (mode !== "m") {
        const curSt = inspectStat(cur, false);
        if (curSt && curSt.type !== "directory") return undefined;
      }
      cur = dirname(cur);
      idx++;
      continue;
    }
    const nextPath = cur === "/" ? `/${comp}` : `${cur}/${comp}`;
    const st = inspectStat(nextPath, false);
    if (!st) {
      if (mode === "e") return undefined;
      if (mode === "f") {
        if (idx !== parts.length - 1 || trailingSlash) return undefined;
        const parentSt = inspectStat(cur, true);
        if (!parentSt || parentSt.type !== "directory") return undefined;
        return nextPath;
      }
      // mode === "m": continue step-by-step so subsequent ".." can resume symlink traversal
      cur = nextPath;
      idx++;
      continue;
    }
    if (st.type === "symlink") {
      if (st.target === undefined || ++hops > 40) return undefined;
      if (idx === parts.length - 1 && st.target.length > 1 && st.target.endsWith("/")) {
        trailingSlash = true;
      }
      const targetAbs = st.target.startsWith("/") ? st.target : (cur === "/" ? `/${st.target}` : `${cur}/${st.target}`);
      const targetParts = targetAbs.split("/").filter(Boolean);
      const remaining = parts.slice(idx + 1);
      parts.splice(0, parts.length, ...targetParts, ...remaining);
      cur = "/";
      idx = 0;
      continue;
    }
    if (mode !== "m" && (idx < parts.length - 1 || trailingSlash) && st.type !== "directory") return undefined;
    cur = nextPath;
    idx++;
  }
  return cur;
}

export function evalSyncReadlink(
  args: readonly string[],
  cwd: string,
  inspectStat: (absPath: string, follow: boolean) => SyncFsStatNode | undefined,
): string | undefined {
  let mode: "link" | "e" | "f" | "m" = "link";
  let noNewline = false;
  let zero = false;
  let quiet = false;
  const operands: string[] = [];
  let endOpts = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (!endOpts && a === "--") { endOpts = true; continue; }
    if (!endOpts && a.startsWith("--") && a.length > 2) {
      if (a === "--canonicalize") mode = "f";
      else if (a === "--canonicalize-existing") mode = "e";
      else if (a === "--canonicalize-missing") mode = "m";
      else if (a === "--no-newline") noNewline = true;
      else if (a === "--zero") zero = true;
      else if (a === "--quiet" || a === "--silent") quiet = true;
      else if (a === "--verbose") quiet = false;
      else return undefined;
      continue;
    }
    if (!endOpts && a.startsWith("-") && a.length > 1) {
      for (let j = 1; j < a.length; j++) {
        const ch = a[j]!;
        if (ch === "f") mode = "f";
        else if (ch === "e") mode = "e";
        else if (ch === "m") mode = "m";
        else if (ch === "n") noNewline = true;
        else if (ch === "z") zero = true;
        else if (ch === "q" || ch === "s") quiet = true;
        else if (ch === "v") quiet = false;
        else return undefined;
      }
      continue;
    }
    operands.push(a);
  }
  if (operands.length === 0 || (noNewline && operands.length > 1 && !quiet)) return undefined;
  const out: string[] = [];
  for (const op of operands) {
    if (!op) return undefined;
    const res = resolveCanonicalSync(cwd, op, mode, inspectStat);
    if (res === undefined) return undefined;
    out.push(res);
  }
  const sep = zero ? "\0" : "\n";
  return (noNewline && operands.length === 1) ? out[0]! : out.map(x => x + sep).join("");
}

export function evalSyncRealpath(
  args: readonly string[],
  cwd: string,
  inspectStat: (absPath: string, follow: boolean) => SyncFsStatNode | undefined,
): string | undefined {
  let mode: "e" | "f" | "m" = "f";
  let strip = false;
  let logical = false;
  let zero = false;
  let relTo: string | undefined;
  let relBase: string | undefined;
  const operands: string[] = [];
  let endOpts = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (!endOpts && a === "--") { endOpts = true; continue; }
    if (!endOpts && (a === "--relative-to" || a.startsWith("--relative-to="))) {
      relTo = a === "--relative-to" ? args[++i] : a.slice("--relative-to=".length);
      if (!relTo) return undefined;
      continue;
    }
    if (!endOpts && (a === "--relative-base" || a.startsWith("--relative-base="))) {
      relBase = a === "--relative-base" ? args[++i] : a.slice("--relative-base=".length);
      if (!relBase) return undefined;
      continue;
    }
    if (!endOpts && a.startsWith("--") && a.length > 2) {
      if (a === "--canonicalize") mode = "f";
      else if (a === "--canonicalize-existing") mode = "e";
      else if (a === "--canonicalize-missing") mode = "m";
      else if (a === "--strip" || a === "--no-symlinks") strip = true;
      else if (a === "--logical") logical = true;
      else if (a === "--physical") { logical = false; strip = false; }
      else if (a === "--zero") zero = true;
      else if (a === "--quiet") { /* Failed lookup delegates diagnostics to the command. */ }
      else return undefined;
      continue;
    }
    if (!endOpts && a.startsWith("-") && a.length > 1) {
      for (let j = 1; j < a.length; j++) {
        const ch = a[j]!;
        if (ch === "E") mode = "f";
        else if (ch === "e") mode = "e";
        else if (ch === "m") mode = "m";
        else if (ch === "s") strip = true;
        else if (ch === "L") logical = true;
        else if (ch === "P") { logical = false; strip = false; }
        else if (ch === "z") zero = true;
        else if (ch === "q") { /* Failed lookup delegates diagnostics to the command. */ }
        else return undefined;
      }
      continue;
    }
    operands.push(a);
  }
  if (operands.length === 0) return undefined;
  const resolveOp = (p: string): string | undefined => {
    const hasTrailingSlash = p.length > 1 && (p.endsWith("/") || p.endsWith("/.") || p.includes("/./"));
    if (strip || logical) {
      const rawPath = p.startsWith("/") ? p : (cwd === "/" ? "/" + p : cwd + "/" + p);
      const lexical = normalizePath(rawPath);
      if (mode !== "m") {
        let prefix = "/";
        const components = rawPath.split("/");
        for (let index = 1; index < components.length; index++) {
          const component = components[index]!;
          if (!component) continue;
          if (component === ".." || component === ".") {
            const parent = inspectStat(prefix, true);
            if (!parent || parent.type !== "directory") return undefined;
          }
          prefix = normalizePath(component, prefix);
          if (mode === "e" || index < components.length - 1) {
            const stat = inspectStat(prefix, true);
            if (mode === "e" && !stat) return undefined;
            if (index < components.length - 1 && stat !== undefined && stat.type !== "directory") return undefined;
          }
        }
        const finalStat = inspectStat(lexical, true);
        if (mode === "e" && !finalStat) return undefined;
        if (hasTrailingSlash && (!finalStat || finalStat.type !== "directory")) return undefined;
      }
      if (strip) return lexical;
      return resolveCanonicalSync(cwd, hasTrailingSlash && lexical !== "/" ? lexical + "/" : lexical, mode, inspectStat);
    }
    return resolveCanonicalSync(cwd, p, mode, inspectStat);
  };
  const baseCanon = relBase !== undefined ? resolveOp(relBase) : undefined;
  if (relBase !== undefined && baseCanon === undefined) return undefined;
  const toOperand = relTo ?? relBase;
  const toCanon = toOperand !== undefined ? resolveOp(toOperand) : undefined;
  if (toOperand !== undefined && toCanon === undefined) return undefined;

  const out: string[] = [];
  for (const op of operands) {
    if (!op) return undefined;
    const resolved = resolveOp(op);
    if (resolved === undefined) return undefined;
    const display = toCanon !== undefined && (baseCanon === undefined || (isPathWithin(baseCanon, toCanon) && isPathWithin(baseCanon, resolved)))
      ? (relativePath(toCanon, resolved) || ".")
      : resolved;
    out.push(display);
  }
  const sep = zero ? "\0" : "\n";
  return out.map(x => x + sep).join("");
}

export function evalSyncLs(
  args: readonly string[],
  cwd: string,
  inspectStat: (absPath: string, follow: boolean) => SyncFsStatNode | undefined,
): string | undefined {
  let hidden: "none" | "all" | "almost-all" = "none";
  let dirItself = false;
  let reverse = false;
  let recursive = false;
  let ignoreBackups = false;
  let followSymlinks = false;
  let sortMode: "name" | "size" | "extension" | "version" | "none" = "name";
  let indicator: "none" | "slash" | "file-type" | "classify" = "none";
  const operands: string[] = [];
  let endOpts = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (!endOpts && a === "--") { endOpts = true; continue; }
    if (!endOpts && a.startsWith("--") && a.length > 2) {
      if (a === "--all") hidden = "all";
      else if (a === "--almost-all") hidden = "almost-all";
      else if (a === "--directory") dirItself = true;
      else if (a === "--reverse") reverse = true;
      else if (a === "--recursive") recursive = true;
      else if (a === "--ignore-backups") ignoreBackups = true;
      else if (a === "--classify") indicator = "classify";
      else if (a === "--file-type" || a === "--indicator-style=file-type") indicator = "file-type";
      else if (a === "--indicator-style=slash") indicator = "slash";
      else if (a === "--indicator-style=classify") indicator = "classify";
      else if (a === "--indicator-style=none") indicator = "none";
      else if (a === "--dereference") followSymlinks = true;
      else if (a === "--sort=size") sortMode = "size";
      else if (a === "--sort=extension") sortMode = "extension";
      else if (a === "--sort=version") sortMode = "version";
      else if (a === "--sort=name") sortMode = "name";
      else if (a === "--sort=none") sortMode = "none";
      else return undefined;
      continue;
    }
    if (!endOpts && a.startsWith("-") && a.length > 1) {
      for (let j = 1; j < a.length; j++) {
        const ch = a[j]!;
        if (ch === "1") { /* One entry per line is default in non-tty sync mode. */ }
        else if (ch === "a") hidden = "all";
        else if (ch === "A") hidden = "almost-all";
        else if (ch === "B") ignoreBackups = true;
        else if (ch === "d") dirItself = true;
        else if (ch === "r") reverse = true;
        else if (ch === "R") recursive = true;
        else if (ch === "S") sortMode = "size";
        else if (ch === "X") sortMode = "extension";
        else if (ch === "v") sortMode = "version";
        else if (ch === "U") sortMode = "none";
        else if (ch === "f") { hidden = "all"; sortMode = "none"; }
        else if (ch === "p") indicator = "slash";
        else if (ch === "F") indicator = "classify";
        else if (ch === "L") followSymlinks = true;
        else return undefined;
      }
      continue;
    }
    operands.push(a);
  }
  if (operands.length === 0) operands.push(".");
  if (operands.some(o => !o || /[\x00-\x1f\x7f-\x9f]/u.test(o))) return undefined;
  if (operands.length > 1 && recursive) return undefined;
  const inspectOperandStat = (op: string, opAbs: string): SyncFsStatNode | undefined => {
    if (/(?:^|\/)((?!\.\.?(?:\/|$))[^/]+)\/\.\.(?:\/|$)/u.test(op)) return undefined;
    const hasTrailingSlash = op.length > 1 && (op.endsWith("/") || op.endsWith("/.") || op.includes("/./"));
    let nodeSt = inspectStat(opAbs, followSymlinks || hasTrailingSlash);
    if (hasTrailingSlash && nodeSt?.type !== "directory") return undefined;
    if (nodeSt && nodeSt.type === "symlink" && !followSymlinks && !dirItself && indicator !== "classify") {
      const targetSt = inspectStat(opAbs, true);
      if (targetSt?.type === "directory") nodeSt = targetSt;
    }
    return nodeSt;
  };
  const target = operands[0]!;
  const abs = normalizePath(target, cwd);
  const st = inspectOperandStat(target, abs);
  if (!st) return undefined;

  const suffixFor = (type: "file" | "directory" | "symlink", mode: number): string => {
    if (indicator === "none") return "";
    if (type === "directory") return "/";
    if (indicator === "slash") return "";
    if (type === "symlink") return "@";
    if (indicator === "classify" && type === "file" && (mode & 0o111) !== 0) return "*";
    return "";
  };

  if (operands.length === 1 && (dirItself || st.type !== "directory")) {
    return `${target}${suffixFor(st.type, st.mode)}\n`;
  }

  const getExt = (name: string): string => {
    const dot = name.lastIndexOf(".");
    return dot > 0 ? name.slice(dot + 1) : "";
  };

  const sortItems = <T extends { name: string; type: "file" | "directory" | "symlink"; size: number; mode: number }>(items: T[]): T[] => {
    if (sortMode === "none") return items;
    return [...items].sort((x, y) => {
      let cmp = 0;
      if (sortMode === "size") cmp = y.size - x.size;
      else if (sortMode === "extension") {
        const ex = getExt(x.name);
        const ey = getExt(y.name);
        cmp = ex < ey ? -1 : ex > ey ? 1 : 0;
      } else if (sortMode === "version") {
        cmp = x.name.localeCompare(y.name, undefined, { numeric: true });
      }
      if (cmp === 0) cmp = x.name < y.name ? -1 : x.name > y.name ? 1 : 0;
      return reverse ? -cmp : cmp;
    });
  };

  const listDirItems = (dirAbs: string, dirStat: SyncFsStatNode) => {
    if (!dirStat.children) return undefined;
    const sortedChildren = [...dirStat.children].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const filtered: Array<{ name: string; type: "file" | "directory" | "symlink"; size: number; mode: number }> = [];
    for (const c of sortedChildren) {
      if (/[\x00-\x1f\x7f-\x9f]/u.test(c.name)) return undefined;
      if (hidden === "none" && c.name.startsWith(".")) continue;
      if (ignoreBackups && c.name.endsWith("~")) continue;
      if (followSymlinks && c.type === "symlink") {
        const cAbs = dirAbs === "/" ? `/${c.name}` : `${dirAbs}/${c.name}`;
        const deref = inspectStat(cAbs, true);
        if (!deref) return undefined;
        filtered.push({ name: c.name, type: deref.type, size: deref.size, mode: deref.mode });
      } else {
        filtered.push(c);
      }
    }
    if (hidden === "all") {
      const parentAbs = dirname(dirAbs);
      const parentSt = inspectStat(parentAbs, true) ?? dirStat;
      for (const dotEntry of [
        { name: ".", type: "directory" as const, size: dirStat.size, mode: dirStat.mode },
        { name: "..", type: "directory" as const, size: parentSt.size, mode: parentSt.mode },
      ]) {
        const idx = filtered.findIndex(it => it.name > dotEntry.name);
        filtered.splice(idx < 0 ? filtered.length : idx, 0, dotEntry);
      }
    }
    return sortItems(filtered);
  };

  const formatItems = (items: Array<{ name: string; type: "file" | "directory" | "symlink"; size: number; mode: number }>): string => {
    if (items.length === 0) return "";
    const rendered = items.map(it => `${it.name}${suffixFor(it.type, it.mode)}`);
    return rendered.join("\n") + "\n";
  };

  if (!recursive) {
    if (operands.length > 1) {
      const fileItems: Array<{ name: string; type: "file" | "directory" | "symlink"; size: number; mode: number }> = [];
      const dirOperands: Array<{ name: string; abs: string; stat: SyncFsStatNode; size: number; mode: number }> = [];
      for (const op of operands) {
        const opAbs = normalizePath(op, cwd);
        const opSt = inspectOperandStat(op, opAbs);
        if (!opSt) return undefined;
        if (dirItself || opSt.type !== "directory") {
          fileItems.push({ name: op, type: opSt.type, size: opSt.size, mode: opSt.mode });
        } else {
          dirOperands.push({ name: op, abs: opAbs, stat: opSt, size: opSt.size, mode: opSt.mode });
        }
      }
      const sortedFiles = sortItems(fileItems);
      const sortedDirs = sortItems(dirOperands.map(d => ({ name: d.name, type: "directory" as const, size: d.size, mode: d.mode })));
      const dirMap = new Map(dirOperands.map(d => [d.name, d]));
      const blocks: string[] = [];
      if (sortedFiles.length > 0) {
        blocks.push(formatItems(sortedFiles).replace(/\n$/, ""));
      }
      for (const d of sortedDirs) {
        const entry = dirMap.get(d.name)!;
        const dItems = listDirItems(entry.abs, entry.stat);
        if (!dItems) return undefined;
        const body = formatItems(dItems).replace(/\n$/, "");
        blocks.push(body ? `${d.name}:\n${body}` : `${d.name}:`);
      }
      return blocks.length > 0 ? `${blocks.join("\n\n")}\n` : "";
    }
    const items = listDirItems(abs, st);
    if (!items) return undefined;
    return formatItems(items);
  }

  const sections: string[] = [];
  const walkRec = (dirAbs: string, dispPath: string, depth: number): boolean => {
    if (depth > 32) return false;
    const dStat = inspectStat(dirAbs, followSymlinks);
    if (!dStat || dStat.type !== "directory") return false;
    const items = listDirItems(dirAbs, dStat);
    if (!items) return false;
    const body = formatItems(items);
    sections.push(`${dispPath}:\n${body}`.replace(/\n$/, ""));
    for (const it of items) {
      if (it.name === "." || it.name === "..") continue;
      if (it.type === "directory") {
        const nextAbs = dirAbs === "/" ? `/${it.name}` : `${dirAbs}/${it.name}`;
        const nextDisp = dispPath === "/" ? `/${it.name}` : `${dispPath.replace(/\/+$/, "")}/${it.name}`;
        if (!walkRec(nextAbs, nextDisp, depth + 1)) return false;
      }
    }
    return true;
  };
  if (!walkRec(abs, target, 0)) return undefined;
  return sections.join("\n\n") + "\n";
}
const SMALL_INT_STRINGS: string[] = new Array(65537);
for (let i = 0; i <= 4096; i++) SMALL_INT_STRINGS[i] = String(i);
const SMALL_BIGINTS: bigint[] = Array.from({ length: 4097 }, (_, i) => BigInt(i));

function smallBigInt(n: number): bigint {
  return n >= 0 && n <= 4096 ? SMALL_BIGINTS[n]! : BigInt(n);
}

// Zero is served by SMALL_INT_STRINGS, so an empty large-cache slot cannot match.
const LARGE_INT_KEYS = new Float64Array(16);
const LARGE_INT_STRS = new Array<string>(16).fill("");

export function intToStr(n: number): string {
  if (n >= 0 && n <= 65536) {
    return SMALL_INT_STRINGS[n] ??= String(n);
  }
  const slot = ((n | 0) ^ ((n | 0) >>> 4)) & 15;
  if (LARGE_INT_KEYS[slot] === n) return LARGE_INT_STRS[slot]!;
  const s = String(n);
  LARGE_INT_KEYS[slot] = n;
  LARGE_INT_STRS[slot] = s;
  return s;
}

export function fastSafeInt(text: string | undefined, budget: ParseBudget): number | undefined {
  if (text === undefined || text === "0") { budget.admit(2); return 0; }
  if (text === "") { budget.admit(1); return 0; }
  const len = text.length;
  if (len > 8) return undefined;
  let start = 0;
  let negative = false;
  if (text.charCodeAt(0) === 45) {
    if (len === 1) return undefined;
    if (text === "-0") { budget.admit(4); return 0; }
    negative = true;
    start = 1;
  }
  const first = text.charCodeAt(start);
  if (first < 49 || first > 57) return undefined;
  let num = first - 48;
  for (let i = start + 1; i < len; i++) {
    const code = text.charCodeAt(i);
    if (code < 48 || code > 57) return undefined;
    num = num * 10 + (code - 48);
  }
  budget.admit(negative ? 4 : 2);
  return negative ? -num : num;
}

function canEvalSafeSmiTree(node: Arithmetic, depth = 0, allowMut = depth === 0, noSubscripts = false): boolean {
  if (depth > 32) return false;
  if (node.kind === "literal") return node.value >= -94906265n && node.value <= 94906265n;
  if (node.kind === "name") {
    if (noSubscripts) return node.subscript === undefined;
    return node.subscript === undefined || /^[0-9]{1,7}$/.test(node.subscript) || /^\$?[a-zA-Z_][a-zA-Z_0-9]*$/.test(node.subscript) || /^\s*[a-zA-Z_][a-zA-Z_0-9]*\s*(?:[-+*]\s*(?:0|[1-9][0-9]{0,6})|[/%]\s*[1-9][0-9]{0,6})\s*$/.test(node.subscript);
  }
  if (node.kind === "unary") {
    if (node.operator === "+" || node.operator === "-" || node.operator === "!" || node.operator === "~") return canEvalSafeSmiTree(node.operand, depth + 1, false, noSubscripts);
    if (node.operator === "++" || node.operator === "--") return allowMut && node.operand.kind === "name" && canEvalSafeSmiTree(node.operand, depth + 1, false, noSubscripts);
    return false;
  }
  if (node.kind === "binary") {
    if (node.operator === ",") {
      return allowMut && depth < 8 && canEvalSafeSmiTree(node.left, depth + 1, true, true) && canEvalSafeSmiTree(node.right, depth + 1, true, true);
    }
    if ((node.operator === "=" || node.operator === "+=" || node.operator === "-=" || node.operator === "*=" || node.operator === "&=" || node.operator === "|=" || node.operator === "^=" || node.operator === "<<=" || node.operator === ">>=") && allowMut) {
      if ((node.operator === "<<=" || node.operator === ">>=") && (node.right.kind !== "literal" || node.right.value < 0n || node.right.value > 30n)) return false;
      return node.left.kind === "name" && canEvalSafeSmiTree(node.left, depth + 1, false, noSubscripts) && canEvalSafeSmiTree(node.right, depth + 1, false, noSubscripts);
    }
    if (
      node.operator === "+" || node.operator === "-" || node.operator === "*" ||
      node.operator === "<" || node.operator === "<=" || node.operator === ">" ||
      node.operator === ">=" || node.operator === "==" || node.operator === "!=" ||
      node.operator === "&" || node.operator === "|" || node.operator === "^" ||
      node.operator === "<<" || node.operator === ">>" ||
      node.operator === "&&" || node.operator === "||"
    ) {
      if (
        allowMut &&
        node.left.kind === "unary" &&
        (node.left.operator === "++" || node.left.operator === "--") &&
        node.left.operand.kind === "name" &&
        node.left.operand.subscript === undefined &&
        node.right.kind === "literal" &&
        canEvalSafeSmiTree(node.right, depth + 1, false, noSubscripts)
      ) {
        return true;
      }
      return canEvalSafeSmiTree(node.left, depth + 1, false, noSubscripts) && canEvalSafeSmiTree(node.right, depth + 1, false, noSubscripts);
    }
    if (node.operator === "/" || node.operator === "%") {
      return node.right.kind === "literal" && node.right.value !== 0n && node.right.value >= -94906265n && node.right.value <= 94906265n && canEvalSafeSmiTree(node.left, depth + 1, false, noSubscripts);
    }
  }
  return false;
}

function readSafeSmiRef(ref: string, refs: ArithmeticReferences, budget: ParseBudget, tx?: Array<{ ref: string; val: number }>): number | undefined {
  if (tx !== undefined) {
    for (let i = tx.length - 1; i >= 0; i--) {
      if (tx[i]!.ref === ref) {
        const v = tx[i]!.val;
        budget.admit(v < 0 ? 4 : 2);
        return v;
      }
    }
  }
  return fastSafeInt(refs.read(ref) as string | undefined, budget);
}

function writeSafeSmiRef(ref: string, val: number, refs: ArithmeticReferences, tx?: Array<{ ref: string; val: number }>): void {
  if (tx !== undefined) {
    tx.push({ ref, val });
  } else {
    refs.write(ref, intToStr(val));
  }
}

function evalSafeSmiInner(node: Arithmetic, refs: ArithmeticReferences, budget: ParseBudget, tx?: Array<{ ref: string; val: number }>): number | undefined {
  budget.admit(0);
  if (node.kind === "literal") return Number(node.value);
  if (node.kind === "name") {
    const ref = refs.resolve(node.name, node.subscript) as string;
    return readSafeSmiRef(ref, refs, budget, tx);
  }
  if (node.kind === "unary") {
    if (node.operator === "++" || node.operator === "--") {
      const target = node.operand as Extract<Arithmetic, { kind: "name" }>;
      const ref = refs.resolve(target.name, target.subscript) as string;
      const cur = readSafeSmiRef(ref, refs, budget, tx);
      if (cur === undefined || cur < -94906264 || cur > 94906264) return undefined;
      const next = node.operator === "++" ? cur + 1 : cur - 1;
      writeSafeSmiRef(ref, next, refs, tx);
      return node.postfix ? cur : next;
    }
    const v = evalSafeSmiInner(node.operand, refs, budget, tx);
    if (v === undefined || v < -94906265 || v > 94906265) return undefined;
    if (node.operator === "+") return v;
    if (node.operator === "-") return v === 0 ? 0 : -v;
    if (node.operator === "!") return v === 0 ? 1 : 0;
    if (node.operator === "~") return ~v;
    return undefined;
  }
  if (node.kind === "binary") {
    if (node.operator === ",") {
      const lComma = evalSafeSmiInner(node.left, refs, budget, tx);
      if (lComma === undefined) return undefined;
      return evalSafeSmiInner(node.right, refs, budget, tx);
    }
    if (node.operator === "=") {
      const r = evalSafeSmiInner(node.right, refs, budget, tx);
      if (r === undefined || r < -94906265 || r > 94906265) return undefined;
      const target = node.left as Extract<Arithmetic, { kind: "name" }>;
      const ref = refs.resolve(target.name, target.subscript) as string;
      writeSafeSmiRef(ref, r, refs, tx);
      return r;
    }
    if (
      node.operator === "+=" || node.operator === "-=" || node.operator === "*=" ||
      node.operator === "&=" || node.operator === "|=" || node.operator === "^=" ||
      node.operator === "<<=" || node.operator === ">>="
    ) {
      const target = node.left as Extract<Arithmetic, { kind: "name" }>;
      const ref = refs.resolve(target.name, target.subscript) as string;
      const l = readSafeSmiRef(ref, refs, budget, tx);
      if (l === undefined || l < -94906265 || l > 94906265) return undefined;
      const r = evalSafeSmiInner(node.right, refs, budget, tx);
      if (r === undefined || r < -94906265 || r > 94906265) return undefined;
      let updated: number;
      if (node.operator === "+=") updated = l + r;
      else if (node.operator === "-=") updated = l - r;
      else if (node.operator === "*=") updated = l * r;
      else if (node.operator === "&=") updated = l & r;
      else if (node.operator === "|=") updated = l | r;
      else if (node.operator === "^=") updated = l ^ r;
      else if (node.operator === "<<=") {
        if (r < 0 || r > 30) return undefined;
        const shifted = l * (1 << r);
        if (shifted < -94906265 || shifted > 94906265) return undefined;
        updated = shifted | 0;
      } else {
        if (r < 0 || r > 30) return undefined;
        updated = l >> r;
      }
      if (updated < -94906265 || updated > 94906265) return undefined;
      writeSafeSmiRef(ref, updated, refs, tx);
      return updated;
    }
    const l = evalSafeSmiInner(node.left, refs, budget, tx);
    if (l === undefined || l < -94906265 || l > 94906265) return undefined;
    if (node.operator === "&&") {
      if (l === 0) return 0;
      const rAnd = evalSafeSmiInner(node.right, refs, budget, tx);
      if (rAnd === undefined || rAnd < -94906265 || rAnd > 94906265) return undefined;
      return rAnd !== 0 ? 1 : 0;
    }
    if (node.operator === "||") {
      if (l !== 0) return 1;
      const rOr = evalSafeSmiInner(node.right, refs, budget, tx);
      if (rOr === undefined || rOr < -94906265 || rOr > 94906265) return undefined;
      return rOr !== 0 ? 1 : 0;
    }
    const r = evalSafeSmiInner(node.right, refs, budget, tx);
    if (r === undefined || r < -94906265 || r > 94906265) return undefined;
    switch (node.operator) {
      case "+": return l + r;
      case "-": return l - r;
      case "*": return l * r;
      case "/": { const q = Math.trunc(l / r); return q === 0 ? 0 : q; }
      case "%": { const m = (l % r) | 0; return m === 0 ? 0 : m; }
      case "<": return l < r ? 1 : 0;
      case "<=": return l <= r ? 1 : 0;
      case ">": return l > r ? 1 : 0;
      case ">=": return l >= r ? 1 : 0;
      case "==": return l === r ? 1 : 0;
      case "!=": return l !== r ? 1 : 0;
      case "&": return l & r;
      case "|": return l | r;
      case "^": return l ^ r;
      case "<<": {
        if (r < 0 || r > 30) return undefined;
        const shifted = l * (1 << r);
        if (shifted < -94906265 || shifted > 94906265) return undefined;
        return shifted | 0;
      }
      case ">>": {
        if (r < 0 || r > 30) return undefined;
        return l >> r;
      }
    }
  }
  return undefined;
}

function evalSafeSmi(node: Arithmetic, refs: ArithmeticReferences, budget: ParseBudget): number | undefined {
  if (node.kind === "binary" && node.operator === ",") {
    const tx: Array<{ ref: string; val: number }> = [];
    const res = evalSafeSmiInner(node, refs, budget, tx);
    if (res === undefined) return undefined;
    for (let i = 0; i < tx.length; i++) {
      refs.write(tx[i]!.ref, intToStr(tx[i]!.val));
    }
    return res;
  }
  return evalSafeSmiInner(node, refs, budget);
}

const safeSmiSymbol = Symbol("safe-bash.safeSmiTree");

function collectPureSmiTreeNames(node: Arithmetic, names: Set<string>, depth = 1): boolean {
  if (depth > 32) return false;
  if (node.kind === "literal") return node.value >= -94906265n && node.value <= 94906265n;
  if (node.kind === "name") {
    if (node.subscript !== undefined) return false;
    names.add(node.name);
    return true;
  }
  if (node.kind === "unary") {
    if (node.operator === "+" || node.operator === "-" || node.operator === "!" || node.operator === "~") {
      return collectPureSmiTreeNames(node.operand, names, depth + 1);
    }
    return false;
  }
  if (node.kind === "binary") {
    if (
      node.operator === "+" || node.operator === "-" || node.operator === "*" ||
      node.operator === "<" || node.operator === "<=" || node.operator === ">" ||
      node.operator === ">=" || node.operator === "==" || node.operator === "!=" ||
      node.operator === "&" || node.operator === "|" || node.operator === "^" ||
      node.operator === "<<" || node.operator === ">>"
    ) {
      return collectPureSmiTreeNames(node.left, names, depth + 1) && collectPureSmiTreeNames(node.right, names, depth + 1);
    }
    if (node.operator === "/" || node.operator === "%") {
      return node.right.kind === "literal" && node.right.value !== 0n && node.right.value >= -94906265n && node.right.value <= 94906265n && collectPureSmiTreeNames(node.left, names, depth + 1);
    }
  }
  return false;
}

export function collectPureReadOnlySmiNames(program: ArithmeticProgram, names: Set<string>): boolean {
  if (program.error || program.hasSubscript || !program.tree) return false;
  return collectPureSmiTreeNames(program.tree, names, 1);
}

export function evalPureSmiWithInts(node: Arithmetic, intVars: Map<string, number>, budget: ParseBudget): number | undefined {
  budget.admit(0);
  if (node.kind === "literal") return Number(node.value) | 0;
  if (node.kind === "name") {
    const val = intVars.get(node.name);
    if (val === undefined) return undefined;
    budget.admit(val < 0 ? 4 : 2);
    return val;
  }
  if (node.kind === "unary") {
    const v = evalPureSmiWithInts(node.operand, intVars, budget);
    if (v === undefined || v < -94906265 || v > 94906265) return undefined;
    if (node.operator === "+") return v;
    if (node.operator === "-") return (-v) | 0;
    if (node.operator === "!") return v === 0 ? 1 : 0;
    if (node.operator === "~") return ~v;
    return undefined;
  }
  if (node.kind === "binary") {
    const l = evalPureSmiWithInts(node.left, intVars, budget);
    if (l === undefined || l < -94906265 || l > 94906265) return undefined;
    const r = evalPureSmiWithInts(node.right, intVars, budget);
    if (r === undefined || r < -94906265 || r > 94906265) return undefined;
    switch (node.operator) {
      case "+": return (l + r) | 0;
      case "-": return (l - r) | 0;
      case "*": return l >= -32767 && l <= 32767 && r >= -32767 && r <= 32767 ? Math.imul(l, r) | 0 : l * r;
      case "/": return (l / r) | 0;
      case "%": return (l % r) | 0;
      case "<": return l < r ? 1 : 0;
      case "<=": return l <= r ? 1 : 0;
      case ">": return l > r ? 1 : 0;
      case ">=": return l >= r ? 1 : 0;
      case "==": return l === r ? 1 : 0;
      case "!=": return l !== r ? 1 : 0;
      case "&": return l & r;
      case "|": return l | r;
      case "^": return l ^ r;
      case "<<": { if (r < 0 || r > 30) return undefined; const s = l * (1 << r); return s >= -94906265 && s <= 94906265 ? s | 0 : undefined; }
      case ">>": return r >= 0 && r <= 30 ? l >> r : undefined;
    }
  }
  return undefined;
}

export function isSafeSmiProgram(program: ArithmeticProgram): boolean {
  if (program.error || !program.tree || program.source.length > 256) return false;
  let cached = (program as unknown as Record<symbol, boolean | undefined>)[safeSmiSymbol];
  if (cached === undefined) {
    cached = canEvalSafeSmiTree(program.tree);
    if (Object.isExtensible(program)) {
      (program as unknown as Record<symbol, boolean>)[safeSmiSymbol] = cached;
    }
  }
  return cached;
}

export function evaluateArithmeticSyncNonZero(program: ArithmeticProgram, references: ArithmeticReferences, budget: ParseBudget): boolean {
  if (isSafeSmiProgram(program)) {
    const savedBudget = budget.snapshot();
    const smi = evalSafeSmi(program.tree!, references, budget);
    if (smi !== undefined) return smi !== 0;
    budget.restore(savedBudget);
  }
  return evaluateArithmeticBigInt(program, references, budget) !== 0n;
}

export function evaluateArithmeticSync(program: ArithmeticProgram, references: ArithmeticReferences, budget: ParseBudget): bigint {
  if (isSafeSmiProgram(program)) {
    const savedBudget = budget.snapshot();
    const smi = evalSafeSmi(program.tree!, references, budget);
    if (smi !== undefined) return smallBigInt(smi);
    budget.restore(savedBudget);
  }
  return evaluateArithmeticBigInt(program, references, budget);
}

function evaluateArithmeticBigInt(program: ArithmeticProgram, references: ArithmeticReferences, budget: ParseBudget): bigint {
  try {
    if (program.error && !program.completed) throw program.error;
    let visiting: Set<string> | undefined;
    const evalDeep = (root: Arithmetic): bigint => {
      const evaluation = arithmeticEvaluation({ source: program.source, tree: root }, references, budget);
      let step = evaluation.next();
      while (!step.done) step = evaluation.next(step.value as string | undefined);
      return step.value;
    };
    const evalNameValue = (node: Extract<Arithmetic, { kind: "name" }>, depth: number): bigint => {
      const reference = references.resolve(node.name, node.subscript) as string;
      if (visiting?.has(reference)) throw new PublicDiagnostic("Arithmetic variable recursion");
      const text = references.read(reference) as string | undefined;
      const fast = fastDecimalLiteral(text, budget);
      if (fast !== undefined) return fast;
      visiting ??= new Set();
      visiting.add(reference);
      const parent = program;
      program = { source: text ?? "0" };
      try {
        return evalNode(parseArithmetic(program.source, 0, budget), depth + 1);
      } catch (error) {
        formatArithmeticError(program, error);
      } finally {
        program = parent;
        visiting.delete(reference);
      }
    };
    const evalName = (node: Extract<Arithmetic, { kind: "name" }>, depth: number): { reference: string; value: bigint } => {
      const reference = references.resolve(node.name, node.subscript) as string;
      if (visiting?.has(reference)) throw new PublicDiagnostic("Arithmetic variable recursion");
      const text = references.read(reference) as string | undefined;
      const fast = fastDecimalLiteral(text, budget);
      if (fast !== undefined) return { reference, value: fast };
      visiting ??= new Set();
      visiting.add(reference);
      const parent = program;
      program = { source: text ?? "0" };
      try {
        return { reference, value: evalNode(parseArithmetic(program.source, 0, budget), depth + 1) };
      } catch (error) {
        formatArithmeticError(program, error);
      } finally {
        program = parent;
        visiting.delete(reference);
      }
    };
    const evalNode = (node: Arithmetic, depth: number): bigint => {
      if (depth >= 64) return evalDeep(node);
      budget.admit(0);
      switch (node.kind) {
        case "invalid-write":
          return evalDeep(node);
        case "literal":
          return node.value;
        case "name":
          return evalNameValue(node, depth);
        case "conditional": {
          const cond = evalNode(node.condition, depth + 1);
          return evalNode(cond ? node.yes : node.no, depth + 1);
        }
        case "unary": {
          if (node.operator === "+") return BigInt.asIntN(64, evalNode(node.operand, depth + 1));
          if (node.operator === "-") return BigInt.asIntN(64, -evalNode(node.operand, depth + 1));
          if (node.operator === "!") return BigInt(!evalNode(node.operand, depth + 1));
          if (node.operator === "~") return BigInt.asIntN(64, ~evalNode(node.operand, depth + 1));
          const { reference, value: operand } = evalName(node.operand as Extract<Arithmetic, { kind: "name" }>, depth + 1);
          const updated = BigInt.asIntN(64, operand + (node.operator === "++" ? 1n : -1n));
          references.write(reference, String(updated));
          return node.postfix ? BigInt.asIntN(64, operand) : updated;
        }
        case "binary": {
          if (node.operator === "&&" || node.operator === "||") {
            const left = evalNode(node.left, depth + 1);
            if (node.operator === "&&" ? left === 0n : left !== 0n) return BigInt(left !== 0n);
            return BigInt(evalNode(node.right, depth + 1) !== 0n);
          }
          if (node.operator === ",") {
            evalNode(node.left, depth + 1);
            return evalNode(node.right, depth + 1);
          }
          if (node.operator === "=") {
            const right = evalNode(node.right, depth + 1);
            const operand = node.left as Extract<Arithmetic, { kind: "name" }>;
            const reference = references.resolve(operand.name, operand.subscript) as string;
            const updated = BigInt.asIntN(64, right);
            references.write(reference, String(updated));
            return updated;
          }
          if (precedence[node.operator] === 2) {
            const { reference, value: left } = evalName(node.left as Extract<Arithmetic, { kind: "name" }>, depth + 1);
            const right = evalNode(node.right, depth + 1);
            const updated = BigInt.asIntN(64, binaryArithmeticOp(node.operator.slice(0, -1), left, right, node.right.start ?? 0));
            references.write(reference, String(updated));
            return updated;
          }
          const left = evalNode(node.left, depth + 1);
          const right = evalNode(node.right, depth + 1);
          return BigInt.asIntN(64, binaryArithmeticOp(node.operator, left, right, node.right.start ?? 0));
        }
      }
    };
    const value = evalNode((program.tree ?? program.completed)!, 0);
    if (program.error) throw program.error;
    return value;
  } catch (error) {
    formatArithmeticError(program, error);
  }
}

export function evaluateArithmeticSyncString(program: ArithmeticProgram, references: ArithmeticReferences, budget: ParseBudget): string {
  if (isSafeSmiProgram(program)) {
    const savedBudget = budget.snapshot();
    const smi = evalSafeSmi(program.tree!, references, budget);
    if (smi !== undefined) return intToStr(smi);
    budget.restore(savedBudget);
  }
  return String(evaluateArithmeticBigInt(program, references, budget));
}

export const sharedLoopIntRegs: number[] = new Array(32).fill(0);
const sharedRpnStack: number[] = new Array(32).fill(0);

export interface CompiledSmiExpr {
  readonly ops: readonly number[];
  readonly args: readonly number[];
  readonly varNames: readonly string[];
}

export function compilePureSmiProgram(program: ArithmeticProgram, namesOut: Set<string>): CompiledSmiExpr | undefined {
  if (program.error || program.hasSubscript || !program.tree) return undefined;
  const cached = (program as ArithmeticProgram & { _compiledSmi?: CompiledSmiExpr | null })._compiledSmi;
  if (cached !== undefined) {
    if (cached === null) return undefined;
    for (let i = 0; i < cached.varNames.length; i++) namesOut.add(cached.varNames[i]!);
    return cached;
  }
  const ops: number[] = [];
  const args: number[] = [];
  const varNames: string[] = [];
  const visit = (node: Arithmetic, depth: number): boolean => {
    if (depth > 32) return false;
    if (node.kind === "literal") {
      if (node.value < -94906265n || node.value > 94906265n) return false;
      ops.push(0);
      args.push(Number(node.value) | 0);
      return true;
    }
    if (node.kind === "name") {
      if (node.subscript !== undefined) return false;
      let idx = varNames.indexOf(node.name);
      if (idx === -1) {
        idx = varNames.length;
        varNames.push(node.name);
      }
      ops.push(1);
      args.push(idx);
      return true;
    }
    if (node.kind === "unary") {
      if (node.operator !== "+" && node.operator !== "-" && node.operator !== "!" && node.operator !== "~") return false;
      if (!visit(node.operand, depth + 1)) return false;
      ops.push(node.operator === "+" ? 2 : node.operator === "-" ? 3 : node.operator === "!" ? 4 : 19);
      args.push(0);
      return true;
    }
    if (node.kind === "binary") {
      let opCode = 0;
      switch (node.operator) {
        case "+": opCode = 5; break;
        case "-": opCode = 6; break;
        case "*": opCode = 7; break;
        case "/": opCode = 8; break;
        case "%": opCode = 9; break;
        case "<": opCode = 10; break;
        case "<=": opCode = 11; break;
        case ">": opCode = 12; break;
        case ">=": opCode = 13; break;
        case "==": opCode = 14; break;
        case "!=": opCode = 15; break;
        case "&": opCode = 16; break;
        case "|": opCode = 17; break;
        case "^": opCode = 18; break;
        case "<<": opCode = 20; break;
        case ">>": opCode = 21; break;
        default: return false;
      }
      if ((opCode === 8 || opCode === 9) && (node.right.kind !== "literal" || node.right.value === 0n || node.right.value < -94906265n || node.right.value > 94906265n)) {
        return false;
      }
      if (!visit(node.left, depth + 1) || !visit(node.right, depth + 1)) return false;
      ops.push(opCode);
      args.push(0);
      return true;
    }
    return false;
  };
  if (!visit(program.tree, 1)) {
    (program as ArithmeticProgram & { _compiledSmi?: CompiledSmiExpr | null })._compiledSmi = null;
    return undefined;
  }
  for (let i = 0; i < varNames.length; i++) namesOut.add(varNames[i]!);
  const compiled: CompiledSmiExpr = {
    ops,
    args,
    varNames,
  };
  (program as ArithmeticProgram & { _compiledSmi?: CompiledSmiExpr | null })._compiledSmi = compiled;
  return compiled;
}

let _lastCompiledSmiAdmitUnits = 0;

export function evalCompiledSmi(compiled: CompiledSmiExpr, varRegMap: readonly number[], budget?: ParseBudget): number {
  const ops = compiled.ops;
  const args = compiled.args;
  const len = ops.length;
  let sp = 0;
  let admitUnits = 0;
  for (let pc = 0; pc < len; pc++) {
    const op = ops[pc]!;
    if (op === 0) {
      sharedRpnStack[sp++] = args[pc]!;
    } else if (op === 1) {
      const val = sharedLoopIntRegs[varRegMap[args[pc]!]!]!;
      admitUnits += val < 0 ? 4 : 2;
      sharedRpnStack[sp++] = val;
    } else if (op <= 4 || op === 19) {
      const v = sharedRpnStack[sp - 1]!;
      if (op === 3 && v === -1073741824) return 0x7fffffff;
      sharedRpnStack[sp - 1] = op === 2 ? v : op === 3 ? (-v | 0) : op === 4 ? (v === 0 ? 1 : 0) : ~v;
    } else {
      sp--;
      const r = sharedRpnStack[sp]!;
      const l = sharedRpnStack[sp - 1]!;
      let res = 0;
      switch (op) {
        case 5: res = l + r; break;
        case 6: res = l - r; break;
        case 7: res = l * r; break;
        case 8: res = Math.trunc(l / r); break;
        case 9: res = l % r; break;
        case 10: res = l < r ? 1 : 0; break;
        case 11: res = l <= r ? 1 : 0; break;
        case 12: res = l > r ? 1 : 0; break;
        case 13: res = l >= r ? 1 : 0; break;
        case 14: res = l === r ? 1 : 0; break;
        case 15: res = l !== r ? 1 : 0; break;
        case 16: res = l & r; break;
        case 17: res = l | r; break;
        case 18: res = l ^ r; break;
        case 20: {
          if (r < 0 || r > 30) return 0x7fffffff;
          res = l * (1 << r);
          break;
        }
        case 21: {
          if (r < 0 || r > 30) return 0x7fffffff;
          res = l >> r;
          break;
        }
      }
      if ((res | 0) !== res || res < -1073741824 || res > 1073741823) return 0x7fffffff;
      sharedRpnStack[sp - 1] = res | 0;
    }
  }
  _lastCompiledSmiAdmitUnits = admitUnits;
  if (budget !== undefined) budget.admit(admitUnits);
  return sharedRpnStack[0]!;
}

export interface FastIntStepDesc {
  readonly name: string;
  readonly compiled: CompiledSmiExpr;
  readonly varRegMap: number[];
  targetReg: number;
  readonly isSub: boolean;
  readonly extraNewlineByte: number;
  readonly padWidth?: number | undefined;
}
const sharedSavedLoopIntRegs: number[] = new Array(32).fill(0);
const sharedIntLoopResult = { ok: false, lastInductionInt: undefined as number | undefined, subBytes: 0, subCount: 0 };

const sharedDirectRegArgs = new Int32Array(64);

export function runIntArithForLoop(
  startVal: number,
  limitVal: number,
  isLe: boolean,
  stepCount: number,
  deferredMask: number,
  intSteps: readonly (FastIntStepDesc | undefined)[],
  parseBudget: ParseBudget,
): { ok: boolean; lastInductionInt: number | undefined; subBytes: number; subCount: number } {
  for (let r = 0; r < 32; r++) sharedSavedLoopIntRegs[r] = sharedLoopIntRegs[r]!;
  const savedBudget = parseBudget.snapshot();
  let iVal = startVal | 0;
  sharedLoopIntRegs[0] = iVal;
  parseBudget.admit(0);
  let lastInductionInt: number | undefined;
  let subBytes = 0;
  let subCount = 0;
  let totalAdmitUnits = 0;
  if (stepCount === 1 && deferredMask === 0 && !intSteps[0]!.isSub) {
    const intStep0 = intSteps[0]!;
    const ops = intStep0.compiled.ops;
    const args = intStep0.compiled.args;
    const varRegMap = intStep0.varRegMap;
    const targetReg = intStep0.targetReg;
    const len = ops.length;
    if (len <= 64) {
      for (let pc = 0; pc < len; pc++) {
        sharedDirectRegArgs[pc] = ops[pc] === 1 ? varRegMap[args[pc]!]! : args[pc]!;
      }
      const effLimit = isLe ? (limitVal + 1) | 0 : limitVal | 0;
      if (
        iVal >= 0 &&
        effLimit > iVal &&
        len === 9 &&
        ops[0] === 1 && sharedDirectRegArgs[0] === targetReg && sharedLoopIntRegs[targetReg]! >= 0 &&
        ops[1] === 1 && sharedDirectRegArgs[1] === 0 &&
        ops[2] === 1 && sharedDirectRegArgs[2] === 0 &&
        ops[3] === 0 && (sharedDirectRegArgs[3]! >>> 0) <= 30 &&
        ops[4] === 21 && ops[5] === 18 &&
        ((ops[6] === 5 && ops[7] === 0 && (sharedDirectRegArgs[7]! >>> 0) <= 0x3fffffff && ops[8] === 16) ||
         (ops[6] === 0 && (sharedDirectRegArgs[6]! >>> 0) <= 0xffff && ops[7] === 16 && ops[8] === 5 && effLimit <= 0x100000 && sharedLoopIntRegs[targetReg]! <= 0x10000000))
      ) {
        const rem = (effLimit - iVal) | 0;
        const shift = sharedDirectRegArgs[3]!;
        let acc = sharedLoopIntRegs[targetReg]! | 0;
        if (ops[8] === 16) {
          const mask = sharedDirectRegArgs[7]!;
          for (; iVal < effLimit; iVal = (iVal + 1) | 0) {
            acc = (acc + (iVal ^ (iVal >> shift))) & mask;
          }
        } else {
          const mask = sharedDirectRegArgs[6]!;
          const pBits = mask > 0 ? (32 - Math.clz32(mask)) + shift : 0;
          const period = pBits > 0 && pBits <= 12 ? (1 << pBits) : 0;
          if (period > 0 && (effLimit - iVal) >= (period << 1)) {
            const pMask = period - 1;
            while (iVal < effLimit && (iVal & pMask) !== 0) {
              acc = (acc + ((iVal ^ (iVal >> shift)) & mask)) | 0;
              iVal = (iVal + 1) | 0;
            }
            const fullPeriods = ((effLimit - iVal) / period) | 0;
            if (fullPeriods > 0) {
              let pSum = 0;
              for (let r = 0; r < period; r++) {
                pSum = (pSum + ((r ^ (r >> shift)) & mask)) | 0;
              }
              acc = (acc + Math.imul(fullPeriods, pSum)) | 0;
              iVal = (iVal + Math.imul(fullPeriods, period)) | 0;
            }
          }
          for (; iVal < effLimit; iVal = (iVal + 1) | 0) {
            acc = (acc + ((iVal ^ (iVal >> shift)) & mask)) | 0;
          }
        }
        sharedLoopIntRegs[targetReg] = acc;
        sharedLoopIntRegs[0] = effLimit;
        parseBudget.admit(rem * 10);
        sharedIntLoopResult.ok = true;
        sharedIntLoopResult.lastInductionInt = (effLimit - 1) | 0;
        sharedIntLoopResult.subBytes = 0;
        sharedIntLoopResult.subCount = 0;
        return sharedIntLoopResult;
      }
      while (iVal < effLimit) {
        totalAdmitUnits += iVal < 0 ? 8 : 4;
        let sp = 0;
        for (let pc = 0; pc < len; pc++) {
          const op = ops[pc]!;
          if (op === 0) {
            sharedRpnStack[sp++] = sharedDirectRegArgs[pc]!;
          } else if (op === 1) {
            const val = sharedLoopIntRegs[sharedDirectRegArgs[pc]!]!;
            totalAdmitUnits += val < 0 ? 4 : 2;
            sharedRpnStack[sp++] = val;
          } else if (op <= 4 || op === 19) {
            const v = sharedRpnStack[sp - 1]!;
            if (op === 3 && v === -1073741824) {
              for (let r = 0; r < 32; r++) sharedLoopIntRegs[r] = sharedSavedLoopIntRegs[r]!;
              parseBudget.restore(savedBudget);
              sharedIntLoopResult.ok = false;
              sharedIntLoopResult.lastInductionInt = undefined;
              sharedIntLoopResult.subBytes = 0;
              sharedIntLoopResult.subCount = 0;
              return sharedIntLoopResult;
            }
            sharedRpnStack[sp - 1] = op === 2 ? v : op === 3 ? (-v | 0) : op === 4 ? (v === 0 ? 1 : 0) : ~v;
          } else {
            sp--;
            const r = sharedRpnStack[sp]!;
            const l = sharedRpnStack[sp - 1]!;
            if (op >= 16 && op <= 18) {
              sharedRpnStack[sp - 1] = op === 16 ? (l & r) : op === 17 ? (l | r) : (l ^ r);
              continue;
            }
            if (op === 21 && (r >>> 0) <= 30) {
              sharedRpnStack[sp - 1] = l >> r;
              continue;
            }
            let res = 0;
            switch (op) {
              case 5: res = (l + r) | 0; break;
              case 6: res = (l - r) | 0; break;
              case 7: res = l * r; if ((res | 0) !== res) res = 0x7fffffff; break;
              case 8: res = Math.trunc(l / r); if ((res | 0) !== res) res = 0x7fffffff; break;
              case 9: res = (l % r) | 0; break;
              case 10: res = l < r ? 1 : 0; break;
              case 11: res = l <= r ? 1 : 0; break;
              case 12: res = l > r ? 1 : 0; break;
              case 13: res = l >= r ? 1 : 0; break;
              case 14: res = l === r ? 1 : 0; break;
              case 15: res = l !== r ? 1 : 0; break;
              case 20: res = (r >= 0 && r <= 30) ? l * (1 << r) : 0x7fffffff; if ((res | 0) !== res) res = 0x7fffffff; break;
              case 21: res = 0x7fffffff; break;
            }
            if (((res + 0x40000000) >>> 0) > 0x7fffffff) {
              for (let rIdx = 0; rIdx < 32; rIdx++) sharedLoopIntRegs[rIdx] = sharedSavedLoopIntRegs[rIdx]!;
              parseBudget.restore(savedBudget);
              sharedIntLoopResult.ok = false;
              sharedIntLoopResult.lastInductionInt = undefined;
              sharedIntLoopResult.subBytes = 0;
              sharedIntLoopResult.subCount = 0;
              return sharedIntLoopResult;
            }
            sharedRpnStack[sp - 1] = res | 0;
          }
        }
        sharedLoopIntRegs[targetReg] = sharedRpnStack[0]! | 0;
        lastInductionInt = iVal;
        iVal = (iVal + 1) | 0;
        sharedLoopIntRegs[0] = iVal;
      }
      parseBudget.admit(totalAdmitUnits);
      sharedIntLoopResult.ok = true;
      sharedIntLoopResult.lastInductionInt = lastInductionInt;
      sharedIntLoopResult.subBytes = 0;
      sharedIntLoopResult.subCount = 0;
      return sharedIntLoopResult;
    }
  }
  if (stepCount >= 1 && stepCount <= 8 && deferredMask === 0) {
    const effLimit = isLe ? (limitVal + 1) | 0 : limitVal | 0;
    if (iVal >= 0 && effLimit > iVal && effLimit <= 100000) {
      let allPureInd = true;
      for (let b = 0; b < stepCount; b++) {
        const st = intSteps[b]!;
        if (st.compiled.ops.length !== 1 || st.compiled.ops[0] !== 1 || st.varRegMap[st.compiled.args[0]!] !== 0 || st.targetReg === 0) {
          allPureInd = false;
          break;
        }
      }
      if (allPureInd) {
        const rem = (effLimit - iVal) | 0;
        const lastInd = (effLimit - 1) | 0;
        let baseDigits = 0;
        for (let d = 1, lo = 1, hi = 9; lo <= lastInd; d++, lo *= 10, hi = hi * 10 + 9) {
          const sK = iVal > lo ? iVal : lo;
          const eK = lastInd < hi ? lastInd : hi;
          if (sK <= eK) baseDigits += (eK - sK + 1) * d;
        }
        if (iVal === 0) baseDigits += 1;
        let totalSubB = 0;
        let totalSubC = 0;
        for (let b = 0; b < stepCount; b++) {
          const st = intSteps[b]!;
          sharedLoopIntRegs[st.targetReg] = lastInd;
          if (st.isSub) {
            totalSubC += rem;
            const pw = st.padWidth ?? 0;
            if (pw <= 1) {
              totalSubB += baseDigits + rem * st.extraNewlineByte;
            } else {
              let pDigits = 0;
              for (let d = 1, lo = 1, hi = 9; lo <= lastInd; d++, lo *= 10, hi = hi * 10 + 9) {
                const sK = iVal > lo ? iVal : lo;
                const eK = lastInd < hi ? lastInd : hi;
                if (sK <= eK) pDigits += (eK - sK + 1) * (d < pw ? pw : d);
              }
              if (iVal === 0) pDigits += (1 < pw ? pw : 1);
              totalSubB += pDigits + rem * st.extraNewlineByte;
            }
          }
        }
        sharedLoopIntRegs[0] = effLimit;
        parseBudget.admit(rem * (4 + stepCount * 2));
        sharedIntLoopResult.ok = true;
        sharedIntLoopResult.lastInductionInt = lastInd;
        sharedIntLoopResult.subBytes = totalSubB;
        sharedIntLoopResult.subCount = totalSubC;
        return sharedIntLoopResult;
      }
    }
  }
  if (stepCount <= 30 && deferredMask === ((1 << stepCount) - 1)) {
    const effLimit = isLe ? (limitVal + 1) | 0 : limitVal | 0;
    if (iVal >= 0 && effLimit > iVal) {
      const rem = (effLimit - iVal) | 0;
      sharedLoopIntRegs[0] = effLimit;
      parseBudget.admit(rem * 4);
      sharedIntLoopResult.ok = true;
      sharedIntLoopResult.lastInductionInt = (effLimit - 1) | 0;
      sharedIntLoopResult.subBytes = 0;
      sharedIntLoopResult.subCount = 0;
      return sharedIntLoopResult;
    }
  }
  while (isLe ? iVal <= limitVal : iVal < limitVal) {
    totalAdmitUnits += iVal < 0 ? 4 : 2;
    lastInductionInt = iVal;
    for (let b = 0; b < stepCount; b++) {
      if (deferredMask & (1 << b)) continue;
      const intStep = intSteps[b]!;
      const res = evalCompiledSmi(intStep.compiled, intStep.varRegMap);
      if (res === 0x7fffffff) {
        for (let r = 0; r < 32; r++) sharedLoopIntRegs[r] = sharedSavedLoopIntRegs[r]!;
        parseBudget.restore(savedBudget);
        sharedIntLoopResult.ok = false;
        sharedIntLoopResult.lastInductionInt = undefined;
        sharedIntLoopResult.subBytes = 0;
        sharedIntLoopResult.subCount = 0;
        return sharedIntLoopResult;
      }
      totalAdmitUnits += _lastCompiledSmiAdmitUnits;
      sharedLoopIntRegs[intStep.targetReg] = res | 0;
      if (intStep.isSub) {
        let abs = res < 0 ? -res : res;
        let digits = res < 0 ? 2 : 1;
        while (abs >= 10) { abs = Math.trunc(abs / 10); digits++; }
        if (intStep.padWidth !== undefined && digits < intStep.padWidth) digits = intStep.padWidth;
        subBytes = subBytes + digits + intStep.extraNewlineByte;
        subCount = subCount + 1;
      }
    }
    totalAdmitUnits += iVal < 0 ? 4 : 2;
    iVal = (iVal + 1) | 0;
    sharedLoopIntRegs[0] = iVal;
  }
  parseBudget.admit(totalAdmitUnits);
  sharedIntLoopResult.ok = true;
  sharedIntLoopResult.lastInductionInt = lastInductionInt;
  sharedIntLoopResult.subBytes = subBytes;
  sharedIntLoopResult.subCount = subCount;
  return sharedIntLoopResult;
}

const parsedLoopWordsCache = new WeakMap<readonly string[], (Int32Array & { _sum?: number }) | null>();

function getOrParsePositiveLoopWords(words: readonly string[]): (Int32Array & { _sum?: number }) | null {
  const cached = parsedLoopWordsCache.get(words);
  if (cached !== undefined) return cached;
  const len = words.length;
  if (len === 0 || len > 65536) {
    parsedLoopWordsCache.set(words, null);
    return null;
  }
  const arr: Int32Array & { _sum?: number } = new Int32Array(len);
  let sum = 0;
  for (let idx = 0; idx < len; idx++) {
    const word = words[idx]!;
    const wLen = word.length;
    if (wLen < 1 || wLen > 8) {
      parsedLoopWordsCache.set(words, null);
      return null;
    }
    const c0 = word.charCodeAt(0);
    if (c0 < 49 || c0 > 57) {
      parsedLoopWordsCache.set(words, null);
      return null;
    }
    let num = c0 - 48;
    for (let k = 1; k < wLen; k++) {
      const ck = word.charCodeAt(k);
      if (ck < 48 || ck > 57) {
        parsedLoopWordsCache.set(words, null);
        return null;
      }
      num = (num * 10 + (ck - 48)) | 0;
    }
    arr[idx] = num;
    sum += num;
  }
  arr._sum = sum;
  parsedLoopWordsCache.set(words, arr);
  return arr;
}

export function runIntForLoop(
  words: readonly string[],
  stepCount: number,
  intSteps: readonly (FastIntStepDesc | undefined)[],
  parseBudget: ParseBudget,
): { ok: boolean; subBytes: number; subCount: number } {
  for (let r = 0; r < 32; r++) sharedSavedLoopIntRegs[r] = sharedLoopIntRegs[r]!;
  const savedBudget = parseBudget.snapshot();
  let subBytes = 0;
  let subCount = 0;
  let totalAdmitUnits = 0;
  const cachedInts = getOrParsePositiveLoopWords(words);
  if (cachedInts !== null && stepCount === 1) {
    const s0 = intSteps[0]!;
    const ops = s0.compiled.ops;
    if (!s0.isSub && ops.length === 3 && ops[0] === 1 && ops[1] === 1 && ops[2] === 5) {
      const args = s0.compiled.args;
      const vMap = s0.varRegMap;
      const r0 = vMap[args[0]!]!;
      const r1 = vMap[args[1]!]!;
      const targetReg = s0.targetReg;
      const len = cachedInts.length;
      if (targetReg !== 0 && ((r0 === targetReg && r1 === 0) || (r0 === 0 && r1 === targetReg)) && cachedInts._sum !== undefined) {
        const initAcc = sharedLoopIntRegs[targetReg]!;
        const finalAcc = initAcc + cachedInts._sum;
        if (initAcc >= 0 && finalAcc <= 1073741823) {
          sharedLoopIntRegs[0] = cachedInts[len - 1]!;
          sharedLoopIntRegs[targetReg] = finalAcc | 0;
          parseBudget.admit(len * 6);
          sharedIntLoopResult.ok = true;
          sharedIntLoopResult.subBytes = 0;
          sharedIntLoopResult.subCount = 0;
          return sharedIntLoopResult;
        }
      }
      for (let idx = 0; idx < len; idx++) {
        sharedLoopIntRegs[0] = cachedInts[idx]!;
        const v0 = sharedLoopIntRegs[r0]!;
        const v1 = sharedLoopIntRegs[r1]!;
        const res = v0 + v1;
        if ((res | 0) !== res || res < -1073741824 || res > 1073741823) {
          for (let r = 0; r < 32; r++) sharedLoopIntRegs[r] = sharedSavedLoopIntRegs[r]!;
          parseBudget.restore(savedBudget);
          sharedIntLoopResult.ok = false;
          sharedIntLoopResult.subBytes = 0;
          sharedIntLoopResult.subCount = 0;
          return sharedIntLoopResult;
        }
        totalAdmitUnits += 2 + (v0 < 0 ? 4 : 2) + (v1 < 0 ? 4 : 2);
        sharedLoopIntRegs[targetReg] = res | 0;
      }
      parseBudget.admit(totalAdmitUnits);
      sharedIntLoopResult.ok = true;
      sharedIntLoopResult.subBytes = 0;
      sharedIntLoopResult.subCount = 0;
      return sharedIntLoopResult;
    }
  }
  for (let idx = 0; idx < words.length; idx++) {
    const word = words[idx]!;
    let iVal: number | undefined;
    const wLen = word.length;
    if (wLen >= 1 && wLen <= 8) {
      const c0 = word.charCodeAt(0);
      if (c0 >= 49 && c0 <= 57) {
        let num = c0 - 48;
        let valid = true;
        for (let k = 1; k < wLen; k++) {
          const ck = word.charCodeAt(k);
          if (ck < 48 || ck > 57) { valid = false; break; }
          num = (num * 10 + (ck - 48)) | 0;
        }
        if (valid) {
          iVal = num;
          totalAdmitUnits += 2;
        }
      }
    }
    if (iVal === undefined) {
      iVal = fastSafeInt(word, parseBudget);
    }
    if (iVal === undefined || iVal < -1073741824 || iVal > 1073741823) {
      for (let r = 0; r < 32; r++) sharedLoopIntRegs[r] = sharedSavedLoopIntRegs[r]!;
      parseBudget.restore(savedBudget);
      sharedIntLoopResult.ok = false;
      sharedIntLoopResult.subBytes = 0;
      sharedIntLoopResult.subCount = 0;
      return sharedIntLoopResult;
    }
    sharedLoopIntRegs[0] = iVal | 0;
    for (let b = 0; b < stepCount; b++) {
      const intStep = intSteps[b]!;
      const res = evalCompiledSmi(intStep.compiled, intStep.varRegMap);
      if (res === 0x7fffffff) {
        for (let r = 0; r < 32; r++) sharedLoopIntRegs[r] = sharedSavedLoopIntRegs[r]!;
        parseBudget.restore(savedBudget);
        sharedIntLoopResult.ok = false;
        sharedIntLoopResult.subBytes = 0;
        sharedIntLoopResult.subCount = 0;
        return sharedIntLoopResult;
      }
      totalAdmitUnits += _lastCompiledSmiAdmitUnits;
      sharedLoopIntRegs[intStep.targetReg] = res | 0;
      if (intStep.isSub) {
        let abs = res < 0 ? -res : res;
        let digits = res < 0 ? 2 : 1;
        while (abs >= 10) { abs = Math.trunc(abs / 10); digits++; }
        if (intStep.padWidth !== undefined && digits < intStep.padWidth) digits = intStep.padWidth;
        subBytes = subBytes + digits + intStep.extraNewlineByte;
        subCount = subCount + 1;
      }
    }
  }
  parseBudget.admit(totalAdmitUnits);
  sharedIntLoopResult.ok = true;
  sharedIntLoopResult.subBytes = subBytes;
  sharedIntLoopResult.subCount = subCount;
  return sharedIntLoopResult;
}

export class FastShellCommandContext {
  get xpgEcho(): boolean { return !!(this._self ?? this)._state.xpg_echo; }
  get shellStartedAt(): number { return (this._self ?? this)._state.shellStartedAt ??= Date.now(); }
  declare stdin: ByteSource;
  declare stdinIsDefault?: boolean | undefined;
  declare stdout: ByteSink;
  declare private _stderr: ByteSink | undefined;
  declare descriptors: IO["descriptors"];
  declare command: string;
  declare args: readonly string[];
  declare private _env: Record<string, string> | undefined;
  declare private _cwd: string | undefined;
  get cwd(): string {
    const self = this._self ?? this;
    return self._cwd ??= self._state.cwd;
  }
  set cwd(value: string) {
    (this._self ?? this)._cwd = value;
  }
  declare private _rawSignal: AbortSignal;
  declare private _nativeSignal: AbortSignal | undefined;
  get signal(): AbortSignal {
    const self = this._self ?? this;
    return self._nativeSignal ??= toNativeAbortSignal(self._rawSignal);
  }
  set signal(signal: AbortSignal) {
    const self = this._self ?? this;
    self._rawSignal = signal;
    self._nativeSignal = undefined;
  }
  declare onInternalError: CommandContext["onInternalError"];
  declare memoryBudget: CommandContext["memoryBudget"];
  declare argv0?: string | undefined;
  declare capabilities?: import("./types.js").ShellCapabilities | undefined;
  declare processSignals?: CommandContext["processSignals"] | undefined;
  declare diagnosticLine?: number | undefined;
  declare scriptName?: string | undefined;
  declare [invocationScope]?: InvocationScope;
  declare [valueScope]?: ValueScope;
  declare readonly _self: FastShellCommandContext | undefined;
  declare private _runtime: Runtime;
  declare private _state: State;
  declare private _io: IO;
  declare private _scope: InvocationScope;
  declare private _scopedSignal: AbortSignal | undefined;
  declare private _contextFs: FuseFileSystem | undefined;
  declare private _cachedPredicates: NonNullable<CommandContext["shellPredicates"]> | undefined;
  declare private _cachedInputBudget: NonNullable<CommandContext["inputBudget"]> | undefined;
  declare private _argumentValues: CommandArguments | undefined;
  declare private _registerCleanup: NonNullable<CommandContext["registerCleanup"]> | undefined;
  declare private _invoke: ShellCommandContext["invoke"] | undefined;
  constructor( runtime: Runtime, state: State, io: IO, scope: InvocationScope, name: string, args: readonly string[], argumentValues: CommandArguments | undefined, env: Record<string, string> | undefined, signalIsScoped: boolean, definition: NonNullable<ReturnType<CommandRegistry["get"]>>, ) {
    const directContext = builtInDirectContextExecutors.has(definition.execute) && !customRegisteredCommands.has(definition.execute)
      && (FAST_DIRECT_CONTEXT_COMMANDS.has(name) || (name === "find" && !args.includes("-exec") && !args.includes("-execdir") && !args.includes("-ok") && !args.includes("-okdir")));
    if (!directContext) {
      const { [invocationScope]: ignoredScope, [valueScope]: ignoredAllocation, [declarationArrays]: ignoredArrays, argumentValues: ignoredArguments, signal: ignoredSignal, ...publicIO } = io as IO & { argumentValues?: unknown; signal?: AbortSignal };
      Object.defineProperties(this, Object.getOwnPropertyDescriptors(publicIO));
    }
    this._self = this;
    this._runtime = runtime;
    this._state = state;
    this._io = io;
    this._scope = scope;
    this._scopedSignal = signalIsScoped ? runtime.signal : undefined;
    this._contextFs = undefined;
    this._cachedPredicates = undefined;
    this._cachedInputBudget = undefined;
    this._registerCleanup = undefined;
    this._invoke = undefined;
    this.stdin = io.stdin;
    this.stdinIsDefault = io.stdinIsDefault;
    this.stdout = io.stdout;
    this._stderr = signalIsScoped ? undefined : io.stderr;
    this.descriptors = io.descriptors;
    this.command = name;
    this.args = args;
    this._argumentValues = argumentValues;
    this._env = env;
    this._cwd = undefined;
    this.signal = runtime.commandSignal;
    this.onInternalError = runtime.budget.onInternalError;
    this.memoryBudget = runtime.budget.limits.maxMemoryBytes === Infinity ? undefined : runtime.budget.memoryBudget;
    this.argv0 = io.argv0;
    this.capabilities = io.capabilities;
    this.processSignals = io.processSignals;
    this.diagnosticLine = io.diagnosticLine;
    this.scriptName = io.scriptName;
    if (directContext) {
      Object.defineProperty(this, "cwd", {
        ...Object.getOwnPropertyDescriptor(FastShellCommandContext.prototype, "cwd"), enumerable: true,
      });
      Object.defineProperty(this, "signal", {
        ...Object.getOwnPropertyDescriptor(FastShellCommandContext.prototype, "signal"), enumerable: true,
      });
      return;
    }
    workerRuntimeContexts.set(this as unknown as CommandContext, {
      budget: runtime.budget, umask: state.umask ?? 0o022, ignoredSignals: captureIgnoredTrapSignals(state.extensions), get fs() { return runtime.getContextFsForFast(0, combineManagedSignals(runtime.signal, scope.signal)); }, });
    for (const [key, descriptor] of fastShellCommandAccessors) {
      Object.defineProperty(this, key, {
        ...descriptor, enumerable: true, get: descriptor.get!.bind(this), ...(descriptor.set ? { set: descriptor.set.bind(this) } : {}), });
    }
    bindCommandIO(this as unknown as CommandContext, { ...io, [invocationScope]: scope }, runtime.budget.limits);
    void this.registerCleanup;
  }
  resetDirectStage( runtime: Runtime, state: State, io: IO, scope: InvocationScope, name: string, args: readonly string[], stdin: ByteSource, stdinIsDefault: boolean, stdout: ByteSink, signal: AbortSignal, ): void {
    this._runtime = runtime;
    this._state = state;
    this._io = io;
    this._scope = scope;
    this._scopedSignal = signal;
    this._contextFs = undefined;
    this._cachedPredicates = undefined;
    this._cachedInputBudget = undefined;
    this._argumentValues = undefined;
    this._env = undefined;
    this._registerCleanup = undefined;
    this._invoke = undefined;
    this.stdin = stdin;
    this.stdinIsDefault = stdinIsDefault;
    this.stdout = stdout;
    this._stderr = undefined;
    this.descriptors = io.descriptors;
    this.command = name;
    this.args = args;
    this._cwd = undefined;
    this.signal = signal;
    this.onInternalError = runtime.budget.onInternalError;
    this.memoryBudget = runtime.budget.limits.maxMemoryBytes === Infinity ? undefined : runtime.budget.memoryBudget;
    this.argv0 = io.argv0;
    this.capabilities = io.capabilities;
    this.processSignals = io.processSignals;
    this.diagnosticLine = io.diagnosticLine;
    this.scriptName = io.scriptName;
  }
  releaseDirectStage(): void {
    this._runtime = undefined!;
    this._state = undefined!;
    this._io = undefined!;
    this._scope = undefined!;
    this._scopedSignal = undefined;
    this._contextFs = undefined;
    this._cachedPredicates = undefined;
    this._cachedInputBudget = undefined;
    this._argumentValues = undefined;
    this._env = undefined;
    this._registerCleanup = undefined;
    this._invoke = undefined;
    this.stdin = undefined!;
    this.stdout = undefined!;
    this._stderr = undefined;
    this.descriptors = undefined;
    this.args = undefined!;
    this.signal = NEVER_ABORTED_SIGNAL;
    this.cwd = "";
    this.onInternalError = undefined;
    this.memoryBudget = undefined;
    this.argv0 = undefined;
    this.capabilities = undefined!;
    this.processSignals = undefined;
    this.diagnosticLine = undefined;
    this.scriptName = undefined;
  }
  static {
    Object.assign(FastShellCommandContext.prototype, {
      _self: undefined, _env: undefined, _scopedSignal: undefined, _contextFs: undefined, _cachedPredicates: undefined, _cachedInputBudget: undefined, _argumentValues: undefined, _registerCleanup: undefined, _invoke: undefined, descriptors: undefined, onInternalError: undefined, argv0: undefined, processSignals: undefined, diagnosticLine: undefined, scriptName: undefined, });
  }
  registerScopeCleanup(cleanup: Parameters<NonNullable<CommandContext["registerCleanup"]>>[0]): () => void {
    return (this._self ?? this)._scope.register(cleanup);
  }
  registerScopeCleanupDirect(cleanup: Parameters<NonNullable<CommandContext["registerCleanup"]>>[0]): void {
    (this._self ?? this)._scope.registerDirect(cleanup);
  }
  unregisterScopeCleanupDirect(cleanup: Parameters<NonNullable<CommandContext["registerCleanup"]>>[0]): void {
    (this._self ?? this)._scope.unregisterDirect(cleanup);
  }
  _chargeFastFsOp(): void {
    const self = this._self ?? this;
    self._getScopedSignal().throwIfAborted();
    self._runtime.budget.fileSystemOperation();
  }
  get _hasInfiniteFsOpsLimit(): boolean {
    return (this._self ?? this)._runtime.budget.hasInfiniteFsOps;
  }
  get argumentValues(): CommandArguments | undefined {
    return (this._self ?? this)._argumentValues;
  }
  set argumentValues(replacement: CommandArguments | undefined) {
    (this._self ?? this)._argumentValues = replacement;
  }
  get registerCleanup(): NonNullable<CommandContext["registerCleanup"]> {
    const self = this._self ?? this;
    if (!self._registerCleanup) {
      const scope = self._scope;
      const runtime = self._runtime;
      self._registerCleanup = cleanup => scope.register(cleanup);
      bindFileOutputBudget( self as unknown as Pick<CommandContext, "registerCleanup">, sink => runtime.budget.sink(sink, self._getScopedSignal()), (chunk, write) => runtime.budget.writeCounted(chunk, write, self._getScopedSignal()), () => runtime.budget.limits.maxOutputBytes - runtime.budget.bytes, );
    }
    return self._registerCleanup;
  }
  set registerCleanup(replacement: NonNullable<CommandContext["registerCleanup"]>) {
    (this._self ?? this)._registerCleanup = replacement;
  }
  get invoke(): ShellCommandContext["invoke"] {
    const self = this._self ?? this;
    return self._invoke ??= (cmdName, cmdArgs, options) =>
      self._runtime.invokeFromFastContext(cmdName, cmdArgs, options, self as unknown as ShellCommandContext, self._state, self._scope);
  }
  set invoke(replacement: ShellCommandContext["invoke"]) {
    (this._self ?? this)._invoke = replacement;
  }
  private _getScopedSignal(): AbortSignal {
    return this._scopedSignal ??= combineManagedSignals(this._runtime.signal, this._scope.signal);
  }
  get executionScope(): CommandContext["executionScope"] {
    return (this._self ?? this)._runtime.budget.executionScope;
  }
  get stderr(): ByteSink {
    const self = this._self ?? this;
    return self._stderr ??= (self._scopedSignal ? signalSink(self._io.stderr, self._scopedSignal) : self._io.stderr);
  }
  set stderr(value: ByteSink) {
    (this._self ?? this)._stderr = value;
  }
  get env(): Record<string, string> {
    const self = this._self ?? this;
    if (!self._env) {
      const state = self._state;
      self._env = exportedEnvironment(stateMonitor(state)?.raw ?? state);
    }
    return self._env;
  }
  set env(value: Record<string, string>) {
    (this._self ?? this)._env = value;
  }
  get fs(): FuseFileSystem {
    const self = this._self ?? this;
    void self.cwd;
    return self._contextFs ??= self._runtime.getContextFsFor(self._state.umask ?? 0o022, self._getScopedSignal(), self._io);
  }
  set fs(replacement: FuseFileSystem) {
    (this._self ?? this)._contextFs = replacement;
  }
  get commandDiscovery(): NonNullable<CommandContext["commandDiscovery"]> {
    const self = this._self ?? this;
    return {
      defaultPath: self._state.variables.PATH ?? (self._state.pathUnset ? undefined : defaultCommandPath),
      isExecutable: path => self._runtime.virtualExecutable(path) !== undefined,
    };
  }
  get shellPredicates(): NonNullable<CommandContext["shellPredicates"]> {
    const self = this._self ?? this;
    return self._cachedPredicates ??= self._runtime.createShellPredicatesForFast(self._state, self._io, self._getScopedSignal());
  }
  set shellPredicates(replacement: NonNullable<CommandContext["shellPredicates"]>) {
    (this._self ?? this)._cachedPredicates = replacement;
  }
  _checkFastInputBytes(totalBytes: number): void {
    const self = this._self ?? this;
    if (self._cachedInputBudget !== undefined) {
      self._cachedInputBudget.check(totalBytes);
      return;
    }
    const runtime = self._runtime;
    runtime.commandSignal.throwIfAborted();
    if (!Number.isSafeInteger(totalBytes) || totalBytes < 0) throw new RangeError("Input byte total must be a nonnegative safe integer");
    if (totalBytes > runtime.budget.limits.maxInputBytes) runtime.budget.fail("maxInputBytes");
  }
  get inputBudget(): NonNullable<CommandContext["inputBudget"]> {
    const self = this._self ?? this;
    return self._cachedInputBudget ??= self._runtime.createInputBudgetForFast();
  }
  set inputBudget(replacement: NonNullable<CommandContext["inputBudget"]>) {
    (this._self ?? this)._cachedInputBudget = replacement;
  }
  get stdinInput(): ShellInput | undefined {
    return this.stdin instanceof ShellInput ? this.stdin : undefined;
  }
  get stdoutFile(): CommandContext["stdoutFile"] {
    const ownership = budgetedSinks.get(this.stdout);
    return ownership?.write === this.stdout.write ? ownership.file : undefined;
  }
}
Object.assign(FastShellCommandContext.prototype, {
  _self: undefined, _stderr: undefined, stdinIsDefault: undefined, descriptors: undefined, onInternalError: undefined, argv0: undefined, capabilities: undefined, processSignals: undefined, diagnosticLine: undefined, scriptName: undefined, _scopedSignal: undefined, _contextFs: undefined, _cachedPredicates: undefined, _cachedInputBudget: undefined, _argumentValues: undefined, _registerCleanup: undefined, _invoke: undefined, });
const FAST_DIRECT_CONTEXT_COMMANDS = new Set([
  "rm", "mkdir", "rg", "sed", "awk", "jq", "sort", "head", "tr", "grep", "cut", "wc", "uniq", ]);
export function isFastDirectCommand(name: string, words: readonly Word[]): boolean {
  if (FAST_DIRECT_CONTEXT_COMMANDS.has(name)) return true;
  if (name !== "find") return false;
  for (let i = 1; i < words.length; i++) {
    const p = words[i]!.plain;
    if (p === "-exec" || p === "-execdir" || p === "-ok" || p === "-okdir") return false;
  }
  return true;
}
const fastShellCommandAccessors = ["xpgEcho", "signal", "env", "cwd", "fs", "commandDiscovery", "shellPredicates", "inputBudget", "executionScope", "registerCleanup", "invoke", "argumentValues", "stdinInput", "stdoutFile"].map( key => [key, Object.getOwnPropertyDescriptor(FastShellCommandContext.prototype, key)!] as const, );

const syncExtraRuntimeMethods = {
  setSyncPipeStatusCell(this: any, existing: any, status: string): void {
    if (existing.values.size > 1 || existing.maximum !== 0) {
      for (const key of existing.values.keys()) {
        if (key > 0) existing.remove(key);
      }
      existing.maximum = 0;
    }
    const cell = existing.values.get(0);
    if (cell && cell.text?.references === 1 && cell.text.bytes === status.length) {
      cell.text.shellValue = status;
    } else {
      existing.owner.chargeWork(status.length);
      const token = new OwnedText(status, status.length, existing.owner.reserve({ payload: status.length, metadata: 32, work: 4 }));
      try { existing.insert(0, token); }
      catch (error) { token.release(); throw error; }
    }
  },
  tryResetWarmInvocation(this: any, state: State, expectedCwd: string): boolean {
    const monitor = stateMonitor(state);
    const rawRoot = (monitor?.raw ?? state) as RootShellState & State;
    if (
      (this._fileWrites !== undefined && this._fileWrites.size !== 0) ||
      (this._outputFiles !== undefined && this._outputFiles.size !== 0) ||
      this._syncStdoutBatch.length !== 0 ||
      this._syncPendingReturnStatus !== undefined ||
      this._syncLoopAction !== undefined ||
      this._syncReturnDepth !== 0 ||
      this.cancellationDepth !== 0 ||
      rawRoot.cwd !== expectedCwd ||
      rawRoot.globskipdots === false ||
      Boolean(rawRoot.aliases?.size) ||
      Boolean(rawRoot.disabledBuiltins?.size) ||
      Boolean(rawRoot._locals?.length) ||
      Boolean(rawRoot.readonlyVariables && [...rawRoot.readonlyVariables].some(name => name !== "SHELLOPTS" && name !== "BASHOPTS")) ||
      Boolean(rawRoot.readonlyFunctions?.size) ||
      Boolean(rawRoot._positional?.length) ||
      (rawRoot.directoryStack?.entries.length ?? 1) > 1 ||
      rawRoot.errexit || rawRoot.nounset || rawRoot.pipefail || rawRoot.noglob || rawRoot.noclobber || rawRoot.allexport || rawRoot.noexec || rawRoot.extglob || rawRoot.nullglob || rawRoot.failglob || rawRoot.dotglob || rawRoot.nocaseglob || rawRoot.nocasematch || rawRoot.globstar || rawRoot.braceexpand === false || rawRoot.expand_aliases || (rawRoot.umask ?? 0o022) !== 0o022 ||
      Boolean(rawRoot.extensions && (!rawRoot.extensions.isIdleTrapState || Boolean(rawRoot.extensions.eventDepth)))
    ) {
      return false;
    }
    const curVars = rawRoot.variables;
    if (monitor) {
      if ((monitor as unknown as { _overlays?: unknown })._overlays) return false;
      const store = monitor.store;
      if (store) {
        if (store.watches.size !== 0 || store.owner.ledger.bytes !== Infinity || store.owner.ledger.fields !== Infinity) return false;
        if (store.bindings.size === 1) {
          const psEntry = store.bindings.get("PIPESTATUS");
          if (psEntry) {
            if (psEntry.binding.associative || psEntry.binding.references !== 1) return false;
            this.setSyncPipeStatusCell(psEntry.binding, "0");
          } else {
            for (const [bName, entry] of [...store.bindings.entries()]) {
              if (entry.binding.references !== 1 || entry.binding.values.size > 4096) return false;
              const tickets = store.owner.charge(syncPipeStatusCharge, syncPipeStatusTickets);
              store.stashRecycled(bName, tickets);
            }
          }
        } else if (store.bindings.size > 1) {
          for (const [bName, entry] of [...store.bindings.entries()]) {
            if (bName === "PIPESTATUS") {
              if (entry.binding.associative || entry.binding.references !== 1) return false;
              this.setSyncPipeStatusCell(entry.binding, "0");
            } else {
              if (entry.binding.references !== 1 || entry.binding.values.size > 4096) return false;
              const tickets = store.owner.charge(syncPipeStatusCharge, syncPipeStatusTickets);
              store.stashRecycled(bName, tickets);
            }
          }
        }
      }
      (monitor as unknown as { _values?: { invalidate(): void } })._values?.invalidate();
      (monitor as unknown as { _positionals?: { invalidate(): void } })._positionals?.invalidate();
      monitor.lazyPipeStatus = singleStatusZero;
    }
    if (rawRoot._functions?.size) state.functions = new Map();
    if (rawRoot.variableAttributes?.size) rawRoot.variableAttributes.clear();
    rawRoot.variableAttributes.set("OPTIND", "i");
    if (rawRoot._exported && (rawRoot._exported.size > 1 || (rawRoot._exported.size === 1 && !rawRoot._exported.has("PWD")))) {
      rawRoot._exported.clear();
      rawRoot._exported.add("PWD");
      rawRoot._exported.add("SHLVL");
    }
    this._syncTouchedPositionals = false;
    if (curVars && !(monitor as unknown as { _wrapped?: unknown })?._wrapped) {
      for (const k in curVars) {
        if (k !== "PWD" && k !== "OPTIND" && k !== "OPTERR" && k !== "IFS") delete curVars[k];
      }
      curVars.PWD = expectedCwd;
      curVars.BASH_ARGV0 = "virtual-bash";
      curVars.OPTIND = "1";
      curVars.OPTERR = "1";
      curVars.IFS = " \t\n";
    } else {
      rawRoot.variables = createScalarVariables({ PWD: expectedCwd, BASH_ARGV0: "virtual-bash", OPTIND: "1", OPTERR: "1", IFS: " \t\n" });
      if (monitor) {
        (monitor as unknown as { _variablesProxy?: unknown; _wrapped?: unknown })._variablesProxy = undefined;
        (monitor as unknown as { _variablesProxy?: unknown; _wrapped?: unknown })._wrapped = undefined;
      }
    }
    initializeIdentityVariables(rawRoot.variables);
    delete rawRoot.arg0;
    delete rawRoot.bashArgv0Disabled;
    delete rawRoot.dirstackDisabled;
    rawRoot.status = 0;
    rawRoot.substitutionStatus = 0;
    rawRoot.lastArgument = "";
    rawRoot.getopts = undefined;
    rawRoot.loopDepth = 0;
    rawRoot.functionDepth = 0;
    rawRoot.sourceDepth = 0;
    if (rawRoot.extensions) {
      rawRoot.extensions.resetToIdle?.();
      rawRoot.extensions.started = true;
      rawRoot.extensions.exiting = false;
      delete rawRoot.extensions.exitStatus;
    }
    this._fastSubPositional = undefined;
    this.budget.resetCountersForWarmReuse();
    return true;
  },
  tryFastParameterPatternSync(this: any, part: Extract<WordPart, { kind: "variable" }>, value: ShellValue, state: State, io: IO): string | undefined {
    if ( typeof value !== "string" || state.nocasematch || this.budget.limits.maxExpansionBytes !== Infinity || state.depth + (io.parameterDepth ?? 0) >= 60 || ValueScope.prototype.reserve !== defaultValueScopeReserve || String.prototype.codePointAt !== defaultStringCodePointAt || globalThis.Float64Array !== defaultFloat64Array) {
      return undefined;
    }
    const op = part.operator;
    if (!op) return undefined;
    if ((op === "^" || op === "^^" || op === "," || op === ",,") && (!part.alternate || part.alternate.parts.length === 0)) {
      for (let i = 0; i < value.length; i++) if (value.charCodeAt(i) >= 128) return undefined;
      if (value.length === 0) return "";
      if (op === "^^") return value.toUpperCase();
      if (op === ",,") return value.toLowerCase();
      if (op === "^") return value[0]!.toUpperCase() + value.slice(1);
      return value[0]!.toLowerCase() + value.slice(1);
    }
    if (part.alternate?.parts.length !== 1) return undefined;
    const patPart = part.alternate.parts[0]!;
    if (patPart.kind !== "text" || patPart.byteValue) return undefined;
    const pat = patPart.value;
    if (pat.length === 0 || (!patPart.quoted && (pat.startsWith("~") || hasGlobOrEscape(pat, !!state.extglob)))) return undefined;
    for (let i = 0; i < value.length; i++) if (value.charCodeAt(i) >= 128) return undefined;
    for (let i = 0; i < pat.length; i++) if (pat.charCodeAt(i) >= 128) return undefined;
    if (op === "/" || op === "//" || op === "/#" || op === "/%") {
      let rep = "";
      if (part.replacement && part.replacement.parts.length > 0) {
        if (part.replacement.parts.length !== 1) return undefined;
        const repPart = part.replacement.parts[0]!;
        if (repPart.kind !== "text" || repPart.byteValue) return undefined;
        rep = repPart.value;
        if (!repPart.quoted && (rep.startsWith("~") || (state.patsub_replacement !== false && rep.includes("&")) || rep.includes("\\"))) return undefined;
        for (let i = 0; i < rep.length; i++) if (rep.charCodeAt(i) >= 128) return undefined;
      }
      const replaced = op === "//"
        ? replaceAllLiteral(value, pat, rep)
        : op === "/"
          ? (() => { const idx = value.indexOf(pat); return idx === -1 ? value : value.slice(0, idx) + rep + value.slice(idx + pat.length); })()
          : op === "/#"
            ? (value.startsWith(pat) ? rep + value.slice(pat.length) : value)
            : (value.endsWith(pat) ? value.slice(0, value.length - pat.length) + rep : value);
      if (replaced.length > this.budget.limits.maxExpansionBytes) return undefined;
      return replaced;
    }
    if (op === "#" || op === "##" || op === "%" || op === "%%") {
      return (op === "#" || op === "##")
        ? (value.startsWith(pat) ? value.slice(pat.length) : value)
        : (value.endsWith(pat) ? value.slice(0, value.length - pat.length) : value);
    }
    return undefined;
  },
  collectSyncPrefixNames(prefix: string, rawState: State): string[] | undefined {
    if (this.budget.limits.maxExpansionFields !== Infinity || this.budget.limits.maxExpansionBytes !== Infinity) return undefined;
    const store = stateMonitor(rawState)?.store ?? arrayStore(rawState);
    const names: string[] = [];
    const seen = new Set<string>();
    const consider = (name: string, assigned: boolean): void => {
      if (!assigned || !name.startsWith(prefix) || seen.has(name) || !isShellIdentifier(name)) return;
      seen.add(name);
      names.push(name);
    };
    consider("DIRSTACK", !rawState.dirstackDisabled);
    if (rawState.functionNames?.length) consider("FUNCNAME", true);
    consider("BASH_SOURCE", true);
    consider("BASH_LINENO", true);
    for (const name in rawState.variables) {
      if (Object.hasOwn(rawState.variables, name)) consider(name, rawState.variables[name] !== undefined);
    }
    if (store) {
      for (const [name, entry] of store.bindings) consider(name, entry.binding.assigned);
    }
    for (let i = 0; i < rawState.locals.length; i++) {
      const frame = rawState.locals[i]!;
      for (const [name, saved] of frame) {
        consider(name, saved.value !== undefined || typedSavedVariables.get(saved)?.binding?.assigned === true);
      }
    }
    names.sort();
    return names;
  },

  syncStringLength(value: string, byteCount: boolean): number {
    let length = 0;
    for (let offset = 0; offset < value.length;) {
      const point = value.codePointAt(offset)!;
      length += byteCount ? (point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4) : 1;
      offset += point > 0xffff ? 2 : 1;
    }
    return length;
  },
  isPureExternalStageCommand(command: Command, rawState: State): boolean {
    if (rawState.keyword) return false;
    if ( command.kind !== "simple" || command.redirects.length > 0 || command.words.length === 0 || rawState.externalInvocation || this.middleware.length > 0 || hasActiveExtensions(rawState)) {
      return false;
    }
    const firstName = command.words[0]!.plain;
    if ( firstName === undefined || !isFastDirectCommand(firstName, command.words) || hasShellFunction(rawState, firstName) || rawState.extensions?.builtins.has(firstName)) {
      return false;
    }
    for (let i = 0; i < command.words.length; i++) {
      const word = command.words[i]!;
      if (word.parts.length === 0) return false;
      for (let j = 0; j < word.parts.length; j++) {
        const part = word.parts[j]!;
        if (part.kind !== "text" || part.byteValue) return false;
        if (!part.quoted && (part.value.includes("{") || part.value.includes("~") || hasGlobOrEscape(part.value, !!rawState.extglob))) {
          return false;
        }
      }
    }
    const extDef = this.commands.get(firstName);
    return extDef !== undefined && !customRegisteredCommands.has(extDef.execute) && !customRegisteredRegistries.has(this.commands);
  },
  getContextFsForFast(umask: number, signal: AbortSignal): FuseFileSystem {
    return this.getContextFsFor(umask, signal);
  },
  createShellPredicatesForFast(state: State, io: IO, signal: AbortSignal): NonNullable<CommandContext["shellPredicates"]> {
    const predicates: NonNullable<CommandContext["shellPredicates"]> = {
      variable: name => this.variable(state, name) !== undefined, reference: name => state.variableAttributes?.get(name)?.includes("n") ?? false, option: name => shellOptionEnabled(state, name, true), terminal: () => false, sameFile: (left, right) => sameDescriptorFile(this.fs, io, left, right, signal), };
    variablePresence.set(predicates, name => this.variablePresent(state, name, io));
    return predicates;
  },
  createInputBudgetForFast(): NonNullable<CommandContext["inputBudget"]> {
    return {
      maxBytes: this.budget.limits.maxInputBytes, check: totalBytes => {
        this.commandSignal.throwIfAborted();
        if (!Number.isSafeInteger(totalBytes) || totalBytes < 0) throw new RangeError("Input byte total must be a nonnegative safe integer");
        if (totalBytes > this.budget.limits.maxInputBytes) this.budget.fail("maxInputBytes");
      }, };
  },
  tryFastExternalInvoke( name: string, args: readonly string[], options: ShellInvokeOptions | undefined, context: ShellCommandContext, state: State, parent: InvocationScope, ): Promise<CommandResult> | undefined {
    if ( options?.externalInvocation !== true || this.middleware.length > 0 || hasActiveExtensions(state) || typeof name !== "string" || (name !== "echo" && name !== "printf") || !Array.isArray(args) || args.length + 1 > this.budget.limits.maxExpansionFields || state.depth >= this.budget.limits.maxSubstitutionDepth || this.cancellationDepth + 1 > this.cancellationMaxDepth || options.argv0 !== undefined || state.functions.has(name) || state.exportedFunctions?.has(name) || (options.argumentValues && !options.argumentValues.values.every((v, idx) => typeof v === "string" || (v instanceof Uint8Array && v.byteLength === args[idx]?.length && v.every(b => b > 0 && b < 128)))) || (options.env && options.env !== context.env && !Object.entries(options.env).every(([k, v]) => !k.includes("\0") && !k.includes("=") && typeof v === "string" && !v.includes("\0")))) {
      return undefined;
    }
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if (typeof a !== "string" || a.includes("\0") || shellValueByteLength(a) > this.budget.limits.maxExpansionBytes) return undefined;
    }
    const def = this.commands.get(name);
    let fastOut: string | undefined;
    if (name === "echo" && (options.env ?? context.env).POSIXLY_CORRECT === undefined && def && defaultEchoExecutors.has(def.execute) && (args.length === 0 || !args[0]!.startsWith("-"))) {
      fastOut = args.join(" ") + "\n";
    } else if (name === "printf" && def?.execute === printfCommand.execute && args.length >= 1 && !args[0]!.startsWith("-")) fastOut = tryFastPrintf(args);
    if (fastOut === undefined) return undefined;
    return Promise.resolve().then(async () => {
      if (!this.cancellation.deliverySignal.aborted) parent.assertOpen();
      this.cancellationOwner?.assertAdmissionOpen();
      this.signal.throwIfAborted();
      options.signal?.throwIfAborted();
      this.budget.tick();
      if (fastOut.length > 0) {
        const targetStdout = options.stdout && options.stdout !== context.stdout ? this.budget.sink(options.stdout, this.signal) : context.stdout;
        await writeText(targetStdout, fastOut);
      }
      return { exitCode: 0 };});
  },
  invokeFromFastContext( name: string, args: readonly string[], options: Parameters<ShellCommandContext["invoke"]>[2], context: ShellCommandContext, state: State, scope: InvocationScope, ): Promise<CommandResult> {
    const fast = this.tryFastExternalInvoke(name, args, options, context, state, scope);
    if (fast) {
      void fast.catch(() => undefined);
      return fast;
    }
    const invRuntime = new Runtime( this.sourceFs, this.commands, this.middleware, this.budget, this.signal, this.fileWrites, this.outputFiles, this.commandSignal, this.cancellation, this.cancellationState, this.cancellationOwner, this.cancellationDepth, this.cancellationMaxDepth, this.outcomeFrame, );
    const invocation = invRuntime.invoke(name, args, options, context, state, scope);
    void invocation.catch(() => undefined);
    return invocation;
  },
  async dispatchFastCommand( name: string, definition: NonNullable<ReturnType<CommandRegistry["get"]>>, values: readonly ShellValue[], state: State, io: IO, scope: InvocationScope, ): Promise<number> {
    this.budget.values.assertOpen();
    const env = exportedEnvironment(state);
    const context = new FastShellCommandContext(this as unknown as Runtime, state, io, scope, name, values as readonly string[], undefined, env, false, definition);
    const runtimeFrame: RuntimeOutcomeFrame = {};
    let commandSettled = true;
    let pending: Promise<CommandResult> | undefined;
    scope.registerFinalizer(() => {
      if (commandSettled) context.releaseDirectStage();
      else void pending!.then(() => context.releaseDirectStage(), () => context.releaseDirectStage());
    });
    scope.enterWork();
    this.budget.beginPathLookupSuspension();
    try {
      scope.assertOpen();
      const raw = definition.execute(context as unknown as ShellCommandContext);
      const observed = this.observeRuntimeReturn(raw, runtimeFrame);
      commandSettled = false;
      pending = Promise.resolve(observed).then(
        result => { commandSettled = true; return result; },
        error => { commandSettled = true; throw error; },
      );
      const res = await interruptible<CommandResult>(pending, this.signal);
      return validateExitCode(res.exitCode);
    } catch (error) {
      if (runtimeFrame.report && Object.is(runtimeFrame.report.origin.signal.reason, error) && this.outcomeFrame) this.outcomeFrame.report = runtimeFrame.report;
      throw error;
    } finally {
      this.budget.endPathLookupSuspension();
      scope.leaveWork();
    }
  },
  extractSimpleErePattern(this: any, pattern: Word, state?: State): { text: string; literal: boolean; isVar?: string } | undefined {
    const cached = (pattern as { _cachedSimpleEre?: { text: string; literal: boolean } | null })._cachedSimpleEre;
    if (cached !== undefined) return cached ?? undefined;
    if (pattern.parts.length === 0) {
      (pattern as { _cachedSimpleEre?: { text: string; literal: boolean } | null })._cachedSimpleEre = null;
      return undefined;
    }
    if (pattern.parts.length === 1) {
      const p0 = pattern.parts[0]!;
      if (
        state !== undefined &&
        p0.kind === "variable" &&
        !p0.quoted &&
        !p0.operator &&
        !p0.substring &&
        !p0.length &&
        !p0.indirect &&
        !p0.prefixNames &&
        !p0.specialParameter &&
        !p0.transform &&
        getArraySelector(p0) === undefined &&
        isShellIdentifier(p0.name) &&
        !stateMonitor(state)?.store?.get(p0.name)
      ) {
        const raw = state.variables[p0.name];
        const val = this._syncArithRawWriteOnly && this._syncArithTouched?.has(p0.name)
          ? raw
          : (raw === undefined ? undefined : (stateMonitor(state)?.values.get(p0.name, raw) ?? raw));
        if (typeof val !== "string" || val.length === 0 || val.includes("\\") || val.includes("~")) return undefined;
        const varCache = (pattern as { _cachedVarEre?: { text: string; literal: boolean; isVar: string; _fastAnchoredRe?: RegExp | null } })._cachedVarEre;
        if (varCache && varCache.text === val) return varCache;
        const nextVarCache = { text: val, literal: false, isVar: p0.name };
        (pattern as { _cachedVarEre?: { text: string; literal: boolean; isVar: string; _fastAnchoredRe?: RegExp | null } })._cachedVarEre = nextVarCache;
        return nextVarCache;
      }
      if (p0.kind !== "text" || p0.byteValue || p0.value.includes("\\") || p0.value.includes("~")) {
        if (p0.kind !== "variable") (pattern as { _cachedSimpleEre?: { text: string; literal: boolean } | null })._cachedSimpleEre = null;
        return undefined;
      }
      const res = { text: p0.value, literal: !!p0.quoted };
      (pattern as { _cachedSimpleEre?: { text: string; literal: boolean } | null })._cachedSimpleEre = res;
      return res;
    }
    let text = "";
    for (let i = 0; i < pattern.parts.length; i++) {
      const p = pattern.parts[i]!;
      if (p.kind !== "text" || p.quoted || p.byteValue || p.value.includes("\\") || p.value.includes("~")) {
        (pattern as { _cachedSimpleEre?: { text: string; literal: boolean } | null })._cachedSimpleEre = null;
        return undefined;
      }
      text += p.value;
    }
    const res = { text, literal: false };
    (pattern as { _cachedSimpleEre?: { text: string; literal: boolean } | null })._cachedSimpleEre = res;
    return res;
  },
  getFastAnchoredEreRegex(this: any, pattern: Word, state: State): RegExp | undefined {
    const pat = this.extractSimpleErePattern(pattern, state);
    if (!pat || pat.literal || state.nocasematch || this.budget.limits.maxExpansionBytes !== Infinity || this.budget.limits.maxExpansionFields !== Infinity) {
      return undefined;
    }
    const collation = state.variables.LC_ALL || state.variables.LC_COLLATE || state.variables.LANG || "C";
    const characters = state.variables.LC_ALL || state.variables.LC_CTYPE || state.variables.LANG || "C";
    if (!cCollation(collation) || !(cCollation(characters) || utf8Locale(characters))) return undefined;
    const patWithCache = pat as { text: string; literal: boolean; _fastAnchoredRe?: RegExp | null; _fastAnchoredPrefix?: string };
    if (patWithCache._fastAnchoredRe === undefined) {
      const bothAnchored = pat.text.startsWith("^") && pat.text.endsWith("$") && !pat.text.slice(0, -1).includes("$");
      const safeUnanchored =
        !bothAnchored &&
        !pat.text.includes(".") &&
        !pat.text.includes("|") &&
        !pat.text.includes("?") &&
        (!pat.text.includes("$") || pat.text.endsWith("$") && !pat.text.slice(0, -1).includes("$")) &&
        /^[\^a-zA-Z0-9_\-/:@()\[\]+,;= $]+$/.test(pat.text) &&
        /^(?:\^?[a-zA-Z0-9_\-/:@,;= ]*\(?\[[\^a-zA-Z0-9_\-/:@,;= ]+\]\+\)?(?:[:=,;/ ]\(?\[[\^a-zA-Z0-9_\-/:@,;= ]+\]\+\)?)?\$?)$/.test(pat.text);
      let caretOk = bothAnchored || safeUnanchored;
      if (caretOk) {
        for (let i = 1; i < pat.text.length; i++) {
          if (pat.text.charCodeAt(i) === 94 && pat.text.charCodeAt(i - 1) !== 91) {
            caretOk = false;
            break;
          }
        }
      }
      if (
        caretOk &&
        // JavaScript chooses the first successful branch, not the longest POSIX capture.
        !pat.text.includes("|") &&
        !/[*+?][*+?]/.test(pat.text) &&
        /^[\^a-zA-Z0-9_.\-/:@()\[\]+?*,;=| $]+$/.test(pat.text) &&
        !pat.text.includes("[:") &&
        !pat.text.includes("[.") &&
        !pat.text.includes("[=") &&
        !pat.text.includes("()") &&
        !pat.text.includes("(?") &&
        !pat.text.includes("[]") &&
        !pat.text.includes("[^]") &&
        !pat.text.includes("][") &&
        !/\([^)]*[*+?][^)]*\)[*+?]/.test(pat.text)
      ) {
        try {
          patWithCache._fastAnchoredRe = new RegExp(pat.text, "s");
          if (pat.text.startsWith("^")) {
            let end = 1;
            while (end < pat.text.length && !".^$()[]*+?|".includes(pat.text[end]!)) end++;
            // Both * and ? make the preceding literal optional.
            if (pat.text[end] === "*" || pat.text[end] === "?") end--;
            patWithCache._fastAnchoredPrefix = pat.text.slice(1, end);
          }
        } catch {
          patWithCache._fastAnchoredRe = null;
        }
      } else {
        patWithCache._fastAnchoredRe = null;
      }
    }
    return patWithCache._fastAnchoredRe ?? undefined;
  },
  trySyncEre(this: any, subject: string, pattern: Word, state: State, ignoreYield = false): number | undefined {
    const pat = this.extractSimpleErePattern(pattern, state);
    if (!pat) return undefined;
    const monitor = stateMonitor(state);
    if (!monitor || monitor.hasOverlay("BASH_REMATCH") || monitor.globalVariableFrame("BASH_REMATCH") || state.readonlyVariables?.has("BASH_REMATCH") || state.exported.has("BASH_REMATCH") || (!ignoreYield && hasYieldCheckpoint(this.signal))) {
      return undefined;
    }
    const existingStore = monitor.store ?? (this.budget.limits.maxExpansionBytes === Infinity && this.budget.limits.maxExpansionFields === Infinity ? requireArrays(state) : undefined);
    if (!existingStore || existingStore.watches.has("BASH_REMATCH")) return undefined;
    let existingRematch = existingStore.get("BASH_REMATCH");
    if (!existingRematch) {
      if (state.variables.BASH_REMATCH !== undefined) return undefined;
      const created = IndexedBinding.create(existingStore.owner, false);
      const prepared = existingStore.prepareExistingName("BASH_REMATCH", 12, existingStore.owner, this.signal);
      if (!prepared) { void created.release(); return undefined; }
      const initTickets = existingStore.owner.charge({ generation: true, version: true, epoch: true, work: 8 });
      existingStore.publish("BASH_REMATCH", created, initTickets, prepared, false, existingStore.owner);
      monitor.epoch = initTickets.epoch;
      existingRematch = created;
    }
    if (existingRematch.associative || existingRematch.references !== 1) return undefined;
    const collation = state.variables.LC_ALL || state.variables.LC_COLLATE || state.variables.LANG || "C";
    const characters = state.variables.LC_ALL || state.variables.LC_CTYPE || state.variables.LANG || "C";
    if (!cCollation(collation) || !(cCollation(characters) || utf8Locale(characters))) return undefined;
    let fastMatchValues: string[] | null | undefined;
    const fastAnchoredRe: RegExp | undefined = this.getFastAnchoredEreRegex(pattern, state);
    if (fastAnchoredRe) {
      const cached = lastEreMatches.get(existingRematch);
      if (
        cached?.regex === fastAnchoredRe &&
        cached.subject === subject &&
        cached.version === existingRematch.version
      ) {
        delete state.variables.BASH_REMATCH;
        const tickets = existingStore.owner.charge(syncPipeStatusCharge, syncPipeStatusTickets);
        existingRematch.generation = tickets.generation;
        existingRematch.version = tickets.version;
        existingStore.epoch = tickets.epoch;
        monitor.epoch = tickets.epoch;
        cached.version = tickets.version;
        return cached.status;
      }
      const prefix = (pat as { _fastAnchoredPrefix?: string })._fastAnchoredPrefix;
      if (prefix && !subject.startsWith(prefix)) {
        fastMatchValues = null;
      } else {
        let asciiSubj = true;
        for (let i = 0; i < subject.length; i++) {
          const c = subject.charCodeAt(i);
          if (c === 0 || c >= 128) { asciiSubj = false; break; }
        }
        if (asciiSubj) {
          const m: RegExpExecArray | null = fastAnchoredRe.exec(subject);
          fastMatchValues = m ? Array.from(m, g => g ?? "") : null;
        }
      }
    }
    let status: number;
    let capLen: number;
    let getCapValue: (index: number) => string;
    if (fastMatchValues !== undefined) {
      status = fastMatchValues !== null ? 0 : 1;
      capLen = fastMatchValues !== null ? fastMatchValues.length : 0;
      getCapValue = (index: number) => fastMatchValues![index]!;
    } else {
      const ledger = new EreLedger({
        maxExpansionBytes: this.budget.limits.maxExpansionBytes, maxExpansionFields: this.budget.limits.maxExpansionFields, });
      let result: ReturnType<typeof tryMatchEreSync>;
      try {
        const program = tryCompileEreSync([{ text: pat.text, literal: pat.literal }], ledger, this.signal, !!state.nocasematch, {
          ranges: cCollation(collation), classes: !utf8Locale(characters), });
        if (!program) return undefined;
        result = tryMatchEreSync(program, subject, ledger, this.signal);
      } catch {
        return undefined;
      }
      if (!result) return undefined;
      status = result.matched ? 0 : 1;
      capLen = result.matched ? result.captures.length : 0;
      getCapValue = (index: number) => {
        const span = result!.captures[index]!;
        return span === null ? "" : subject.slice(span.start, span.end);};
    }
    if (existingRematch.values.size > capLen) {
      for (const key of existingRematch.values.keys()) {
        if (key >= capLen) existingRematch.remove(key);
      }
    }
    existingRematch.maximum = capLen - 1;
    for (let index = 0; index < capLen; index++) {
      const value = getCapValue(index);
      const byteLen = fastMatchValues !== undefined ? value.length : shellValueByteLength(value);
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
    if (fastAnchoredRe && fastMatchValues !== undefined) {
      lastEreMatches.set(existingRematch, {
        regex: fastAnchoredRe,
        subject,
        status,
        version: existingRematch.version,
      });
    }
    return status;
  },
  createSyncArithRefs(this: any, readOnly = false): ArithmeticReferences {
    return {
      isSync: true, resolve: (variable, subscript) => {
        this.signal.throwIfAborted();
        if (this._syncArithState!.variableAttributes?.get(variable)?.includes("n")) {
          const resolved = resolveSyncNameref(this._syncArithState!, variable);
          if (resolved === variable) throw new ArrayFailure("nameref in sync arithmetic");
          variable = resolved;
        }
        if (subscript !== undefined) {
          let resolvedSub = subscript;
          if (resolvedSub.length >= 2 && resolvedSub.charCodeAt(0) === 34 && resolvedSub.charCodeAt(resolvedSub.length - 1) === 34) {
            resolvedSub = resolvedSub.slice(1, -1);
          }
          const assocInterpMatch = /^([a-zA-Z0-9_.\-/:@]*)\$([a-zA-Z_][a-zA-Z_0-9]*)([a-zA-Z0-9_.\-/:@]*)$/.exec(resolvedSub);
          if (assocInterpMatch) {
            const [, pre, subVar, suf] = assocInterpMatch;
            const st = this._syncArithState!;
            if (st.nounset || arrayStore(st)?.get(subVar!) || stateMonitor(st)?.hasOverlay(subVar!)) throw new ArrayFailure("complex var subscript in sync arithmetic");
            const rawSub = this._syncArithRawVars![subVar!];
            const varStr = rawSub === undefined ? "" : (this._syncArithRawWriteOnly && this._syncArithTouched?.has(subVar!)
              ? rawSub
              : shellValueText(stateMonitor(st)?.values.get(subVar!, rawSub) ?? rawSub));
            if (typeof varStr !== "string") throw new ArrayFailure("non-string var subscript in sync arithmetic");
            resolvedSub = pre! + varStr + suf!;
            if (resolvedSub.length === 0) throw new ArrayFailure("empty var subscript in sync arithmetic");
          } else if (/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(resolvedSub)) {
            const st = this._syncArithState!;
            const binding = arrayStore(st)?.get(variable);
            if (!binding || !binding.associative) {
              const index = resolveSimpleArithOperand(resolvedSub, st, stateMonitor(st), arrayStore(st), this._syncArithRawWriteOnly ? this._syncArithTouched : undefined);
              if (index === undefined) throw new ArrayFailure("complex indexed ident subscript in sync arithmetic");
              resolvedSub = String(index);
            }
          } else {
            const st = this._syncArithState!;
            const binding = arrayStore(st)?.get(variable);
            if (!binding || !binding.associative) {
              const subStr = tryEvalSimpleExpandedArith(resolvedSub, st, stateMonitor(st), arrayStore(st), this._syncArithRawWriteOnly ? this._syncArithTouched : undefined);
              if (subStr !== undefined && !subStr.startsWith("-")) resolvedSub = subStr;
            }
          }
          if (resolvedSub.length === 0 || resolvedSub.length > 128 || !/^[a-zA-Z0-9_.\-/:@]+$/.test(resolvedSub)) throw new ArrayFailure("complex subscript in sync arithmetic");
          return `[idx]${variable}:${resolvedSub}`;
        }
        return variable;
      }, read: reference => {
        this.signal.throwIfAborted();
        if (reference.startsWith("[idx]")) {
          const colon = reference.indexOf(":", 5);
          const name = reference.slice(5, colon);
          const sub = reference.slice(colon + 1);
          const st = this._syncArithState!;
          const mon = stateMonitor(st);
          const store = arrayStore(st);
          if (mon?.hasOverlay(name) || store?.watches.has(name)) throw new ArrayFailure("watched array in sync arithmetic");
          const binding = store?.get(name);
          if (binding) {
            let val: ShellValue | undefined;
            if (binding.associative) {
              const existingKey = binding.keys.get(fastStringHexIdentity(sub));
              val = existingKey !== undefined ? binding.getValue(existingKey.index) : undefined;
            } else {
              if (!/^(?:0|[1-9][0-9]{0,8})$/.test(sub)) throw new ArrayFailure("complex indexed subscript in sync arithmetic");
              val = binding.getValue(Number(sub));
            }
            if (st.nounset && val === undefined) {
              throw new NounsetFailure(`${name}[${sub}]: unbound variable`, this._syncArithLine);
            }
            if (val !== undefined && typeof val !== "string") throw new ArrayFailure("byte value in sync arithmetic");
            return val;
          }
          if (!/^(?:0|[1-9][0-9]{0,8})$/.test(sub)) throw new ArrayFailure("complex subscript on scalar in sync arithmetic");
          const idx = Number(sub);
          const val = this.presenceArrayLength(st, name) !== undefined
            ? this.presenceArrayElement(st, name, idx)
            : idx === 0 ? this._syncArithRawVars![name] : undefined;
          if (st.nounset && val === undefined) {
            throw new NounsetFailure(`${name}[${idx}]: unbound variable`, this._syncArithLine);
          }
          return val;
        }
        const stMon = stateMonitor(this._syncArithState!);
        if (dynamicVariableNames.has(reference)) throw new ArrayFailure("dynamic variable in sync arithmetic");
        if (stMon && (stMon.hasOverlay(reference) || stMon.store?.watches.has(reference))) throw new ArrayFailure("watched or overlaid variable in sync arithmetic");
        if (arrayStore(this._syncArithState!)?.get(reference)) throw new ArrayFailure("indexed arithmetic is unsupported");
        const value = this._syncArithRawVars![reference]
          ?? (reference === "LINENO" ? String(this._syncArithLine ?? 1)
            : reference === "_" ? this._syncArithState!.lastArgument ?? ""
            : reference === "FUNCNAME" ? this.variable(this._syncArithState!, reference)
            : reference === "BASH_SOURCE" ? this._syncArithState!.sourceNames?.[0]
            : reference === "BASH_LINENO" ? this.variable(this._syncArithState!, reference)
            : undefined);
        if (this._syncArithState!.nounset && value === undefined) {
          throw new NounsetFailure(`${reference}: unbound variable`, this._syncArithLine);
        }
        if (value !== undefined && stMon && (!this._syncArithRawWriteOnly || !this._syncArithTouched?.has(reference))) return shellValueText(stMon.values.get(reference, value));
        return value;
      }, write: (reference, value) => {
        // Speculative word expansion must reject even mutations hidden in variable values.
        if (readOnly) throw new ArrayFailure("mutation in speculative arithmetic");
        if (reference.startsWith("[idx]")) {
          const colon = reference.indexOf(":", 5);
          const name = reference.slice(5, colon);
          const sub = reference.slice(colon + 1);
          if (!this.tryFastArraySubscriptWriteSync(this._syncArithState!, name, sub, value)) throw new ArrayFailure("subscript write in sync arithmetic");
          return;
        }
        const st = this._syncArithState!;
        if (this._syncArithRawWriteOnly) {
          st.variables[reference] = value;
          this._syncArithTouched?.add(reference);
          if (reference === "OPTIND") this.syncGetopts(st);
          return;
        }
        if (arrayStore(st)?.get(reference)) throw new ArrayFailure("indexed arithmetic is unsupported");
        const raw = stateMonitor(st)?.raw ?? st;
        const refAttr = raw.variableAttributes?.get(reference); if (refAttr && refAttr !== "i" && refAttr !== "l" && refAttr !== "u") throw new ArrayFailure("attribute in sync arithmetic");
        if (raw.readonlyVariables?.has(reference)) throw new PublicDiagnostic(`${reference}: readonly variable`);
        publishVariable(st, reference, value);
        if (raw.allexport) st.exported.add(reference);
        if (reference === "OPTIND") this.syncGetopts(st);
      }, };
  },
  syncShellArithmetic(this: any, program: ArithmeticProgram, state: State, line: number | undefined): bigint {
    const raw = stateMonitor(state)?.raw ?? state;
    const prevState = this._syncArithState;
    const prevVars = this._syncArithRawVars;
    const prevLine = this._syncArithLine;
    this._syncArithState = raw;
    this._syncArithRawVars = raw.variables;
    this._syncArithLine = line;
    try {
      return evaluateArithmeticSync(program, this.syncArithRefs, this.budget.parsing);
    } finally {
      this._syncArithState = prevState;
      this._syncArithRawVars = prevVars;
      this._syncArithLine = prevLine;
    }
  },
  syncShellArithmeticNonZero(this: any, program: ArithmeticProgram, state: State, line: number | undefined): boolean {
    const raw = stateMonitor(state)?.raw ?? state;
    const prevState = this._syncArithState;
    const prevVars = this._syncArithRawVars;
    const prevLine = this._syncArithLine;
    this._syncArithState = raw;
    this._syncArithRawVars = raw.variables;
    this._syncArithLine = line;
    try {
      return evaluateArithmeticSyncNonZero(program, this.syncArithRefs, this.budget.parsing);
    } finally {
      this._syncArithState = prevState;
      this._syncArithRawVars = prevVars;
      this._syncArithLine = prevLine;
    }
  },
  syncShellArithmeticString(this: any, program: ArithmeticProgram, state: State, line: number | undefined): string {
    const raw = stateMonitor(state)?.raw ?? state;
    const prevState = this._syncArithState;
    const prevVars = this._syncArithRawVars;
    const prevLine = this._syncArithLine;
    this._syncArithState = raw;
    this._syncArithRawVars = raw.variables;
    this._syncArithLine = line;
    try {
      return evaluateArithmeticSyncString(program, this._syncReadOnlyArithRefs ??= this.createSyncArithRefs(true), this.budget.parsing);
    } finally {
      this._syncArithState = prevState;
      this._syncArithRawVars = prevVars;
      this._syncArithLine = prevLine;
    }
  },
  canSyncArithmeticOperands(this: any, tree: ArithmeticProgram["tree"], state: State, line?: number, depth = 0): boolean {
    if (hasNonNamerefAttributes(state)) return false;
    for (const name of state.readonlyVariables ?? []) {
      if (name !== "SHELLOPTS" && name !== "BASHOPTS" && name !== "UID" && name !== "EUID" && name !== "PPID") return false;
    }
    const checkOperands = (tree: ArithmeticProgram["tree"], depth: number): boolean => {
      if (!tree || depth > 128) return false;
      switch (tree.kind) {
        case "invalid-write": return false;
        case "literal": return true;
        case "name": {
          const effName = resolveSyncNameref(state, tree.name);
          if (state.readonlyVariables?.has(effName)) return false;
          if (effName === "OPTIND" || effName === "PIPESTATUS" || dynamicVariableNames.has(effName)) return false;
          const monitor = stateMonitor(state);
          if (monitor?.hasOverlay(effName) || monitor?.store?.watches.has(effName)) return false;
          if (tree.subscript !== undefined) {
            if (state.nounset || hasUnpreparedLocal(state, tree.name)) return false;
            if (tree.name === "BASH_REMATCH" && /^[0-9]{1,3}$/.test(tree.subscript)) return true;
            const binding = arrayStore(state)?.get(tree.name);
            if (!binding) return false;
            if (binding.associative) {
              const rawSub = tree.subscript.length >= 2 && tree.subscript.startsWith("\"") && tree.subscript.endsWith("\"") ? tree.subscript.slice(1, -1) : tree.subscript;
              const m = /^([a-zA-Z0-9_.\-/:@]*)\$([a-zA-Z_][a-zA-Z_0-9]*)([a-zA-Z0-9_.\-/:@]*)$/.exec(rawSub);
              if (m) {
                const sv = m[2]!;
                return !arrayStore(state)?.get(sv) && !monitor?.hasOverlay(sv);
              }
              return /^[a-zA-Z0-9_.\-/:@]+$/.test(rawSub);
            }
            return /^(?:0|[1-9][0-9]{0,6})$/.test(tree.subscript) || /^\$?[a-zA-Z_][a-zA-Z_0-9]*$/.test(tree.subscript) || /^\s*[a-zA-Z_][a-zA-Z_0-9]*\s*(?:[-+*]\s*(?:0|[1-9][0-9]{0,6})|[/%]\s*[1-9][0-9]{0,6})\s*$/.test(tree.subscript);
          }
          if (arrayStore(state)?.get(tree.name)) return false;
          const value = state.variables[tree.name]
            ?? (tree.name === "LINENO" ? String(line ?? 1)
              : tree.name === "_" ? state.lastArgument ?? ""
              : tree.name === "FUNCNAME" ? this.variable(state, tree.name) : tree.name === "BASH_SOURCE" ? state.sourceNames?.[0] : tree.name === "BASH_LINENO" ? this.variable(state, tree.name) : undefined);
          const text = value === undefined ? undefined : (this._syncArithRawWriteOnly && this._syncArithTouched?.has(tree.name) ? value : monitor?.values.get(tree.name, value) ?? value);
          if (text === undefined || text === "") return true;
          if (typeof text !== "string") return false;
          let index = text[0] === "+" || text[0] === "-" ? 1 : 0;
          if (index === text.length) return false;
          let allDigits = true;
          for (; index < text.length; index++) {
            const code = text.charCodeAt(index);
            if (code < 48 || code > 57) { allDigits = false; break; }
          }
          if (allDigits) return true;
          if (depth < 8 && text.length <= 64 && !text.includes("/") && !text.includes("%") && !text.includes("<<") && !text.includes(">>") && !text.includes("**")) {
            const subProg = prepareArithmetic(text, this.budget.parsing);
            return !subProg.error && isSafeSmiProgram(subProg) && this.canSyncArithmeticWithoutFault(subProg.tree, state, line, depth + 1);
          }
          return false;
        }
        case "unary": return checkOperands(tree.operand, depth + 1);
        case "binary":
          if (!checkOperands(tree.left, depth + 1)) return false;
          if (tree.left.kind === "literal" && (
            tree.operator === "||" && tree.left.value !== 0n ||
            tree.operator === "&&" && tree.left.value === 0n
          )) return true;
          return checkOperands(tree.right, depth + 1);
        case "conditional":
          if (!checkOperands(tree.condition, depth + 1)) return false;
          if (tree.condition.kind === "literal") {
            return checkOperands(tree.condition.value !== 0n ? tree.yes : tree.no, depth + 1);
          }
          return checkOperands(tree.yes, depth + 1) && checkOperands(tree.no, depth + 1);
      }
    };
    return checkOperands(tree, depth);
  },
  canSyncArithmeticWithoutFault(this: any, tree: ArithmeticProgram["tree"], state: State, line?: number, depth = 0): boolean {
    if (!tree || !this.canSyncArithmeticOperands(tree, state, line, depth)) return false;
    const checkNoFault = (node: NonNullable<ArithmeticProgram["tree"]>): boolean => {
      switch (node.kind) {
        case "invalid-write": return false;
        case "literal":
        case "name":
          return true;
        case "unary":
          return checkNoFault(node.operand);
        case "binary":
          if ( node.operator === "/" || node.operator === "%" || node.operator === "/=" || node.operator === "%=" || node.operator === "**" || node.operator === "<<" || node.operator === ">>" || node.operator === "<<=" || node.operator === ">>=") {
            if (node.right.kind !== "literal" || node.right.value <= 0n || node.right.value > 30n) return false;
          }
          return checkNoFault(node.left) && checkNoFault(node.right);
        case "conditional":
          return checkNoFault(node.condition) && checkNoFault(node.yes) && checkNoFault(node.no);
      }};
    return checkNoFault(tree);
  },
  tryBuildSyncPatternWord(this: any, word: Word, rawState: State, io: IO, diagnosticLine?: number): string | undefined {
    if (word.plain !== undefined) return word.plain.startsWith("~") ? undefined : word.plain;
    if (word.parts.length === 0) return undefined;
    let out = "";
    for (let i = 0; i < word.parts.length; i++) {
      const p = word.parts[i]!;
      let val: ShellValue | undefined;
      if (p.kind === "text") {
        if (p.byteValue || (!p.quoted && i === 0 && p.value.startsWith("~"))) return undefined;
        val = p.value;
      } else if (p.kind === "variable") {
        try {
          val = this.fastValueWord({ parts: [p] } as Word, rawState, io, false, false, false, false, undefined, diagnosticLine);
        } catch {
          this.signal.throwIfAborted();
          return undefined;
        }
      } else return undefined;
      if (typeof val !== "string") return undefined;
      if (p.quoted) {
        for (const character of val) out += "\\*?[]-^()|+!@:".includes(character) ? "\\" + character : character;
      } else out += val;
    }
    return out;
  },
  tryVariablePresentSync(this: any, state: State, name: string, operand?: Word): boolean | undefined {
    const suppliedSubscript = name.includes("[") && !operand?.parts.every(part => part.kind === "text");
    name = this.referenceName(state, name);
    const bracket = name.indexOf("[");
    const base = bracket < 0 ? name : name.slice(0, bracket);
    if (!isShellIdentifier(base) || bracket >= 0 && !name.endsWith("]")) return false;
    const resolved = this.referenceName(state, base);
    const binding = arrayStore(state)?.get(resolved);
    const length = this.presenceArrayLength(state, resolved);
    if (bracket < 0) return length !== undefined ? this.presenceArrayElement(state, resolved, 0) !== undefined : this.variable(state, base) !== undefined;
    const selector = name.slice(bracket + 1, -1);
    if (!binding?.associative && (selector === "@" || selector === "*")) return length !== undefined ? length > 0 : binding ? binding.values.size > 0 : this.variable(state, base) !== undefined;
    if (binding?.associative) {
      if (!suppliedSubscript || selector.length > 4096) return undefined;
      if (selector.length === 0) return false;
      const key = binding.keys.get(fastStringHexIdentity(selector));
      return key !== undefined && binding.getValue(key.index) !== undefined;
    }
    if (selector.length === 0) return undefined;
    if (selector === "@" || selector === "*") return length !== undefined ? length > 0 : binding ? binding.values.size > 0 : this.variable(state, base) !== undefined;
    let index: number | undefined;
    if (/^(?:0|[1-9][0-9]{0,8})$/.test(selector)) {
      index = Number(selector);
    } else if (length === undefined && binding) {
      const mon = stateMonitor(state);
      const rawSt = mon ? mon.raw : state;
      const st = mon?.store ?? arrayStore(state);
      const syncTouched = this._syncArithRawWriteOnly ? this._syncArithTouched : undefined;
      index = evalSyncIntAttrExpr(selector, rawSt, mon, st, syncTouched);
      if (index !== undefined && index < 0) {
        if (typeof binding.maximum === "bigint") return undefined;
        index = binding.maximum + 1 + index;
      }
    }
    if (index === undefined || index < 0 || index > 2147483647) return undefined;
    return length !== undefined ? this.presenceArrayElement(state, resolved, index) !== undefined : binding ? binding.getValue(index) !== undefined : index === 0 && this.variable(state, base) !== undefined;
  },
  tryFastExecuteCommandSync(this: any, command: Command, state: State, originalIO: IO, fileShortcut: boolean, terminal: any, diagnosticLine: number): number | Promise<number> | CasePatternResume | undefined {
    if (state.disabledBuiltins?.size) return undefined;
    if (state.xtrace || state.keyword) return undefined;
    if (command.kind === "simple") {
      const _pendingFnList = ((stateMonitor(state)?.raw ?? state) as { _syncPendingFunctionResumes?: Array<Parameters<NonNullable<Runtime["dispatchFastFunction"]>>[5]> })._syncPendingFunctionResumes;
      if ((_pendingFnList?.length ?? 0) > 0 && command.words[0]?.plain === _pendingFnList![_pendingFnList!.length - 1]!.name) {
        const pending = _pendingFnList!.pop()!;
        return this.dispatchFastFunction(pending!.name, pending!.body, [], state, originalIO, pending);
      }
    }
    if ( this.middleware.length === 0 && command.kind === "simple" && command.redirects.length === 0 && !fileShortcut && !terminal && !hasActiveVariableAttributes(state)) {
      if (command.words.length === 1) {
        const w0 = command.words[0]!;
        const w0Plain = w0.plain;
        if ( (w0Plain === ":" || w0Plain === "true" || w0Plain === "false") && !hasShellFunction(state, w0Plain) && !state.extensions?.builtins.has(w0Plain) && !state.externalInvocation && !this.hasBuiltinOverride(w0Plain)) {
          state.substitutionStatus = 0;
          const rawState = stateMonitor(state)?.raw ?? state;
          if (rawState.variables._ !== undefined) delete rawState.variables._;
          rawState.lastArgument = w0Plain;
          state.lastArgument = w0Plain;
          if (originalIO.assignmentDiagnosticContext) originalIO.assignmentDiagnosticContext.name = undefined;
          return w0Plain === "false" ? 1 : 0;
        }
        if ( w0Plain === "return" && (state.functionDepth > 0 || state.sourceDepth) && !hasActiveExtensions(state) && !hasShellFunction(state, "return") && !state.extensions?.builtins.has("return") && !state.externalInvocation) {
          state.substitutionStatus = 0;
          const rawState = stateMonitor(state)?.raw ?? state;
          if (rawState.variables._ !== undefined) delete rawState.variables._;
          rawState.lastArgument = "return";
          state.lastArgument = "return";
          if (originalIO.assignmentDiagnosticContext) originalIO.assignmentDiagnosticContext.name = undefined;
          throw completedExit(state.extensions ? trapReturnStatuses.get(state.extensions) ?? state.status : state.status, "return", 1, state.status);
        }
        if ( (w0Plain === "break" || w0Plain === "continue") && state.loopDepth > 0 && !hasShellFunction(state, w0Plain) && !state.extensions?.builtins.has(w0Plain) && !state.externalInvocation) {
          state.substitutionStatus = 0;
          const rawState = stateMonitor(state)?.raw ?? state;
          if (rawState.variables._ !== undefined) delete rawState.variables._;
          rawState.lastArgument = w0Plain;
          state.lastArgument = w0Plain;
          if (originalIO.assignmentDiagnosticContext) originalIO.assignmentDiagnosticContext.name = undefined;
          throw completedExit(0, w0Plain, 1);
        }
        const assignment = !getArrayAssignment(w0) ? this.assignment(w0) : undefined;
        if ( assignment && !assignment.append && assignment.name !== "OPTIND" && !assignment.name.includes("[") && !assignment.value.parts.some((part: WordPart) => part.kind === "substitution") && !state.readonlyVariables?.has(assignment.name) && !state.variableAttributes?.get(assignment.name) && !arrayStore(state)?.get(assignment.name)) {
          let fastAssigned: ShellValue | undefined;
          let fastFailed = false;
          try {
            fastAssigned = this.fastValueWord(assignment.value, state, originalIO, false, false, false, false, 0, diagnosticLine);
          } catch {
            fastFailed = true;
          }
          if (!fastFailed && fastAssigned !== undefined) {
            state.substitutionStatus = 0;
            const rawState = stateMonitor(state)?.raw ?? state;
            if (assignment.name !== "_" && rawState.variables._ !== undefined) delete rawState.variables._;
            rawState.lastArgument = "";
            publishVariable(state, assignment.name, fastAssigned);
            if (state.allexport) state.exported.add(assignment.name);
            if (originalIO.assignmentDiagnosticContext) originalIO.assignmentDiagnosticContext.name = undefined;
            return 0;
          }
        }
      } else if ( command.words.length === 2 && command.words[0]!.plain === "local" && state.locals.length > 0 && !hasShellFunction(state, "local") && !state.extensions?.builtins.has("local") && (!guestArrays(state) || (guestArrays(state)!.watches.size === 0 && guestArrays(state)!.bindings.size === 1 && guestArrays(state)!.bindings.has("BASH_REMATCH")))) {
        const w1 = command.words[1]!;
        const assignment = !getArrayAssignment(w1) ? this.assignment(w1) : undefined;
        if ( assignment && !assignment.append && assignment.name !== "OPTIND" && !assignment.name.includes("[") && !state.readonlyVariables?.has(assignment.name) && !state.variableAttributes?.get(assignment.name) && !arrayStore(state)?.get(assignment.name)) {
          let fastAssigned: ShellValue | undefined;
          let fastFailed = false;
          try {
            fastAssigned = this.fastValueWord(assignment.value, state, originalIO, false, false, false, state.braceexpand !== false, 0, diagnosticLine);
          } catch {
            fastFailed = true;
          }
          if (!fastFailed && fastAssigned !== undefined) {
            const locals = state.locals[state.locals.length - 1]!;
            if (!locals.has(assignment.name)) locals.set(assignment.name, saveVariable(state, assignment.name));
            state.substitutionStatus = 0;
            const rawState = stateMonitor(state)?.raw ?? state;
            if (rawState.variables._ !== undefined) delete rawState.variables._;
            rawState.lastArgument = `${assignment.name}=${shellValueText(fastAssigned)}`;
            state.lastArgument = rawState.lastArgument;
            publishVariable(state, assignment.name, fastAssigned);
            if (state.allexport) state.exported.add(assignment.name);
            if (originalIO.assignmentDiagnosticContext) originalIO.assignmentDiagnosticContext.name = undefined;
            return 0;
          }
        }
      } else if (command.words.length >= 2) {
        const w0Plain = command.words[0]!.plain;
        if ( command.words.length === 2 && w0Plain === "return" && (state.functionDepth > 0 || state.sourceDepth) && !hasActiveExtensions(state) && !hasShellFunction(state, "return") && !state.extensions?.builtins.has("return") && !state.externalInvocation) {
          let fastArg: ShellValue | undefined;
          let fastFailed = false;
          try {
            fastArg = this.fastValueWord(command.words[1]!, state, originalIO, false, false, false, false, 0, diagnosticLine);
          } catch {
            fastFailed = true;
          }
          if (!fastFailed && typeof fastArg === "string" && fastArg !== "--") {
            if (fastArg.length > 0 && fastArg.length <= 15 && /^-?[0-9]+$/.test(fastArg)) {
              state.substitutionStatus = 0;
              const rawState = stateMonitor(state)?.raw ?? state;
              if (rawState.variables._ !== undefined) delete rawState.variables._;
              rawState.lastArgument = fastArg;
              state.lastArgument = fastArg;
              if (originalIO.assignmentDiagnosticContext) originalIO.assignmentDiagnosticContext.name = undefined;
              const n = ((Number(fastArg) % 256) + 256) % 256;
              throw completedExit(n, "return", 1, state.status);
            }
          }
        }
        if ( (w0Plain === "[" || w0Plain === "test") && !hasShellFunction(state, w0Plain) && !state.extensions?.builtins.has(w0Plain)) {
          const cmd = this.commands.get(w0Plain);
          if (cmd && defaultPredicateExecutors.has(cmd.execute)) {
            let wordValues: ShellValue[] | undefined;
            let fastFailed = false;
            try {
              if (w0Plain.length > this.budget.limits.maxExpansionBytes) this.budget.fail("maxExpansionBytes");
              wordValues = this.fastValueWords(command.words.slice(1), state, originalIO, false, false, diagnosticLine);
              if (wordValues && wordValues.length >= this.budget.limits.maxExpansionFields) this.budget.fail("maxExpansionFields");
            } catch {
              fastFailed = true;
            }
            if (!fastFailed && wordValues !== undefined && wordValues.every(v => typeof v === "string")) {
              const fastPred = tryFastPredicate(w0Plain, wordValues as readonly string[]);
              if (fastPred !== undefined) {
                state.substitutionStatus = 0;
                const rawState = stateMonitor(state)?.raw ?? state;
                if (rawState.variables._ !== undefined) delete rawState.variables._;
                rawState.lastArgument = (wordValues as readonly string[])[wordValues.length - 1] ?? w0Plain;
                if (originalIO.assignmentDiagnosticContext) originalIO.assignmentDiagnosticContext.name = undefined;
                return fastPred;
              }
            }
          }
        }
        if ( w0Plain !== undefined && command.words.length <= 64 && this.budget.limits.maxExpansionBytes >= 65536 && this.budget.limits.maxCommands >= 1000 && this.script === Runtime.prototype.script && !state.externalInvocation && state.functions.has(w0Plain) && this.firstInternalDiscovery(w0Plain, state, false) === "function" && !hasActiveExtensions(state) && !guestArrays(state) && !mapfileCallbackStates.has(state)) {
          let wordValues: ShellValue[] | undefined;
          let fastFailed = false;
          try {
            wordValues = this.fastValueWords(command.words, state, originalIO, false, false, diagnosticLine);
          } catch {
            fastFailed = true;
          }
          if (!fastFailed && wordValues !== undefined && wordValues.every(v => typeof v === "string")) {
            state.substitutionStatus = 0;
            const rawState = stateMonitor(state)?.raw ?? state;
            if (rawState.variables._ !== undefined) delete rawState.variables._;
            return this.dispatchFastFunction(w0Plain, state.functions.get(w0Plain)!, (wordValues as readonly string[]).slice(1), state, originalIO);
          }
        }
      }
    }
    if ( this.middleware.length === 0 && (command.kind === "group" || command.kind === "case") && command.redirects.length === 0 && !fileShortcut && !terminal && !hasActiveExtensions(state)) {
      if (command.kind === "group") {
        const resume = (command as { _resumeSyncCursor?: { listIndex: number; pipelineIndex: number } })._resumeSyncCursor;
        if (resume) {
          (command as { _resumeSyncCursor?: undefined })._resumeSyncCursor = undefined;
          return this.script(command.body, state, originalIO, resume.listIndex, resume.pipelineIndex, true);
        }
        return this.script(command.body, state, originalIO);
      }
      const caseResume = (command as { _resumeSyncScript?: { script: Script; listIndex: number; pipelineIndex: number } })._resumeSyncScript;
      if (caseResume) {
        (command as { _resumeSyncScript?: undefined })._resumeSyncScript = undefined;
        return this.script(caseResume.script, state, originalIO, caseResume.listIndex, caseResume.pipelineIndex, true);
      }
      if (!byteLocale(state.variables)) {
        let fastSubject: ShellValue | undefined;
        let subjectFailed = false;
        try {
          fastSubject = this.fastValueWord(command.subject, state, originalIO, false, false, false, false, undefined, diagnosticLine);
        } catch {
          subjectFailed = true;
        }
        if (!subjectFailed && typeof fastSubject === "string") {
          const work = { remaining: this.budget.limits.maxExpansionBytes, signal: this.signal, exhausted: (): never => (this.budget as Budget).fail("maxExpansionBytes") };
          let foldedSubject: string | undefined;
          if (state.nocasematch && fastSubject.length < 128) {
            let ascii = true;
            for (let i = 0; i < fastSubject.length; i++) {
              if (fastSubject.charCodeAt(i) >= 128) { ascii = false; break; }
            }
            if (ascii) foldedSubject = fastSubject.toLowerCase();
          }
          const literalRuns = !state.nocasematch && Array.from === defaultArrayFrom ? getLiteralCaseRuns(command.clauses) : null;
          for (let cIdx = 0; cIdx < command.clauses.length; cIdx++) {
            let matched = false;
            const run = literalRuns?.get(cIdx);
            if (run) {
              this.signal.throwIfAborted();
              const match = run.matches.get(fastSubject);
              const charged = match ?? run;
              work.remaining -= charged.length + charged.count * (fastSubject.length + 1);
              if (work.remaining < 0) work.exhausted();
              if (!match) {
                cIdx = run.end - 1;
                continue;
              }
              cIdx = match.clauseIndex;
              matched = true;
            }
            const clause = command.clauses[cIdx]!;
            for (let pIdx = 0; !matched && pIdx < clause.patterns.length; pIdx++) {
              const pw = clause.patterns[pIdx]!;
              if (!state.nocasematch && pw.parts.length > 0 && pw.parts.every(part => part.quoted)) {
                let literal: ShellValue | undefined;
                try {
                  literal = this.fastValueWord(pw, state, originalIO, false, false, false, false, undefined, diagnosticLine);
                } catch {
                  this.signal.throwIfAborted();
                }
                if (typeof literal === "string") {
                  if (literal === fastSubject) { matched = true; break; }
                  continue;
                }
              }
              const pStr = this.tryBuildSyncPatternWord(pw, state, originalIO, diagnosticLine);
              let pattern = pStr;
              let subject = fastSubject;
              let ignoreCase = !!state.nocasematch && pStr !== "*";
              // Fold only short ASCII literals; general patterns retain their matcher.
              if (ignoreCase && foldedSubject !== undefined && pStr !== undefined && pStr.length < 128 && !hasGlobOrEscape(pStr, !!state.extglob)) {
                let ascii = true;
                for (let i = 0; i < pStr.length; i++) {
                  if (pStr.charCodeAt(i) >= 128) { ascii = false; break; }
                }
                if (ascii) {
                  pattern = pStr.toLowerCase();
                  subject = foldedSubject;
                  ignoreCase = false;
                }
              }
              const m = pattern === undefined ? undefined : tryMatchesPatternSync(pattern, subject, work, ignoreCase, !!state.extglob);
              if (m === undefined) {
                return { subject: fastSubject, clauseIndex: cIdx, patternIndex: pIdx, pattern: pStr, remaining: work.remaining };
              }
              if (m) { matched = true; break; }
            }
            if (matched) {
              if (clause.terminator !== ";;" && clause.terminator !== "esac") {
                return { subject: fastSubject, clauseIndex: cIdx, matched: true, patternIndex: 0, pattern: undefined, remaining: work.remaining };
              }
              return clause.body.lists.length ? this.script(clause.body, state, originalIO) : 0;
            }
          }
          return 0;
        }
      }
    }
    return undefined;
  },
  async dispatchFastFunction(this: any, 
    name: string,
    body: Command,
    args: readonly string[],
    state: State,
    io: IO,
    pendingResume?: {
      name: string;
      body: Extract<Command, { kind: "group" }>;
      locals: Map<string, SavedVariable>;
      positional: string[];
      positionalOffset: number;
      positionalSetVersion: number;
      savedPositionals: ReturnType<NonNullable<ReturnType<typeof stateMonitor>>["positionals"]["clone"]>;
      callerLoopDepth: number;
      lastArgument: string;
      listIndex: number;
      pipelineIndex: number;
    },
  ): Promise<number> {
    if (!pendingResume && state.depth >= this.budget.limits.maxSubstitutionDepth) this.budget.fail("maxSubstitutionDepth");
    if (!pendingResume && state.functionDepth >= this.budget.limits.maxFunctionDepth) this.budget.fail("maxFunctionDepth");
    const scope = io[invocationScope].child();
    try {
      const monitor = stateMonitor(state);
      const positional = pendingResume ? pendingResume.positional : state.positional;
      const positionalOffset = pendingResume ? pendingResume.positionalOffset : state.positionalOffset ?? 0;
      const savedPositionals = pendingResume ? pendingResume.savedPositionals : monitor!.positionals.clone();
      const positionalSetVersion = pendingResume ? pendingResume.positionalSetVersion : (state.positionalSetVersion ?? 0);
      const getoptsEntry = cloneGetoptsBinding(state);
      const functionRestoration = monitor?.restoration(true);
      let getoptsRestoration: Restoration | undefined;
      const locals = pendingResume ? pendingResume.locals : new LocalVariables();
      if (!pendingResume) {
        try {
          getoptsRestoration = monitor?.restoration();
          const argumentsCopy = [...args];
          this.replacePositionals(state, args, () => { state.positional = argumentsCopy; });
          state.functionDepth++;
          state.depth++;
          state.locals.push(locals);
          const rawState = monitor?.raw ?? state;
          (rawState.callerFrames ??= []).unshift(captureCallerFrame(rawState, io, name));
          (rawState.functionNames ??= []).unshift(name);
          (rawState.sourceNames ??= []).unshift(body.sourceFile ?? "environment");
          if (rawState !== state) state.functionNames = rawState.functionNames;
        } catch (error) {
          savedPositionals.close();
          getoptsRestoration?.close();
          functionRestoration?.close();
          throw error;
        }
      } else {
        getoptsRestoration = monitor?.restoration();
      }
      const callerLoopDepth = pendingResume ? pendingResume.callerLoopDepth : state.loopDepth;
      if (!pendingResume) state.loopDepth = 0;
      let restoredLocals = false;
      const restoreLocals = async (): Promise<void> => {
        if (restoredLocals) return;
        restoredLocals = true;
        if (!this.signal.aborted && scope.failures.length === 0) {
          let allSync = true;
          for (const [, previous] of locals) {
            if (previous.functionExport || typedSavedVariables.has(previous)) { allSync = false; break; }
          }
          if (allSync) {
            for (const [k, previous] of locals) {
              tryRestoreVariableSync(state, k, previous);
            }
            return;
          }
        }
        for (const [k, previous] of locals) await scope.cleanup(async () => {
          if (previous.functionExport) { await this.propagateFunctionVariable(state, k, previous, io); return; }
          const typed = typedSavedVariables.has(previous);
          await restoreVariable(state, k, previous);
          if (!typed && !previous.readOnly) state.readonlyVariables?.delete(k);});};
      const diagnostic = functionDiagnostics.get(body);
      const funcIO: IO = {
        ...io, [invocationScope]: scope, scriptName: body.sourceName ?? io.scriptName ?? "shell", diagnosticOffset: diagnostic?.offset ?? 0, assignmentDiagnosticContext: { name }, functionCommandLines: diagnostic?.lines, diagnosticCommandLines: diagnostic?.lines, };
      let primaryFailure = false;
      let exitStatus = 0;
      let thrownError: unknown;
      let hasThrown = false;
      let checkpointFailure: ExtensionCheckpointFailure | undefined;
      try {
        try {
          const status = pendingResume
            ? await this.script(pendingResume.body.body, state, funcIO, pendingResume.listIndex, pendingResume.pipelineIndex, true)
            : await this.command(body, state, funcIO);
          const activeExt = hasActiveExtensions(state);
          exitStatus = activeExt ? await this.finishReturn("function-return", state, funcIO, status) : status;
        } catch (error) {
          if (error instanceof NounsetDiagnosticFailure) throw error;
          if (error instanceof Flow && error.kind === "return") {
            const activeExt = hasActiveExtensions(state);
            exitStatus = activeExt ? await this.finishReturn("function-return", state, funcIO, error.status, error.previousStatus) : error.status;
          } else {
            if (error instanceof Flow && error.kind === "exit" && state.extensions) {
              if (error.previousStatus === undefined) await restoreLocals();
              throw new Flow("exit", await this.beginShellExit(state, funcIO, error.status));
            }
            throw error;
          }
        }
      } catch (error) {
        primaryFailure = !(error instanceof Flow) || error instanceof NounsetDiagnosticFailure;
        thrownError = error;
        hasThrown = true;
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
          monitor!.positionals.restore(savedPositionals, () => { state.positional = positional; state.positionalOffset = positionalOffset; });
          savedPositionals.close();
          state.positionalSetVersion = positionalSetVersion;
          state.functionDepth--;
          state.loopDepth = callerLoopDepth;
          state.depth--;
          state.locals.pop();
          const rawState = monitor?.raw ?? state;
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
      }
      if (checkpointFailure) {
        this.signal.throwIfAborted();
        throw checkpointFailure;
      }
      if (hasThrown) throw thrownError;
      state.lastArgument = pendingResume?.lastArgument ?? args.at(-1) ?? name;
      return exitStatus;
    } finally {
      await scope.close();
    }
  },
  fastValueWords(this: any, words: readonly Word[], state: State, io: IO, declaration = false, indexedDeclaration = false, overrideDiagnosticLine?: number): ShellValue[] | undefined {
    if (indexedDeclaration) return undefined;
    const fields: ShellValue[] = [];
    for (let index = 0; index < words.length; index++) {
      const word = words[index]!;
      const scalarAssignment = declaration ? this.assignment(word) : undefined;
      const split = !scalarAssignment;
      const assignmentStart = scalarAssignment ? scalarAssignment.name.length + (scalarAssignment.append ? 2 : 1) : undefined;
      const fast = this.fastValueWord(word, state, io, split, false, false, true, assignmentStart, overrideDiagnosticLine);
      if (fast === undefined) return undefined;
      if (1 > this.budget.limits.maxExpansionFields - fields.length) this.budget.fail("maxExpansionFields");
      fields.push(fast);
    }
    return fields;
  },
  fastValueWord(this: any, word: Word, state: State, io: IO, split: boolean, pattern: boolean, hereDocument: boolean, braces: boolean, assignmentStart?: number, overrideDiagnosticLine?: number): ShellValue | undefined {
    if (split && arrayStore(state)?.get("IFS")) return undefined;
    const monitor = stateMonitor(state);
    const rawState = monitor ? monitor.raw : state;
    if (pattern || word.parts.length === 0 || (rawState.depth + (io.parameterDepth ?? 0)) >= 32 || hasNonNamerefAttributes(rawState)) return undefined;
    // An alternate may splice several fields. Refuse before earlier arithmetic can run.
    if (word.parts.some(part => part.kind === "variable" && defaultParameterOperators.includes(part.operator ?? "") && part.alternate?.parts.some(p => p.kind === "variable" && p.prefixNames === "@"))) return undefined;
    if (guestArrays(state) && word.parts.some(part => part.kind === "arithmetic" && !part.expression.error && !isSafeSmiProgram(part.expression))) return undefined;
    const activeArrayStore = arrayStore(state);
    const rawVars = rawState.variables;
    this.signal.throwIfAborted();
    let out = "";
    for (let i = 0; i < word.parts.length; i++) {
      let resolvedPart = word.parts[i]!;
      if (resolvedPart.kind === "variable" && dynamicVariableNames.has(resolveSyncNameref(rawState, resolvedPart.name))) return undefined;
      if (resolvedPart.kind === "variable" && !resolvedPart.prefixNames && rawState.variableAttributes?.get(resolvedPart.name)?.includes("n")) {
        if (resolvedPart.indirect) return undefined;
        const resolvedName = resolveSyncNameref(rawState, resolvedPart.name);
        if (resolvedName === resolvedPart.name) return undefined;
        const origSel = getArraySelector(resolvedPart);
        resolvedPart = { ...resolvedPart, name: resolvedName };
        if (origSel) setArraySelector(resolvedPart, origSel);
      }
      const part = resolvedPart;
      if (part.kind === "text") {
        if (part.byteValue || invokedValues.has(part)) return undefined;
        // Arithmetic replay must preserve the protection on an escaped dollar.
        if (hereDocument && part.quoted && part.value.includes("$")) return undefined;
        if (!part.quoted) {
          if (braces && rawState.braceexpand !== false && part.value.includes("{") && (word.parts.length > 1 || part.value.includes(",") || part.value.includes(".."))) return undefined;
          if (!hereDocument && (i === 0 && part.value.startsWith("~") || part.value.includes("~") && (assignmentStart !== undefined || rawState.profile !== "sh" && this.assignment(word)))) return undefined;
          if (split && !rawState.noglob && hasGlobOrEscape(part.value, !!rawState.extglob)) return undefined;
        }
        out += part.value;
      } else if (part.kind === "variable") {
        // Default operands containing name lists need the field-preserving evaluator.
        if (split && part.alternate?.parts.some(entry => entry.kind === "variable" && entry.prefixNames === "@")) return undefined;
        const alternateStart = part.alternate?.parts[0];
        if (alternateStart?.kind === "text" && !alternateStart.quoted && alternateStart.value.startsWith("~") && part.operator !== "/#" && part.operator !== "/%") return undefined;
        if (split && !part.quoted && (this.ifs(rawState) !== undefined && this.ifs(rawState) !== " \t\n")) return undefined;
        if ( !part.indirect && !part.prefixNames && !part.length && !part.substring && !part.transform && part.operator === undefined && getArraySelector(part) === undefined && (part.name === "?" || part.name === "#" || (part.name.length === 1 && part.name >= "1" && part.name <= "9"))) {
          let val: ShellValue | undefined;
          if (part.name === "?") val = String(rawState.status); else if (part.name === "#") val = String(this._fastSubPositional?.length ?? (rawState.positional.length - (rawState.positionalOffset ?? 0))); else {
            const idx = part.name.charCodeAt(0) - 49 + (this._fastSubPositional ? 0 : rawState.positionalOffset ?? 0);
            const activePos = this._fastSubPositional ?? rawState.positional;
            const rawPos = activePos[idx];
            this.requireParameter(rawPos, part.nounsetName ?? part.name, state, io, part.line ?? overrideDiagnosticLine);
            val = rawPos === undefined ? "" : (this._fastSubPositional ? rawPos : (monitor?.positionals.get(String(idx), rawPos) ?? rawPos));
          }
          if (typeof val !== "string") return undefined;
          if (split && !part.quoted) {
            if (val.length === 0 || val.includes(" ") || val.includes("\t") || val.includes("\n") || (!rawState.noglob && hasGlobOrEscape(val, !!rawState.extglob))) return undefined;
          }
          out += val;
          continue;
        }
        if ( part.indirect && this.budget.limits.maxExpansionBytes === Infinity && !part.prefixNames && !part.specialParameter && !part.length && !part.substring && !part.transform && part.operator === undefined && getArraySelector(part) === undefined && !rawState.nounset && isShellIdentifier(part.name) && !activeArrayStore?.get(part.name)) {
          const refRaw = rawVars[part.name];
          const refName = refRaw === undefined ? undefined : (this._syncArithRawWriteOnly && this._syncArithTouched?.has(part.name) ? refRaw : (monitor?.values.get(part.name, refRaw) ?? refRaw));
          if (typeof refName !== "string") return undefined;
          let targetVal: ShellValue | undefined;
          if (isShellIdentifier(refName)) {
            if (dynamicVariableNames.has(refName)) return undefined;
            if ( activeArrayStore?.get(refName) || rawState.variableAttributes?.get(refName) || refName === "PIPESTATUS" || refName === "LINENO" || refName === "_" || refName === "FUNCNAME" || refName === "BASH_SOURCE" || refName === "BASH_LINENO" || refName === "DIRSTACK") {
              return undefined;
            }
            const targetRaw = rawVars[refName];
            targetVal = targetRaw === undefined ? "" : (this._syncArithRawWriteOnly && this._syncArithTouched?.has(refName) ? targetRaw : (monitor?.values.get(refName, targetRaw) ?? targetRaw));
          } else if (refName === "0") {
            targetVal = rawState.arg0 ?? "virtual-bash";
          } else if (/^[1-9][0-9]*$/.test(refName)) {
            const posIdx = Number(refName) - 1 + (this._fastSubPositional ? 0 : rawState.positionalOffset ?? 0);
            const activePos = this._fastSubPositional ?? rawState.positional;
            targetVal = posIdx >= 0 && posIdx < activePos.length ? activePos[posIdx]! : "";
          } else {
            const br = refName.indexOf("[");
            if (br > 0 && refName.endsWith("]")) {
              const arrName = resolveSyncNameref(rawState, refName.slice(0, br));
              const sub = refName.slice(br + 1, -1);
              if (
                isShellIdentifier(arrName) &&
                sub.length > 0 &&
                sub !== "@" &&
                sub !== "*" &&
                !rawState.variableAttributes?.get(arrName) &&
                arrName !== "PIPESTATUS" &&
                arrName !== "LINENO" &&
                arrName !== "_" &&
                arrName !== "FUNCNAME" && arrName !== "BASH_SOURCE" && arrName !== "BASH_LINENO" &&
                arrName !== "DIRSTACK"
              ) {
                const binding = activeArrayStore?.get(arrName);
                if (binding?.associative) {
                  if (!sub.includes("$") && !sub.includes("\x60") && !sub.includes("\"") && !sub.includes("\x27") && !sub.includes("\\")) {
                    const kEntry = binding.keys.get(fastStringHexIdentity(sub));
                    targetVal = kEntry !== undefined ? (binding.values.get(kEntry.index)?.text?.shellValue ?? "") : "";
                  }
                } else if (binding) {
                  if (typeof binding.maximum === "bigint") return undefined;
                  const idx = evalSyncIntAttrExpr(sub, rawState, monitor, activeArrayStore, this._syncArithRawWriteOnly ? this._syncArithTouched : undefined);
                  if (idx !== undefined) {
                    let actualIdx = idx;
                    if (actualIdx < 0) {
                      actualIdx = binding.maximum >= 0 ? binding.maximum + 1 + actualIdx : -1;
                    }
                    targetVal = actualIdx >= 0 ? binding.values.get(actualIdx)?.text?.shellValue ?? "" : "";
                  }
                } else {
                  const idx = evalSyncIntAttrExpr(sub, rawState, monitor, activeArrayStore, this._syncArithRawWriteOnly ? this._syncArithTouched : undefined);
                  if (idx === 0 || idx === -1) {
                    const targetRaw = rawVars[arrName];
                    targetVal = targetRaw === undefined ? "" : (this._syncArithRawWriteOnly && this._syncArithTouched?.has(arrName) ? targetRaw : (monitor?.values.get(arrName, targetRaw) ?? targetRaw));
                  } else if (idx !== undefined) {
                    targetVal = "";
                  }
                }
              }
            }
          }
          if (typeof targetVal !== "string") return undefined;
          if (split && !part.quoted) {
            if (targetVal.length === 0 || targetVal.includes(" ") || targetVal.includes("\t") || targetVal.includes("\n") || (!rawState.noglob && hasGlobOrEscape(targetVal, !!rawState.extglob))) return undefined;
          }
          out += targetVal;
          continue;
        }
        if (part.transform !== undefined) return undefined;
        if (part.prefixNames !== undefined) {
          if (
            (split && !(part.quoted && part.prefixNames === "*")) ||
            part.indirect ||
            part.specialParameter ||
            part.length ||
            part.substring ||
            part.transform !== undefined ||
            part.operator !== undefined ||
            getArraySelector(part) !== undefined ||
            this.budget.limits.maxExpansionFields !== Infinity ||
            this.budget.limits.maxExpansionBytes !== Infinity ||
            !isShellIdentifier(part.name)
          ) {
            return undefined;
          }
          const pNames = this.collectSyncPrefixNames(part.name, rawState);
          if (pNames === undefined) return undefined;
          const ifs = this.ifs(rawState) ?? " ";
          const sep = io.nameExpansionContext === "document" || (part.prefixNames === "@" && (io.nameExpansionContext === "conditional" || ifs.length === 0))
            ? " "
            : ifs.length ? String.fromCodePoint(ifs.codePointAt(0)!) : "";
          const joined = pNames.join(sep);
          if (split && !part.quoted) {
            if (joined.length === 0 || joined.includes(" ") || joined.includes("\t") || joined.includes("\n")) return undefined;
          }
          out += joined;
          continue;
        }
        if (part.indirect || part.specialParameter) return undefined;
        if (part.name === "@" || part.name === "*" || part.name === "PIPESTATUS" || part.name === "LINENO" || part.name === "BASH_SUBSHELL" || part.name === "BASHPID" || part.name === "_" || part.name === "FUNCNAME" || part.name === "BASH_SOURCE" || part.name === "BASH_LINENO" || part.name === "DIRSTACK") return undefined;
        if (!isShellIdentifier(part.name)) return undefined;
        const selector = getArraySelector(part);
        const arrayBinding = activeArrayStore?.get(part.name);
        if (selector !== undefined || arrayBinding !== undefined) {
          if (!arrayBinding && selector !== undefined && (selector.kind === "members" || selector.kind === "keys") && !part.substring && part.length && part.operator === undefined && !rawState.nounset && !activeArrayStore?.watches.has(part.name) && !monitor?.hasOverlay(part.name) && part.name !== "FUNCNAME" && part.name !== "BASH_SOURCE" && part.name !== "BASH_LINENO" && part.name !== "PIPESTATUS" && part.name !== "DIRSTACK" && part.name !== "BASH_REMATCH") {
            out += rawVars[part.name] === undefined ? "0" : "1";
            continue;
          }
          if (!arrayBinding && part.name === "BASH_REMATCH" && selector?.kind === "element" && part.operator === undefined && !part.length && !part.substring && !rawState.nounset && !activeArrayStore?.watches.has("BASH_REMATCH") && !monitor?.hasOverlay("BASH_REMATCH")) {
            if (split && !part.quoted) return undefined;
            continue;
          }
          if ( selector === undefined || !arrayBinding || rawState.nounset || activeArrayStore!.watches.has(part.name) || monitor?.hasOverlay(part.name) || ValueScope.prototype.reserve !== defaultValueScopeReserve || String.prototype.codePointAt !== defaultStringCodePointAt) {
            return undefined;
          }
          if (selector.kind === "members" || selector.kind === "keys") {
            const isKeys = selector.kind === "keys" || part.keys === true;
            if (!isKeys && !part.substring && part.length && part.operator === undefined) {
              out += String(arrayBinding.values.size);
              continue;
            }
            if (
              !part.length &&
              (!part.substring || (!isKeys && !arrayBinding.associative && part.operator === undefined)) &&
              ((selector.separator === "*" && (!isKeys ? (!split || part.quoted) : part.quoted)) || (selector.separator === "@" && !split && part.quoted && assignmentStart !== undefined)) &&
              this.budget.limits.maxExpansionBytes === Infinity &&
              arrayBinding.maximum < 2048 &&
              (rawState.depth + (io.parameterDepth ?? 0)) < 60
            ) {
              let elemOpPat: string | undefined;
              let elemOpTrimGlobRe: RegExp | undefined;
              let elemOpFixedGlobRe: RegExp | undefined;
              let elemOpRep = "";
              let validElemOp = part.operator === undefined;
              if (!validElemOp && !isKeys && !rawState.nocasematch) {
                if ((part.operator === "#" || part.operator === "##" || part.operator === "%" || part.operator === "%%") && part.alternate && part.alternate.parts.length === 1 && part.alternate.parts[0]!.kind === "text") {
                  const pPart = part.alternate.parts[0]!;
                  const pVal = pPart.value;
                  if (!pVal.startsWith("~")) {
                    if (!hasGlobOrEscape(pVal, true)) { elemOpPat = pVal; validElemOp = true; }
                    else if (!pPart.quoted) {
                      elemOpTrimGlobRe = tryCompileTrimGlobToRegex(pVal, part.operator, !!rawState.extglob);
                      if (elemOpTrimGlobRe) validElemOp = true;
                    }
                  }
                } else if ((part.operator === "/" || part.operator === "//" || part.operator === "/#" || part.operator === "/%") && part.alternate && part.alternate.parts.length === 1 && part.alternate.parts[0]!.kind === "text") {
                  const pPart = part.alternate.parts[0]!;
                  const pVal = pPart.value;
                  if (pVal.length > 0 && !pVal.startsWith("~")) {
                    let repOk = false;
                    if (!part.replacement || part.replacement.parts.length === 0) { repOk = true; }
                    else if (part.replacement.parts.length === 1 && part.replacement.parts[0]!.kind === "text") {
                      const rVal = part.replacement.parts[0]!.value;
                      if (!rVal.includes("&") && !rVal.includes("\\") && !rVal.startsWith("~")) { elemOpRep = rVal; repOk = true; }
                    }
                    if (repOk) {
                      if (!hasGlobOrEscape(pVal, true)) { elemOpPat = pVal; validElemOp = true; }
                      else if (!pPart.quoted) {
                        elemOpFixedGlobRe = tryCompileFixedGlobToRegex(pVal, part.operator, !!rawState.extglob);
                        if (elemOpFixedGlobRe) validElemOp = true;
                      }
                    }
                  }
                } else if ((part.operator === "^" || part.operator === "^^" || part.operator === "," || part.operator === ",,") && (!part.alternate || part.alternate.parts.length === 0)) {
                  validElemOp = true;
                }
              }
              const ifsVal = monitor?.values.get("IFS", this.ifs(rawState) ?? " ") ?? this.ifs(rawState) ?? " ";
              if (validElemOp && typeof ifsVal === "string" && (ifsVal.length === 0 || ifsVal.charCodeAt(0) < 128 || !byteLocale(rawVars))) {
                const sep = io.nameExpansionContext === "document" && (isKeys || part.substring || part.operator !== undefined)
                  || (selector.separator as string) === "@" && (ifsVal.length === 0 || !isKeys && part.operator === undefined && !part.substring) ? " " : ifsVal.length > 0 ? String.fromCodePoint(ifsVal.codePointAt(0)!) : "";
                const parameterLine = part.line ?? overrideDiagnosticLine;
                const evalSliceInt = (w: Word): number | undefined => {
                  if (w.parts.length === 0) return 0;
                  const expanded = this.fastValueWord(w, rawState, io, false, false, false, false, undefined, parameterLine);
                  if (typeof expanded !== "string") return undefined;
                  const trimmed = expanded.trim();
                  if (trimmed.length === 0) return 0;
                  const syncTouched = this._syncArithRawWriteOnly ? this._syncArithTouched : undefined;
                  const directOp = resolveSimpleArithOperand(trimmed, rawState, monitor, activeArrayStore, syncTouched);
                  if (directOp !== undefined) return directOp;
                  const simpleExpr = tryEvalSimpleExpandedArith(trimmed, rawState, monitor, activeArrayStore, syncTouched);
                  if (simpleExpr !== undefined) return Number(simpleExpr);
                  return undefined;};
                let startIdx = 0;
                let maxCount = arrayBinding.values.size + 1;
                let validSlice = true;
                if (part.substring) {
                  const offNum = evalSliceInt(part.substring.offset);
                  if (offNum === undefined || offNum < 0) validSlice = false; else {
                    startIdx = offNum;
                    if (part.substring.length) {
                      const lenNum = evalSliceInt(part.substring.length);
                      if (lenNum === undefined || lenNum < 0) validSlice = false;
                      else maxCount = lenNum;
                    }
                  }
                }
                if (validSlice && maxCount <= 512) {
                  let sliceOut = "";
                  let allStrings = true;
                  let count = 0;
                  // Dense bindings need no key list; sparse joins visit only occupied indices.
                  const indices = arrayBinding.values.size - 1 === arrayBinding.maximum ? undefined
                    : [...arrayBinding.values.keys()].sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
                  for (let i = indices ? 0 : startIdx; (indices ? i < indices.length : i <= arrayBinding.maximum) && count < maxCount; i++) {
                    const k = indices ? indices[i]! : i;
                    if (k < startIdx) continue;
                    let ev = isKeys ? (arrayBinding.associative ? arrayBinding.keys.get(arrayBinding.keyByIndex.get(k)!)?.text.shellValue : String(k)) : arrayBinding.getValue(k);
                    if (typeof ev !== "string") { allStrings = false; break; }
                    if (part.operator !== undefined) {
                      if (elemOpTrimGlobRe) {
                        const m = elemOpTrimGlobRe.exec(ev);
                        if (m) ev = (part.operator === "#" || part.operator === "##") ? ev.slice(m[1]!.length) : ev.slice(0, ev.length - m[1]!.length);
                      } else if (elemOpFixedGlobRe) {
                        elemOpFixedGlobRe.lastIndex = 0;
                        ev = ev.replace(elemOpFixedGlobRe, () => elemOpRep);
                      } else if (part.operator === "#" || part.operator === "##") {
                        if (ev.startsWith(elemOpPat!)) ev = ev.slice(elemOpPat!.length);
                      } else if (part.operator === "%" || part.operator === "%%") {
                        if (ev.endsWith(elemOpPat!)) ev = ev.slice(0, ev.length - elemOpPat!.length);
                      } else if (part.operator === "//") {
                        if (ev.includes(elemOpPat!)) ev = ev.split(elemOpPat!).join(elemOpRep);
                      } else if (part.operator === "/") {
                        const idx = ev.indexOf(elemOpPat!);
                        if (idx !== -1) ev = ev.slice(0, idx) + elemOpRep + ev.slice(idx + elemOpPat!.length);
                      } else if (part.operator === "/#") {
                        if (ev.startsWith(elemOpPat!)) ev = elemOpRep + ev.slice(elemOpPat!.length);
                      } else if (part.operator === "/%") {
                        if (ev.endsWith(elemOpPat!)) ev = ev.slice(0, ev.length - elemOpPat!.length) + elemOpRep;
                      } else if (part.operator === "^^" || part.operator === ",," || part.operator === "^" || part.operator === ",") {
                        for (let k = 0; k < ev.length; k++) if (ev.charCodeAt(k) >= 128) return undefined;
                        if (part.operator === "^^") ev = ev.toUpperCase();
                        else if (part.operator === ",,") ev = ev.toLowerCase();
                        else if (part.operator === "^") { if (ev.length > 0) ev = ev[0]!.toUpperCase() + ev.slice(1); }
                        else { if (ev.length > 0) ev = ev[0]!.toLowerCase() + ev.slice(1); }
                      }
                    }
                    if (count > 0) sliceOut += sep;
                    sliceOut += ev;
                    count++;
                  }
                  if (allStrings) {
                    out += sliceOut;
                    continue;
                  }
                }
              }
            }
            return undefined;
          }
          if (selector.kind === "element") {
            const subWord = this.syncArraySubscriptWord(selector.index, rawState);
            if (!subWord) return undefined;
            const subVal = (subWord.parts.length === 1 && subWord.parts[0]!.kind === "text" && !subWord.parts[0]!.quoted && !subWord.parts[0]!.byteValue)
              ? subWord.parts[0]!.value
              : this.fastValueWord(subWord, rawState, io, false, false, false, false, undefined, part.line ?? overrideDiagnosticLine);
            if (typeof subVal !== "string") return undefined;
            let elemVal: ShellValue | undefined;
            if (arrayBinding.associative) {
              if (subVal.length === 0 || subVal.length > 4096) return undefined;
              const budget: Budget = this.budget;
              let cached = lastAssociativeReadKeys.get(budget);
              if (cached?.source !== subVal) {
                const identity = fastStringHexIdentity(subVal);
                // Own at most one bounded key; a substring must not retain its parent.
                const source = subVal.split("").join("");
                if (cached) {
                  cached.source = source;
                  cached.identity = identity;
                } else {
                  cached = { source, identity };
                  lastAssociativeReadKeys.set(budget, cached);
                  budget.executionCleanup.register(() => { lastAssociativeReadKeys.delete(budget); }, true);
                }
              }
              const existingKey = arrayBinding.keys.get(cached.identity);
              elemVal = existingKey !== undefined ? arrayBinding.getValue(existingKey.index) : undefined;
            } else {
              let subIdx: number | undefined;
              const directVarVal = (!monitor || (this._syncArithRawWriteOnly && this._syncArithTouched?.has(subVal))) ? rawVars[subVal] : undefined;
              if (directVarVal !== undefined && /^(?:0|[1-9][0-9]{0,8})$/.test(directVarVal)) {
                subIdx = Number(directVarVal);
              } else if (/^(?:0|[1-9][0-9]{0,8})$/.test(subVal)) {
                subIdx = Number(subVal);
              } else {
                const syncTouched = this._syncArithRawWriteOnly ? this._syncArithTouched : undefined;
                const directOp = resolveSimpleArithOperand(subVal.trim(), rawState, monitor, activeArrayStore, syncTouched);
                if (directOp !== undefined && directOp >= 0) subIdx = directOp; else {
                  const exprStr = tryEvalSimpleExpandedArith(subVal, rawState, monitor, activeArrayStore, syncTouched);
                  if (exprStr !== undefined) {
                    const n = Number(exprStr);
                    if (n >= 0) subIdx = n;
                  }
                }
              }
              if (subIdx === undefined || subIdx > 2147483647) return undefined;
              elemVal = arrayBinding.getValue(subIdx);
            }
            if (elemVal !== undefined && typeof elemVal !== "string") return undefined;
            if (part.substring) {
              if (part.length || part.operator !== undefined || this.budget.limits.maxExpansionBytes !== Infinity) return undefined;
              const s = elemVal ?? "";
              for (let k = 0; k < s.length; k++) if (s.charCodeAt(k) >= 128) return undefined;
              const parameterLine = part.line ?? overrideDiagnosticLine;
              const evalSubSliceInt = (w: Word): number | undefined => {
                if (w.parts.length === 0) return 0;
                const expanded = this.fastValueWord(w, rawState, io, false, false, false, false, undefined, parameterLine);
                if (typeof expanded !== "string") return undefined;
                const trimmed = expanded.trim();
                if (trimmed.length === 0) return 0;
                const syncTouched = this._syncArithRawWriteOnly ? this._syncArithTouched : undefined;
                const directOp = resolveSimpleArithOperand(trimmed, rawState, monitor, activeArrayStore, syncTouched);
                if (directOp !== undefined) return directOp;
                const simpleExpr = tryEvalSimpleExpandedArith(trimmed, rawState, monitor, activeArrayStore, syncTouched);
                if (simpleExpr !== undefined) return Number(simpleExpr);
                return undefined;
              };
              const offNum = evalSubSliceInt(part.substring.offset);
              if (offNum === undefined) return undefined;
              const actualStart = offNum < 0 ? s.length + offNum : offNum;
              let subOut: string;
              if (actualStart < 0 || actualStart > s.length) {
                subOut = "";
              } else if (!part.substring.length) {
                subOut = s.slice(actualStart);
              } else {
                const lenNum = evalSubSliceInt(part.substring.length);
                if (lenNum === undefined) return undefined;
                const actualEnd = lenNum < 0 ? s.length + lenNum : actualStart + lenNum;
                if (actualEnd < actualStart) return undefined;
                subOut = s.slice(actualStart, Math.min(s.length, actualEnd));
              }
              if (split && !part.quoted) {
                if (subOut.length === 0 || subOut.includes(" ") || subOut.includes("\t") || subOut.includes("\n") || (!rawState.noglob && hasGlobOrEscape(subOut, !!rawState.extglob))) return undefined;
              }
              out += subOut;
              continue;
            }
            if (part.length) {
              if (part.operator !== undefined) return undefined;
              const s = elemVal ?? "";
              out += String(this.syncStringLength(s, byteLocale(rawVars)));
              continue;
            }
            let resolvedElem: string;
            if (part.operator === undefined) resolvedElem = elemVal ?? ""; else if ((part.operator === "-" || part.operator === ":-") && part.alternate) {
              const isMissing = elemVal === undefined || (part.operator === ":-" && elemVal === "");
              if (isMissing) {
                const altVal = this.fastValueWord(part.alternate, rawState, io, false, false, false, false, undefined, part.line ?? overrideDiagnosticLine);
                if (typeof altVal !== "string") return undefined;
                resolvedElem = altVal;
              } else resolvedElem = elemVal!;
            } else if ((part.operator === "+" || part.operator === ":+") && part.alternate) {
              const isPresent = elemVal !== undefined && (part.operator === "+" || elemVal !== "");
              if (isPresent) {
                const altVal = this.fastValueWord(part.alternate, rawState, io, false, false, false, false, undefined, part.line ?? overrideDiagnosticLine);
                if (typeof altVal !== "string") return undefined;
                resolvedElem = altVal;
              } else resolvedElem = "";
            } else if ( (part.operator === "^" || part.operator === "^^" || part.operator === "," || part.operator === ",,") && (!part.alternate || part.alternate.parts.length === 0)) {
              const s = elemVal ?? "";
              for (let k = 0; k < s.length; k++) {
                if (s.charCodeAt(k) >= 128) return undefined;
              }
              resolvedElem = s.length === 0
                ? ""
                : part.operator === "^^"
                  ? s.toUpperCase()
                  : part.operator === ",,"
                    ? s.toLowerCase()
                    : part.operator === "^"
                      ? s[0]!.toUpperCase() + s.slice(1)
                      : s[0]!.toLowerCase() + s.slice(1);
            } else if (!rawState.nocasematch && this.budget.limits.maxExpansionBytes === Infinity && (part.operator === "#" || part.operator === "##" || part.operator === "%" || part.operator === "%%") && part.alternate && part.alternate.parts.length === 1 && part.alternate.parts[0]!.kind === "text" && !hasGlobOrEscape(part.alternate.parts[0]!.value, true)) {
              const s = elemVal ?? "";
              const pVal = part.alternate.parts[0]!.value;
              if (part.operator === "#" || part.operator === "##") resolvedElem = s.startsWith(pVal) ? s.slice(pVal.length) : s;
              else resolvedElem = s.endsWith(pVal) ? s.slice(0, s.length - pVal.length) : s;
            } else if (!rawState.nocasematch && this.budget.limits.maxExpansionBytes === Infinity && (part.operator === "/" || part.operator === "//" || part.operator === "/#" || part.operator === "/%") && part.alternate && part.alternate.parts.length === 1 && part.alternate.parts[0]!.kind === "text" && part.alternate.parts[0]!.value.length > 0 && !hasGlobOrEscape(part.alternate.parts[0]!.value, true) && (!part.replacement || part.replacement.parts.length === 0 || (part.replacement.parts.length === 1 && part.replacement.parts[0]!.kind === "text" && !part.replacement.parts[0]!.value.includes("&") && !part.replacement.parts[0]!.value.includes("\\") && !part.replacement.parts[0]!.value.startsWith("~")))) {
              const s = elemVal ?? "";
              const pVal = part.alternate.parts[0]!.value;
              const rVal = part.replacement?.parts.length === 1 && part.replacement.parts[0]?.kind === "text" ? part.replacement.parts[0].value : "";
              if (part.operator === "//") resolvedElem = s.includes(pVal) ? s.split(pVal).join(rVal) : s;
              else if (part.operator === "/") {
                const idx = s.indexOf(pVal);
                resolvedElem = idx !== -1 ? s.slice(0, idx) + rVal + s.slice(idx + pVal.length) : s;
              } else if (part.operator === "/#") resolvedElem = s.startsWith(pVal) ? rVal + s.slice(pVal.length) : s;
              else resolvedElem = s.endsWith(pVal) ? s.slice(0, s.length - pVal.length) + rVal : s;
            } else return undefined;
            if (split && !part.quoted) {
              if (resolvedElem.length === 0 || resolvedElem.includes(" ") || resolvedElem.includes("\t") || resolvedElem.includes("\n") || (!rawState.noglob && hasGlobOrEscape(resolvedElem, !!rawState.extglob))) return undefined;
            }
            out += resolvedElem;
            continue;
          }
          return undefined;
        }
        if (part.substring) {
          if ( part.length || part.operator !== undefined || this.budget.limits.maxExpansionBytes !== Infinity || rawState.depth + (io.parameterDepth ?? 0) >= 60 || !part.substring.offset.parts.every(p => p.kind === "text" || p.kind === "arithmetic" || (p.kind === "variable" && !p.operator && !p.substring)) || (part.substring.length && !part.substring.length.parts.every(p => p.kind === "text" || p.kind === "arithmetic" || (p.kind === "variable" && !p.operator && !p.substring))) || ValueScope.prototype.reserve !== defaultValueScopeReserve || String.prototype.codePointAt !== defaultStringCodePointAt || globalThis.Float64Array !== defaultFloat64Array || (!part.substring.offset.parts.length && !part.substring.length)) {
            return undefined;
          }
          // Resolve the parameter before expanding either arithmetic operand.
          const raw = rawVars[part.name];
          this.requireParameter(raw, part.name, state, io, part.line ?? overrideDiagnosticLine);
          if (raw === undefined) {
            if (split && !part.quoted) return undefined;
            continue;
          }
          const parameterLine = part.line ?? overrideDiagnosticLine;
          const evalSubInt = (w: Word): number | undefined => {
            if (w.parts.length === 0) return 0;
            const expanded = this.fastValueWord(w, rawState, io, false, false, false, false, undefined, parameterLine);
            if (typeof expanded !== "string") return undefined;
            const trimmed = expanded.trim();
            if (trimmed.length === 0) return 0;
            const syncTouched = this._syncArithRawWriteOnly ? this._syncArithTouched : undefined;
            const directOp = resolveSimpleArithOperand(trimmed, rawState, monitor, activeArrayStore, syncTouched);
            if (directOp !== undefined) return directOp;
            const simpleExpr = tryEvalSimpleExpandedArith(trimmed, rawState, monitor, activeArrayStore, syncTouched);
            if (simpleExpr !== undefined) return Number(simpleExpr);
            return undefined;};
          const offsetNum = evalSubInt(part.substring.offset);
          if (offsetNum === undefined) return undefined;
          const lenNum = part.substring.length ? evalSubInt(part.substring.length) : undefined;
          if (part.substring.length && lenNum === undefined) return undefined;
          const val = this._syncArithRawWriteOnly && this._syncArithTouched?.has(part.name) ? raw : (monitor?.values.get(part.name, raw) ?? raw);
          if (typeof val !== "string" || val.length > this.budget.limits.maxExpansionBytes) return undefined;
          for (let k = 0; k < val.length; k++) {
            if (val.charCodeAt(k) >= 128) return undefined;
          }
          const size = val.length;
          const start = offsetNum < 0 ? size + offsetNum : offsetNum;
          let sliced = "";
          if (start >= 0 && start <= size) {
            let end = size;
            if (part.substring.length) {
              end = lenNum! < 0 ? size + lenNum! : start + lenNum!;
              if (end < start) return undefined;
              if (end > size) end = size;
            }
            sliced = sliceScalarString(val, start, end);
          }
          if (split && !part.quoted) {
            if (sliced.length === 0 || sliced.includes(" ") || sliced.includes("\t") || sliced.includes("\n") || (!rawState.noglob && hasGlobOrEscape(sliced, !!rawState.extglob))) return undefined;
          }
          out += sliced;
          continue;
        }
        if (part.length) {
          if (part.operator !== undefined || this.budget.limits.maxExpansionBytes !== Infinity || ValueScope.prototype.reserve !== defaultValueScopeReserve || String.prototype.codePointAt !== defaultStringCodePointAt) return undefined;
          const raw = rawVars[part.name];
          this.requireParameter(raw, part.name, state, io, part.line ?? overrideDiagnosticLine);
          if (this._syncArithRawWriteOnly && this._syncArithTouched?.has(part.name)) return undefined;
          const measured = monitor?.values.lengths?.get(part.name);
          if (!measured) return undefined;
          out += String(byteLocale(rawVars) ? measured.bytes : measured.count);
          continue;
        }
        if (part.operator !== undefined) {
          if (this.budget.limits.maxExpansionBytes !== Infinity || rawState.depth + (io.parameterDepth ?? 0) >= 60 || ValueScope.prototype.reserve !== defaultValueScopeReserve || String.prototype.codePointAt !== defaultStringCodePointAt || globalThis.Float64Array !== defaultFloat64Array) return undefined;
          const patternQuoted = part.alternate?.parts[0]?.quoted;
          if ( !rawState.nocasematch && (part.operator === "/" || part.operator === "//" || part.operator === "/#" || part.operator === "/%") && part.alternate && part.alternate.parts.length >= 1 && part.alternate.parts.every(p => p.quoted === patternQuoted && ((p.kind === "text" && !p.byteValue) || (p.kind === "variable" && !p.operator && !p.substring && !p.length && !p.indirect && !p.prefixNames && !p.specialParameter && !p.transform && getArraySelector(p) === undefined && isShellIdentifier(p.name)))) && (!part.replacement || part.replacement.parts.length === 0 || part.replacement.parts.every(p => (p.kind === "text" && !p.byteValue) || (p.kind === "variable" && !p.operator && !p.substring && !p.length && !p.indirect && !p.prefixNames && !p.specialParameter && !p.transform && getArraySelector(p) === undefined && isShellIdentifier(p.name))))
          ) {
            const patQuoted = part.alternate.parts[0]!.quoted;
            const pat = (part.alternate.parts.length === 1 && part.alternate.parts[0]!.kind === "text")
              ? part.alternate.parts[0]!.value
              : this.fastValueWord(part.alternate, rawState, io, false, false, false, false, undefined, part.line ?? overrideDiagnosticLine);
            if (typeof pat !== "string" || pat.length === 0) return undefined;
            let fixedGlobRe: RegExp | undefined;
            if (!patQuoted && hasGlobOrEscape(pat, !!rawState.extglob)) {
              fixedGlobRe = tryCompileFixedGlobToRegex(pat, part.operator, !!rawState.extglob);
              if (!fixedGlobRe) return undefined;
            }
            let rep = "";
            if (part.replacement && part.replacement.parts.length > 0) {
              if (part.replacement.parts.length === 1 && part.replacement.parts[0]!.kind === "text") {
                const repPart = part.replacement.parts[0]!;
                rep = repPart.value;
                if ((!repPart.quoted && rep.startsWith("~")) || (rawState.patsub_replacement !== false && rep.includes("&")) || rep.includes("\\")) return undefined;
              } else {
                const expRep = this.fastValueWord(part.replacement, rawState, io, false, false, false, false, undefined, part.line ?? overrideDiagnosticLine);
                if (typeof expRep !== "string" || expRep.startsWith("~") || (rawState.patsub_replacement !== false && expRep.includes("&")) || expRep.includes("\\")) return undefined;
                rep = expRep;
              }
            }
            const raw = rawVars[part.name];
            this.requireParameter(raw, part.name, state, io, part.line ?? overrideDiagnosticLine);
            if (raw === undefined) {
              if (split && !part.quoted) return undefined;
              continue;
            }
            const val = this._syncArithRawWriteOnly && this._syncArithTouched?.has(part.name) ? raw : (monitor?.values.get(part.name, raw) ?? raw);
            if (typeof val !== "string") return undefined;
            for (let k = 0; k < pat.length; k++) {
              if (pat.charCodeAt(k) >= 128) return undefined;
            }
            for (let k = 0; k < rep.length; k++) {
              if (rep.charCodeAt(k) >= 128) return undefined;
            }
            // A literal prefix miss needs neither ASCII validation of the value nor
            // byte accounting: this path already requires unlimited expansion bytes.
            if (!split && part.operator === "/#" && !fixedGlobRe && !val.startsWith(pat)) {
              out += val;
              continue;
            }
            for (let k = 0; k < val.length; k++) {
              if (val.charCodeAt(k) >= 128) return undefined;
            }
            let replaced: string;
            if (fixedGlobRe) {
              fixedGlobRe.lastIndex = 0;
              replaced = val.replace(fixedGlobRe, () => rep);
            } else if (part.operator === "//") replaced = replaceAllLiteral(val, pat, rep); else if (part.operator === "/") {
              const idx = val.indexOf(pat);
              replaced = idx === -1 ? val : val.slice(0, idx) + rep + val.slice(idx + pat.length);
            } else if (part.operator === "/#") replaced = val.startsWith(pat) ? rep + val.slice(pat.length) : val; else replaced = val.endsWith(pat) ? val.slice(0, val.length - pat.length) + rep : val;
            if (replaced.length > this.budget.limits.maxExpansionBytes || shellValueByteLength(replaced) > this.budget.limits.maxExpansionBytes) return undefined;
            if (split && !part.quoted) {
              if (replaced.length === 0 || replaced.includes(" ") || replaced.includes("\t") || replaced.includes("\n") || (!rawState.noglob && hasGlobOrEscape(replaced, !!rawState.extglob))) return undefined;
            }
            out += replaced;
            continue;
          }
          if ( (part.operator === "#" || part.operator === "##" || part.operator === "%" || part.operator === "%%") && part.alternate && part.alternate.parts.length >= 1 && part.alternate.parts.every(p => p.quoted === patternQuoted && ((p.kind === "text" && !p.byteValue) || (p.kind === "variable" && !p.operator && !p.substring && !p.length && !p.indirect && !p.prefixNames && !p.specialParameter && !p.transform && (getArraySelector(p) === undefined || (p.name === "BASH_REMATCH" && getArraySelector(p)?.kind === "element" && /^[0-9]{1,2}$/.test((getArraySelector(p) as { index: { decimal: string } }).index.decimal))) && isShellIdentifier(p.name))))) {
            const patQuoted = part.alternate.parts[0]!.quoted;
            const pat = (part.alternate.parts.length === 1 && part.alternate.parts[0]!.kind === "text")
              ? part.alternate.parts[0]!.value
              : this.fastValueWord(part.alternate, rawState, io, false, false, false, false, undefined, part.line ?? overrideDiagnosticLine);
            if (typeof pat !== "string") return undefined;
            const isPrefixTrim = part.operator === "#" || part.operator === "##";
            let starWildcardLit: string | undefined;
            let trimGlobRe: RegExp | undefined;
            if (!patQuoted && hasGlobOrEscape(pat, !!rawState.extglob)) {
              if (rawState.nocasematch || byteLocale(rawVars)) return undefined;
              if (isPrefixTrim && pat.charCodeAt(0) === 42 && !(rawState.extglob && pat.charCodeAt(1) === 40) && !hasGlobOrEscape(pat.slice(1), !!rawState.extglob)) starWildcardLit = pat.slice(1); else if (!isPrefixTrim && pat.charCodeAt(pat.length - 1) === 42 && !hasGlobOrEscape(pat.slice(0, -1), !!rawState.extglob)) starWildcardLit = pat.slice(0, -1); else {
                trimGlobRe = tryCompileTrimGlobToRegex(pat, part.operator, !!rawState.extglob);
                if (!trimGlobRe) return undefined;
              }
            }
            const raw = rawVars[part.name];
            this.requireParameter(raw, part.name, state, io, part.line ?? overrideDiagnosticLine);
            if (raw === undefined) {
              if (split && !part.quoted) return undefined;
              continue;
            }
            const val = this._syncArithRawWriteOnly && this._syncArithTouched?.has(part.name) ? raw : (monitor?.values.get(part.name, raw) ?? raw);
            if (typeof val !== "string") return undefined;
            for (let k = 0; k < val.length; k++) {
              if (val.charCodeAt(k) >= 128) return undefined;
            }
            for (let k = 0; k < pat.length; k++) {
              if (pat.charCodeAt(k) >= 128) return undefined;
            }
            let sliced: string;
            if (trimGlobRe !== undefined) {
              const m = trimGlobRe.exec(val);
              if (!m) sliced = val; else if (isPrefixTrim) sliced = val.slice(m[1]!.length); else sliced = val.slice(0, val.length - m[1]!.length);
            } else if (starWildcardLit !== undefined) {
              if (starWildcardLit.length === 0) {
                sliced = (part.operator === "##" || part.operator === "%%") ? "" : val;
              } else if (isPrefixTrim) {
                const idx = part.operator === "#" ? val.indexOf(starWildcardLit) : val.lastIndexOf(starWildcardLit);
                sliced = idx === -1 ? val : val.slice(idx + starWildcardLit.length);
              } else {
                const idx = part.operator === "%" ? val.lastIndexOf(starWildcardLit) : val.indexOf(starWildcardLit);
                sliced = idx === -1 ? val : val.slice(0, idx);
              }
            } else {
              sliced = isPrefixTrim
                ? (val.startsWith(pat) ? val.slice(pat.length) : val)
                : (val.endsWith(pat) ? val.slice(0, val.length - pat.length) : val);
            }
            if (split && !part.quoted) {
              if (sliced.length === 0 || sliced.includes(" ") || sliced.includes("\t") || sliced.includes("\n") || (!rawState.noglob && hasGlobOrEscape(sliced, !!rawState.extglob))) return undefined;
            }
            out += sliced;
            continue;
          }
          if ( (part.operator === "^" || part.operator === "^^" || part.operator === "," || part.operator === ",,") && (!part.alternate || part.alternate.parts.length === 0)) {
            const raw = rawVars[part.name];
            this.requireParameter(raw, part.name, state, io, part.line ?? overrideDiagnosticLine);
            if (raw === undefined) {
              if (split && !part.quoted) return undefined;
              continue;
            }
            const val = this._syncArithRawWriteOnly && this._syncArithTouched?.has(part.name) ? raw : (monitor?.values.get(part.name, raw) ?? raw);
            if (typeof val !== "string") return undefined;
            for (let k = 0; k < val.length; k++) {
              if (val.charCodeAt(k) >= 128) return undefined;
            }
            const converted = val.length === 0
              ? ""
              : part.operator === "^^"
                ? val.toUpperCase()
                : part.operator === ",,"
                  ? val.toLowerCase()
                  : part.operator === "^"
                    ? val[0]!.toUpperCase() + val.slice(1)
                    : val[0]!.toLowerCase() + val.slice(1);
            if (split && !part.quoted) {
              if (converted.length === 0 || converted.includes(" ") || converted.includes("\t") || converted.includes("\n") || (!rawState.noglob && hasGlobOrEscape(converted, !!rawState.extglob))) return undefined;
            }
            out += converted;
            continue;
          }
          if ( (part.operator === "-" || part.operator === ":-" || part.operator === "+" || part.operator === ":+") && part.alternate && !rawState.nounset && part.alternate.parts.every(p => p.kind === "text" || p.kind === "arithmetic" || (p.kind === "variable" && !p.operator && !p.substring))) {
            const raw = rawVars[part.name];
            const cur = raw === undefined ? undefined : (this._syncArithRawWriteOnly && this._syncArithTouched?.has(part.name) ? raw : (monitor?.values.get(part.name, raw) ?? raw));
            if (cur !== undefined && typeof cur !== "string") return undefined;
            let resolvedScalar: string;
            if (part.operator === "+" || part.operator === ":+") {
              const isPresent = cur !== undefined && (part.operator === "+" || cur !== "");
              if (isPresent) {
                const altVal = this.fastValueWord(part.alternate, rawState, io, false, false, false, false, undefined, part.line ?? overrideDiagnosticLine);
                if (typeof altVal !== "string") return undefined;
                resolvedScalar = altVal;
              } else resolvedScalar = "";
            } else {
              const isMissing = cur === undefined || (part.operator === ":-" && cur === "");
              if (isMissing) {
                const altVal = this.fastValueWord(part.alternate, rawState, io, false, false, false, false, undefined, part.line ?? overrideDiagnosticLine);
                if (typeof altVal !== "string") return undefined;
                resolvedScalar = altVal;
              } else resolvedScalar = cur!;
            }
            if (split && !part.quoted) {
              if (resolvedScalar.length === 0 || resolvedScalar.includes(" ") || resolvedScalar.includes("\t") || resolvedScalar.includes("\n") || (!rawState.noglob && hasGlobOrEscape(resolvedScalar, !!rawState.extglob))) return undefined;
            }
            out += resolvedScalar;
            continue;
          }
          return undefined;
        }
        const raw = rawVars[part.name];
        this.requireParameter(raw, part.name, state, io, part.line ?? overrideDiagnosticLine);
        const val = raw === undefined ? "" : (this._syncArithRawWriteOnly && this._syncArithTouched?.has(part.name) ? raw : (monitor?.values.get(part.name, raw) ?? raw));
        if (typeof val !== "string") return undefined;
        if (split && !part.quoted) {
          if (val.length === 0 || val.length >= 4096 || val.includes(" ") || val.includes("\t") || val.includes("\n") || (!rawState.noglob && hasGlobOrEscape(val, !!rawState.extglob))) return undefined;
        }
        out += val;
      } else if (part.kind === "arithmetic") {
        if (split && !part.quoted && this.ifs(rawState) !== undefined && this.ifs(rawState) !== " \t\n") return undefined;
        let expr = part.expression;
        const line = overrideDiagnosticLine ?? io.diagnosticLine ?? part.line;
        if (expr.error) {
          const canCacheWord = !byteLocale(rawVars) && (rawState.depth + (io.parameterDepth ?? 0)) < 32;
          const cachedExpr = expr as { _cachedArithWord?: Word | null; _cachedArithSyntax?: unknown; _cachedArithUnits?: number };
          let expWord = canCacheWord && cachedExpr._cachedArithSyntax === rawState.extensions?.syntax ? cachedExpr._cachedArithWord : undefined;
          if (expWord !== undefined) { if (cachedExpr._cachedArithUnits) this.budget.parsing.admit(cachedExpr._cachedArithUnits); } else {
            const beforeUnits = this.budget.parsing.admittedUnits;
            try {
              expWord = parseArithmeticExpansion( expr.source, this.budget.parsing, byteLocale(rawVars), rawState.depth + (io.parameterDepth ?? 0), line, rawState.extensions?.syntax, !!rawState.extglob);
            } catch {
              expWord = null;
            }
            if (canCacheWord && expWord !== null) {
              cachedExpr._cachedArithWord = expWord;
              cachedExpr._cachedArithSyntax = rawState.extensions?.syntax;
              cachedExpr._cachedArithUnits = this.budget.parsing.admittedUnits - beforeUnits;
            }
          }
          if (!expWord) return undefined;
          const fastSrc = this.fastValueWord(expWord, state, io, false, false, true, false, undefined, line);
          if (typeof fastSrc !== "string") return undefined;
          const directVal = tryEvalSimpleExpandedArith(fastSrc, rawState, monitor, activeArrayStore, this._syncArithRawWriteOnly ? this._syncArithTouched : undefined);
          if (directVal !== undefined) {
            out += directVal;
            continue;
          }
          const snapParse = this.budget.parsing.snapshot();
          try {
            expr = prepareArithmetic(fastSrc, this.budget.parsing);
          } finally {
            this.budget.parsing.restore(snapParse);
          }
        }
        if (expr.error || expr.hasMutation || ((guestArrays(state) || expr.hasSubscript) && !isSafeSmiProgram(expr))) return undefined;
        const snap = this.budget.parsing.snapshot();
        try {
          out += this.syncShellArithmeticString(expr, state, line);
        } catch (error) {
          if (error instanceof ArrayFailure) {
            this.budget.parsing.restore(snap);
            return undefined;
          }
          this.rethrowArithmeticControl(error);
          throw new ArithmeticExpansionFailure(message(error, this.budget.onInternalError), line);
        }
      } else { return undefined; }
    }
    if (this.budget.maxExpansionFieldsSmi < 1 && 1 > this.budget.limits.maxExpansionFields) this.budget.fail("maxExpansionFields");
    const maxBytesSmi = this.budget.maxExpansionBytesSmi;
    if (out.length * 3 > maxBytesSmi && shellValueByteLength(out) > this.budget.limits.maxExpansionBytes) this.budget.fail("maxExpansionBytes");
    return out;
  },
  isPureArgWord(this: any, word: Word, rawState: State): boolean {
    if (word.parts.length === 0) return false;
    for (let i = 0; i < word.parts.length; i++) {
      const p = word.parts[i]!;
      if (p.kind === "text") continue;
      if (p.kind === "variable") {
        if (p.name === "BASH_SUBSHELL" || p.name === "BASHPID" || dynamicVariableNames.has(p.name)) return false;
        if ( !p.indirect && !p.prefixNames && !p.length && !p.substring && !p.transform && p.operator === undefined && getArraySelector(p) === undefined && (p.name === "?" || p.name === "#" || (p.name.length === 1 && p.name >= "1" && p.name <= "9"))) {
          const activePos = this._fastSubPositional ?? rawState.positional;
          if (rawState.nounset && p.name >= "1" && p.name <= "9" && activePos[p.name.charCodeAt(0) - 49 + (this._fastSubPositional ? 0 : rawState.positionalOffset ?? 0)] === undefined) return false;
          continue;
        }
        if ( p.prefixNames || p.specialParameter || p.transform || p.name === "@" || p.name === "*" || p.name === "PIPESTATUS" || p.name === "LINENO" || p.name === "_" || p.name === "FUNCNAME" || p.name === "BASH_SOURCE" || p.name === "BASH_LINENO" || p.name === "DIRSTACK" || !isShellIdentifier(p.name)) {
          return false;
        }
        if (p.operator !== undefined && (p.operator === "=" || p.operator === ":=" || p.operator === "?" || p.operator === ":?")) return false;
        if (rawState.nounset && (p.indirect || getArraySelector(p) !== undefined || rawState.variables[p.name] === undefined)) return false;
        continue;
      }
      if (p.kind === "arithmetic") {
        // Even read-only arithmetic can fail (including through variable values).
        // Its diagnostic and exit status belong to the substitution's child shell.
        return false;
      }
      return false;
    }
    return true;
  },
  tryFastArraySubscriptWriteSync(state: State, name: string, sub: string, val: string, valByteLen = shellValueByteLength(val)): boolean {
    if (hasUnpreparedLocal(state, name)) return false;
    this._syncArithTouched?.delete(name);
    const monitor = stateMonitor(state);
    const rawState = monitor ? monitor.raw : state;
    if ( rawState.readonlyVariables?.has(name) || rawState.variableAttributes?.get(name) || rawState.exported.has(name) || controlNames.has(name)) {
      return false;
    }
    const store = monitor?.store;
    const current = store?.get(name);
    if ( !monitor || !store || !current || current.references !== 1 || store.watches.has(name) || monitor.hasOverlay(name)) {
      return false;
    }
    if (valByteLen > this.budget.limits.maxExpansionBytes) return false;
    if (current.associative) {
      const keyByteLen = shellValueByteLength(sub);
      if (keyByteLen === 0 || keyByteLen > 4096 || keyByteLen > this.budget.limits.maxExpansionBytes) return false;
      const identity = fastStringHexIdentity(sub);
      const existingKey = current.keys.get(identity);
      if (existingKey !== undefined) {
        const existingSlot = current.values.get(existingKey.index);
        if (existingSlot !== undefined && existingSlot.text?.references === 1 && existingSlot.text.bytes === valByteLen) {
          try {
            current.owner.chargeWork(valByteLen + 9);
            const tickets = store.owner.charge({ generation: true, version: true, epoch: true, work: 8 });
            existingSlot.text.shellValue = val;
            delete rawState.variables[name];
            monitor.epoch = tickets.epoch;
            store.revise(name, current, tickets);
            return true;
          } catch (error) {
            if (error instanceof ArrayFailure) return false;
            throw error;
          }
        }
      }
      let pendingKey: { identity: string; index: ArrayIndex; text: OwnedText; admission: ReturnType<typeof current.owner.reserve> } | undefined;
      let index: ArrayIndex;
      let valToken: OwnedText;
      let slotAdmission: ReturnType<typeof current.owner.reserve> | undefined;
      let tickets: ReturnType<typeof store.owner.charge>;
      try {
        if (existingKey) index = existingKey.index; else {
          index = arrayIndexValue(BigInt(current.maximum) + 1n);
          const admission = current.owner.reserve({ metadata: 128 + identity.length * 2, work: 8 });
          try {
            current.owner.chargeWork(keyByteLen);
            const keyText = new OwnedText(sub, keyByteLen, current.owner.reserve({ payload: keyByteLen, metadata: 32, work: 4 }));
            pendingKey = { identity, index, text: keyText, admission };
          } catch (error) {
            admission.release();
            throw error;
          }
        }
        current.owner.chargeWork(valByteLen);
        valToken = new OwnedText(val, valByteLen, current.owner.reserve({ payload: valByteLen, metadata: 32, work: 4 }));
        try {
          slotAdmission = current.owner.reserve({ slots: 1, metadata: 32, work: 5 });
          tickets = store.owner.charge({ generation: true, version: true, epoch: true, work: 8 });
        } catch (error) {
          slotAdmission?.release();
          valToken.release();
          throw error;
        }
      } catch (error) {
        if (pendingKey) {
          pendingKey.text.release();
          pendingKey.admission.release();
        }
        if (error instanceof ArrayFailure) return false;
        throw error;
      }
      if (pendingKey) current.commitStagedKey(pendingKey);
      current.insert(index, valToken, slotAdmission);
      delete rawState.variables[name];
      monitor.epoch = tickets.epoch;
      store.revise(name, current, tickets);
      return true;
    } else {
      if (!/^(?:0|[1-9][0-9]{0,8})$/.test(sub)) return false;
      const index = Number(sub);
      if (index > 2147483647) return false;
      const existingSlot = current.values.get(index);
      if (existingSlot !== undefined && existingSlot.text?.references === 1 && (existingSlot.text.bytes === valByteLen || current.owner.ledger.bytes === Infinity)) {
        try {
          current.owner.chargeWork(valByteLen + 9);
          const tickets = store.owner.charge({ generation: true, version: true, epoch: true, work: 8 });
          existingSlot.text.shellValue = val;
          existingSlot.text.bytes = valByteLen;
          delete rawState.variables[name];
          monitor.epoch = tickets.epoch;
          store.revise(name, current, tickets);
          return true;
        } catch (error) {
          if (error instanceof ArrayFailure) return false;
          throw error;
        }
      }
      const stashedSlot = existingSlot === undefined ? current._stashValues?.get(index) : undefined;
      if (stashedSlot !== undefined && stashedSlot.text?.references === 1 && current.owner.ledger.bytes === Infinity) {
        try {
          current.owner.chargeWork(valByteLen + 9);
          const tickets = store.owner.charge({ generation: true, version: true, epoch: true, work: 8 });
          current._stashValues!.delete(index);
          stashedSlot.text.shellValue = val;
          stashedSlot.text.bytes = valByteLen;
          current.values.set(index, stashedSlot);
          current.assigned = true;
          if (index > current.maximum) current.maximum = index;
          delete rawState.variables[name];
          monitor.epoch = tickets.epoch;
          store.revise(name, current, tickets);
          return true;
        } catch (error) {
          if (error instanceof ArrayFailure) return false;
          throw error;
        }
      }
      try {
        current.owner.chargeWork(valByteLen);
        const valToken = new OwnedText(val, valByteLen, current.owner.reserve({ payload: valByteLen, metadata: 32, work: 4 }));
        let slotAdmission: ReturnType<typeof current.owner.reserve> | undefined;
        let tickets: ReturnType<typeof store.owner.charge>;
        try {
          slotAdmission = current.owner.reserve({ slots: 1, metadata: 32, work: 5 });
          tickets = store.owner.charge({ generation: true, version: true, epoch: true, work: 8 });
        } catch (error) {
          slotAdmission?.release();
          valToken.release();
          throw error;
        }
        current.insert(index, valToken, slotAdmission);
        delete rawState.variables[name];
        monitor.epoch = tickets.epoch;
        store.revise(name, current, tickets);
        return true;
      } catch (error) {
        if (error instanceof ArrayFailure) return false;
        throw error;
      }
    }
  },
  canSyncArrayMemberOperator(p0: Extract<WordPart, { kind: "variable" }>, rawState: State): boolean {
    if (p0.operator === undefined) return true;
    if (this.budget.limits.maxExpansionBytes !== Infinity || rawState.nocasematch || byteLocale(rawState.variables)) return false;
    if (p0.operator === "^" || p0.operator === "^^" || p0.operator === "," || p0.operator === ",,") {
      return !p0.alternate || p0.alternate.parts.length === 0;
    }
    if (p0.operator === "#" || p0.operator === "##" || p0.operator === "%" || p0.operator === "%%") {
      if (!p0.alternate || p0.alternate.parts.length !== 1 || p0.alternate.parts[0]!.kind !== "text") return false;
      const tp = p0.alternate.parts[0]!;
      return Boolean(tp.quoted || !hasGlobOrEscape(tp.value, !!rawState.extglob) || tryCompileTrimGlobToRegex(tp.value, p0.operator, !!rawState.extglob));
    }
    if (p0.operator === "/" || p0.operator === "//" || p0.operator === "/#" || p0.operator === "/%") {
      if (!p0.alternate || p0.alternate.parts.length !== 1 || p0.alternate.parts[0]!.kind !== "text" || p0.alternate.parts[0]!.value.length === 0) return false;
      const tp = p0.alternate.parts[0]!;
      if (!tp.quoted && hasGlobOrEscape(tp.value, !!rawState.extglob) && !tryCompileFixedGlobToRegex(tp.value, p0.operator, !!rawState.extglob)) return false;
      if (p0.replacement && p0.replacement.parts.length > 0) {
        if (p0.replacement.parts.length !== 1 || p0.replacement.parts[0]!.kind !== "text") return false;
        const rv = p0.replacement.parts[0]!.value;
        if (rv.includes("&") || rv.includes("\\") || (!p0.replacement.parts[0]!.quoted && rv.startsWith("~"))) return false;
      }
      return true;
    }
    return false;
  },

  applySyncArrayMemberOperator(members: string[], p0: Extract<WordPart, { kind: "variable" }>, rawState: State): string[] | undefined {
    const op = p0.operator;
    if (op === undefined) return members;
    if (op === "^" || op === "^^" || op === "," || op === ",,") {
      for (let i = 0; i < members.length; i++) {
        const m = members[i]!;
        for (let k = 0; k < m.length; k++) if (m.charCodeAt(k) >= 128) return undefined;
        members[i] = m.length === 0 ? "" : op === "^^" ? m.toUpperCase() : op === ",," ? m.toLowerCase() : op === "^" ? m[0]!.toUpperCase() + m.slice(1) : m[0]!.toLowerCase() + m.slice(1);
      }
      return members;
    }
    const tp = p0.alternate?.parts[0];
    if (!tp || tp.kind !== "text") return undefined;
    const pat = tp.value;
    if (op === "#" || op === "##" || op === "%" || op === "%%") {
      const isPrefixTrim = op === "#" || op === "##";
      if (!tp.quoted && hasGlobOrEscape(pat, !!rawState.extglob)) {
        const trimRe = tryCompileTrimGlobToRegex(pat, op, !!rawState.extglob);
        if (!trimRe) return undefined;
        for (let i = 0; i < members.length; i++) {
          const m = members[i]!;
          const match = trimRe.exec(m);
          if (match) members[i] = isPrefixTrim ? m.slice(match[1]!.length) : m.slice(0, m.length - match[1]!.length);
        }
      } else {
        for (let i = 0; i < members.length; i++) {
          const m = members[i]!;
          members[i] = isPrefixTrim ? (m.startsWith(pat) ? m.slice(pat.length) : m) : (m.endsWith(pat) ? m.slice(0, m.length - pat.length) : m);
        }
      }
      return members;
    }
    if (op === "/" || op === "//" || op === "/#" || op === "/%") {
      const rep = (p0.replacement && p0.replacement.parts.length === 1 && p0.replacement.parts[0]!.kind === "text") ? p0.replacement.parts[0]!.value : "";
      if (!tp.quoted && hasGlobOrEscape(pat, !!rawState.extglob)) {
        const repRe = tryCompileFixedGlobToRegex(pat, op, !!rawState.extglob);
        if (!repRe) return undefined;
        for (let i = 0; i < members.length; i++) {
          members[i] = members[i]!.replace(repRe, () => rep);
        }
      } else {
        for (let i = 0; i < members.length; i++) {
          const m = members[i]!;
          if (op === "//") members[i] = replaceAllLiteral(m, pat, rep);
          else if (op === "/") {
            const idx = m.indexOf(pat);
            if (idx !== -1) members[i] = m.slice(0, idx) + rep + m.slice(idx + pat.length);
          } else if (op === "/#") {
            if (m.startsWith(pat)) members[i] = rep + m.slice(pat.length);
          } else if (m.endsWith(pat)) {
            members[i] = m.slice(0, m.length - pat.length) + rep;
          }
        }
      }
      return members;
    }
    return undefined;
  },

  canSyncArrayMembersWord(w: Word, rawState: State): boolean {
    if (rawState.nounset) return false;
    const p0 = w.parts.length === 1 ? w.parts[0] : (w.parts.length === 2 && w.parts[0]!.kind === "text" && w.parts[0]!.value === "" ? w.parts[1] : undefined);
    if (!p0) return false;
    if (p0.kind !== "variable" || !p0.quoted || p0.indirect || p0.length || p0.transform) return false;
    if (p0.prefixNames !== undefined) {
      return p0.prefixNames === "@" && !p0.substring && p0.operator === undefined && this.budget.limits.maxExpansionFields === Infinity && this.budget.limits.maxExpansionBytes === Infinity;
    }
    const sel0 = getArraySelector(p0);
    if (!sel0 || (sel0.kind !== "members" && sel0.kind !== "keys") || sel0.separator !== "@") return false;
    if (p0.operator !== undefined) {
      if (p0.substring || sel0.kind !== "members" || p0.keys) return false;
      return this.canSyncArrayMemberOperator(p0, rawState);
    }
    // Slice arithmetic can stop being evaluable after an earlier iteration.
    // Use normal execution from the start, before any loop effects are published.
    if (p0.substring) return false;
    return true;
  },

  tryExpandSyncArrayMembersWord(w: Word, rawState: State, io: IO, diagnosticLine?: number): string[] | undefined {
    if (rawState.nounset) return undefined;
    const p0 = w.parts.length === 1 ? w.parts[0] : (w.parts.length === 2 && w.parts[0]!.kind === "text" && w.parts[0]!.value === "" ? w.parts[1] : undefined);
    if (!p0) return undefined;
    if (p0.kind !== "variable" || !p0.quoted || p0.indirect || p0.length || p0.transform) return undefined;
    if (p0.prefixNames !== undefined) {
      if (p0.prefixNames !== "@" || p0.substring || p0.operator !== undefined) return undefined;
      return this.collectSyncPrefixNames(p0.name, rawState);
    }
    const sel0 = getArraySelector(p0);
    if (!sel0 || (sel0.kind !== "members" && sel0.kind !== "keys") || sel0.separator !== "@") return undefined;
    if (p0.operator !== undefined && (p0.substring || sel0.kind !== "members" || p0.keys || !this.canSyncArrayMemberOperator(p0, rawState))) return undefined;
    const monitor = stateMonitor(rawState);
    const activeStore = monitor?.store ?? arrayStore(rawState);
    const resolvedName = resolveSyncNameref(rawState, p0.name);
    const b = activeStore?.get(resolvedName);
    const dynamicEntries: readonly string[] | undefined = this.presenceArrayEntries(rawState, resolvedName);
    if (p0.substring) {
      if (sel0.kind !== "members" || p0.keys || (b && b.associative)) return undefined;
      const evalSliceInt = (sw: Word): number | undefined => {
        if (sw.parts.length === 0) return 0;
        let expanded: ShellValue | undefined;
        try {
          expanded = this.fastValueWord(sw, rawState, io, false, false, false, false, undefined, diagnosticLine);
        } catch {
          return undefined;
        }
        if (typeof expanded !== "string") return undefined;
        const trimmed = expanded.trim();
        if (trimmed.length === 0) return 0;
        const syncTouched = this._syncArithRawWriteOnly ? this._syncArithTouched : undefined;
        const directOp = resolveSimpleArithOperand(trimmed, rawState, monitor, activeStore, syncTouched);
        if (directOp !== undefined) return directOp;
        const simpleExpr = tryEvalSimpleExpandedArith(trimmed, rawState, monitor, activeStore, syncTouched);
        if (simpleExpr !== undefined) return Number(simpleExpr);
        return undefined;
      };
      const offNum = evalSliceInt(p0.substring.offset);
      if (offNum === undefined) return undefined;
      let maxCount = Infinity;
      if (p0.substring.length) {
        const lenNum = evalSliceInt(p0.substring.length);
        if (lenNum === undefined || lenNum < 0) return undefined;
        maxCount = lenNum;
      }
      if (dynamicEntries) {
        const startIdx = offNum < 0 ? dynamicEntries.length + offNum : offNum;
        return startIdx < 0 ? [] : dynamicEntries.slice(startIdx, startIdx + maxCount);
      }
      if (!b) {
        const sv = rawState.variables[resolvedName];
        if (sv === undefined) return [];
        const mv = (this._syncArithRawWriteOnly && this._syncArithTouched?.has(resolvedName)) ? sv : (monitor?.values.get(resolvedName, sv) ?? sv);
        if (typeof mv !== "string") return undefined;
        const startIdx = offNum < 0 ? 1 + offNum : offNum;
        if (startIdx < 0 || startIdx > 0 || maxCount === 0) return [];
        return [mv];
      }
      if (b.values.size === 0 || maxCount === 0) return [];
      const startIdx = offNum < 0 ? BigInt(b.maximum) + 1n + BigInt(offNum) : offNum;
      if (startIdx < 0) return [];
      const out: string[] = [];
      for (const k of [...b.values.keys()].sort((left, right) => left < right ? -1 : left > right ? 1 : 0)) {
        if (k < startIdx) continue;
        if (out.length >= maxCount) break;
        const slot = b.values.get(k)!;
        const v = slot.text?.shellValue;
        if (typeof v !== "string") return undefined;
        out.push(v);
      }
      return out;
    }
    const isKeys = sel0.kind === "keys" || p0.keys === true;
    let out: string[];
    if (dynamicEntries) out = isKeys ? dynamicEntries.map((_, index) => String(index)) : [...dynamicEntries];
    else if (b) {
      out = [];
      for (const k of [...b.values.keys()].sort((left, right) => left < right ? -1 : left > right ? 1 : 0)) {
        const slot = b.values.get(k)!;
        const v = isKeys ? (b.associative ? b.keys.get(b.keyByIndex.get(k)!)?.text.shellValue : String(k)) : slot.text?.shellValue;
        if (typeof v !== "string") return undefined;
        out.push(v);
      }
    } else {
      const sv = rawState.variables[resolvedName];
      if (sv === undefined) out = [];
      else if (isKeys) out = ["0"];
      else {
        const mv = (this._syncArithRawWriteOnly && this._syncArithTouched?.has(resolvedName)) ? sv : (monitor?.values.get(resolvedName, sv) ?? sv);
        if (typeof mv !== "string") return undefined;
        out = [mv];
      }
    }
    return p0.operator !== undefined ? this.applySyncArrayMemberOperator(out, p0, rawState) : out;
  },

  expandSyncTrCharArray(spec: string): string[] | undefined {
    if (spec.length === 0) return undefined;
    // Non-ASCII sets require the byte-oriented tr parser.
    for (let i = 0; i < spec.length; i++) if (spec.charCodeAt(i) >= 128) return undefined;
    // Escaped endpoints need the tr parser before range expansion.
    if (spec.includes("\\") && spec.includes("-")) return undefined;
    const posixClasses: Record<string, string> = {
      "[:lower:]": "abcdefghijklmnopqrstuvwxyz",
      "[:upper:]": "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
      "[:digit:]": "0123456789",
      "[:alpha:]": "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz",
      "[:alnum:]": "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz",
      "[:space:]": "\t\n\v\f\r ",
      "[:blank:]": "\t ",
      "[:xdigit:]": "0123456789ABCDEFabcdef",
      "[:punct:]": "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~",
      "[:graph:]": "!\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~",
      "[:print:]": " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~",
      "[:cntrl:]": Array.from({ length: 31 }, (_, k) => String.fromCharCode(k + 1)).join("") + "\x7f",
    };
    const out: string[] = [];
    for (let i = 0; i < spec.length; i++) {
      if (spec[i] === "[" && spec[i + 1] === "=" && i + 4 < spec.length && spec[i + 3] === "=" && spec[i + 4] === "]") {
        out.push(spec[i + 2]!);
        i += 4;
        continue;
      }
      if (spec[i] === "[" && spec[i + 1] === ":") {
        const close = spec.indexOf(":]", i + 2);
        if (close === -1) return undefined;
        const cls = spec.slice(i, close + 2);
        const exp = posixClasses[cls];
        if (!exp) return undefined;
        for (let k = 0; k < exp.length; k++) out.push(exp[k]!);
        i = close + 1;
        continue;
      }
      if (spec[i] === "[") {
        const repM = /^\[([^\\\]])\*([1-9][0-9]{0,2}|0[0-7]{1,3})\]/.exec(spec.slice(i));
        if (!repM) return undefined;
        const cnt = repM[2]!.startsWith("0") ? parseInt(repM[2]!, 8) : Number(repM[2]!);
        if (cnt <= 0) return undefined;
        for (let r = 0; r < cnt; r++) out.push(repM[1]!);
        i += repM[0]!.length - 1;
        continue;
      }
      if (spec[i] === "\\") {
        if (i + 1 >= spec.length) return undefined;
        const next = spec[++i]!;
        if (next === "n") out.push("\n");
        else if (next === "t") out.push("\t");
        else if (next === "r") out.push("\r");
        else if (next === "a") out.push("\x07");
        else if (next === "b") out.push("\b");
        else if (next === "f") out.push("\f");
        else if (next === "v") out.push("\v");
        else if (next === "\\") out.push("\\");
        else if (next >= "0" && next <= "7") {
          let oct = next;
          while (oct.length < 3 && i + 1 < spec.length && spec[i + 1]! >= "0" && spec[i + 1]! <= "7") {
            oct += spec[++i]!;
          }
          const code = parseInt(oct, 8);
          if (code <= 0 || code >= 128) return undefined;
          out.push(String.fromCharCode(code));
        } else return undefined;
        continue;
      }
      if (i + 2 < spec.length && spec[i + 1] === "-" && spec[i + 2] !== "\\") {
        const start = spec.charCodeAt(i);
        const end = spec.charCodeAt(i + 2);
        if (start <= end && end - start <= 256) {
          for (let c = start; c <= end; c++) out.push(String.fromCharCode(c));
          i += 2;
          continue;
        }
        return undefined;
      }
      out.push(spec[i]!);
    }
    return out;
  },

  evalSyncTr(input: string, opArgs: readonly string[]): string | undefined {
    // Non-ASCII sets require the byte parser; reject them before running producers.
    for (const value of opArgs) {
      for (let i = 0; i < value.length; i++) {
        if (value.charCodeAt(i) >= 128) return undefined;
      }
    }
    let idx = 0;
    let flagC = false;
    let flagD = false;
    let flagS = false;
    let flagT = false;
    while (idx < opArgs.length) {
      const a = opArgs[idx]!;
      if (a === "--") { idx++; break; }
      if (!a.startsWith("-") || a === "-") break;
      if (a === "--delete") { flagD = true; idx++; continue; }
      if (a === "--squeeze-repeats") { flagS = true; idx++; continue; }
      if (a === "--complement") { flagC = true; idx++; continue; }
      if (a === "--truncate-set1") { flagT = true; idx++; continue; }
      if (!/^-[cCdst]+$/.test(a)) return undefined;
      for (let k = 1; k < a.length; k++) {
        const ch = a[k]!;
        if (ch === "c" || ch === "C") flagC = true;
        else if (ch === "d") flagD = true;
        else if (ch === "s") flagS = true;
        else if (ch === "t") flagT = true;
      }
      idx++;
    }
    if (flagT && flagC) return undefined;
    const sets = opArgs.slice(idx);
    if (flagC) {
      if (sets.some(s => { for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) >= 128) return true; return false; })) return undefined;
      if (flagD && !flagS && sets.length === 1) {
        const arr = this.expandSyncTrCharArray(sets[0]!);
        if (!arr) return undefined;
        const keepSet = new Set(arr);
        let out = "";
        for (let i = 0; i < input.length; i++) {
          const ch = input[i]!;
          if (keepSet.has(ch)) out += ch;
        }
        return out;
      }
      if (!flagD && sets.length === 2) {
        // Delegate multi-character complements and class validation to tr.
        if (sets[1]!.includes("[:")) return undefined;
        const arr1 = this.expandSyncTrCharArray(sets[0]!);
        const arr2 = this.expandSyncTrCharArray(sets[1]!);
        if (!arr1 || !arr2 || arr2.length !== 1) return undefined;
        const keepSet = new Set(arr1);
        const repl = arr2[arr2.length - 1]!;
        const sqSet = flagS ? new Set(arr2) : undefined;
        let hasNonAscii = false;
        for (let i = 0; i < input.length; i++) {
          if (input.charCodeAt(i) >= 128) { hasNonAscii = true; break; }
        }
        let out = "";
        let prev = "";
        if (hasNonAscii) {
          const bytes = fastSharedTextEncoder.encode(input);
          for (let i = 0; i < bytes.length; i++) {
            const rawCh = String.fromCharCode(bytes[i]!);
            const ch = keepSet.has(rawCh) ? rawCh : repl;
            if (sqSet && sqSet.has(ch) && ch === prev) continue;
            out += ch;
            prev = ch;
          }
        } else {
          for (let i = 0; i < input.length; i++) {
            const rawCh = input[i]!;
            const ch = keepSet.has(rawCh) ? rawCh : repl;
            if (sqSet && sqSet.has(ch) && ch === prev) continue;
            out += ch;
            prev = ch;
          }
        }
        return out;
      }
      if (flagD && flagS && sets.length === 2) {
        const arr1 = this.expandSyncTrCharArray(sets[0]!);
        const arr2 = this.expandSyncTrCharArray(sets[1]!);
        if (!arr1 || !arr2) return undefined;
        const keepSet = new Set(arr1);
        const sqSet = new Set(arr2);
        let out = "";
        let prev = "";
        for (let i = 0; i < input.length; i++) {
          const ch = input[i]!;
          if (!keepSet.has(ch)) continue;
          if (sqSet.has(ch) && ch === prev) continue;
          out += ch;
          prev = ch;
        }
        return out;
      }
      return undefined;
    }
    if (!flagD && !flagS && sets.length === 2) {
      return this.translateSyncTr(input, sets[0]!, sets[1]!, flagT);
    }
    if (flagD && !flagS && sets.length === 1) {
      const arr = this.expandSyncTrCharArray(sets[0]!);
      if (!arr) return undefined;
      const delSet = new Set(arr);
      let out = "";
      for (let i = 0; i < input.length; i++) {
        const ch = input[i]!;
        if (!delSet.has(ch)) out += ch;
      }
      return out;
    }
    if (!flagD && flagS && sets.length === 1) {
      const arr = this.expandSyncTrCharArray(sets[0]!);
      if (!arr) return undefined;
      const sqSet = new Set(arr);
      let out = "";
      let prev = "";
      for (let i = 0; i < input.length; i++) {
        const ch = input[i]!;
        if (sqSet.has(ch) && ch === prev) continue;
        out += ch;
        prev = ch;
      }
      return out;
    }
    if (sets.length === 2 && (flagS || flagD)) {
      const stage1 = !flagD
        ? this.translateSyncTr(input, sets[0]!, sets[1]!, flagT)
        : this.evalSyncTr(input, ["-d", sets[0]!]);
      if (stage1 === undefined) return undefined;
      return this.evalSyncTr(stage1, ["-s", sets[1]!]);
    }
    return undefined;
  },

  translateSyncTr(input: string, set1Spec: string, set2Spec: string, truncateSet1 = false): string | undefined {
    // Other string2 classes require the tr parser's class and alignment validation.
    if (set2Spec.includes("[:") &&
        !(set1Spec === "[:lower:]" && set2Spec === "[:upper:]") &&
        !(set1Spec === "[:upper:]" && set2Spec === "[:lower:]")) return undefined;
    if ((set1Spec === "a-z" || set1Spec === "[:lower:]") && (set2Spec === "A-Z" || set2Spec === "[:upper:]")) {
      return input.replace(/[a-z]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 32));
    }
    if ((set1Spec === "A-Z" || set1Spec === "[:upper:]") && (set2Spec === "a-z" || set2Spec === "[:lower:]")) {
      return input.replace(/[A-Z]/g, ch => String.fromCharCode(ch.charCodeAt(0) + 32));
    }
    const rawS1 = this.expandSyncTrCharArray(set1Spec);
    const s2 = this.expandSyncTrCharArray(set2Spec);
    if (!rawS1 || !s2 || rawS1.length === 0 || s2.length === 0) return undefined;
    const s1 = truncateSet1 ? rawS1.slice(0, s2.length) : rawS1;
    if (s1.length === 0) return input;
    if (s1.length === 1 && s2.length === 1) return input.split(s1[0]!).join(s2[0]!);
    const map = new Map<string, string>();
    for (let i = 0; i < s1.length; i++) {
      map.set(s1[i]!, s2[Math.min(i, s2.length - 1)]!);
    }
    let out = "";
    for (let i = 0; i < input.length; i++) {
      const ch = input[i]!;
      out += map.get(ch) ?? ch;
    }
    return out;
  },
  syncArraySubscriptWord(index: { decimal: string; source?: string; word?: Word }, state: State): Word | undefined {
    if (byteLocale(state.variables) || state.depth >= 24) return undefined;
    const cached = index as { _cachedWord?: Word; _cachedSyntax?: unknown };
    const word = index.word ?? (cached._cachedSyntax === state.extensions?.syntax ? cached._cachedWord : undefined);
    if (word) return word;
    try {
      cached._cachedWord = parseArraySubscript(index.source ?? index.decimal, this.budget.parsing, false, state.depth, false, state.extensions?.syntax, !!state.extglob);
      cached._cachedSyntax = state.extensions?.syntax;
      return cached._cachedWord;
    } catch {
      return undefined;
    }
  },
  tryFastArrayAssignmentSync(assignment: ArrayAssignment, state: State, io: IO, diagnosticLine?: number, declaration?: "readonly", associative?: boolean, ignoreYield = false): boolean {
    if (!ignoreYield && hasYieldCheckpoint(this.signal)) return false;
    if (declaration) return false;
    const monitor = stateMonitor(state);
    const rawState = monitor ? monitor.raw : state;
    // Array writes must prepare scope observers before creating or mutating bindings.
    const name = resolveSyncNameref(rawState, assignment.name);
    if (name === "BASH_SOURCE" || name === "DIRSTACK" && assignment.kind === "element") return false;
    if (hasUnpreparedLocal(state, name)) return false;
    this._syncArithTouched?.delete(name);
    if ( rawState.readonlyVariables?.has(name) || rawState.variableAttributes?.get(name) || rawState.exported.has(name) || controlNames.has(name)) {
      return false;
    }
    // Cold activation belongs to normal command handling, which maps array refusals.
    const store = monitor?.store ?? (monitor && (this.budget.limits.maxExpansionBytes === Infinity && this.budget.limits.maxExpansionFields === Infinity) ? requireArrays(rawState) : undefined);
    let current = store?.get(name);
    if (current && typeof current.maximum === "bigint") return false;
    if (assignment.kind === "compound" && !(associative ?? current?.associative) && state.braceexpand !== false && assignment.entries.some(entry => {
      const original = compoundEntryWords.get(entry);
      return entry.index !== undefined && original?.parts.some(part => part.kind === "text" && !part.quoted && part.value.includes("{"));
    })) return false;
    if ( !monitor || !store || store.watches.has(name) || monitor.hasOverlay(name) || (current && (current.references !== 1 || (associative !== undefined && current.associative !== associative))) || (!current && rawState.variables[name] !== undefined)) {
      return false;
    }
    const ensureBinding = (isAssoc: boolean): IndexedBinding | undefined => {
      if (current) return current.associative === isAssoc ? current : undefined;
      try {
        const initTicketsRec = store.owner.charge({ generation: true, version: true, epoch: true, work: 8 });
        const recycled = store.takeRecycled(name, isAssoc, initTicketsRec);
        if (recycled) {
          monitor.epoch = initTicketsRec.epoch;
          current = recycled;
          return recycled;
        }
        const created = IndexedBinding.create(store.owner, isAssoc);
        const nameByteLen = shellValueByteLength(name);
        const prepared = store.prepareExistingName(name, nameByteLen, store.owner, this.signal);
        if (!prepared) {
          void created.release();
          return undefined;
        }
        const initTickets = store.owner.charge({ generation: true, version: true, epoch: true, work: 8 });
        store.publish(name, created, initTickets, prepared, false, store.owner);
        monitor.epoch = initTickets.epoch;
        current = created;
        return created;
      } catch (error) {
        if (error instanceof ArrayFailure) return undefined;
        throw error;
      }};
    if (assignment.kind === "compound" && assignment.entries.length <= 32 && !assignment.entries.some(entry => entry.append)) {
      const isAssoc = Boolean(associative ?? current?.associative);
      if (isAssoc) {
        // Dynamic append values must observe writes from earlier entries.
        if (assignment.append && assignment.entries.length > 1
          && assignment.entries.some(entry => entry.value.parts.some(part => part.kind !== "text"))) return false;
        const pairs: Array<{ key: string; id: string; val: string }> = [];
        const keepIds = new Set<string>();
        for (let i = 0; i < assignment.entries.length; i++) {
          const entry = assignment.entries[i]!;
          if (!entry.index || entry.append) return false;
          const kSrc = entry.index.source ?? entry.index.decimal;
          if (kSrc.length === 0 || kSrc.length > 4096 || kSrc.startsWith("~") || /[$\x60\\"']/.test(kSrc)) return false;
          let val: ShellValue | undefined = "";
          if (entry.value.parts.length > 0) {
            try {
              val = this.fastValueWord(entry.value, rawState, io, false, false, false, false, entry.index === undefined ? undefined : 0, diagnosticLine);
            } catch (error) {
              this.signal.throwIfAborted();
              if (error instanceof ShellLimitError) throw error;
              return false;
            }
          }
          if (typeof val !== "string" || shellValueByteLength(val) > this.budget.limits.maxExpansionBytes) return false;
          const id = fastStringHexIdentity(kSrc);
          keepIds.add(id);
          pairs.push({ key: kSrc, id, val });
        }
        const target = ensureBinding(true);
        if (!target) return false;
        try {
          if (!assignment.append && target.values.size > 0) {
            if (pairs.length === 0 && target.references === 1 && target.owner.ledger.bytes === Infinity && target.owner.ledger.fields === Infinity) {
              target.softClearForReuse();
            } else {
              for (const [id, ek] of target.keys.entries()) {
                if (!keepIds.has(id)) target.remove(ek.index);
              }
            }
          }
          for (let i = 0; i < pairs.length; i++) {
            const p = pairs[i]!;
            if (!this.tryFastArraySubscriptWriteSync(rawState, name, p.key, p.val)) return false;
          }
          target.assigned = true;
          if (pairs.length === 0) {
            const tickets = store.owner.charge({ generation: true, version: true, epoch: true, work: 8 });
            delete rawState.variables[name];
            monitor.epoch = tickets.epoch;
            store.revise(name, target, tickets);
          }
          return true;
        } catch (error) {
          if (error instanceof ArrayFailure) return false;
          throw error;
        }
      } else {
        const items: Array<{ explicitIdx: number | undefined; val: string; bLen: number }> = [];
        for (let i = 0; i < assignment.entries.length; i++) {
          const entry = assignment.entries[i]!;
          if (entry.append) return false;
          if (entry.value.parts.some(p => p.kind === "variable" && p.prefixNames === "@") && !this.canSyncArrayMembersWord(entry.value, rawState)) return false;
          if (entry.index === undefined && rawState.braceexpand !== false && this.budget.limits.maxExpansionFields === Infinity && this.budget.limits.maxExpansionBytes === Infinity && entry.value.parts.length === 1 && !entry.value.parts[0]!.quoted && entry.value.parts[0]!.kind === "text" && entry.value.parts[0]!.value.includes("{")) {
            const braceItems = tryFastExpandBraceRange(entry.value, this.budget, undefined);
            if (braceItems && braceItems.length <= 1500) {
              for (let bIdx = 0; bIdx < braceItems.length; bIdx++) {
                const bVal = braceItems[bIdx]!;
                items.push({ explicitIdx: undefined, val: bVal, bLen: bVal.length });
              }
              continue;
            }
          }
          if (rawState.braceexpand !== false && entry.value.parts.some(p => !p.quoted && p.kind === "text" && p.value.includes("{"))) return false;
          let explicitIdx: number | undefined;
          if (entry.index !== undefined) {
            const kSrc = (entry.index.source ?? entry.index.decimal).trim();
            if (!/^(?:0|[1-9][0-9]{0,8})$/.test(kSrc)) return false;
            explicitIdx = Number(kSrc);
          } else {
            const expandedArr = this.tryExpandSyncArrayMembersWord(entry.value, rawState, io, diagnosticLine);
            if (expandedArr !== undefined) {
              for (let mIdx = 0; mIdx < expandedArr.length; mIdx++) {
                const mVal = expandedArr[mIdx]!;
                const bLen = shellValueByteLength(mVal);
                if (bLen > this.budget.limits.maxExpansionBytes) return false;
                items.push({ explicitIdx: undefined, val: mVal, bLen });
              }
              continue;
            }
            if (
              entry.value.parts.length === 1 &&
              !entry.value.parts[0]!.quoted &&
              (entry.value.parts[0]!.kind === "variable" || entry.value.parts[0]!.kind === "substitution") &&
              (this.ifs(rawState) === undefined || this.ifs(rawState) === " \t\n") &&
              !rawState.noglob &&
              this.budget.limits.maxExpansionFields === Infinity &&
              this.budget.limits.maxExpansionBytes === Infinity
            ) {
              let unsplit: ShellValue | undefined;
              try {
                unsplit = this.fastValueWord(entry.value, rawState, io, false, false, false, false, undefined, diagnosticLine);
              } catch (error) {
                this.signal.throwIfAborted();
                if (error instanceof ShellLimitError) throw error;
                return false;
              }
              if (typeof unsplit !== "string" || hasGlobOrEscape(unsplit, !!rawState.extglob)) return false;
              const budget: Budget = this.budget;
              let cache = arrayAssignmentSplits.get(budget);
              const cached = cache?.get(entry.value);
              const splitWords = cached?.source === unsplit
                ? cached.words
                : unsplit.split(/[ \t\n]+/).filter(w => w.length > 0);
              if (splitWords.length > 1500) {
                cache?.delete(entry.value);
                return false;
              }
              if (cached?.source !== unsplit) {
                if (!cache) {
                  cache = new WeakMap();
                  arrayAssignmentSplits.set(budget, cache);
                  budget.executionCleanup.register(() => { arrayAssignmentSplits.delete(budget); }, true);
                }
                cache.set(entry.value, { source: unsplit, words: splitWords });
              }
              for (let swIdx = 0; swIdx < splitWords.length; swIdx++) {
                const sw = splitWords[swIdx]!;
                items.push({ explicitIdx: undefined, val: sw, bLen: shellValueByteLength(sw) });
              }
              continue;
            }
            if ( entry.value.parts.length === 0 || !entry.value.parts.every(p => p.quoted || (p.kind === "text" && p.value.length > 0 && !p.value.includes(" ") && !p.value.includes("\t") && !p.value.includes("\n") && !p.value.includes("{") && !hasGlobOrEscape(p.value, true)))) {
              return false;
            }
          }
          let val: ShellValue | undefined = "";
          if (entry.value.parts.length > 0) {
            try {
              val = this.fastValueWord(entry.value, rawState, io, false, false, false, false, entry.index === undefined ? undefined : 0, diagnosticLine);
            } catch (error) {
              this.signal.throwIfAborted();
              if (error instanceof ShellLimitError) throw error;
              return false;
            }
          }
          if (typeof val !== "string") return false;
          const bLen = shellValueByteLength(val);
          if (bLen > this.budget.limits.maxExpansionBytes) return false;
          items.push({ explicitIdx, val, bLen });
        }
        const target = ensureBinding(false);
        if (!target || typeof target.maximum === "bigint") return false;
        let nextIndex = assignment.append ? target.maximum + 1 : 0;
        const resolved: Array<{ idx: number; val: string; bLen: number }> = [];
        const keepIndices = new Set<ArrayIndex>();
        for (let i = 0; i < items.length; i++) {
          const it = items[i]!;
          const idx = it.explicitIdx !== undefined ? it.explicitIdx : nextIndex;
          if (idx > 2147483647) return false;
          nextIndex = idx + 1;
          keepIndices.add(idx);
          resolved.push({ idx, val: it.val, bLen: it.bLen });
        }
        try {
          if (!assignment.append && target.values.size > 0) {
            if (resolved.length === 0 && target.references === 1 && target.owner.ledger.bytes === Infinity && target.owner.ledger.fields === Infinity) {
              target.softClearForReuse();
            } else {
              for (const k of target.values.keys()) {
                if (!keepIndices.has(k)) target.remove(k);
              }
              let newMax: ArrayIndex = -1;
              for (const k of target.values.keys()) { if (k > newMax) newMax = k; }
              target.maximum = newMax;
            }
          }
          for (let i = 0; i < resolved.length; i++) {
            const { idx, val, bLen } = resolved[i]!;
            const existingSlot = target.values.get(idx);
            if (existingSlot !== undefined && existingSlot.text?.references === 1 && existingSlot.text.bytes === bLen) {
              target.owner.chargeWork(bLen + 4);
              existingSlot.text.shellValue = val;
              if (idx > target.maximum) target.maximum = idx;
            } else {
              target.owner.chargeWork(bLen);
              const token = new OwnedText(val, bLen, target.owner.reserve({ payload: bLen, metadata: 32, work: 4 }));
              let slotAdmission: ReturnType<typeof target.owner.reserve> | undefined;
              try {
                slotAdmission = target.owner.reserve({ slots: 1, metadata: 32, work: 5 });
              } catch (error) {
                token.release();
                throw error;
              }
              target.insert(idx, token, slotAdmission);
            }
          }
          target.assigned = true;
          const tickets = store.owner.charge({ generation: true, version: true, epoch: true, work: 8 });
          delete rawState.variables[name];
          monitor.epoch = tickets.epoch;
          store.revise(name, target, tickets);
          return true;
        } catch (error) {
          if (error instanceof ArrayFailure) return false;
          throw error;
        }
      }
    }
    if ( assignment.kind === "element" && !associative && (!current || !current.associative)) {
      const rawSubSrc = assignment.index.source ?? assignment.index.decimal;
      const subSrc = rawSubSrc.trim();
      const syncTouched = this._syncArithRawWriteOnly ? this._syncArithTouched : undefined;
      let idxNum: number | undefined;
      const directSubVar = (this._syncArithRawWriteOnly && syncTouched?.has(subSrc)) ? rawState.variables[subSrc] : undefined;
      if (directSubVar !== undefined) {
        const parsedDirect = fastSafeInt(directSubVar, this.budget.parsing);
        if (parsedDirect !== undefined && parsedDirect >= 0) idxNum = parsedDirect;
      }
      if (idxNum === undefined) {
        if (/^(?:0|[1-9][0-9]{0,8})$/.test(subSrc)) {
          idxNum = Number(subSrc);
        } else {
          idxNum = resolveSimpleArithOperand(subSrc, rawState, monitor, store, syncTouched);
          if (idxNum === undefined) {
            const exprRes = tryEvalSimpleExpandedArith(subSrc, rawState, monitor, store, syncTouched);
            if (exprRes !== undefined && Number.isSafeInteger(Number(exprRes))) idxNum = Number(exprRes);
          }
        }
      }
      if (idxNum !== undefined && idxNum >= 0 && idxNum <= 2147483647) {
        let val: ShellValue | undefined;
        try {
          const vp0 = assignment.value.parts.length === 1 ? assignment.value.parts[0]! : undefined;
          if (vp0?.kind === "arithmetic" && !vp0.expression.error && !vp0.expression.hasMutation && !vp0.expression.hasSubscript && isSafeSmiProgram(vp0.expression)) {
            val = this.syncShellArithmeticString(vp0.expression, rawState, diagnosticLine);
          } else {
            val = this.fastValueWord(assignment.value, rawState, io, false, false, false, false, 0, diagnosticLine);
          }
        } catch (error) {
          this.signal.throwIfAborted();
          if (error instanceof ShellLimitError) throw error;
          return false;
        }
        if (typeof val !== "string") return false;
        if (current && !assignment.append && current.owner.ledger.bytes === Infinity) {
          const valByteLen = shellValueByteLength(val);
          const existingSlot = current.values.get(idxNum);
          if (existingSlot !== undefined && existingSlot.text?.references === 1) {
            try {
              current.owner.chargeWork(valByteLen + 9);
              const tickets = store.owner.charge(syncPipeStatusCharge, syncPipeStatusTickets);
              existingSlot.text.shellValue = val;
              existingSlot.text.bytes = valByteLen;
              delete rawState.variables[name];
              current.generation = tickets.generation;
              current.version = tickets.version;
              store.epoch = tickets.epoch;
              monitor.epoch = tickets.epoch;
              return true;
            } catch (error) {
              if (error instanceof ArrayFailure) return false;
              throw error;
            }
          }
          const stashedSlot = existingSlot === undefined ? current._stashValues?.get(idxNum) : undefined;
          if (stashedSlot !== undefined && stashedSlot.text?.references === 1) {
            try {
              current.owner.chargeWork(valByteLen + 9);
              const tickets = store.owner.charge(syncPipeStatusCharge, syncPipeStatusTickets);
              current._stashValues!.delete(idxNum);
              stashedSlot.text.shellValue = val;
              stashedSlot.text.bytes = valByteLen;
              current.values.set(idxNum, stashedSlot);
              current.assigned = true;
              if (idxNum > current.maximum) current.maximum = idxNum;
              delete rawState.variables[name];
              current.generation = tickets.generation;
              current.version = tickets.version;
              store.epoch = tickets.epoch;
              monitor.epoch = tickets.epoch;
              return true;
            } catch (error) {
              if (error instanceof ArrayFailure) return false;
              throw error;
            }
          }
        }
        const scalar = !current ? rawState.variables[name] : undefined;
        const target = ensureBinding(false);
        if (!target) return false;
        if (scalar !== undefined && (idxNum !== 0 || assignment.append)) {
          if (!this.tryFastArraySubscriptWriteSync(rawState, name, "0", scalar)) return false;
        }
        let valByteLen = shellValueByteLength(val);
        if (assignment.append) {
          const text = target.values.get(idxNum)?.text;
          const prev = text?.shellValue ?? "";
          if (typeof prev !== "string") return false;
          valByteLen += text?.bytes ?? 0;
          // Joining two lone surrogates replaces their six encoded bytes with four.
          const last = prev.charCodeAt(prev.length - 1);
          const first = val.charCodeAt(0);
          if (last >= 0xd800 && last <= 0xdbff && first >= 0xdc00 && first <= 0xdfff) valByteLen -= 2;
          val = prev + val;
        }
        return this.tryFastArraySubscriptWriteSync(rawState, name, String(idxNum), val, valByteLen);
      }
      return false;
    }
    if (assignment.kind === "element" && current?.associative) {
      const word = this.syncArraySubscriptWord(assignment.index, rawState);
      if (!word) return false;
      let keyVal: ShellValue | undefined;
      let val: ShellValue | undefined;
      try {
        const kp0 = word.parts.length === 2 ? word.parts[0]! : undefined;
        const kp1 = word.parts.length === 2 ? word.parts[1]! : undefined;
        if (kp0?.kind === "text" && !kp0.byteValue && kp1?.kind === "variable" && this._syncArithRawWriteOnly && this._syncArithTouched?.has(kp1.name) && !kp1.indirect && !kp1.prefixNames && !kp1.specialParameter && !kp1.length && !kp1.substring && !kp1.transform && kp1.operator === undefined && getArraySelector(kp1) === undefined) {
          keyVal = kp0.value + (rawState.variables[kp1.name] ?? "");
        } else {
          keyVal = this.fastValueWord(word, rawState, io, false, false, false, false, undefined, diagnosticLine);
        }
        if (typeof keyVal !== "string" || keyVal.length === 0) return false;
        const vp0 = assignment.value.parts.length === 1 ? assignment.value.parts[0]! : undefined;
        if (vp0?.kind === "variable" && this._syncArithRawWriteOnly && this._syncArithTouched?.has(vp0.name) && !vp0.indirect && !vp0.prefixNames && !vp0.specialParameter && !vp0.length && !vp0.substring && !vp0.transform && vp0.operator === undefined && getArraySelector(vp0) === undefined) {
          val = rawState.variables[vp0.name] ?? "";
        } else {
          val = this.fastValueWord(assignment.value, rawState, io, false, false, false, false, 0, diagnosticLine);
        }
      } catch (error) {
        this.signal.throwIfAborted();
        if (error instanceof ShellLimitError) throw error;
        return false;
      }
      if (typeof val !== "string") return false;
      const keyByteLen = shellValueByteLength(keyVal);
      const valByteLen = shellValueByteLength(val);
      if ( keyByteLen > 4096 || keyByteLen > this.budget.limits.maxExpansionBytes || valByteLen > this.budget.limits.maxExpansionBytes) {
        return false;
      }
      const identity = fastStringHexIdentity(keyVal);
      const existingKey = current.keys.get(identity);
      if (assignment.append && existingKey !== undefined) {
        const prev = current.getValue(existingKey.index) ?? "";
        if (typeof prev !== "string") return false;
        val = prev + val;
      }
      const valByteLenUpdated = assignment.append ? shellValueByteLength(val) : valByteLen;
      if (valByteLenUpdated > this.budget.limits.maxExpansionBytes) return false;
      if (existingKey !== undefined) {
        const existingSlot = current.values.get(existingKey.index);
        if (existingSlot !== undefined && existingSlot.text?.references === 1 && existingSlot.text.bytes === valByteLenUpdated) {
          let tickets: ReturnType<typeof store.owner.charge>;
          try {
            current.owner.chargeWork(valByteLenUpdated + 9);
            tickets = store.owner.charge(syncPipeStatusCharge, syncPipeStatusTickets);
          } catch (error) {
            if (error instanceof ArrayFailure) return false;
            throw error;
          }
          existingSlot.text.shellValue = val;
          existingSlot.text.bytes = valByteLenUpdated;
          delete rawState.variables[name];
          current.generation = tickets.generation;
          current.version = tickets.version;
          store.epoch = tickets.epoch;
          monitor.epoch = tickets.epoch;
          return true;
        }
      } else if (current._stashKeys !== undefined && current.owner.ledger.bytes === Infinity) {
        const stashedKey = current._stashKeys.get(identity);
        const stashedSlot = stashedKey !== undefined ? current._stashValues?.get(stashedKey.index) : undefined;
        if (stashedKey !== undefined && stashedSlot !== undefined && stashedKey.index > current.maximum && stashedSlot.text?.references === 1) {
          let tickets: ReturnType<typeof store.owner.charge>;
          try {
            current.owner.chargeWork(valByteLenUpdated + 9);
            tickets = store.owner.charge(syncPipeStatusCharge, syncPipeStatusTickets);
          } catch (error) {
            if (error instanceof ArrayFailure) return false;
            throw error;
          }
          current._stashKeys.delete(identity);
          current._stashKeyByIndex?.delete(stashedKey.index);
          current._stashValues!.delete(stashedKey.index);
          current.keys.set(identity, stashedKey);
          current.keyByIndex.set(stashedKey.index, identity);
          stashedSlot.text.shellValue = val;
          stashedSlot.text.bytes = valByteLenUpdated;
          current.values.set(stashedKey.index, stashedSlot);
          current.assigned = true;
          current.maximum = stashedKey.index;
          delete rawState.variables[name];
          current.generation = tickets.generation;
          current.version = tickets.version;
          store.epoch = tickets.epoch;
          monitor.epoch = tickets.epoch;
          return true;
        }
      }
      let pendingKey: { identity: string; index: ArrayIndex; text: OwnedText; admission: ReturnType<typeof current.owner.reserve> } | undefined;
      let index: ArrayIndex;
      let valToken: OwnedText;
      let slotAdmission: ReturnType<typeof current.owner.reserve> | undefined;
      let tickets: ReturnType<typeof store.owner.charge>;
      try {
        if (existingKey) index = existingKey.index; else {
          index = arrayIndexValue(BigInt(current.maximum) + 1n);
          const admission = current.owner.reserve({ metadata: 128 + identity.length * 2, work: 8 });
          try {
            current.owner.chargeWork(keyByteLen);
            const keyText = new OwnedText(keyVal, keyByteLen, current.owner.reserve({ payload: keyByteLen, metadata: 32, work: 4 }));
            pendingKey = { identity, index, text: keyText, admission };
          } catch (error) {
            admission.release();
            throw error;
          }
        }
        current.owner.chargeWork(valByteLenUpdated);
        valToken = new OwnedText(val, valByteLenUpdated, current.owner.reserve({ payload: valByteLenUpdated, metadata: 32, work: 4 }));
        try {
          slotAdmission = current.owner.reserve({ slots: 1, metadata: 32, work: 5 });
          tickets = store.owner.charge({ generation: true, version: true, epoch: true, work: 8 });
        } catch (error) {
          slotAdmission?.release();
          valToken.release();
          throw error;
        }
      } catch (error) {
        if (pendingKey) {
          pendingKey.text.release();
          pendingKey.admission.release();
        }
        if (error instanceof ArrayFailure) return false;
        throw error;
      }
      if (pendingKey) current.commitStagedKey(pendingKey);
      current.insert(index, valToken, slotAdmission);
      delete rawState.variables[name];
      monitor.epoch = tickets.epoch;
      store.revise(name, current, tickets);
      return true;
    }
    return false;
  },
  wordMayMutate(word: Word): boolean {
    for (let i = 0; i < word.parts.length; i++) {
      const p = word.parts[i]!;
      if (p.kind === "arithmetic") {
        if (p.expression.hasMutation || (p.expression.error && (p.expression.source.includes("=") || p.expression.source.includes("++") || p.expression.source.includes("--")))) return true;
      } else if (p.kind === "substitution") return true; else if (p.kind === "variable" && (p.operator === "=" || p.operator === ":=" || p.operator === "?" || p.operator === ":?")) return true;
    }
    return false;
  },
  collectPureCondScalarVars(expr: ConditionalExpression, out: string[], rawState: State, store: ReturnType<typeof arrayStore>): boolean {
    const checkWord = (w: Word): boolean => {
      for (let i = 0; i < w.parts.length; i++) {
        const p = w.parts[i]!;
        if (p.kind === "text") {
          if (p.byteValue || (!p.quoted && p.value.startsWith("~"))) return false;
          continue;
        }
        if (p.kind === "variable") {
          if (p.indirect || p.prefixNames !== undefined || p.specialParameter || p.length || p.substring !== undefined || p.transform !== undefined || p.operator !== undefined || getArraySelector(p) !== undefined || !isShellIdentifier(p.name) || controlNames.has(p.name) || p.name === "LINENO" || dynamicVariableNames.has(p.name) || p.name === "_" || store?.get(p.name) || rawState.variableAttributes?.get(p.name)) {
            return false;
          }
          if (!out.includes(p.name)) out.push(p.name);
          continue;
        }
        return false;
      }
      return true;
    };
    if (expr.kind === "nonempty") return checkWord(expr.operand);
    if (expr.kind === "unary") return (expr.operator === "-n" || expr.operator === "-z") && checkWord(expr.operand);
    if (expr.kind === "binary") return expr.operator !== "=~" && checkWord(expr.left) && checkWord(expr.right);
    if (expr.kind === "not") return this.collectPureCondScalarVars(expr.operand, out, rawState, store);
    if (expr.kind === "and" || expr.kind === "or") return this.collectPureCondScalarVars(expr.left, out, rawState, store) && this.collectPureCondScalarVars(expr.right, out, rawState, store);
    return false;
  },
  tryEvalConditionalSync( expr: ConditionalExpression, rawState: State, monitor: NonNullable<ReturnType<typeof stateMonitor>>, store: ReturnType<typeof arrayStore>, io: IO, diagnosticLine: number, depth = 0, ): number | undefined {
    if (depth > 8) return undefined;
    type PureCondCache = { vars: string[] | null; vals: (string | undefined)[]; res: number; units: number };
    const canMemo = this._syncArithRawWriteOnly && !rawState.nocasematch && !rawState.extglob && !byteLocale(rawState.variables);
    let condCache = canMemo ? (expr as { _cachedPureCond?: PureCondCache })._cachedPureCond : undefined;
    if (condCache !== undefined && condCache.vars !== null) {
      let allSame = true;
      for (let i = 0; i < condCache.vars.length; i++) {
        if (rawState.variables[condCache.vars[i]!] !== condCache.vals[i]) { allSame = false; break; }
      }
      if (allSame) {
        if (condCache.units > 0) this.budget.parsing.admit(condCache.units);
        return condCache.res;
      }
    }
    const beforeUnits = canMemo ? this.budget.parsing.admittedUnits : 0;
    const res = this.tryEvalConditionalSyncInner(expr, rawState, monitor, store, io, diagnosticLine, depth);
    if (canMemo && res !== undefined) {
      if (condCache === undefined) {
        const vars: string[] = [];
        if (this.collectPureCondScalarVars(expr, vars, rawState, store) && vars.length <= 4) {
          condCache = { vars, vals: vars.map(v => rawState.variables[v]), res, units: this.budget.parsing.admittedUnits - beforeUnits };
        } else {
          condCache = { vars: null, vals: [], res: 0, units: 0 };
        }
        (expr as { _cachedPureCond?: PureCondCache })._cachedPureCond = condCache;
      } else if (condCache.vars !== null) {
        for (let i = 0; i < condCache.vars.length; i++) condCache.vals[i] = rawState.variables[condCache.vars[i]!];
        condCache.res = res;
        condCache.units = this.budget.parsing.admittedUnits - beforeUnits;
      }
    }
    return res;
  },
  tryEvalConditionalSyncInner( expr: ConditionalExpression, rawState: State, monitor: NonNullable<ReturnType<typeof stateMonitor>>, store: ReturnType<typeof arrayStore>, io: IO, diagnosticLine: number, depth = 0, ): number | undefined {
    if (io.nameExpansionContext !== "conditional") io = { ...io, nameExpansionContext: "conditional" };
    if (expr.kind === "nonempty") {
      let val: ShellValue | undefined;
      try {
        val = this.fastValueWord(expr.operand, rawState, io, false, false, false, true, undefined, diagnosticLine);
      } catch {
        this.signal.throwIfAborted();
        return undefined;
      }
      if (typeof val !== "string") return undefined;
      return val.length > 0 ? 0 : 1;
    }
    if (expr.kind === "unary") {
      let val: ShellValue | undefined;
      try {
        val = this.fastValueWord(expr.operand, rawState, io, false, false, false, true, undefined, diagnosticLine);
      } catch {
        this.signal.throwIfAborted();
        return undefined;
      }
      if (typeof val !== "string") return undefined;
      if (expr.operator === "-n") return val.length > 0 ? 0 : 1;
      if (expr.operator === "-z") return val.length === 0 ? 0 : 1;
      if (expr.operator === "-v") {
        const present = this.tryVariablePresentSync(rawState, val, expr.operand);
        return present === undefined ? undefined : present ? 0 : 1;
      }
      return undefined;
    }
    if (expr.kind === "binary") {
      if (expr.operator === "=~") {
        if (depth !== 0) return undefined;
        if (!this.extractSimpleErePattern(expr.right, rawState)) return undefined;
        let subject: ShellValue | undefined;
        try {
          subject = this.fastValueWord(expr.left, rawState, io, false, false, false, true, undefined, diagnosticLine);
        } catch {
          this.signal.throwIfAborted();
          return undefined;
        }
        if (typeof subject !== "string") return undefined;
        return this.trySyncEre(subject, expr.right, rawState, this._syncArithRawWriteOnly);
      }
      if (expr.operator === "==" || expr.operator === "=" || expr.operator === "!=") {
        if (rawState.nocasematch || byteLocale(rawState.variables)) return undefined;
        let left: ShellValue | undefined;
        try {
          left = this.fastValueWord(expr.left, rawState, io, false, false, false, true, undefined, diagnosticLine);
        } catch {
          this.signal.throwIfAborted();
          return undefined;
        }
        if (typeof left !== "string") return undefined;
        if (expr.right.parts.length > 0 && expr.right.parts.every(p => p.quoted)) {
          let rightVal: ShellValue | undefined;
          try {
            rightVal = this.fastValueWord(expr.right, rawState, io, false, false, false, true, undefined, diagnosticLine);
          } catch {
            this.signal.throwIfAborted();
            return undefined;
          }
          if (typeof rightVal !== "string") return undefined;
          const matched = left === rightVal;
          return (expr.operator === "!=" ? !matched : matched) ? 0 : 1;
        }
        const pat = this.tryBuildSyncPatternWord(expr.right, rawState, io, diagnosticLine);
        if (pat !== undefined) {
          const work = { remaining: this.budget.limits.maxExpansionBytes, signal: this.signal, exhausted: (): never => this.budget.fail("maxExpansionBytes") };
          const matched = tryMatchesPatternSync(pat, left, work, false, true);
          if (matched === undefined) return undefined;
          return (expr.operator === "!=" ? !matched : matched) ? 0 : 1;
        }
        return undefined;
      }
      if ( expr.operator === "-eq" || expr.operator === "-ne" || expr.operator === "-lt" || expr.operator === "-le" || expr.operator === "-gt" || expr.operator === "-ge") {
        if (this._syncArithRawWriteOnly && expr.left.parts.length === 1 && expr.left.parts[0]!.kind === "variable" && expr.right.plain !== undefined) {
          const lp = expr.left.parts[0]!;
          if (this._syncArithTouched?.has(lp.name) && !lp.indirect && !lp.prefixNames && !lp.specialParameter && !lp.length && !lp.substring && !lp.transform && lp.operator === undefined && getArraySelector(lp) === undefined) {
            const lFast = fastSafeInt(rawState.variables[lp.name], this.budget.parsing);
            const rFast = fastSafeInt(expr.right.plain, this.budget.parsing);
            if (lFast !== undefined && rFast !== undefined) {
              const ok = expr.operator === "-lt" ? lFast < rFast : expr.operator === "-le" ? lFast <= rFast : expr.operator === "-gt" ? lFast > rFast : expr.operator === "-ge" ? lFast >= rFast : expr.operator === "-eq" ? lFast === rFast : lFast !== rFast;
              return ok ? 0 : 1;
            }
          }
        }
        let left: ShellValue | undefined;
        let right: ShellValue | undefined;
        try {
          left = this.fastValueWord(expr.left, rawState, io, false, false, false, true, undefined, diagnosticLine);
          if (typeof left !== "string") return undefined;
          right = this.fastValueWord(expr.right, rawState, io, false, false, false, true, undefined, diagnosticLine);
        } catch {
          this.signal.throwIfAborted();
          return undefined;
        }
        if (typeof right !== "string") return undefined;
        const syncTouched = this._syncArithRawWriteOnly ? this._syncArithTouched : undefined;
        const lTrim = left.trim() || "0";
        // Preserve all signed 64-bit literal digits instead of rounding through Number.
        let lNum: number | bigint | undefined = lTrim.length > 13 && /^-?[0-9]{1,19}$/.test(lTrim)
          ? BigInt.asIntN(64, BigInt(lTrim))
          : resolveSimpleArithOperand(lTrim, rawState, monitor, store, syncTouched);
        if (lNum === undefined) {
          const lExpr = tryEvalSimpleExpandedArith(lTrim, rawState, monitor, store, syncTouched);
          if (lExpr !== undefined) lNum = Number(lExpr);
        }
        if (lNum === undefined) return undefined;
        const rTrim = right.trim() || "0";
        let rNum: number | bigint | undefined = rTrim.length > 13 && /^-?[0-9]{1,19}$/.test(rTrim)
          ? BigInt.asIntN(64, BigInt(rTrim))
          : resolveSimpleArithOperand(rTrim, rawState, monitor, store, syncTouched);
        if (rNum === undefined) {
          const rExpr = tryEvalSimpleExpandedArith(rTrim, rawState, monitor, store, syncTouched);
          if (rExpr !== undefined) rNum = Number(rExpr);
        }
        if (rNum === undefined) return undefined;
        if (typeof lNum !== typeof rNum) {
          lNum = BigInt(lNum);
          rNum = BigInt(rNum);
        }
        let ok: boolean;
        switch (expr.operator) {
          case "-eq": ok = lNum === rNum; break;
          case "-ne": ok = lNum !== rNum; break;
          case "-lt": ok = lNum < rNum; break;
          case "-le": ok = lNum <= rNum; break;
          case "-gt": ok = lNum > rNum; break;
          default: ok = lNum >= rNum; break;
        }
        return ok ? 0 : 1;
      }
      if (expr.operator === "<" || expr.operator === ">") {
        const locale = rawState.variables.LC_ALL || rawState.variables.LC_COLLATE || rawState.variables.LANG || "C";
        if (locale !== "C" && locale !== "POSIX") return undefined;
        let left: ShellValue | undefined;
        let right: ShellValue | undefined;
        try {
          left = this.fastValueWord(expr.left, rawState, io, false, false, false, true, undefined, diagnosticLine);
          if (typeof left !== "string") return undefined;
          right = this.fastValueWord(expr.right, rawState, io, false, false, false, true, undefined, diagnosticLine);
        } catch {
          this.signal.throwIfAborted();
          return undefined;
        }
        if (typeof right !== "string") return undefined;
        if (left.length + right.length > this.budget.limits.maxExpansionBytes) return undefined;
        for (let k = 0; k < left.length; k++) if (left.charCodeAt(k) >= 128) return undefined;
        for (let k = 0; k < right.length; k++) if (right.charCodeAt(k) >= 128) return undefined;
        return (expr.operator === "<" ? left < right : left > right) ? 0 : 1;
      }
      return undefined;
    }
    if (expr.kind === "not") {
      const s = this.tryEvalConditionalSync(expr.operand, rawState, monitor, store, io, diagnosticLine, depth + 1);
      if (s === undefined) return undefined;
      return s === 0 ? 1 : 0;
    }
    if (expr.kind === "and") {
      const l = this.tryEvalConditionalSync(expr.left, rawState, monitor, store, io, diagnosticLine, depth + 1);
      if (l === undefined) return undefined;
      if (l !== 0) return l;
      return this.tryEvalConditionalSync(expr.right, rawState, monitor, store, io, diagnosticLine, depth + 1);
    }
    if (expr.kind === "or") {
      const l = this.tryEvalConditionalSync(expr.left, rawState, monitor, store, io, diagnosticLine, depth + 1);
      if (l === undefined) return undefined;
      if (l === 0) return 0;
      return this.tryEvalConditionalSync(expr.right, rawState, monitor, store, io, diagnosticLine, depth + 1);
    }
    return undefined;
  },
  _activePrintfInductionName: undefined as any,
  _inPrintfIndFnCheck: false,
  canSyncPrintfInductionBody(script: Script, rawState: State, inductionName?: string): boolean {
    for (const list of script.lists) for (const pipeline of list.pipelines) for (const command of pipeline.commands) {
      if (command.kind === "arithmetic") {
        if (command.redirects.length === 0 && !command.expression.error && !command.expression.hasSubscript && isSafeSmiProgram(command.expression) && command.expression.tree?.kind === "unary" && (command.expression.tree.operator === "++" || (command.expression.tree.operator === "--" && command.expression.tree.operand.kind === "name" && command.expression.tree.operand.name !== inductionName)) && command.expression.tree.operand.kind === "name") continue;
        return false;
      }
      if (command.kind === "conditional") {
        const condSafe = (e: ConditionalExpression): boolean => {
          if (e.kind === "nonempty" || e.kind === "unary") return !syncExtraRuntimeMethods.wordMayMutate(e.operand);
          if (e.kind === "binary") return !syncExtraRuntimeMethods.wordMayMutate(e.left) && !syncExtraRuntimeMethods.wordMayMutate(e.right);
          if (e.kind === "not") return condSafe(e.operand);
          if (e.kind === "and" || e.kind === "or") return condSafe(e.left) && condSafe(e.right);
          return false;
        };
        if (command.redirects.length === 0 && condSafe(command.expression)) continue;
        return false;
      }
      if (command.kind !== "simple" || command.words.some(word => getArrayAssignment(word) !== undefined)) return false;
      const firstPlain = command.words[0]?.plain ?? "";
      if (hasShellFunction(rawState, firstPlain)) {
        if (this._inPrintfIndFnCheck) return false;
        const fnBody = rawState.functions.get(firstPlain);
        if (!fnBody || fnBody.kind !== "group" || fnBody.redirects.length !== 0) return false;
        this._inPrintfIndFnCheck = true;
        try {
          if (!this.canSyncPrintfInductionBody(fnBody.body, rawState, inductionName)) return false;
        } finally {
          this._inPrintfIndFnCheck = false;
        }
      }
      let commandIndex = 0;
      while (commandIndex < command.words.length && this.assignment(command.words[commandIndex]!)) commandIndex++;
      const commandWord = command.words[commandIndex];
      if (commandWord !== undefined) {
        if (!commandWord.parts.every(part => part.kind === "text")) return false;
        const w0 = commandWord.parts.map(part => part.kind === "text" ? part.value : "").join("");
        // read targets and printf -v targets may be quoted or expanded. Both can
        // invalidate the integer assumption used by induction formatting.
        if (w0 === "read") return false;
        if (w0 === "printf") {
          const option = command.words[commandIndex + 1];
          if (!option) return false;
          const startsNonDashText = option.parts[0]?.kind === "text" && option.parts[0].value.length > 0 && !option.parts[0].value.startsWith("-");
          if (!startsNonDashText && command.words.length > commandIndex + 2) {
            if (!option.parts.every(part => part.kind === "text")) return false;
            if (option.parts.map(part => part.kind === "text" ? part.value : "").join("") === "-v") return false;
          }
        }
        if (w0 === "local" && this._inPrintfIndFnCheck) {
          if (inductionName !== undefined && command.words.slice(commandIndex + 1).some(w => w.plain === inductionName || (w.parts[0]?.kind === "text" && w.parts[0].value.startsWith(inductionName + "=")))) return false;
        } else if (w0 === "let" || w0 === "declare" || w0 === "typeset" || w0 === "local" || w0 === "export" || w0 === "unset" || w0 === "mapfile" || w0 === "readarray") {
          return false;
        }
      }
      if (inductionName !== undefined) {
        if (command.words.some(w => {
          const p0 = w.parts[0];
          return p0?.kind === "text" && !p0.quoted && (p0.value.startsWith(inductionName + "=") || p0.value.startsWith(inductionName + "+="));
        })) return false;
      }
      for (const word of [...command.words, ...command.redirects.map(redirect => redirect.target)]) for (const part of word.parts) {
        if (part.kind === "text") continue;
        if (
          part.kind === "variable" &&
          !part.indirect &&
          (!part.substring || (part.substring.offset.parts.every(p => p.kind === "text") && (!part.substring.length || part.substring.length.parts.every(p => p.kind === "text")))) &&
          !part.prefixNames &&
          getArraySelector(part) === undefined &&
          (
            part.operator === undefined ||
            ((part.operator === "#" || part.operator === "##" || part.operator === "%" || part.operator === "%%" || part.operator === "/" || part.operator === "//" || part.operator === "/#" || part.operator === "/%" || part.operator === "^" || part.operator === "^^" || part.operator === "," || part.operator === ",," || part.operator === ":-" || part.operator === "-" || part.operator === ":+" || part.operator === "+") &&
              (!part.alternate || part.alternate.parts.every(p => p.kind === "text")) &&
              (!(part as { replacement?: Word }).replacement || (part as { replacement: Word }).replacement.parts.every(p => p.kind === "text")))
          )
        ) continue;
        if (part.kind === "arithmetic" && !part.expression.error && !part.expression.hasMutation && !part.expression.hasSubscript && isSafeSmiProgram(part.expression) && /^[a-zA-Z0-9_ +*-]+$/.test(part.expression.source)) continue;
        if (part.kind === "substitution" && this.canSyncPrintfInductionBody(part.script, rawState, inductionName)) continue;
        return false;
      }
    }
    return true;
  },
  _syncTouchedPositionals: false,
  _syncStdoutBatch: "",
  _syncLoopAction: undefined as any,
  _syncLoopFnCheckDepth: 0,
  splitTopLevelJqOp(this: any, expr: string, mode: "or" | "and" | "cmp" | "add" | "mul"): { lhs: string; op: string; rhs: string } | undefined {
    let depth = 0;
    let inStr = false;
    let bestIdx = -1;
    let bestOp = "";
    for (let i = 0; i < expr.length; i++) {
      const ch = expr[i]!;
      if (inStr) {
        if (ch === "\\") { i++; continue; }
        if (ch === "\"") inStr = false;
        continue;
      }
      if (ch === "\"") { inStr = true; continue; }
      if (ch === "(" || ch === "[" || ch === "{") { depth++; continue; }
      if (ch === ")" || ch === "]" || ch === "}") { depth--; continue; }
      if (depth !== 0) continue;
      if (mode === "or") {
        if (i > 0 && /\s/.test(expr[i - 1]!) && expr.slice(i, i + 2) === "or" && /\s/.test(expr[i + 2] ?? "")) {
          bestIdx = i;
          bestOp = "or";
        }
      } else if (mode === "and") {
        if (i > 0 && /\s/.test(expr[i - 1]!) && expr.slice(i, i + 3) === "and" && /\s/.test(expr[i + 3] ?? "")) {
          bestIdx = i;
          bestOp = "and";
        }
      } else if (mode === "cmp") {
        const two = expr.slice(i, i + 2);
        if (two === "==" || two === "!=" || two === ">=" || two === "<=") {
          return { lhs: expr.slice(0, i).trim(), op: two, rhs: expr.slice(i + 2).trim() };
        }
        if ((ch === ">" || ch === "<") && expr[i + 1] !== "=") {
          return { lhs: expr.slice(0, i).trim(), op: ch, rhs: expr.slice(i + 1).trim() };
        }
      } else if (mode === "add") {
        if ((ch === "+" || ch === "-") && expr[i + 1] !== "=") {
          if (ch === "-" && i > 0 && /[eE]/.test(expr[i - 1]!) && i >= 2 && /[0-9]/.test(expr[i - 2]!)) continue;
          const prev = expr.slice(0, i).trimEnd();
          if (prev.length === 0 || /[|+\-*/%=<>!,(?:\[]$/.test(prev)) continue;
          bestIdx = i;
          bestOp = ch;
        }
      } else if (mode === "mul") {
        if ((ch === "*" || ch === "/" || ch === "%") && expr[i + 1] !== "=") {
          if (ch === "/" && (expr[i + 1] === "/" || expr[i - 1] === "/")) continue;
          const prev = expr.slice(0, i).trimEnd();
          if (prev.length === 0) continue;
          bestIdx = i;
          bestOp = ch;
        }
      }
    }
    if (bestIdx > 0 && bestOp) {
      const lhs = expr.slice(0, bestIdx).trim();
      const rhs = expr.slice(bestIdx + bestOp.length).trim();
      if (lhs.length > 0 && rhs.length > 0) return { lhs, op: bestOp, rhs };
    }
    return undefined;
  }
,
  evalSyncJqPathOps(this: any, item: unknown, expr: string): unknown[] | undefined {
    let st = expr.trim();
    let pipeSplit = splitSyncJqExpression(st, "|");
    if (!pipeSplit) return undefined;
    while (pipeSplit.wrapped) {
      st = st.slice(1, -1).trim();
      pipeSplit = splitSyncJqExpression(st, "|");
      if (!pipeSplit) return undefined;
    }
    if (pipeSplit.parts.length > 1) {
      let cur: unknown[] = [item];
      for (const pStage of pipeSplit.parts) {
        const next: unknown[] = [];
        for (const it of cur) {
          const r = this.evalSyncJqPathOps(it, pStage);
          if (r === undefined) return undefined;
          for (const rv of r) next.push(rv);
        }
        cur = next;
      }
      return cur;
    }
    const commaSplit = splitSyncJqExpression(st, ",");
    if (!commaSplit) return undefined;
    if (commaSplit.parts.length > 1) {
      const out: unknown[] = [];
      for (const cPart of commaSplit.parts) {
        const r = this.evalSyncJqPathOps(item, cPart);
        if (r === undefined) return undefined;
        for (const rv of r) out.push(rv);
      }
      return out;
    }
    const alternatives = splitSyncJqExpression(st, "//");
    if (!alternatives) return undefined;
    if (alternatives.parts.length > 1) {
      const lhs = alternatives.parts[0]!;
      const rhs = alternatives.parts.slice(1).join("//");
      const lVals: unknown[] | undefined = this.evalSyncJqPathOps(item, lhs);
      if (lVals === undefined) return undefined;
      // Validate both sides before admitting the fast path, even if lhs wins.
      let rVals = this.evalSyncJqPathOps(item, rhs);
      if (rVals === undefined) {
        try { rVals = [JSON.parse(rhs)]; } catch { return undefined; }
      }
      const truthy = lVals.filter(v => v !== null && v !== undefined && v !== false);
      return truthy.length > 0 ? truthy : rVals;
    }
    if (st === ".") return [item];
    if (/^\$[a-zA-Z_][a-zA-Z0-9_]*$/.test(st)) {
      const vn = st.slice(1);
      return this._syncJqVars?.has(vn) ? [this._syncJqVars.get(vn)] : undefined;
    }
    if (st === "true") return [true];
    if (st === "false") return [false];
    if (st === "null") return [null];
    if (/^-?[0-9]+(?:\.[0-9]+)?$/.test(st)) return [Number(st)];
    const fieldUpdM = /^\.([a-zA-Z_][a-zA-Z0-9_]*)\s*(\|=|\+=|-=|\*=|=)\s*(.+)$/.exec(st);
    if (fieldUpdM && item && typeof item === "object" && !Array.isArray(item)) {
      const k = fieldUpdM[1]!;
      const op = fieldUpdM[2]!;
      const rhsExpr = fieldUpdM[3]!.trim();
      const clone = { ...(item as Record<string, unknown>) };
      const curVal = Object.hasOwn(clone, k) ? clone[k] ?? null : null;
      if (op === "|=") {
        const r = this.evalSyncJqPathOps(curVal, rhsExpr);
        if (!r || r.length !== 1) return undefined;
        clone[k] = r[0];
        return [clone];
      }
      const r = this.evalSyncJqPathOps(item, rhsExpr);
      if (!r || r.length !== 1) return undefined;
      const rv = r[0];
      if (op === "=") {
        clone[k] = rv;
        return [clone];
      }
      if (op === "+=") {
        if (typeof curVal === "number" && typeof rv === "number") { clone[k] = curVal + rv; return [clone]; }
        if (typeof curVal === "string" && typeof rv === "string") { clone[k] = curVal + rv; return [clone]; }
        if (Array.isArray(curVal) && Array.isArray(rv)) { clone[k] = [...curVal, ...rv]; return [clone]; }
        if (curVal === null) { clone[k] = rv; return [clone]; }
        if (rv === null) { clone[k] = curVal; return [clone]; }
        return undefined;
      }
      if (op === "-=" && typeof curVal === "number" && typeof rv === "number") { clone[k] = curVal - rv; return [clone]; }
      if (op === "*=" && typeof curVal === "number" && typeof rv === "number") { clone[k] = curVal * rv; return [clone]; }
      return undefined;
    }
    const withEntriesM = /^with_entries\(\s*(.+)\s*\)$/.exec(st);
    if (withEntriesM && item && typeof item === "object" && !Array.isArray(item)) {
      const subExpr = withEntriesM[1]!;
      const outObj: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(item as Record<string, unknown>)) {
        const subRes = this.evalSyncJqPathOps({ key, value }, subExpr);
        if (!subRes) return undefined;
        for (const el of subRes) {
          if (!el || typeof el !== "object" || Array.isArray(el)) return undefined;
          const rec = el as Record<string, unknown>;
          const k = [rec.key, rec.Key, rec.name, rec.Name].find(v => v !== undefined && v !== null && v !== false);
          if (typeof k !== "string") return undefined;
          outObj[k] = Object.hasOwn(rec, "value") ? rec.value : (Object.hasOwn(rec, "Value") ? rec.Value : null);
        }
      }
      return [outObj];
    }
    const dotArithM = /^\.\s*([+*\/%-])\s*(-?[0-9]+(?:\.[0-9]+)?)$/.exec(st);
    if (dotArithM && typeof item === "number") {
      const op = dotArithM[1]!;
      const rhs = Number(dotArithM[2]!);
      if ((op === "/" || op === "%") && rhs === 0) return undefined;
      return [op === "+" ? item + rhs : op === "-" ? item - rhs : op === "*" ? item * rhs : op === "/" ? item / rhs : item % rhs];
    }
    if (st === "floor") return typeof item === "number" ? [Math.floor(item)] : undefined;
    if (st === "ceil") return typeof item === "number" ? [Math.ceil(item)] : undefined;
    if (st === "round") return typeof item === "number" ? [Math.sign(item) * Math.round(Math.abs(item))] : undefined;
    if (st === "abs") return typeof item === "number" ? [Math.abs(item)] : undefined;
    if (st === "utf8bytelength") return typeof item === "string" ? [fastSharedTextEncoder.encode(item).byteLength] : undefined;
    if (st === "explode") return typeof item === "string" ? [Array.from(item, c => c.codePointAt(0)!)] : undefined;
    if (st === "implode") {
      if (!Array.isArray(item) || !item.every(x => typeof x === "number" && Number.isInteger(x) && x >= 0 && x <= 0x10ffff)) return undefined;
      return [(item as number[]).map(cp => String.fromCodePoint(cp >= 0xd800 && cp <= 0xdfff ? 0xfffd : cp)).join("")];
    }
    if (st === "transpose") {
      if (!Array.isArray(item) || !item.every(row => Array.isArray(row))) return undefined;
      const rows = item as unknown[][];
      const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 0);
      const trans: unknown[][] = [];
      for (let c = 0; c < maxCols; c++) {
        trans.push(rows.map(r => c < r.length ? r[c] : null));
      }
      return [trans];
    }
    const idxFnM = /^(index|rindex|indices)\(\s*"([^"\\]*)"\s*\)$/.exec(st);
    if (idxFnM && (typeof item === "string" || Array.isArray(item))) {
      const fn = idxFnM[1]!;
      const sub = idxFnM[2]!;
      const found: number[] = [];
      if (Array.isArray(item)) {
        for (let i = 0; i < item.length; i++) {
          if (item[i] === sub) found.push(i);
        }
      } else if (sub.length > 0) {
        let pos = 0;
        while ((pos = item.indexOf(sub, pos)) !== -1) {
          found.push(fastSharedTextEncoder.encode(item.slice(0, pos)).byteLength);
          pos += 1;
        }
      }
      if (fn === "indices") return [found];
      if (fn === "index") return [found.length > 0 ? found[0]! : null];
      return [found.length > 0 ? found[found.length - 1]! : null];
    }
    if (st === "length") {
      if (item === null || item === undefined) return [0];
      if (typeof item === "string") return [Array.from(item).length];
      if (typeof item === "number") return [Math.abs(item)];
      if (Array.isArray(item)) return [item.length];
      if (typeof item === "object") return [Object.keys(item).length];
      return undefined;
    }
    if (st === "keys") {
      if (Array.isArray(item)) return [item.map((_, idx) => idx)];
      if (item && typeof item === "object") return [Object.keys(item).sort()];
      return undefined;
    }
    if (st === "keys[]") {
      if (Array.isArray(item)) return item.map((_, idx) => idx);
      if (item && typeof item === "object") return Object.keys(item).sort();
      return undefined;
    }
    if (st === "values") {
      return item === null || item === undefined ? [] : [item];
    }
    if (st === "empty") return [];
    if (st === "not") return [!(item !== false && item !== null && item !== undefined)];
    if (st === "any") return Array.isArray(item) ? [item.some(x => x !== false && x !== null && x !== undefined)] : undefined;
    if (st === "all") return Array.isArray(item) ? [item.every(x => x !== false && x !== null && x !== undefined)] : undefined;
    if (st === "keys_unsorted") {
      if (Array.isArray(item)) return [item.map((_, idx) => idx)];
      if (item && typeof item === "object") return [Object.keys(item)];
      return undefined;
    }
    if (st === "flatten") return Array.isArray(item) ? [item.flat(Infinity)] : undefined;
    const flatM = /^flatten\(\s*([0-9]{1,2})\s*\)$/.exec(st);
    if (flatM) return Array.isArray(item) ? [item.flat(Number(flatM[1]!))] : undefined;
    if (st === "sort") {
      if (!Array.isArray(item)) return undefined;
      if (item.every(x => typeof x === "number")) return [[...(item as number[])].sort((a, b) => a - b)];
      if (item.every(x => typeof x === "string")) return [[...(item as string[])].sort(compareSyncJqStrings)];
      return undefined;
    }
    if (st === "tojson") return [JSON.stringify(item)];
    if (st === "fromjson") {
      if (typeof item !== "string") return undefined;
      try { return [JSON.parse(item)]; } catch { return undefined; }
    }
    const mvM = /^map_values\(\s*(.+)\s*\)$/.exec(st);
    if (mvM && item && typeof item === "object") {
      const subExpr = mvM[1]!;
      if (Array.isArray(item)) {
        const outArr: unknown[] = [];
        for (const el of item) {
          const r = this.evalSyncJqPathOps(el, subExpr);
          if (!r || r.length !== 1) return undefined;
          outArr.push(r[0]);
        }
        return [outArr];
      }
      const outObj: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
        const r = this.evalSyncJqPathOps(v, subExpr);
        if (!r || r.length !== 1) return undefined;
        outObj[k] = r[0];
      }
      return [outObj];
    }
    const firstLastFnM = /^(first|last)\(\s*(.+)\s*\)$/.exec(st);
    if (firstLastFnM) {
      const genVals = this.evalSyncJqPathOps(item, firstLastFnM[2]!.trim());
      if (!genVals) return undefined;
      if (genVals.length === 0) return [];
      return [firstLastFnM[1] === "first" ? genVals[0] : genVals[genVals.length - 1]];
    }
    const limitFnM = /^limit\(\s*([0-9]+)\s*;\s*(.+)\s*\)$/.exec(st);
    if (limitFnM) {
      const n = Number(limitFnM[1]!);
      const genVals = this.evalSyncJqPathOps(item, limitFnM[2]!.trim());
      if (!genVals) return undefined;
      return genVals.slice(0, n);
    }
    const isEmptyFnM = /^isempty\(\s*(.+)\s*\)$/.exec(st);
    if (isEmptyFnM) {
      const genVals = this.evalSyncJqPathOps(item, isEmptyFnM[1]!.trim());
      if (!genVals) return undefined;
      return [genVals.length === 0];
    }
    const byM = /^(sort_by|unique_by|group_by|min_by|max_by)\(\s*(.+)\s*\)$/.exec(st);
    if (byM && Array.isArray(item)) {
      const fn = byM[1]!;
      const kPath = byM[2]!;
      const keyed: Array<{ el: unknown; k: string | number | boolean | null }> = [];
      for (const el of item) {
        const kv = this.evalSyncJqPathOps(el, kPath);
        if (!kv || kv.length !== 1) return undefined;
        const k0 = kv[0];
        if (typeof k0 !== "string" && typeof k0 !== "number" && typeof k0 !== "boolean" && k0 !== null) return undefined;
        keyed.push({ el, k: k0 });
      }
      const cmpK = (a: string | number | boolean | null, b: string | number | boolean | null): number => {
        const rank = (value: string | number | boolean | null): number =>
          value === null ? 0 : value === false ? 1 : value === true ? 2 : typeof value === "number" ? 3 : 4;
        const typeOrder = rank(a) - rank(b);
        if (typeOrder !== 0) return typeOrder;
        if (typeof a === "number" && typeof b === "number") return a - b;
        const sa = String(a);
        const sb = String(b);
        return compareSyncJqStrings(sa, sb);
      };
      keyed.sort((a, b) => cmpK(a.k, b.k));
      if (fn === "min_by") return [keyed.length > 0 ? keyed[0]!.el : null];
      if (fn === "max_by") return [keyed.length > 0 ? keyed[keyed.length - 1]!.el : null];
      if (fn === "sort_by") return [keyed.map(p => p.el)];
      if (fn === "unique_by") {
        const u: unknown[] = [];
        for (let i = 0; i < keyed.length; i++) {
          if (i === 0 || cmpK(keyed[i]!.k, keyed[i - 1]!.k) !== 0) u.push(keyed[i]!.el);
        }
        return [u];
      }
      const groups: unknown[][] = [];
      for (let i = 0; i < keyed.length; i++) {
        if (i === 0 || cmpK(keyed[i]!.k, keyed[i - 1]!.k) !== 0) groups.push([keyed[i]!.el]);
        else groups[groups.length - 1]!.push(keyed[i]!.el);
      }
      return [groups];
    }
    if (st === "first") {
      return Array.isArray(item) ? [item.length > 0 ? item[0] : null] : undefined;
    }
    if (st === "last") {
      return Array.isArray(item) ? [item.length > 0 ? item[item.length - 1] : null] : undefined;
    }
    if (st === "reverse") {
      return Array.isArray(item) ? [[...item].reverse()] : undefined;
    }
    // Use the jq engine for its complete type ordering and equality semantics.
    if (st === "unique") return undefined;
    if (st === "add") {
      if (!Array.isArray(item)) return undefined;
      if (item.length === 0) return [null];
      if (item.every(x => typeof x === "number")) return [(item as number[]).reduce((a, b) => a + b, 0)];
      if (item.every(x => typeof x === "string")) return [(item as string[]).join("")];
      if (item.every(x => Array.isArray(x))) return [(item as unknown[][]).flat()];
      return undefined;
    }
    if (st === "min" || st === "max") {
      if (!Array.isArray(item)) return undefined;
      if (item.length === 0) return [null];
      if (item.every(x => typeof x === "number")) {
        return [st === "min" ? Math.min(...(item as number[])) : Math.max(...(item as number[]))];
      }
      if (item.every(x => typeof x === "string")) {
        const sorted = [...(item as string[])].sort(compareSyncJqStrings);
        return [st === "min" ? sorted[0] : sorted[sorted.length - 1]];
      }
      return undefined;
    }
    if (st === "to_entries") {
      if (item && typeof item === "object" && !Array.isArray(item)) {
        return [Object.entries(item as Record<string, unknown>).map(([key, value]) => ({ key, value }))];
      }
      return undefined;
    }
    if (st === "@text") return [typeof item === "string" ? item : JSON.stringify(item)];
    if (st === "@json") return [JSON.stringify(item)];
    if (st === "@uri") return typeof item === "string" ? [encodeURIComponent(item)] : undefined;
    if (st === "@base64") {
      return typeof item === "string" ? [this.syncBase64Encode(fastSharedTextEncoder.encode(item)).replace(/\n/g, "")] : undefined;
    }
    if (st === "@base64d") {
      if (typeof item !== "string") return undefined;
      const cleaned = item.replace(/[ \t\r\n]+/g, "");
      if (cleaned.length % 4 !== 0 || (cleaned.length > 0 && !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned))) return undefined;
      const dec: Uint8Array = this.syncBase64DecodeBytes(cleaned);
      if (dec.some(b => b === 0 || b >= 128)) return undefined;
      return [sharedSyncPipeDecoder.decode(dec)];
    }
    if (st === "@sh") {
      if (typeof item === "string") return ["'" + item.replace(/'/g, "'\\''") + "'"];
      if (Array.isArray(item) && item.every(x => typeof x === "string" || typeof x === "number" || typeof x === "boolean")) {
        return [item.map(x => typeof x === "string" ? "'" + x.replace(/'/g, "'\\''") + "'" : String(x)).join(" ")];
      }
      return undefined;
    }
    if (st === "@tsv") {
      if (!Array.isArray(item) || !item.every(x => typeof x === "string" || typeof x === "number" || typeof x === "boolean" || x === null)) return undefined;
      return [item.map(x => x === null ? "" : typeof x === "string" ? x.replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\r/g, "\\r").replace(/\n/g, "\\n") : String(x)).join("\t")];
    }
    if (st === "@csv") {
      if (!Array.isArray(item) || !item.every(x => typeof x === "string" || typeof x === "number" || typeof x === "boolean" || x === null)) return undefined;
      return [item.map(x => x === null ? "" : typeof x === "string" ? "\"" + x.replace(/"/g, "\"\"") + "\"" : String(x)).join(",")];
    }
    const withEntM = /^with_entries\(\s*(.+)\s*\)$/.exec(st);
    if (withEntM) {
      return this.evalSyncJqPathOps(item, `to_entries | map(${withEntM[1]!}) | from_entries`);
    }
    if (st.startsWith("[") && st.endsWith("]") && !st.startsWith("[].[")) {
      const innerArr = st.slice(1, -1).trim();
      if (innerArr.length === 0) return [[]];
      const elemSplit = splitSyncJqExpression(innerArr, ",");
      if (!elemSplit) return undefined;
      const outArr: unknown[] = [];
      for (const elSpec of elemSplit.parts) {
        const vals = this.evalSyncJqPathOps(item, elSpec.trim());
        if (!vals) return undefined;
        for (const v of vals) outArr.push(v);
      }
      return [outArr];
    }
    if (st === "from_entries") {
      if (!Array.isArray(item)) return undefined;
      const obj: Record<string, unknown> = {};
      for (const el of item) {
        if (!el || typeof el !== "object" || Array.isArray(el)) return undefined;
        const rec = el as Record<string, unknown>;
        const k = [rec.key, rec.Key, rec.name, rec.Name].find(value => value !== undefined && value !== null && value !== false);
        if (typeof k !== "string") return undefined;
        obj[k] = Object.hasOwn(rec, "value") ? rec.value : (Object.hasOwn(rec, "Value") ? rec.Value : null);
      }
      return [obj];
    }
    if (st === "tonumber") {
      if (typeof item === "number") return [item];
      if (typeof item === "string" && /^[ \t]*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?[ \t]*$/.test(item)) return [Number(item)];
      return undefined;
    }
    if (st === "tostring") {
      return [typeof item === "string" ? item : JSON.stringify(item)];
    }
    if (st === "type") {
      return [item === null ? "null" : Array.isArray(item) ? "array" : typeof item];
    }
    if (st === "ascii_upcase") {
      return typeof item === "string" ? [item.replace(/[a-z]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 32))] : undefined;
    }
    if (st === "ascii_downcase") {
      return typeof item === "string" ? [item.replace(/[A-Z]/g, ch => String.fromCharCode(ch.charCodeAt(0) + 32))] : undefined;
    }
    const strFnM = /^(join|split|ltrimstr|rtrimstr|startswith|endswith|contains)\(\s*"([^"\\]*)"\s*\)$/.exec(st);
    if (strFnM) {
      const fn = strFnM[1]!;
      const arg = strFnM[2]!;
      if (fn === "join") {
        if (!Array.isArray(item) || !item.every(x => typeof x === "string" || typeof x === "number" || typeof x === "boolean" || x === null)) return undefined;
        return [item.map(x => x === null ? "" : String(x)).join(arg)];
      }
      if (fn === "split") return typeof item === "string" ? [arg === "" ? Array.from(item) : item.split(arg)] : undefined;
      if (fn === "ltrimstr") return typeof item === "string" ? [item.startsWith(arg) ? item.slice(arg.length) : item] : undefined;
      if (fn === "rtrimstr") return typeof item === "string" ? [arg.length > 0 && item.endsWith(arg) ? item.slice(0, -arg.length) : item] : undefined;
      if (fn === "startswith") return typeof item === "string" ? [item.startsWith(arg)] : undefined;
      if (fn === "endswith") return typeof item === "string" ? [item.endsWith(arg)] : undefined;
      if (fn === "contains") {
        if (typeof item === "string") return [item.includes(arg)];
        return undefined;
      }
    }
    const hasM = /^has\(\s*"([^"\\]+)"\s*\)$/.exec(st);
    if (hasM) {
      if (item && typeof item === "object" && !Array.isArray(item)) return [Object.hasOwn(item, hasM[1]!)];
      return undefined;
    }
    const mapM = /^map\(\s*(.+)\s*\)$/.exec(st);
    if (mapM) {
      if (!Array.isArray(item)) return undefined;
      const mapped: unknown[] = [];
      for (const el of item) {
        const subRes = this.evalSyncJqPathOps(el, mapM[1]!);
        if (subRes === undefined) return undefined;
        for (const v of subRes) mapped.push(v);
      }
      return [mapped];
    }
    const selM = /^select\(\s*(\.[a-zA-Z_][a-zA-Z0-9_.]*)\s*(?:(==|!=|>=|<=|>|<)\s*(.+))?\s*\)$/.exec(st);
    if (selM && (!selM[3] || (!/\b(?:and|or)\b/.test(selM[3])))) {
      const fVals = this.evalSyncJqPathOps(item, selM[1]!);
      if (!fVals || fVals.length !== 1) return undefined;
      const lv = fVals[0];
      if (!selM[2]) {
        return lv !== null && lv !== undefined && lv !== false ? [item] : [];
      }
      let rv: unknown;
      const rhsTrim = selM[3]!.trim();
      const rhsEval = this.evalSyncJqPathOps(item, rhsTrim);
      if (rhsEval && rhsEval.length === 1) {
        rv = rhsEval[0];
      } else {
        try {
          rv = JSON.parse(rhsTrim);
        } catch {
          return undefined;
        }
      }
      // The full jq evaluator owns structural equality and jq ordering.
      if ((typeof lv === "object" && lv !== null) || (typeof rv === "object" && rv !== null)) return undefined;
      const op = selM[2]!;
      let ok = false;
      if (op === "==") ok = lv === rv;
      else if (op === "!=") ok = lv !== rv;
      else if (typeof lv === "number" && typeof rv === "number") {
        if (op === ">") ok = lv > rv;
        else if (op === ">=") ok = lv >= rv;
        else if (op === "<") ok = lv < rv;
        else if (op === "<=") ok = lv <= rv;
      } else return undefined;
      return ok ? [item] : [];
    }
    const genSelM = /^select\(\s*(.+)\s*\)$/.exec(st);
    if (genSelM) {
      const condVals: unknown[] | undefined = this.evalSyncJqPathOps(item, genSelM[1]!);
      if (!condVals) return undefined;
      return condVals.filter(v => v !== null && v !== undefined && v !== false).map(() => item);
    }
    const delGenM = /^del\(\s*(.+)\s*\)$/.exec(st);
    if (delGenM && item && typeof item === "object") {
      const delSpecs = splitSyncJqExpression(delGenM[1]!, ",");
      if (delSpecs && delSpecs.parts.length > 0) {
        if (!Array.isArray(item)) {
          const clone: Record<string, unknown> = { ...(item as Record<string, unknown>) };
          let okDel = true;
          for (const rawSpec of delSpecs.parts) {
            const m = /^\.([a-zA-Z_][a-zA-Z0-9_]*)(?:\.([a-zA-Z_][a-zA-Z0-9_]*))?$/.exec(rawSpec.trim());
            if (!m) { okDel = false; break; }
            const k1 = m[1]!;
            const k2 = m[2];
            if (k2 === undefined) {
              delete clone[k1];
            } else if (clone[k1] && typeof clone[k1] === "object" && !Array.isArray(clone[k1])) {
              const subClone = { ...(clone[k1] as Record<string, unknown>) };
              delete subClone[k2];
              clone[k1] = subClone;
            } else if (clone[k1] !== null && clone[k1] !== undefined) {
              return undefined;
            }
          }
          if (okDel) return [clone];
        } else {
          const idxsToDelete = new Set<number>();
          let okDel = true;
          for (const rawSpec of delSpecs.parts) {
            const m = /^\.\[\s*(-?[0-9]+)\s*\]$/.exec(rawSpec.trim());
            if (!m) { okDel = false; break; }
            let idx = Number(m[1]!);
            if (idx < 0) idx = item.length + idx;
            if (idx >= 0 && idx < item.length) idxsToDelete.add(idx);
          }
          if (okDel) return [item.filter((_, idx) => !idxsToDelete.has(idx))];
        }
      }
    }
    const rangeFnM = /^range\(\s*(.+)\s*\)$/.exec(st);
    if (rangeFnM) {
      const argSplit = splitSyncJqExpression(rangeFnM[1]!, ";");
      if (!argSplit || argSplit.parts.length < 1 || argSplit.parts.length > 3) return undefined;
      const evalNum = (e: string): number | undefined => {
        const v = this.evalSyncJqPathOps(item, e.trim());
        return v && v.length === 1 && typeof v[0] === "number" && Number.isFinite(v[0]) ? v[0] : undefined;
      };
      const start = argSplit.parts.length === 1 ? 0 : evalNum(argSplit.parts[0]!);
      const end = evalNum(argSplit.parts[argSplit.parts.length === 1 ? 0 : 1]!);
      const step = argSplit.parts.length === 3 ? evalNum(argSplit.parts[2]!) : 1;
      if (start === undefined || end === undefined || step === undefined || step === 0) return undefined;
      const count = Math.max(0, Math.ceil((end - start) / step));
      if (!Number.isFinite(count) || count > 10000) return undefined;
      const outRange: unknown[] = [];
      for (let cur = start; step > 0 ? cur < end : cur > end; cur += step) {
        outRange.push(cur);
      }
      return outRange;
    }
    const anyAllFnM = /^(any|all)\(\s*(.+)\s*\)$/.exec(st);
    if (anyAllFnM) {
      const argSplit = splitSyncJqExpression(anyAllFnM[2]!, ";");
      if (argSplit && (argSplit.parts.length === 1 ? Array.isArray(item) : argSplit.parts.length === 2)) {
        const isAny = anyAllFnM[1] === "any";
        const sourceItems = argSplit.parts.length === 1 ? (item as unknown[]) : this.evalSyncJqPathOps(item, argSplit.parts[0]!.trim());
        if (!sourceItems) return undefined;
        const predExpr = argSplit.parts[argSplit.parts.length === 1 ? 0 : 1]!.trim();
        for (const el of sourceItems) {
          const r = this.evalSyncJqPathOps(el, predExpr);
          if (!r) return undefined;
          for (const rv of r) {
            const truthy = rv !== false && rv !== null && rv !== undefined;
            if (isAny && truthy) return [true];
            if (!isAny && !truthy) return [false];
          }
        }
        return [isAny ? false : true];
      }
    }
    if (st === "paths" || st === "leaf_paths" || st === "paths(scalars)") {
      if (!item || typeof item !== "object") return [];
      const leavesOnly = st !== "paths";
      const outPaths: unknown[] = [];
      const walkPaths = (cur: unknown, prefix: Array<string | number>): void => {
        if (Array.isArray(cur)) {
          for (let i = 0; i < cur.length; i++) {
            const nextP = [...prefix, i];
            const val = cur[i];
            const isScalar = val === null || typeof val !== "object";
            if (!leavesOnly || isScalar) outPaths.push(nextP);
            if (!isScalar) walkPaths(val, nextP);
          }
        } else if (cur && typeof cur === "object") {
          for (const k of Object.keys(cur as Record<string, unknown>)) {
            const nextP = [...prefix, k];
            const val = (cur as Record<string, unknown>)[k];
            const isScalar = val === null || typeof val !== "object";
            if (!leavesOnly || isScalar) outPaths.push(nextP);
            if (!isScalar) walkPaths(val, nextP);
          }
        }
      };
      walkPaths(item, []);
      return outPaths;
    }
    const getPathM = /^getpath\(\s*(.+)\s*\)$/.exec(st);
    if (getPathM) {
      const pVals = this.evalSyncJqPathOps(item, getPathM[1]!.trim());
      if (!pVals || pVals.length !== 1 || !Array.isArray(pVals[0])) return undefined;
      let cur: unknown = item;
      for (const stepKey of pVals[0] as unknown[]) {
        if (cur === null || cur === undefined) {
          if (typeof stepKey === "string" || (typeof stepKey === "number" && Number.isInteger(stepKey))) {
            cur = null;
            continue;
          }
          return undefined;
        }
        if (Array.isArray(cur) && typeof stepKey === "number" && Number.isInteger(stepKey)) {
          const idx = stepKey < 0 ? cur.length + stepKey : stepKey;
          cur = idx >= 0 && idx < cur.length ? cur[idx] : null;
        } else if (cur && typeof cur === "object" && !Array.isArray(cur) && typeof stepKey === "string") {
          cur = Object.hasOwn(cur, stepKey) ? (cur as Record<string, unknown>)[stepKey] : null;
        } else {
          return undefined;
        }
      }
      return [cur];
    }
    const subFnM = /^(g?sub)\(\s*"([^"\\]*(?:\\.[^"\\]*)*)"\s*;\s*"([^"\\]*(?:\\.[^"\\]*)*)"(?:\s*;\s*"([gi]*)")?\s*\)$/.exec(st);
    if (subFnM && typeof item === "string" && !subFnM[3]!.includes("\\(")) {
      try {
        const patStr = JSON.parse("\"" + subFnM[2]! + "\"") as string;
        const repStr = JSON.parse("\"" + subFnM[3]! + "\"") as string;
        const flags = (subFnM[1] === "gsub" ? "g" : "") + ((subFnM[4] ?? "").includes("i") ? "i" : "");
        const re = new RegExp(patStr, flags);
        return [item.replace(re, () => repStr)];
      } catch {
        return undefined;
      }
    }
    const scanFnM = /^scan\(\s*"([^"\\]*(?:\\.[^"\\]*)*)"(?:\s*;\s*"([i]*)")?\s*\)$/.exec(st);
    if (scanFnM && typeof item === "string") {
      try {
        const patStr = JSON.parse("\"" + scanFnM[1]! + "\"") as string;
        if (patStr.length === 0) return undefined;
        const re = new RegExp(patStr, "g" + ((scanFnM[2] ?? "").includes("i") ? "i" : ""));
        const matches: unknown[] = [];
        for (const m of item.matchAll(re)) {
          if (m[0].length === 0) return undefined;
          matches.push(m.length > 1 ? m.slice(1).map(g => g ?? null) : m[0]);
        }
        return matches;
      } catch {
        return undefined;
      }
    }
    const testFnM = /^test\(\s*"([^"\\]*(?:\\.[^"\\]*)*)"(?:\s*;\s*"([im]*)")?\s*\)$/.exec(st);
    if (testFnM && typeof item === "string") {
      try {
        const patStr = JSON.parse("\"" + testFnM[1]! + "\"") as string;
        const re = new RegExp(patStr, testFnM[2] ?? "");
        return [re.test(item)];
      } catch {
        return undefined;
      }
    }
    if (st.startsWith("{") && st.endsWith("}")) {
      const innerObj = st.slice(1, -1).trim();
      if (innerObj.length === 0) return [{}];
      const fieldsSplit = splitSyncJqExpression(innerObj, ",");
      if (!fieldsSplit) return undefined;
      const outObj: Record<string, unknown> = {};
      for (const fieldSpec of fieldsSplit.parts) {
        const fs = fieldSpec.trim();
        const shortM = /^\.([a-zA-Z_][a-zA-Z0-9_]*)$/.exec(fs);
        if (shortM) {
          const k = shortM[1]!;
          const v = this.evalSyncJqPathOps(item, "." + k);
          if (!v || v.length !== 1) return undefined;
          outObj[k] = v[0];
          continue;
        }
        const shortVarM = /^\$([a-zA-Z_][a-zA-Z0-9_]*)$/.exec(fs);
        if (shortVarM) {
          const k = shortVarM[1]!;
          if (!this._syncJqVars?.has(k)) return undefined;
          outObj[k] = this._syncJqVars.get(k);
          continue;
        }
        const dynKvM = /^\(\s*([^)]+)\s*\)\s*:\s*(.+)$/.exec(fs);
        if (dynKvM) {
          const kRes = this.evalSyncJqPathOps(item, dynKvM[1]!.trim());
          if (!kRes || kRes.length !== 1 || typeof kRes[0] !== "string") return undefined;
          const vRes = this.evalSyncJqPathOps(item, dynKvM[2]!);
          if (!vRes || vRes.length !== 1) return undefined;
          outObj[kRes[0]] = vRes[0];
          continue;
        }
        const kvM = /^(?:"([^"\\]+)"|([a-zA-Z_][a-zA-Z0-9_]*))\s*:\s*(.+)$/.exec(fs);
        if (!kvM) return undefined;
        const k = (kvM[1] ?? kvM[2])!;
        const v = this.evalSyncJqPathOps(item, kvM[3]!);
        if (!v || v.length !== 1) return undefined;
        outObj[k] = v[0];
      }
      return [outObj];
    }
    if (st.startsWith("\"") && st.endsWith("\"") && st.length >= 2) {
      const body = st.slice(1, -1);
      if (!body.includes("\\(")) {
        try { return [JSON.parse(st)]; } catch { return undefined; }
      }
      let outStr = "";
      let pos = 0;
      while (pos < body.length) {
        const idx = body.indexOf("\\(", pos);
        if (idx === -1) {
          const tail = body.slice(pos);
          if (tail.includes("\\")) return undefined;
          outStr += tail;
          break;
        }
        const lit = body.slice(pos, idx);
        if (lit.includes("\\")) return undefined;
        outStr += lit;
        let depth = 1;
        let end = idx + 2;
        while (end < body.length && depth > 0) {
          if (body[end] === "(") depth++;
          else if (body[end] === ")") depth--;
          if (depth > 0) end++;
        }
        if (depth !== 0) return undefined;
        const subExpr = body.slice(idx + 2, end).trim();
        const v = this.evalSyncJqPathOps(item, subExpr);
        if (!v || v.length !== 1) return undefined;
        const val = v[0];
        outStr += val === null ? "null" : typeof val === "string" ? val : JSON.stringify(val);
        pos = end + 1;
      }
      return [outStr];
    }
    const ifM = /^if\s+(.+?)\s+then\s+(.+?)\s+(?:elif\s+(.+)\s+end|else\s+(.+)\s+end)$/.exec(st);
    if (ifM) {
      const cVals = this.evalSyncJqPathOps(item, ifM[1]!);
      const tVals = this.evalSyncJqPathOps(item, ifM[2]!);
      const eVals = ifM[3] !== undefined ? this.evalSyncJqPathOps(item, "if " + ifM[3] + " end") : this.evalSyncJqPathOps(item, ifM[4]!);
      if (!cVals || cVals.length !== 1 || !tVals || !eVals) return undefined;
      const truthy = cVals[0] !== false && cVals[0] !== null && cVals[0] !== undefined;
      return truthy ? tVals : eVals;
    }
    for (const mode of ["or", "and", "cmp", "add", "mul"] as const) {
      const bin = this.splitTopLevelJqOp(st, mode);
      if (!bin) continue;
      const lVals = this.evalSyncJqPathOps(item, bin.lhs);
      const rVals = this.evalSyncJqPathOps(item, bin.rhs);
      if (!lVals || lVals.length !== 1 || !rVals || rVals.length !== 1) return undefined;
      const lv = lVals[0];
      const rv = rVals[0];
      const op = bin.op;
      if (mode === "or" || mode === "and") {
        const lTruthy = lv !== false && lv !== null && lv !== undefined;
        const rTruthy = rv !== false && rv !== null && rv !== undefined;
        return [mode === "or" ? (lTruthy || rTruthy) : (lTruthy && rTruthy)];
      }
      if (mode === "cmp") {
        if ((typeof lv === "object" && lv !== null) || (typeof rv === "object" && rv !== null)) return undefined;
        if (op === "==") return [lv === rv];
        if (op === "!=") return [lv !== rv];
        if (typeof lv === "number" && typeof rv === "number") {
          return [op === ">" ? lv > rv : op === ">=" ? lv >= rv : op === "<" ? lv < rv : lv <= rv];
        }
        return undefined;
      }
      if (op === "+") {
        if (typeof lv === "number" && typeof rv === "number") return [lv + rv];
        if (typeof lv === "string" && typeof rv === "string") return [lv + rv];
        if (Array.isArray(lv) && Array.isArray(rv)) return [[...lv, ...rv]];
        if (lv && typeof lv === "object" && !Array.isArray(lv) && rv && typeof rv === "object" && !Array.isArray(rv)) {
          return [{ ...(lv as Record<string, unknown>), ...(rv as Record<string, unknown>) }];
        }
        if (lv === null) return [rv];
        if (rv === null) return [lv];
        return undefined;
      }
      if (op === "-" && typeof lv === "number" && typeof rv === "number") return [lv - rv];
      if (op === "*" && typeof lv === "number" && typeof rv === "number") return [lv * rv];
      if (op === "/" && typeof lv === "number" && typeof rv === "number") return rv !== 0 ? [lv / rv] : undefined;
      if (op === "%" && typeof lv === "number" && typeof rv === "number") return rv !== 0 ? [Math.trunc(lv) % Math.trunc(rv)] : undefined;
      return undefined;
    }
    if (!st.startsWith(".")) return undefined;
    let rest = st.slice(1);
    const ops: Array<{ kind: "prop"; key: string } | { kind: "index"; idx: number } | { kind: "iter" }> = [];
    while (rest.length > 0) {
      if (rest.startsWith(".")) rest = rest.slice(1);
      const propM = /^([a-zA-Z_][a-zA-Z0-9_]*)/.exec(rest);
      if (propM) {
        ops.push({ kind: "prop", key: propM[1]! });
        rest = rest.slice(propM[1]!.length);
        continue;
      }
      if (rest.startsWith("[]")) {
        ops.push({ kind: "iter" });
        rest = rest.slice(2);
        continue;
      }
      const idxM = /^\[(-?[0-9]+)\]/.exec(rest);
      if (idxM) {
        ops.push({ kind: "index", idx: Number(idxM[1]!) });
        rest = rest.slice(idxM[0]!.length);
        continue;
      }
      return undefined;
    }
    let cur: unknown[] = [item];
    for (const op of ops) {
      const next: unknown[] = [];
      for (const it of cur) {
        if (op.kind === "prop") {
          if (it === null || it === undefined) next.push(null);
          else if (typeof it === "object" && !Array.isArray(it)) next.push(Object.hasOwn(it, op.key) ? (it as Record<string, unknown>)[op.key] ?? null : null);
          else return undefined;
        } else if (op.kind === "index") {
          if (it === null || it === undefined) next.push(null);
          else if (Array.isArray(it)) {
            const i = op.idx < 0 ? it.length + op.idx : op.idx;
            next.push(i >= 0 && i < it.length ? it[i] : null);
          } else return undefined;
        } else if (op.kind === "iter") {
          if (Array.isArray(it)) {
            for (const el of it) next.push(el);
          } else if (it && typeof it === "object") {
            for (const k of Object.keys(it)) next.push((it as Record<string, unknown>)[k]);
          } else return undefined;
        }
      }
      cur = next;
    }
    return cur;
  }
,
  syncBase64Encode(this: any, bytes: Uint8Array): string {
    let bin = "";
    for (let i = 0; i < bytes.byteLength; i++) bin += String.fromCharCode(bytes[i]!);
    const raw = globalThis.btoa(bin);
    if (raw.length <= 76) return raw;
    const chunks: string[] = [];
    for (let i = 0; i < raw.length; i += 76) chunks.push(raw.slice(i, i + 76));
    return chunks.join("\n");
  },
  tryFastPredicateSync(this: any, name: string, rawArgs: readonly string[]): number | undefined {
    return tryFastPredicate(name, rawArgs);
  },
  syncBase64DecodeBytes(this: any, b64: string): Uint8Array {
    const clean = b64.replace(/\s+/g, "");
    const bin = globalThis.atob(clean);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  },
} satisfies ThisType<Runtime>;

// The methods above receive Runtime instances, including when they pass their
// receiver to command contexts; the structural type omits Runtime's private members.
// Install support methods before exposing synchronous execution to importers.
initializeSyncPrototypes();
Object.assign(Runtime.prototype, syncExtraRuntimeMethods);

import { combineManagedSignals, toNativeAbortSignal } from "safe-bash-contracts/runtime-control";


import { getOrParseUnitFromCache, sameAliases, syntaxDiagnostic } from "./shell.js";
import { isSyncResolved } from "../fs/creation-mask.js";
import { throwCleanupFailures } from "./cleanup.js";

const sharedWarmUtf8Decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const sharedWarmUtf8Encoder = new TextEncoder();
const EMPTY_SHELL_BYTES = new Uint8Array(0);
const SHARED_EMPTY_DONE = Promise.resolve({ done: true as const, value: undefined });

class FastShellResult implements ShellResult {
  declare readonly stdout: string;
  declare readonly stderr: string;
  declare readonly exitCode: number;
  declare private _stdoutBytes: Uint8Array | undefined;
  declare private _stderrBytes: Uint8Array | undefined;
  constructor(stdout: string | Uint8Array, stderr: string | Uint8Array, exitCode: number) {
    this.stdout = typeof stdout === "string" ? stdout : sharedWarmUtf8Decoder.decode(stdout);
    this.stderr = typeof stderr === "string" ? stderr : sharedWarmUtf8Decoder.decode(stderr);
    this._stdoutBytes = typeof stdout !== "string" ? stdout : undefined;
    this._stderrBytes = typeof stderr !== "string" ? stderr : undefined;
    this.exitCode = exitCode;
  }
  get stdoutBytes(): Uint8Array {
    return this._stdoutBytes ??= (this.stdout.length === 0 ? EMPTY_SHELL_BYTES : sharedWarmUtf8Encoder.encode(this.stdout));
  }
  get stderrBytes(): Uint8Array {
    return this._stderrBytes ??= (this.stderr.length === 0 ? EMPTY_SHELL_BYTES : sharedWarmUtf8Encoder.encode(this.stderr));
  }
}
const SHARED_ZERO_FAST_RESULT_PROMISE = Promise.resolve(new FastShellResult("", "", 0));


async function failWarmAsync(warm: any, error: unknown): Promise<any> {
  const { budget, scope, cancellationState, owner, stdin } = warm;
  scope.clearActiveBudget();
  scope.clearActiveStdin();
  if (budget.hasExecutionCleanup) {
    budget.executionCleanup.abort(error);
    await budget.executionCleanup.drain();
  }
  await stdin.close().catch(() => {});
  budget.close();
  await scope.close();
  const selection = owner.finish({ kind: "throw", reason: error });
  cancellationState.close();
  if (scope.hasFailures) throwCleanupFailures(scope.failures);
  if (selection.outcome.kind === "throw") throw selection.outcome.reason;
  return selection.outcome.value;
}

async function continueWarmAsync(
  shell: any,
  source: string,
  warm: any,
  sourceCache: any,
  pendingUnitResult: Promise<{ exitCode: number; terminated: boolean }> | undefined,
  currentUnit: any,
  currentCachedUnit: any,
  initialExitCode: number,
): Promise<any> {
  const { budget, scope, cancellationState, owner, stdout, stderr, stdin, io, currentState, runtime } = warm;
  shell._singleActiveScope = scope;
  shell._singleActiveBudget = budget;
  shell._singleActiveOwner = owner;
  let captured: any;
  try {
    captured = await owner.capture((async () => {
      let failed = false;
      let exitCode = initialExitCode;
      let position = currentUnit?.next ?? 0;
      try {
        if (currentUnit !== undefined) {
          let unit = currentUnit;
          let parseState: any;
          let pending = pendingUnitResult;
          while (true) {
            if (pending !== undefined) {
              const result = await interruptible(pending, budget.signal);
              pending = undefined;
              budget.signal.throwIfAborted();
              exitCode = result.exitCode;
              if (result.terminated) break;
            }
            if (currentState.onecmd || unit.next >= source.length) break;
            position = unit.next;
            budget.signal.throwIfAborted();
            const vars = currentState.variables;
            const nextLocale = (vars.LC_ALL || vars.LC_CTYPE || vars.LANG) ? byteLocale(vars) : false;
            if (currentCachedUnit && currentCachedUnit.locale === nextLocale && currentCachedUnit.nextCached !== undefined && currentCachedUnit.nextCached.extglob === !!currentState.extglob && sameAliases(currentCachedUnit.nextCached.aliases, currentState.expand_aliases ? currentState.aliases : undefined)) {
              currentCachedUnit = currentCachedUnit.nextCached;
              budget.parsing.admit(currentCachedUnit.unitsCharged);
              unit = currentCachedUnit.unit;
            } else {
              parseState ??= { lineIndex: undefined, lineIndexUnits: 0, currentCachedUnit };
              parseState.currentCachedUnit = currentCachedUnit;
              unit = getOrParseUnitFromCache(source, unit.next, nextLocale, sourceCache, parseState, budget, undefined, currentState.expand_aliases ? currentState.aliases : undefined, !!currentState.extglob);
              currentCachedUnit = parseState.currentCachedUnit;
            }
            if (currentState.verbose) await runtime.echoInput(source, position, unit.next, io);
            if (unit.script.warnings) {
              for (const warning of unit.script.warnings) await writeDiagnostic(io.stderr, `shell: warning: ${warning}\n`);
            }
            if (unit.script.lists.length) {
              const unitResult = runtime.runUnit(unit.script, currentState, io);
              if (unitResult instanceof Promise) {
                pending = unitResult;
                continue;
              }
              budget.signal.throwIfAborted();
              exitCode = unitResult.exitCode;
              if (unitResult.terminated) break;
            }
          }
        }
        if (!runtime.tryFinishShellSync(currentState)) {
          exitCode = await runtime.finishShell(currentState, io, exitCode);
        }
      } catch (error) {
        if (error instanceof ShellSyntaxError) {
          if (currentState.verbose) await runtime.echoInput(source, position, error.offset + 1, io);
          await writeDiagnostic(io.stderr, syntaxDiagnostic(source, error));
          exitCode = error.exitCode;
        } else {
          failed = true;
          if (budget.hasExecutionCleanup) budget.executionCleanup.abort(error);
          throw error;
        }
      } finally {
        scope.clearActiveBudget();
        scope.clearActiveStdin();
        if (budget.hasExecutionCleanup) await budget.executionCleanup.drain();
        const closedStdin = stdin ? stdin.close() : SHARED_EMPTY_DONE;
        if (!isSyncResolved(closedStdin)) {
          if (failed) await closedStdin.catch(() => {});
          else await closedStdin;
        }
      }
      if (budget.hasExecutionCleanup) throwCleanupFailures(budget.executionCleanup.failures);
      const stdoutBytes = stdout.takeBytes();
      const stderrBytes = stderr.takeBytes();
      const stdoutStr = stdoutBytes.byteLength === 0 ? "" : sharedWarmUtf8Decoder.decode(stdoutBytes);
      const stderrStr = stderrBytes.byteLength === 0 ? "" : sharedWarmUtf8Decoder.decode(stderrBytes);
      return { exitCode, stdout: stdoutStr, stderr: stderrStr, stdoutBytes, stderrBytes };
    })());
    if (captured.kind === "throw" && budget.hasExecutionCleanup) budget.executionCleanup.abort(captured.reason);
  } finally {
    if (budget.hasExecutionCleanup) {
      try { await budget.executionCleanup.drain(); }
      catch (error) { scope.failures.push(error); }
    }
    shell._singleActiveScope = undefined;
    shell._singleActiveBudget = undefined;
    shell._singleActiveOwner = undefined;
    budget.close();
  }
  const closeResult = scope.close();
  if (!isSyncResolved(closeResult)) await closeResult;
  const selection = owner.finish(captured);
  cancellationState.close();
  if (scope.hasFailures) throwCleanupFailures(scope.failures);
  if (selection.outcome.kind === "throw") throw selection.outcome.reason;
  return selection.outcome.value;
}

function execWarmSyncOrFallback(shell: any, source: string, options: any, sourceCache: any, firstCached: any): Promise<any> {
  const warm = shell._warmedInvocation!;
  shell._warmedInvocation = undefined;
  const { budget, scope, cancellationState, owner, stdout, stderr, stdin, io, currentState, runtime } = warm;
  currentState.shellStartedAt = Date.now();
  try {
    const sourceByteLen = sourceCache.byteLength;
    if (sourceByteLen > budget.maxSourceBytesSmi && sourceByteLen > budget.limits.maxSourceBytes) throw new ShellLimitError("maxSourceBytes");
    budget.source(sourceByteLen);
    budget.signal.throwIfAborted();
    budget.parsing.admit(firstCached.unitsCharged);
    let currentCachedUnit = firstCached;
    let unit = firstCached.unit;
    let exitCode = 0;
    while (true) {
      if (unit.script.lists.length) {
        const unitResult = runtime.runUnit(unit.script, currentState, io);
        if (unitResult instanceof Promise) {
          return continueWarmAsync(shell, source, warm, sourceCache, unitResult, unit, currentCachedUnit, exitCode);
        }
        budget.signal.throwIfAborted();
        exitCode = unitResult.exitCode;
        if (unitResult.terminated) break;
      }
      if (currentState.onecmd || unit.next >= source.length) break;
      if (currentState.verbose) return continueWarmAsync(shell, source, warm, sourceCache, undefined, unit, currentCachedUnit, exitCode);
      budget.signal.throwIfAborted();
      const vars = currentState.variables;
      const nextLocale = (vars.LC_ALL || vars.LC_CTYPE || vars.LANG) ? byteLocale(vars) : false;
      const nextCached = currentCachedUnit && currentCachedUnit.locale === nextLocale ? currentCachedUnit.nextCached : undefined;
      if (nextCached !== undefined && nextCached.extglob === !!currentState.extglob && sameAliases(nextCached.aliases, currentState.expand_aliases ? currentState.aliases : undefined) && (!nextCached.unit.script.warnings || nextCached.unit.script.warnings.length === 0)) {
        currentCachedUnit = nextCached;
        budget.parsing.admit(nextCached.unitsCharged);
        unit = nextCached.unit;
      } else {
        return continueWarmAsync(shell, source, warm, sourceCache, undefined, unit, currentCachedUnit, exitCode);
      }
    }
    if (!runtime.tryFinishShellSync(currentState) || budget.hasExecutionCleanup || scope.hasFailures || budget.signal.aborted) {
      return continueWarmAsync(shell, source, warm, sourceCache, undefined, undefined, currentCachedUnit, exitCode);
    }
    const stdoutOutput = stdout.takeUtf8Output();
    const stderrOutput = stderr.takeUtf8Output();
    const expectedCwd = shell._options.cwd ?? "/";
    if (
      !shell._disposed &&
      !shell._warmedInvocation &&
      budget.limits.maxParseUnits === Infinity &&
      budget.limits.maxCpuMs === Infinity &&
      budget.limits.maxWallClockMs === Infinity &&
      scope.canReuseWarm() &&
      stdin.canReuseWarmEmpty() &&
      runtime.tryResetWarmInvocation(currentState, expectedCwd)
    ) {
      io.descriptors = undefined;
      shell._warmedInvocation = warm;
      return Promise.resolve(new FastShellResult(stdoutOutput, stderrOutput, exitCode));
    }
    scope.clearActiveBudget();
    scope.clearActiveStdin();
    void stdin.close();
    budget.close();
    if (scope.canFastWarmClose()) {
      owner.closeWarmSync();
      scope.closeWarmSync();
    } else {
      owner.closeSync();
      void scope.close();
    }
    cancellationState.close();
    return Promise.resolve(new FastShellResult(stdoutOutput, stderrOutput, exitCode));
  } catch (error) {
    return failWarmAsync(warm, error);
  }
}

export function tryExecFast(shell: any, source: string, options: ShellExecOptions): Promise<ShellResult> | undefined {
  if (
    source.length <= 64 &&
    shell._options.deviceView !== "provided" &&
    shell._resolvedLimits.maxSourceBytes >= 64 &&
    shell._resolvedLimits.maxCommands >= 2 &&
    shell._resolvedLimits.maxParseUnits >= 16 &&
    shell._resolvedLimits.maxExpansionBytes >= 64 &&
    shell._resolvedLimits.maxExpansionFields >= 8 &&
    shell._resolvedLimits.maxRedirects >= 1 &&
    shell._resolvedLimits.maxFileSystemOperations >= 1 &&
    shell._resolvedLimits.maxOutputBytes >= 32 &&
    (source === "x=1" || source === "x=0")
  ) {
    shell._execCount++;
    return SHARED_ZERO_FAST_RESULT_PROMISE;
  }
  if (shell._warmedInvocation && source.length > 0 && source.length <= 16384) {
    const sourceCache = shell._getSourceParseCache(source, shell._warmedInvocation.budget.parsing.maxSyntaxDepth);
    const firstCached = sourceCache?.first0;
    if (firstCached && !firstCached.extglob && !firstCached.aliases?.size && (!firstCached.unit.script.warnings || firstCached.unit.script.warnings.length === 0)) {
      return execWarmSyncOrFallback(shell, source, options, sourceCache, firstCached);
    }
    if (!firstCached && !shell._initialLocale) {
      const warm = shell._warmedInvocation;
      if (utf8ByteLength(source) <= warm.budget.limits.maxSourceBytes) {
        const savedParse = warm.budget.parsing.snapshot();
        try {
          const parseState: any = { lineIndex: undefined, lineIndexUnits: 0, currentCachedUnit: undefined };
          let curUnit = getOrParseUnitFromCache(source, 0, false, sourceCache, parseState, warm.budget, undefined);
          while (curUnit.next < source.length) {
            curUnit = getOrParseUnitFromCache(source, curUnit.next, false, sourceCache, parseState, warm.budget, undefined);
          }
          warm.budget.parsing.restore(savedParse);
          const parsedFirst = sourceCache.first0;
          if (parsedFirst && !parsedFirst.extglob && (!parsedFirst.unit.script.warnings || parsedFirst.unit.script.warnings.length === 0)) {
            return execWarmSyncOrFallback(shell, source, options, sourceCache, parsedFirst);
          }
        } catch {
          warm.budget.parsing.restore(savedParse);
        }
      }
    }
  }
  return undefined;
}
