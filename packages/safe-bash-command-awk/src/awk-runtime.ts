import { openFuseFile } from "safe-bash-contracts/filesystem";
import type { AwkInspection } from "./awk-inspection.js";
import { Reader } from "./awk-reader.js";
import { AwkRetention } from "./awk-retention.js";
import type { AwkFunction,AwkProgram,Expression,Statement } from "./awk-syntax.js";
import { builtinArities,ordchrArities,decodeString } from "./awk-syntax.js";
import { AwkArray,SCALAR_ONE,SCALAR_ZERO,compare,formatted,inputValue,number,numeric,scalar,string,text,truth,unset,type Scalar,type Value } from "./awk-values.js";
import { FsError,writeBytes,type ByteSource,type CommandContext } from "safe-bash-contracts";
import { openCommandFile, type CommandFileDescriptor } from "safe-bash-contracts/filesystem-descriptor";
import { budgetedFileOutput, filesystemOutputBudgets } from "safe-bash-contracts/filesystem-output-budget";
import { isSyncResolved } from "safe-bash-contracts/runtime-control";
import { shellValueByteLength, shellValueBytes, type ShellValue } from "safe-bash-contracts/value";
import { decodeBytes,encodeBytes,latin1Bytes,latin1Text } from "safe-bash-io-engine/byte-encoding";
import { Budget,ProgramError,byteString,bytes,input,virtualPath,write } from "safe-bash-io-engine/commands/text-programs/shared";
import { BytePattern as Pattern,substitute } from "safe-bash-regex-engine/text/regex";
import { decodeByteText,encodeByteText } from "safe-bash-regex-engine/text/byte-text";
import { TimeZone, nanosecondsPerSecond } from "safe-bash-calendar-engine/time-env/calendar";
import { formatDate } from "safe-bash-calendar-engine/time-env/format";
import { AwkPipes } from "./awk-pipes.js";
import { arithmetic, bitwise, strtonum, fieldWidths, fixedFields, counter } from "./float.js";
const textDecoder = new TextDecoder("utf-8", { ignoreBOM: true });

function mainInput(context: CommandContext, file: string): ByteSource {
  if (file === "-" || file === "/dev/stdin") return input(context, file);
  return (async function* () {
    try {
      yield* input(context, file);
    } catch (error) {
      context.signal.throwIfAborted();
      if (error instanceof FsError && error.code === "ENOENT") {
        throw new ProgramError(`fatal: cannot open file \`${file}' for reading: No such file or directory`);
      }
      throw error;
    }
  })();
}

function textSize(value: Value | undefined): number {
  return value && !(value instanceof AwkArray) && (value.kind === "string" || value.kind === "numeric") ? value.text.length : 0;
}

function isAsciiText(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0x7f) return false;
  }
  return true;
}

function isOperandAssignment(text: string): boolean {
  const eq = text.indexOf("=");
  if (eq <= 0) return false;
  const c0 = text.charCodeAt(0);
  if (!((c0 >= 65 && c0 <= 90) || (c0 >= 97 && c0 <= 122) || c0 === 95)) return false;
  for (let i = 1; i < eq; i++) {
    const c = text.charCodeAt(i);
    if (!((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95)) return false;
  }
  return true;
}

// SYMTAB reads expose an unset scalar without typing the underlying variable.
const unassigned: Scalar = Object.freeze({ kind: "unset" });

function ownScalar(value: Scalar): Scalar {
  if (value.kind === "string" || value.kind === "numeric") {
    if (value.text.length < 13 && Object.isFrozen(value)) return value;
    const ownedText = value.text.length >= 13 ? latin1Text(latin1Bytes(value.text)) : value.text;
    return value.kind === "numeric"
      ? { kind: "numeric", text: ownedText, number: value.number }
      : { kind: "string", text: ownedText };
  }
  if (value.kind === "number" && !Object.isFrozen(value)) {
    return { kind: "number", number: value.number };
  }
  return value;
}

const DEFAULT_VARIABLES: readonly (readonly [string, Scalar])[] = [
  ["FPAT", Object.freeze({ kind: "string", text: "[^[:space:]]+" })],
  ["FS", Object.freeze({ kind: "string", text: " " })],
  ["RS", Object.freeze({ kind: "string", text: "\n" })],
  ["OFS", Object.freeze({ kind: "string", text: " " })],
  ["ORS", Object.freeze({ kind: "string", text: "\n" })],
  ["OFMT", Object.freeze({ kind: "string", text: "%.6g" })],
  ["CONVFMT", Object.freeze({ kind: "string", text: "%.6g" })],
  ["SUBSEP", Object.freeze({ kind: "string", text: "\x1c" })],
  ["IGNORECASE", SCALAR_ZERO],
  ["NR", numeric(0)],
  ["FNR", numeric(0)],
  ["NF", numeric(0)],
  ["FILENAME", string("")],
  ["ARGIND", numeric(0)],
  ["RT", string("")],
  ["RSTART", numeric(0)],
  ["RLENGTH", numeric(0)],
];
const AWK_ARGV0: Scalar = Object.freeze({ kind: "string", text: "awk" });

function hasMainGetline(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  if ((node as { kind?: string }).kind === "getline" && !(node as { file?: unknown }).file && !(node as { pipe?: unknown }).pipe) return true;
  return Object.values(node).some(child => Array.isArray(child) ? child.some(hasMainGetline) : hasMainGetline(child));
}

const FAST_AWK_MATCH_OFFSETS = new Int32Array(20);

const RETURN_SCALAR_ZERO = (): Scalar => SCALAR_ZERO;
const RETURN_SCALAR_ONE = (): Scalar => SCALAR_ONE;
const RELEASED_AWK_SIGNAL = Object.freeze({
  aborted: false,
  reason: undefined,
  onabort: null,
  throwIfAborted(): void {},
  addEventListener(): void {},
  removeEventListener(): void {},
  dispatchEvent(): boolean { return true; },
}) as unknown as AbortSignal;
const RELEASED_AWK_CONTEXT = Object.freeze({ signal: RELEASED_AWK_SIGNAL }) as unknown as CommandContext;
const _lastAwkArrayAnchor = new AwkArray();
void _lastAwkArrayAnchor;
const SMALL_ARG_KEYS = ["0", "1", "2", "3", "4", "5", "6", "7", "8"];

class Flow {
  constructor(readonly kind: string, readonly value: Scalar = unset) {}
}

interface AwkOutput {
  file: CommandFileDescriptor;
  position: bigint | undefined;
  readerOpenedLater: boolean;
  buffered: boolean;
}

interface Reference { get(): Value; set(value: Scalar): void | Promise<void> }

export class AwkRuntime {
  private readonly variables = new Map<string, Value>();
  private symtab: AwkArray | undefined;
  private readonly frames: Map<string, Value>[] = [];
  private readonly arrays = new Map<AwkArray, { bytes: number; references: number }>();
  private regexes: Map<string, Pattern> | undefined;
  private ignoreCase = false;
  private outputs: Map<string, AwkOutput> | undefined;
  private pendingOutput: { target: AwkOutput; chunks: Uint8Array[]; length: number; retained: number } | undefined;
  private inputs: Map<string, Reader> | undefined;
  private pipes: AwkPipes | undefined;
  private environInitialized = false;
  private functab: AwkArray | undefined;
  private procinfo: AwkArray | undefined;
  private mainReader: Reader | undefined;
  private argument = 1;
  private sawFile = false;
  private defaultUsed = false;
  private rawFields: Scalar[] = [];
  private get fields(): Scalar[] { return this.ensureFields(); }
  private set fields(v: Scalar[]) { this.rawFields = v; }
  private fieldStarts: number[];
  private fieldEnds: number[];
  private fieldCount = 0;
  private deferredFieldSeparator = " ";
  private fieldsMaterialized = true;
  private fieldGeneration: number;
  private lazyFieldGen: number[];
  private lazyFields: Scalar[];
  private fieldBytes = 0;
  private rawRecord: string | undefined = "";
  private recordSource = "";
  private recordStart = 0;
  private recordEnd = 0;
  private get record(): string {
    return this.rawRecord ??= this.recordSource.slice(this.recordStart, this.recordEnd);
  }
  private set record(v: string) {
    this.rawRecord = v;
    this.recordSource = v;
    this.recordStart = 0;
    this.recordEnd = v.length;
  }
  private get recordLength(): number {
    return this.rawRecord !== undefined ? this.rawRecord.length : this.recordEnd - this.recordStart;
  }
  private readonly sliceBox = { source: "", start: 0, end: 0 };
  private recordValue: Scalar | undefined = string("");
  private entries = 0;
  private fsText = " ";
  private fieldWidths: number[] | undefined;
  private fpatActive = false;
  private rsText = "\n";
  private convfmtText = "%.6g";
  private nrCount = 0n;
  private nrDirty = false;
  private fnrCount = 0n;
  private fnrDirty = false;
  private nfNum = 0;
  private nfDirty = false;
  private phase = "BEGIN";
  private status = 0;
  private randomSeed = 1;
  private randomState = 1;
  constructor(private program: AwkProgram, public context: CommandContext, public budget: Budget, public retention: AwkRetention, args: readonly ShellValue[], assignments: readonly string[], separator?: string, private operandAssignments = true, private ordchr = false, private inspection?: AwkInspection | undefined) {
    this.fieldStarts = new Array<number>(64).fill(0);
    this.fieldEnds = new Array<number>(64).fill(0);
    this.lazyFieldGen = new Array<number>(64).fill(0);
    this.lazyFields = new Array(64);
    this.fieldGeneration = 1;
    try {
      for (let i = 0; i < DEFAULT_VARIABLES.length; i++) {
        const pair = DEFAULT_VARIABLES[i]!;
        if (program.compatibility && ["FPAT", "RT", "ARGIND"].includes(pair[0])) continue;
        this.storeScalar(this.variables, pair[0], pair[1]);
      }
      if (inspection !== undefined || retention.capacity <= 65536 || budget.options.maxArrayEntries !== undefined || budget.options.maxBufferBytes !== undefined || budget.options.maxRetainedBytes !== undefined) {
        this.ensureEnviron();
      }
      const argv = this.array("ARGV"); this.arraySet(argv, "0", AWK_ARGV0);
      for (let index = 0; index < args.length; index++) {
        const k = index + 1 < SMALL_ARG_KEYS.length ? SMALL_ARG_KEYS[index + 1]! : String(index + 1);
        const value = args[index]!;
        this.arraySet(argv, k, inputValue(typeof value === "string" ? byteString(value) : latin1Text(shellValueBytes(value))));
      }
      if (separator !== undefined) this.set("FS", string(separator));
      for (const assignment of assignments) this.assignment(assignment);
      this.storeScalar(this.variables, "ARGC", numeric(args.length + 1));
      this.storeScalar(this.variables, "FNR", SCALAR_ZERO);
    } catch (error) { this.releaseStore(this.variables); throw error; }
  }

  private ensureEnviron(): void {
    if (this.environInitialized) return;
    this.environInitialized = true;
    const environment = new AwkArray();
    this.bindArray(this.variables, "ENVIRON", environment);
    for (const [name, value] of Object.entries(this.context.env)) {
      this.arraySet(environment, byteString(name), inputValue(byteString(value)));
    }
  }
  private ensureFunctab(): void {
    const table = new AwkArray();
    this.bindArray(this.variables, "FUNCTAB", table);
    for (const name of Object.keys(this.ordchr ? ordchrArities : builtinArities)) {
      this.budget.step(name.length);
      this.arraySet(table, name, string(name));
    }
    for (const name of this.program.functions.keys()) {
      this.budget.step(name.length);
      this.arraySet(table, name, string(name));
    }
    this.functab = table;
  }
  private store(name: string): Map<string, Value> { return this.frames.at(-1)?.has(name) ? this.frames.at(-1)! : this.variables; }
  private syncSpecialVars(): void {
    if (this.nrDirty) { this.nrDirty = false; this.variables.set("NR", numeric(Number(this.nrCount))); }
    if (this.fnrDirty) { this.fnrDirty = false; this.variables.set("FNR", numeric(Number(this.fnrCount))); }
    if (this.nfDirty) {
      if (this.fieldCount < 0) this.ensureSliceFieldsSplit();
      this.nfDirty = false;
      this.storeScalar(this.variables, "NF", numeric(this.nfNum));
    }
  }
  private get(name: string): Value {
    if (name === "SYMTAB" && !this.program.compatibility) {
      if (!this.symtab) {
        this.ensureEnviron();
        for (const symbol of this.program.globals ?? []) {
          this.budget.step();
          if (symbol !== "SYMTAB" && !this.variables.has(symbol)) {
            if (this.entries + this.variables.size >= (this.budget.options.maxArrayEntries ?? Infinity)) throw new ProgramError("array entry limit exceeded");
            this.variables.set(symbol, unset);
          }
        }
        // The global store owns values. SYMTAB only borrows the same map.
        this.symtab = new AwkArray(this.variables);
      }
      if (this.entries + this.variables.size > (this.budget.options.maxArrayEntries ?? Infinity)) throw new ProgramError("array entry limit exceeded");
      this.syncSpecialVars();
      return this.symtab;
    }
    if (this.frames.length === 0 || !this.frames.at(-1)!.has(name)) {
      if (name === "NR" && this.nrDirty) { this.nrDirty = false; this.variables.set("NR", numeric(Number(this.nrCount))); }
      else if (name === "FNR" && this.fnrDirty) { this.fnrDirty = false; this.variables.set("FNR", numeric(Number(this.fnrCount))); }
      else if (name === "NF" && this.nfDirty) {
        if (this.fieldCount < 0) this.ensureSliceFieldsSplit();
        this.nfDirty = false;
        this.storeScalar(this.variables, "NF", numeric(this.nfNum));
      }
      else if (name === "ENVIRON" && !this.environInitialized) this.ensureEnviron();
      else if (name === "FUNCTAB" && !this.program.compatibility && !this.functab) this.ensureFunctab();
      else if (name === "PROCINFO" && !this.program.compatibility && !this.procinfo) {
        this.procinfo = new AwkArray();
        this.bindArray(this.variables, "PROCINFO", this.procinfo);
        this.arraySet(this.procinfo, "FS", string(this.fpatActive ? "FPAT" : this.fieldWidths ? "FIELDWIDTHS" : "FS"));
      }
    }
    const value = this.store(name).get(name) ?? unset;
    if (value === this.symtab) this.syncSpecialVars();
    return value;
  }
  private getScalar(name: string): Scalar { return scalar(this.get(name)); }
  private asText(value: Scalar): string {
    if (value.kind === "string" || value.kind === "numeric") return value.text;
    if (value.kind === "unset") return "";
    return text(value, text(this.getScalar("CONVFMT"), undefined, this.budget), this.budget);
  }
  private varText(name: string): string {
    if (this.frames.length === 0) {
      if (name === "FS") return this.fsText;
      if (name === "RS") return this.program.compatibility ? this.rsText.slice(0, 1) : this.rsText;
      if (name === "CONVFMT") return this.convfmtText;
    }
    const value = this.asText(this.getScalar(name));
    return name === "RS" && this.program.compatibility ? value.slice(0, 1) : value;
  }
  private retainName(path: string): string {
    this.context.signal.throwIfAborted();
    return this.retention.replace(0, shellValueByteLength(path), () => path.split("").join(""));
  }
  private storeScalar(store: Map<string, Value>, name: string, value: Scalar): void {
    let count: bigint | undefined;
    if (store === this.variables && (name === "NR" || name === "FNR")) {
      const original = number(value);
      count = counter(original);
      const coerced = Number(count);
      if (coerced !== original) value = numeric(coerced);
    }
    if (value.kind === "string" || value.kind === "numeric") this.budget.check(value.text);
    const previous = store.get(name);
    this.retention.admit(textSize(previous), textSize(value));
    const owned = ownScalar(value);
    store.set(name, owned);
    if (store === this.variables && (name === "FS" || !this.program.compatibility && (name === "FIELDWIDTHS" || name === "FPAT"))) {
      const method = this.fpatActive ? "FPAT" : this.fieldWidths ? "FIELDWIDTHS" : "FS";
      this.setFieldWidths(name === "FIELDWIDTHS" ? this.asText(owned) : undefined);
      // GNU preserves user metadata when reassigning the active, unchanged selector.
      if (this.procinfo && (method !== name || this.asText(scalar(previous ?? unset)) !== this.asText(owned))) {
        this.arraySet(this.procinfo, "FS", string(name));
      }
    }
    if (store === this.variables) {
      if (name === "FS") { this.fsText = this.asText(owned); this.fpatActive = false; }
      else if (name === "FIELDWIDTHS" && !this.program.compatibility) this.fpatActive = false;
      else if (name === "FPAT" && !this.program.compatibility) this.fpatActive = true;
      else if (name === "IGNORECASE") this.ignoreCase = !this.program.compatibility && truth(owned);
      else if (name === "RS") {
        this.rsText = this.asText(owned);
        if (this.rsText.length > 1) this.inspection?.extension("multicharacter value of `RS' is a gawk extension");
      }
      else if (name === "CONVFMT") this.convfmtText = this.asText(owned);
      else if (name === "NR") { this.nrCount = count!; this.nrDirty = false; }
      else if (name === "FNR") { this.fnrCount = count!; this.fnrDirty = false; }
      else if (name === "NF") { this.nfNum = number(owned); this.nfDirty = false; }
    }
  }
  private bindArray(store: Map<string, Value>, name: string, array: AwkArray): void {
    if (array === this.symtab) { store.set(name, array); return; }
    let allocation = this.arrays.get(array);
    if (!allocation) { allocation = { bytes: 0, references: 0 }; this.arrays.set(array, allocation); }
    allocation.references++;
    store.set(name, array);
  }
  private releaseStore(store: Map<string, Value>): void {
    for (const value of store.values()) {
      if (value instanceof AwkArray) {
        this.releaseArray(value);
      } else this.retention.release(textSize(value));
    }
    store.clear();
    if (store === this.variables) this.setFieldWidths(undefined);
  }
  private releaseArray(array: AwkArray): void {
    if (array === this.symtab) return;
    const allocation = this.arrays.get(array)!;
    if (--allocation.references !== 0) return;
    this.clearArray(array);
    this.arrays.delete(array);
  }
  private containsArray(array: AwkArray, target: AwkArray): boolean {
    const pending = [array];
    const seen = new Set<AwkArray>();
    while (pending.length) {
      this.budget.step();
      const current = pending.pop()!;
      if (current === target) return true;
      if (seen.has(current)) continue;
      seen.add(current);
      for (const value of current.entries.values()) if (value instanceof AwkArray) pending.push(value);
    }
    return false;
  }
  private clearArray(array: AwkArray): void {
    if (array === this.symtab) throw new ProgramError("cannot clear SYMTAB");
    if (array === this.functab && this.arrays.get(array)!.references > 0) throw new ProgramError("cannot modify FUNCTAB");
    for (const value of array.entries.values()) if (value instanceof AwkArray) this.releaseArray(value);
    const allocation = this.arrays.get(array)!;
    this.retention.release(allocation.bytes); allocation.bytes = 0;
    this.entries -= array.entries.size; array.entries.clear();
  }
  private copyArray(source: AwkArray): AwkArray {
    const copy = new AwkArray();
    this.arrays.set(copy, { bytes: 0, references: 1 });
    const pending: [AwkArray, AwkArray][] = [[source, copy]];
    try {
      while (pending.length) {
        const [original, target] = pending.pop()!;
        for (const [key, value] of original.entries) {
          this.budget.step();
          this.arraySet(target, key, value instanceof AwkArray ? unset : value);
          if (value instanceof AwkArray) {
            const child = new AwkArray();
            this.arrays.set(child, { bytes: 0, references: 1 });
            target.entries.set(key, child);
            pending.push([value, child]);
          }
        }
      }
      return copy;
    } catch (error) { this.releaseArray(copy); throw error; }
  }
  private async arrayExpression(expression: Expression): Promise<AwkArray> {
    if (expression.kind === "variable") return this.array(expression.name);
    if (expression.kind !== "array") throw new ProgramError("expected an array expression");
    const parent = expression.parent ? await this.arrayExpression(expression.parent) : this.array(expression.name);
    const key = await this.key(expression.indexes);
    const value = this.arrayValue(parent, key);
    if (value instanceof AwkArray) return value;
    if (value && value.kind !== "unset") throw new ProgramError("scalar used as an array");
    this.arraySet(parent, key, unset);
    const array = new AwkArray();
    if (parent === this.symtab) this.bindArray(this.variables, key, array);
    else {
      this.arrays.set(array, { bytes: 0, references: 1 });
      parent.entries.set(key, array);
    }
    return array;
  }
  private set(name: string, value: Scalar, store = this.store(name)): void {
    if (name === "FUNCTAB" && !this.program.compatibility && this.store(name) === this.variables) throw new ProgramError("cannot assign a scalar to FUNCTAB");
    if (name === "SYMTAB" && !this.program.compatibility || (store === this.store(name) ? this.get(name) : store.get(name)) instanceof AwkArray) throw new ProgramError(`cannot assign a scalar to array '${name}'`);
    if (name === "NF" && store === this.variables) {
      const length = Math.trunc(number(value));
      if (!Number.isSafeInteger(length) || length < 0 || length > (this.budget.options.maxFields ?? Infinity)) throw new ProgramError("invalid or excessive NF");
      this.rebuild(length, -1, unset); return;
    }
    this.storeScalar(store, name, value);
  }
  private setNumber(name: string, n: number): Scalar {
    if (name === "SYMTAB" && !this.program.compatibility) throw new ProgramError("cannot assign a scalar to array 'SYMTAB'");
    const valNum = (n | 0) === n && (n !== 0 || 1 / n > 0) ? (n | 0) : n;
    const store = this.store(name);
    if ((name === "NF" || name === "NR" || name === "FNR" || name === "FS" || name === "RS" || name === "FIELDWIDTHS" || name === "FPAT" || name === "IGNORECASE") && store === this.variables) {
      const val = numeric(valNum);
      this.set(name, val);
      return val;
    }
    const existing = store.get(name);
    if (existing instanceof AwkArray) throw new ProgramError(`cannot assign a scalar to array '${name}'`);
    this.retention.admit(textSize(existing), 0);
    const box = numeric(valNum);
    store.set(name, box);
    if (store === this.variables && name === "CONVFMT") this.convfmtText = this.asText(box);
    return box;
  }
  private array(name: string): AwkArray {
    const value = this.get(name);
    if (value instanceof AwkArray) return value;
    if (value.kind !== "unset") throw new ProgramError(`scalar '${name}' used as an array`);
    const array = new AwkArray(); this.bindArray(this.store(name), name, array); return array;
  }
  private arrayValue(array: AwkArray, key: string): Value | undefined {
    // Subscripts and sort comparators can read input before this lookup.
    if (array === this.symtab) this.syncSpecialVars();
    const value = array.entries.get(key);
    return array === this.symtab && value === unset ? unassigned : value;
  }
  private arraySet(array: AwkArray, key: string, value: Scalar): void {
    if (array === this.symtab) {
      if (!this.variables.has(key)) throw new ProgramError("cannot create an undefined symbol in SYMTAB");
      this.set(key, value, this.variables);
      return;
    }
    if (array === this.functab) throw new ProgramError("cannot modify FUNCTAB");
    this.budget.check(key);
    if (value.kind === "string" || value.kind === "numeric") this.budget.check(value.text);
    const existingValue = this.arrayValue(array, key);
    if (existingValue instanceof AwkArray) throw new ProgramError("cannot assign a scalar to an array");
    if (existingValue !== undefined && existingValue.kind === "number" && value.kind === "number") {
      if (this.budget.context.signal.aborted) this.budget.context.signal.throwIfAborted();
      array.entries.set(key, ownScalar(value));
      return;
    }
    const existing = existingValue !== undefined || array.entries.has(key);
    if (!existing && this.entries >= (this.budget.options.maxArrayEntries ?? Infinity)) throw new ProgramError("array entry limit exceeded");
    const previous = textSize(existingValue), next = textSize(value) + (existing ? 0 : key.length);
    this.retention.admit(previous, next);
    const ownedKey = existing || key.length < 13 ? key : latin1Text(latin1Bytes(key));
    array.entries.set(ownedKey, ownScalar(value));
    if (next !== previous) this.arrays.get(array)!.bytes += next - previous;
    if (!existing) this.entries++;
  }
  private pattern(expression: string | Extract<Expression, { kind: "regex" }>): Pattern {
    if (typeof expression !== "string" && !this.ignoreCase) return expression.pattern;
    const source = typeof expression === "string" ? expression : expression.source ?? "";
    const key = (this.ignoreCase ? "i" : "s") + source;
    const map = this.regexes ??= new Map<string, Pattern>();
    let pattern = map.get(key);
    if (!pattern) {
      pattern = new Pattern(source, true, this.ignoreCase, "awk");
      if (map.size >= 256) map.delete(map.keys().next().value!);
      map.set(key, pattern);
    }
    return pattern;
  }
  private async regex(expression: Expression): Promise<Pattern> { return expression.kind === "regex" ? this.pattern(expression) : this.pattern(this.asText(await this.scalarExpression(expression))); }
  private setFieldWidths(specification: string | undefined): void {
    if (specification === undefined) {
      this.retention.release((this.fieldWidths?.length ?? 0) * 8);
      this.fieldWidths = undefined;
      return;
    }
    this.budget.step(specification.length);
    const widths: number[] = [];
    for (const [skip, width] of fieldWidths(specification)) {
      if ((widths.length + 2) * 8 > this.retention.capacity - this.retention.retainedBytes + (this.fieldWidths?.length ?? 0) * 8) throw new ProgramError("awk retained text limit exceeded");
      widths.push(skip, width);
    }
    this.retention.admit((this.fieldWidths?.length ?? 0) * 8, widths.length * 8);
    this.fieldWidths = widths;
  }
  private splitFixedWidth(record: string): Scalar[] {
    this.budget.step(record.length);
    const fields: Scalar[] = [];
    for (const [start, end] of fixedFields(this.fieldWidths!, record.length)) {
      this.budget.step();
      if (fields.length >= (this.budget.options.maxFields ?? Infinity)) throw new ProgramError("field count limit exceeded");
      fields.push(inputValue(record.slice(start, end)));
    }
    return fields;
  }
  private splitSync(value: string, separator: string, paragraph: boolean): Scalar[] | Promise<Scalar[]> {
    if (!paragraph && value.length < 256 && (separator === " " || separator.length === 1)) {
      this.budget.step(value.length);
      const maxFields = this.budget.options.maxFields ?? Infinity;
      const parts: Scalar[] = [];
      if (separator === " ") {
        let start = -1;
        for (let index = 0; index < value.length; index++) {
          const ch = value.charCodeAt(index);
          if (ch === 32 || ch === 9 || ch === 10) {
            if (start >= 0) {
              if (parts.length >= maxFields) throw new ProgramError("field count limit exceeded");
              parts.push(inputValue(value.slice(start, index)));
              start = -1;
            }
          } else if (start < 0) start = index;
        }
        if (start >= 0) {
          if (parts.length >= maxFields) throw new ProgramError("field count limit exceeded");
          parts.push(inputValue(value.slice(start, value.length)));
        }
        return parts;
      }
      if (value !== "") {
        let start = 0;
        let idx: number;
        while ((idx = value.indexOf(separator, start)) >= 0) {
          if (parts.length >= maxFields) throw new ProgramError("field count limit exceeded");
          parts.push(inputValue(value.slice(start, idx)));
          start = idx + 1;
        }
        if (parts.length >= maxFields) throw new ProgramError("field count limit exceeded");
        parts.push(inputValue(value.slice(start, value.length)));
      }
      return parts;
    }
    return this.split(value, separator, paragraph);
  }
  private async split(value: string, separator: string | Pattern, paragraph = false, sepsOut?: Map<number, Scalar>): Promise<Scalar[]> {
    // Admit the byte scan/copy before building fields; regex matching charges its own work.
    this.budget.step(value.length);
    if (typeof separator !== "string") {
      const literal = separator.getLiteralMatchInfo();
      // ASCII literals have identical byte and Unicode boundaries. Space has
      // special string-separator semantics, so keep it on the regex path.
      if (literal && !literal.anchoredStart && !literal.anchoredEnd
        && literal.value.length === 1 && literal.value !== " " && literal.value.charCodeAt(0) < 128) {
        await separator.prepare(this.budget);
        separator = literal.value;
      }
    }
    const parts: Scalar[] = [];
    const append = (start: number, end: number): void => {
      if (parts.length >= (this.budget.options.maxFields ?? Infinity)) throw new ProgramError("field count limit exceeded");
      parts.push(inputValue(value.slice(start, end)));
    };
    if (separator === " ") {
      let start = -1;
      let sepStart = 0;
      for (let index = 0; index < value.length; index++) {
        if (index % 256 === 0) await this.budget.checkpointSync();
        if (" \t\n".includes(value[index]!)) {
          if (start >= 0) { append(start, index); start = -1; sepStart = index; }
        } else if (start < 0) {
          if (sepsOut && index > sepStart) sepsOut.set(parts.length, string(value.slice(sepStart, index)));
          start = index;
        }
      }
      if (start >= 0) append(start, value.length);
      else if (sepsOut && value.length > sepStart) sepsOut.set(parts.length, string(value.slice(sepStart)));
    } else if (separator === "") {
      if (value.length > (this.budget.options.maxFields ?? Infinity)) throw new ProgramError("field count limit exceeded");
      for (let index = 0; index < value.length; index++) {
        if (index % 256 === 0) await this.budget.checkpointSync();
        if (index > 0 && sepsOut) sepsOut.set(index, string(""));
        append(index, index + 1);
      }
    } else if (typeof separator === "string" && separator.length === 1) {
      if (!paragraph && value.length < 256 && !sepsOut) {
        if (value !== "") {
          let start = 0;
          let idx: number;
          while ((idx = value.indexOf(separator, start)) >= 0) {
            append(start, idx);
            start = idx + 1;
          }
          append(start, value.length);
        }
        return parts;
      }
      let start = 0;
      for (let index = 0; index < value.length; index++) {
        if (index > 0 && index % 256 === 0) {
          const p = this.budget.checkpointSync();
          if (p) await p;
        }
        if (value[index] === separator || paragraph && value[index] === "\n") {
          append(start, index);
          if (sepsOut) sepsOut.set(parts.length, string(value[index]!));
          start = index + 1;
        }
      }
      if (value !== "") append(start, value.length);
    } else {
      const matcher = typeof separator === "string" ? this.pattern(separator) : separator;
      const segment = async (start: number, end: number): Promise<void> => {
        if (paragraph) for (let index = start; index < end; index++) {
          if (index % 256 === 0) await this.budget.checkpointSync();
          if (value[index] === "\n") { append(start, index); start = index + 1; }
        }
        append(start, end);
      };
      let consumed = 0;
      let search = 0;
      while (search <= value.length) {
        await this.budget.checkpointSync();
        const match = await matcher.find(value, this.budget, search);
        if (!match) break;
        if (match.start === match.end) { search = match.end + 1; continue; }
        await segment(consumed, match.start);
        if (sepsOut) sepsOut.set(parts.length, string(value.slice(match.start, match.end)));
        consumed = match.end; search = match.end;
      }
      if (value !== "") await segment(consumed, value.length);
    }
    return parts;
  }
  private async splitByContent(record: string, source: string): Promise<Scalar[]> {
    this.budget.step(record.length);
    const fields: Scalar[] = [];
    if (record === "") return fields;
    const matcher = this.pattern(source);
    let search = 0;
    let previousEnd = -1;
    while (search <= record.length) {
      await this.budget.checkpointSync();
      const match = await matcher.find(record, this.budget, search);
      if (!match) break;
      const empty = match.start === match.end;
      // An empty match immediately after a field is not another field.
      if (!empty || match.start !== previousEnd) {
        if (fields.length >= (this.budget.options.maxFields ?? Infinity)) throw new ProgramError("field count limit exceeded");
        fields.push(inputValue(record.slice(match.start, match.end)));
        previousEnd = match.end;
      }
      search = match.end + (empty ? 1 : 0);
    }
    return fields;
  }
  private getFieldNumber(index: number): number {
    if (index === 0) return number(this.getField(0));
    const slot = index - 1;
    if (this.fieldsMaterialized) {
      const f = this.rawFields[slot];
      return f ? number(f) : 0;
    }
    if (this.fieldCount < 0) {
      const sep = this.deferredFieldSeparator;
      if (sep.length === 1 && sep !== " ") {
        const source = this.recordSource;
        const recEnd = this.recordEnd;
        let start = this.recordStart;
        if (start >= recEnd) return 0;
        for (let s = 0; s < slot; s++) {
          const idx = source.indexOf(sep, start);
          if (idx < 0 || idx >= recEnd) return 0;
          start = idx + 1;
        }
        const nextIdx = source.indexOf(sep, start);
        const end = nextIdx >= 0 && nextIdx < recEnd ? nextIdx : recEnd;
        return number(inputValue(source, start, end));
      }
      this.ensureSliceFieldsSplit();
    }
    if (slot < 0 || slot >= this.fieldCount) return 0;
    if (this.lazyFieldGen[slot] === this.fieldGeneration) {
      return number(this.lazyFields[slot]!);
    }
    return number(inputValue(this.recordSource, this.fieldStarts[slot]!, this.fieldEnds[slot]!));
  }
  private getField(index: number): Scalar {
    if (index === 0) {
      return this.recordValue ??= inputValue(this.record);
    }
    if (this.fieldCount < 0) this.ensureSliceFieldsSplit();
    const slot = index - 1;
    if (this.fieldsMaterialized) {
      return this.rawFields[slot] ?? string("");
    }
    if (slot < 0 || slot >= this.fieldCount) return string("");
    if (this.lazyFieldGen[slot] === this.fieldGeneration) {
      return this.lazyFields[slot]!;
    }
    const val = inputValue(this.recordSource, this.fieldStarts[slot]!, this.fieldEnds[slot]!);
    this.lazyFieldGen[slot] = this.fieldGeneration;
    this.lazyFields[slot] = val;
    return val;
  }
  private ensureFields(): Scalar[] {
    if (this.fieldCount < 0) this.ensureSliceFieldsSplit();
    if (!this.fieldsMaterialized) {
      const out: Scalar[] = new Array(this.fieldCount);
      for (let i = 0; i < this.fieldCount; i++) {
        out[i] = this.lazyFieldGen[i] === this.fieldGeneration
          ? this.lazyFields[i]!
          : inputValue(this.recordSource, this.fieldStarts[i]!, this.fieldEnds[i]!);
      }
      this.rawFields = out;
      this.fieldsMaterialized = true;
    }
    return this.rawFields;
  }
  private ensureSliceFieldsSplit(): void {
    if (this.fieldCount >= 0) return;
    const source = this.recordSource;
    const recStart = this.recordStart;
    const recEnd = this.recordEnd;
    const recLen = recEnd - recStart;
    const separator = this.deferredFieldSeparator;
    let count = 0;
    let fieldBytes = 0;
    const starts = this.fieldStarts;
    const ends = this.fieldEnds;
    if (separator === " ") {
      let start = -1;
      for (let index = recStart; index < recEnd; index++) {
        const ch = source.charCodeAt(index);
        if (ch === 32 || ch === 9 || ch === 10) {
          if (start >= 0) {
            starts[count] = start; ends[count] = index; fieldBytes += index - start; count++;
            start = -1;
          }
        } else if (start < 0) start = index;
      }
      if (start >= 0) {
        starts[count] = start; ends[count] = recEnd; fieldBytes += recEnd - start; count++;
      }
    } else if (recLen > 0) {
      let start = recStart;
      let idx: number;
      while ((idx = source.indexOf(separator, start)) >= 0 && idx < recEnd) {
        starts[count] = start; ends[count] = idx; fieldBytes += idx - start; count++;
        start = idx + 1;
      }
      starts[count] = start; ends[count] = recEnd; fieldBytes += recEnd - start; count++;
    }
    this.retention.admit(0, fieldBytes);
    this.fieldBytes = fieldBytes;
    this.fieldCount = count;
    this.nfNum = count;
  }
  private setRecordSliceSync(source: string, recStart: number, recEnd: number): void | Promise<void> {
    const recLen = recEnd - recStart;
    if (recLen > this.budget.maxBufferBytes) throw new ProgramError("text buffer limit exceeded");
    if (this.recordLength >= 256) {
      this.lazyFields.length = 0;
      this.rawFields.length = 0;
    }
    if (this.fieldWidths !== undefined) return this.setRecordSlow(source.slice(recStart, recEnd), "", false);
    const separator = this.varText("FS");
    const paragraph = this.varText("RS") === "";
    const maxFields = this.budget.options.maxFields ?? Infinity;
    if (!this.fpatActive && !paragraph && recLen >= 256 && separator === " ") {
      return this.setWideRecordSliceSync(source, recStart, recEnd);
    }
    if (!this.fpatActive && !paragraph && recLen < 256 && (separator === " " || separator.length === 1) && maxFields >= 64) {
      this.budget.step(recLen);
      if (recLen < 64 && this.retention.capacity === Infinity) {
        this.retention.admit(this.recordLength + this.fieldBytes, recLen);
        this.rawRecord = undefined;
        this.recordSource = source;
        this.recordStart = recStart;
        this.recordEnd = recEnd;
        this.fieldBytes = 0;
        this.fieldCount = -1;
        this.deferredFieldSeparator = separator;
        this.fieldsMaterialized = false;
        this.fieldGeneration = (this.fieldGeneration + 1) | 0 || 1;
        this.recordValue = undefined;
        this.nfDirty = true;
        return;
      }
      let count = 0;
      let fieldBytes = 0;
      const starts = this.fieldStarts;
      const ends = this.fieldEnds;
      if (separator === " ") {
        let start = -1;
        for (let index = recStart; index < recEnd; index++) {
          const ch = source.charCodeAt(index);
          if (ch === 32 || ch === 9 || ch === 10) {
            if (start >= 0) {
              if (count >= maxFields || count >= 64) return this.setRecordSlow(source.slice(recStart, recEnd), separator, paragraph);
              starts[count] = start; ends[count] = index; fieldBytes += index - start; count++;
              start = -1;
            }
          } else if (start < 0) start = index;
        }
        if (start >= 0) {
          if (count >= maxFields || count >= 64) return this.setRecordSlow(source.slice(recStart, recEnd), separator, paragraph);
          starts[count] = start; ends[count] = recEnd; fieldBytes += recEnd - start; count++;
        }
      } else if (recLen > 0) {
        let start = recStart;
        let idx: number;
        while ((idx = source.indexOf(separator, start)) >= 0 && idx < recEnd) {
          if (count >= maxFields || count >= 64) return this.setRecordSlow(source.slice(recStart, recEnd), separator, paragraph);
          starts[count] = start; ends[count] = idx; fieldBytes += idx - start; count++;
          start = idx + 1;
        }
        if (count >= maxFields || count >= 64) return this.setRecordSlow(source.slice(recStart, recEnd), separator, paragraph);
        starts[count] = start; ends[count] = recEnd; fieldBytes += recEnd - start; count++;
      }
      this.retention.admit(this.recordLength + this.fieldBytes, recLen + fieldBytes);
      this.rawRecord = undefined;
      this.recordSource = source;
      this.recordStart = recStart;
      this.recordEnd = recEnd;
      this.fieldBytes = fieldBytes;
      this.fieldCount = count;
      this.fieldsMaterialized = false;
      this.fieldGeneration = (this.fieldGeneration + 1) | 0 || 1;
      this.recordValue = undefined;
      this.nfNum = count;
      this.nfDirty = true;
      return;
    }
    return this.setRecordSlow(source.slice(recStart, recEnd), separator, paragraph);
  }
  private setWideRecordSliceSync(source: string, recStart: number, recEnd: number): void | Promise<void> {
    const recLen = recEnd - recStart;
    this.budget.step(recLen);
    const maxFields = this.budget.options.maxFields ?? Infinity;
    let index = recStart, checkpointAt = recStart, start = -1, count = 0, fieldBytes = 0;
    const append = (end: number): void => {
      if (count >= maxFields) throw new ProgramError("field count limit exceeded");
      this.fieldStarts[count] = start;
      this.fieldEnds[count] = end;
      fieldBytes += end - start;
      count++;
    };
    const scan = (): void | Promise<void> => {
      for (; index < recEnd; index++) {
        if (index === checkpointAt) {
          checkpointAt += 256;
          const pending = this.budget.checkpointSync();
          if (pending) return pending.then(scan);
        }
        const ch = source.charCodeAt(index);
        if (ch === 32 || ch === 9 || ch === 10) {
          if (start >= 0) { append(index); start = -1; }
        } else if (start < 0) start = index;
      }
      if (start >= 0) append(recEnd);
      // Charge all field text even though only accessed fields become scalars.
      this.retention.admit(this.recordLength + this.fieldBytes, recLen + fieldBytes);
      this.rawRecord = undefined;
      this.recordSource = source;
      this.recordStart = recStart;
      this.recordEnd = recEnd;
      this.fieldBytes = fieldBytes;
      this.fieldCount = count;
      this.fieldsMaterialized = false;
      this.fieldGeneration = (this.fieldGeneration + 1) | 0 || 1;
      this.recordValue = undefined;
      this.nfNum = count;
      this.nfDirty = true;
    };
    return scan();
  }
  private setRecordSync(record: string, value?: Scalar): void | Promise<void> {
    if (value === undefined) return this.setRecordSliceSync(record, 0, record.length);
    this.budget.check(record);
    const separator = this.varText("FS");
    const paragraph = this.varText("RS") === "";
    return this.setRecordSlow(record, separator, paragraph, value);
  }
  private setRecordSlow(record: string, separator: string, paragraph: boolean, value?: Scalar): void | Promise<void> {
    const resolvedVal = value ?? inputValue(record);
    const fields = this.fpatActive
      ? this.splitByContent(record, this.varText("FPAT"))
      : this.fieldWidths !== undefined ? this.splitFixedWidth(record) : this.splitSync(record, separator, paragraph);
    if (!(fields instanceof Promise)) {
      this.replaceRecord(record, fields, resolvedVal);
      return;
    }
    return fields.then(resolved => { this.replaceRecord(record, resolved, resolvedVal); });
  }
  private async setRecord(record: string, value?: Scalar): Promise<void> {
    await this.setRecordSync(record, value);
  }
  private replaceRecord(record: string, fields: Scalar[], value: Scalar = string(record)): void {
    let fieldBytes = 0;
    for (const field of fields) {
      if (field.kind === "string" || field.kind === "numeric") this.budget.check(field.text);
      fieldBytes += textSize(field);
    }
    this.retention.admit(this.recordLength + this.fieldBytes, record.length + fieldBytes);
    if (this.recordLength >= 256) this.lazyFields.length = 0;
    this.record = record; this.fields = fields; this.fieldCount = fields.length; this.fieldsMaterialized = true; this.fieldBytes = fieldBytes;
    this.recordValue = value.kind === "string" || value.kind === "numeric" ? { ...value, text: this.record } : value;
    this.nfNum = fields.length;
    this.nfDirty = true;
  }
  private join(parts: readonly string[], separator: string, suffix = ""): string {
    this.budget.step(parts.length + 1);
    let used = 0;
    for (let index = 0; index < parts.length; index++) {
      if (index > 0) {
        if (separator.length > this.budget.maxBufferBytes - used) throw new ProgramError("text buffer limit exceeded");
        used += separator.length;
      }
      if (parts[index]!.length > this.budget.maxBufferBytes - used) throw new ProgramError("text buffer limit exceeded");
      used += parts[index]!.length;
    }
    if (suffix.length > this.budget.maxBufferBytes - used) throw new ProgramError("text buffer limit exceeded");
    used += suffix.length;
    this.budget.step(used);
    return parts.join(separator) + suffix;
  }
  private rebuild(length: number, index: number, value: Scalar): void {
    // Charge the projected field traversal before creating any new field slots.
    this.budget.step(length + 1);
    const current = this.ensureFields();
    const kept = Math.min(current.length, length);
    const separator = this.varText("OFS");
    let recordBytes = Math.max(0, length - 1) * separator.length;
    if (recordBytes > this.budget.maxBufferBytes) throw new ProgramError("text buffer limit exceeded");
    let fieldBytes = 0;
    const parts: string[] = [];
    for (let i = 0; i < kept; i++) {
      if (i % 256 === 0) this.context.signal.throwIfAborted();
      const field = i === index ? value : current[i]!;
      const part = this.asText(field);
      if (part.length > this.budget.maxBufferBytes - recordBytes) throw new ProgramError("text buffer limit exceeded");
      recordBytes += part.length;
      fieldBytes += textSize(field);
      parts.push(part);
    }
    const extension = index >= kept ? this.asText(value) : "";
    if (extension.length > this.budget.maxBufferBytes - recordBytes) throw new ProgramError("text buffer limit exceeded");
    recordBytes += extension.length;
    if (index >= kept) fieldBytes += textSize(value);
    this.budget.step(recordBytes);
    const retained = this.retention.retainedBytes - this.recordLength - this.fieldBytes + recordBytes + fieldBytes;
    if (retained > this.retention.capacity) throw new ProgramError("awk retained text limit exceeded");
    if (!Number.isSafeInteger(retained)) throw new ProgramError("invalid retained text accounting");

    const fields = current.slice(0, kept);
    while (fields.length < length) {
      if (fields.length % 256 === 0) this.context.signal.throwIfAborted();
      parts.push(fields.length === index ? extension : "");
      fields.push(string(""));
    }
    if (index >= 0) fields[index] = value;
    this.context.signal.throwIfAborted();
    this.replaceRecord(parts.join(separator), fields);
  }
  private key(items: readonly Expression[]): string | Promise<string> {
    if (items.length === 1) {
      const first = this.scalarExpression(items[0]!);
      if (!(first instanceof Promise)) {
        const k = this.asText(first);
        this.budget.step(2);
        if (k.length > this.budget.maxBufferBytes) throw new ProgramError("text buffer limit exceeded");
        this.budget.step(k.length);
        return k;
      }
      return first.then(value => this.join([this.asText(value)], this.varText("SUBSEP")));
    }
    return this.keySlow(items);
  }
  private async keySlow(items: readonly Expression[]): Promise<string> {
    const pieces: string[] = [];
    for (const item of items) pieces.push(this.asText(await this.scalarExpression(item)));
    return this.join(pieces, this.varText("SUBSEP"));
  }
  private async reference(expression: Expression, writable = true): Promise<Reference> {
    if (expression.kind === "variable") return { get: () => this.get(expression.name), set: value => this.set(expression.name, value) };
    if (expression.kind === "field") {
      const index = Math.trunc(number(await this.scalarExpression(expression.index)));
      if (!Number.isSafeInteger(index) || index < 0 || index > (this.budget.options.maxFields ?? Infinity)) throw new ProgramError("invalid or excessive field index");
      return {
        get: () => this.getField(index),
        set: value => {
          if (index === 0) return this.setRecord(this.asText(value), value);
          this.rebuild(Math.max(this.ensureFields().length, index), index - 1, value);
        },
      };
    }
    if (expression.kind === "array") {
      const array = expression.parent ? await this.arrayExpression(expression.parent) : this.array(expression.name);
      if (writable && array === this.functab) throw new ProgramError("cannot modify FUNCTAB");
      const key = await this.key(expression.indexes);
      return { get: () => { if (!array.entries.has(key)) this.arraySet(array, key, unset); return this.arrayValue(array, key)!; }, set: value => this.arraySet(array, key, value) };
    }
    throw new ProgramError("expression is not assignable");
  }
  private scalarExpression(expression: Expression): Scalar | Promise<Scalar> {
    const val = this.evaluate(expression);
    if (val === unset && expression.kind === "variable") {
      // A scalar read resolves the variable; typeof/isarray only inspect it.
      this.set(expression.name, unassigned);
      return unassigned;
    }
    return val instanceof Promise ? val.then(scalar) : scalar(val);
  }

  private evaluate(expression: Expression): Value | Promise<Value> {
    this.budget.step();
    switch (expression.kind) {
      case "number": return numeric(expression.value);
      case "string": return string(expression.value);
      case "regex": return this.evaluateRegexMatch(this.pattern(expression));
      case "variable": {
        const value = this.get(expression.name);
        if (value === unset) this.inspection?.uninitialized(expression.name);
        return value;
      }
      case "field": {
        if (expression.index.kind === "number") {
          this.budget.step();
          const index = Math.trunc(expression.index.value);
          if (!Number.isSafeInteger(index) || index < 0 || index > (this.budget.options.maxFields ?? Infinity)) throw new ProgramError("invalid or excessive field index");
          return this.getField(index);
        }
        const idxVal = this.scalarExpression(expression.index);
        if (!(idxVal instanceof Promise)) {
          const index = Math.trunc(number(idxVal));
          if (!Number.isSafeInteger(index) || index < 0 || index > (this.budget.options.maxFields ?? Infinity)) throw new ProgramError("invalid or excessive field index");
          return this.getField(index);
        }
        return this.evaluateFieldAsync(idxVal);
      }
      case "array": {
        if (expression.parent) return this.reference(expression, false).then(ref => ref.get());
        const array = this.array(expression.name);
        const k = this.key(expression.indexes);
        if (!(k instanceof Promise)) {
          let existing = this.arrayValue(array, k);
          if (existing === undefined && !array.entries.has(k)) {
            this.arraySet(array, k, unset);
            existing = unset;
          }
          return existing!;
        }
        return this.evaluateArrayAsync(array, k);
      }
      case "getline": return this.getline(expression);
      case "tuple": throw new ProgramError("tuple is only valid as an array membership key");
      case "conditional": {
        const cond = this.scalarExpression(expression.condition);
        return cond instanceof Promise ? this.evaluateConditionalAsync(expression, cond) : this.evaluate(truth(cond) ? expression.yes : expression.no);
      }
      case "unary": {
        if (expression.operator === "++" || expression.operator === "--") {
          if (expression.operand.kind === "variable") {
            const name = expression.operand.name;
            const previous = number(scalar(this.get(name)));
            const delta = expression.operator === "++" ? 1 : -1;
            const next = (previous | 0) === previous && previous > -1073741820 && previous < 1073741820
              ? (previous + delta) | 0
              : previous + delta;
            const updated = this.setNumber(name, next);
            return expression.postfix ? numeric(previous) : updated;
          }
          if (expression.operand.kind === "array" && !expression.operand.parent) {
            const array = this.array(expression.operand.name);
            const k = this.key(expression.operand.indexes);
            if (!(k instanceof Promise)) {
              let current = this.arrayValue(array, k);
              if (current === undefined && !array.entries.has(k)) {
                this.arraySet(array, k, unset);
                current = unset;
              }
              const previous = number(scalar(current!));
              const next = previous + (expression.operator === "++" ? 1 : -1);
              this.arraySet(array, k, numeric(next));
              return numeric(expression.postfix ? previous : next);
            }
            return this.evaluateUnaryArrayAsync(expression, array, k);
          }
          return this.evaluateUnarySlow(expression);
        }
        const operand = this.scalarExpression(expression.operand);
        if (!(operand instanceof Promise)) {
          return numeric(expression.operator === "!" ? truth(operand) ? 0 : 1 : expression.operator === "-" ? -number(operand) : number(operand));
        }
        return this.evaluateUnaryValueAsync(expression.operator, operand);
      }
      case "binary": {
        const operator = expression.operator;
        if (operator === "=" || operator === "+=" || operator === "-=" || operator === "*=" || operator === "/=" || operator === "%=" || operator === "^=") {
          if (expression.left.kind === "variable") {
            const name = expression.left.name;
            if (operator !== "=" && expression.right.kind === "field" && expression.right.index.kind === "number") {
              this.budget.step(2);
              const idx = Math.trunc(expression.right.index.value);
              if (Number.isSafeInteger(idx) && idx > 0 && idx <= (this.budget.options.maxFields ?? Infinity)) {
                const prevNum = number(scalar(this.get(name)));
                const rightNum = this.getFieldNumber(idx);
                const nextNum = operator === "+=" && (prevNum | 0) === prevNum && (rightNum | 0) === rightNum && prevNum > -536870912 && prevNum < 536870912 && rightNum > -536870912 && rightNum < 536870912
                  ? (prevNum + rightNum) | 0
                  : arithmetic(operator[0]!, prevNum, rightNum);
                return this.setNumber(name, nextNum);
              }
            }
            const previous = operator === "=" ? unset : scalar(this.get(name));
            const rightVal = this.scalarExpression(expression.right);
            if (!(rightVal instanceof Promise)) {
              if (operator !== "=") {
                return this.setNumber(name, arithmetic(operator[0]!, number(previous), number(rightVal)));
              }
              this.set(name, rightVal);
              return rightVal;
            }
            return this.evaluateAssignVarAsync(operator, name, previous, rightVal);
          } else if (expression.left.kind === "array" && !expression.left.parent) {
            const array = this.array(expression.left.name);
            const k = this.key(expression.left.indexes);
            if (!(k instanceof Promise)) {
              let current = operator === "=" ? unset : this.arrayValue(array, k);
              if (operator !== "=" && current === undefined && !array.entries.has(k)) {
                this.arraySet(array, k, unset);
                current = unset;
              }
              const previous = scalar(current!);
              const rightVal = this.scalarExpression(expression.right);
              if (!(rightVal instanceof Promise)) {
                const value = operator === "=" ? rightVal : numeric(arithmetic(operator[0]!, number(previous), number(rightVal)));
                this.arraySet(array, k, value);
                return value;
              }
              return this.evaluateAssignArrayRightAsync(operator, array, k, previous, rightVal);
            }
            return this.evaluateAssignArrayKeyAsync(expression, operator, array, k);
          }
          return this.evaluateBinarySlow(expression);
        }
        if (operator === "~" || operator === "!~") {
          if (expression.right.kind === "regex") {
            const right = expression.right;
            const match = (left: Scalar): Scalar | Promise<Scalar> => {
              const matched = this.pattern(right).tryTestSync(this.asText(left), this.budget);
              return matched instanceof Promise
                ? matched.then(value => numeric((operator === "~" ? value : !value) ? 1 : 0))
                : numeric((operator === "~" ? matched : !matched) ? 1 : 0);
            };
            const left = this.scalarExpression(expression.left);
            return left instanceof Promise ? left.then(match) : match(left);
          }
          return this.evaluateBinarySlow(expression);
        }
        if (operator === "in") {
          return this.evaluateBinarySlow(expression);
        }
        const left = this.scalarExpression(expression.left);
        if (left instanceof Promise) return this.evaluateBinaryWithLeftPromise(expression, left);
        if (operator === "&&" && !truth(left)) return numeric(0);
        if (operator === "||" && truth(left)) return numeric(1);
        const right = this.scalarExpression(expression.right);
        if (right instanceof Promise) return this.evaluateBinaryWithRightPromise(operator, left, right);
        return this.evaluateBinarySyncOperands(operator, left, right);
      }
      case "call": {
        if (!expression.indirect) return this.call(expression.name, expression.args);
        const name = this.asText(this.getScalar(expression.name));
        if (!this.program.functions.has(name)) throw new ProgramError(`invalid indirect function '${name}'`);
        return this.call(name, expression.args);
      }
    }
  }

  private evaluateRegexMatch(pattern: Pattern): Scalar | Promise<Scalar> {
    if (pattern.canFindSync() && this.recordLength < 256) {
      const fastMatched = this.rawRecord !== undefined
        ? pattern.findSyncFastInto(this.rawRecord, this.budget, 0, FAST_AWK_MATCH_OFFSETS, this.rawRecord.length, 0)
        : pattern.findSyncFastInto(this.recordSource, this.budget, this.recordStart, FAST_AWK_MATCH_OFFSETS, this.recordEnd, this.recordStart);
      const count = ++this.recordChecks;
      if (count <= 2 || (count & 31) === 0) {
        const p = this.budget.checkpointSync();
        if (p) return p.then(fastMatched ? RETURN_SCALAR_ONE : RETURN_SCALAR_ZERO);
      }
      return fastMatched ? SCALAR_ONE : SCALAR_ZERO;
    }
    const matched = this.rawRecord !== undefined
      ? pattern.tryTestSync(this.rawRecord, this.budget, 0, this.rawRecord.length)
      : pattern.tryTestSync(this.recordSource, this.budget, this.recordStart, this.recordEnd);
    if (matched instanceof Promise) return matched.then(m => (m ? SCALAR_ONE : SCALAR_ZERO));
    return matched ? SCALAR_ONE : SCALAR_ZERO;
  }

  private async evaluateFieldAsync(idxPromise: Promise<Scalar>): Promise<Scalar> {
    const resolved = await idxPromise;
    const index = Math.trunc(number(resolved));
    if (!Number.isSafeInteger(index) || index < 0 || index > (this.budget.options.maxFields ?? Infinity)) throw new ProgramError("invalid or excessive field index");
    return this.getField(index);
  }

  private async evaluateArrayAsync(array: AwkArray, keyPromise: Promise<string>): Promise<Value> {
    const resolvedKey = await keyPromise;
    let existing = this.arrayValue(array, resolvedKey);
    if (existing === undefined && !array.entries.has(resolvedKey)) {
      this.arraySet(array, resolvedKey, unset);
      existing = unset;
    }
    return existing!;
  }

  private async evaluateConditionalAsync(expression: Extract<Expression, { kind: "conditional" }>, condPromise: Promise<Scalar>): Promise<Value> {
    const c = await condPromise;
    return this.evaluate(truth(c) ? expression.yes : expression.no);
  }

  private async evaluateUnaryArrayAsync(expression: Extract<Expression, { kind: "unary" }>, array: AwkArray, keyPromise: Promise<string>): Promise<Scalar> {
    const resolvedKey = await keyPromise;
    let current = this.arrayValue(array, resolvedKey);
    if (current === undefined && !array.entries.has(resolvedKey)) {
      this.arraySet(array, resolvedKey, unset);
      current = unset;
    }
    const previous = number(scalar(current!));
    const next = previous + (expression.operator === "++" ? 1 : -1);
    this.arraySet(array, resolvedKey, numeric(next));
    return numeric(expression.postfix ? previous : next);
  }

  private async evaluateUnaryValueAsync(operator: string, operandPromise: Promise<Scalar>): Promise<Scalar> {
    const op = await operandPromise;
    return numeric(operator === "!" ? truth(op) ? 0 : 1 : operator === "-" ? -number(op) : number(op));
  }

  private async evaluateAssignVarAsync(operator: string, name: string, previous: Scalar, rightPromise: Promise<Scalar>): Promise<Scalar> {
    const resolved = await rightPromise;
    const value = operator === "=" ? resolved : numeric(arithmetic(operator[0]!, number(previous), number(resolved)));
    this.set(name, value);
    return value;
  }

  private async evaluateAssignArrayRightAsync(operator: string, array: AwkArray, k: string, previous: Scalar, rightPromise: Promise<Scalar>): Promise<Scalar> {
    const resolved = await rightPromise;
    const value = operator === "=" ? resolved : numeric(arithmetic(operator[0]!, number(previous), number(resolved)));
    this.arraySet(array, k, value);
    return value;
  }

  private async evaluateAssignArrayKeyAsync(expression: Extract<Expression, { kind: "binary" }>, operator: string, array: AwkArray, keyPromise: Promise<string>): Promise<Scalar> {
    const resolvedKey = await keyPromise;
    let current = operator === "=" ? unset : this.arrayValue(array, resolvedKey);
    if (operator !== "=" && current === undefined && !array.entries.has(resolvedKey)) {
      this.arraySet(array, resolvedKey, unset);
      current = unset;
    }
    const previous = scalar(current!);
    const resolved = await this.scalarExpression(expression.right);
    const value = operator === "=" ? resolved : numeric(arithmetic(operator[0]!, number(previous), number(resolved)));
    this.arraySet(array, resolvedKey, value);
    return value;
  }

  private async evaluateBinaryWithRightPromise(operator: string, left: Scalar, rightPromise: Promise<Scalar>): Promise<Scalar> {
    const r = await rightPromise;
    return this.evaluateBinarySyncOperands(operator, left, r);
  }

  private evaluateBinarySyncOperands(operator: string, left: Scalar, right: Scalar): Scalar {
    if (operator === "&&" || operator === "||") return numeric(truth(right) ? 1 : 0);
    if (operator === "concat") {
      const leftText = this.asText(left);
      const rightText = this.asText(right);
      this.budget.step(0);
      if (rightText.length > this.budget.maxBufferBytes - leftText.length) throw new ProgramError("text buffer limit exceeded");
      this.budget.step(leftText.length + rightText.length);
      return string(leftText + rightText);
    }
    if (operator === "==" || operator === "!=" || operator === "<" || operator === "<=" || operator === ">" || operator === ">=") {
      const format = left.kind === "string" || right.kind === "string" ? this.varText("CONVFMT") : "";
      const order = compare(left, right, format, this.budget, this.ignoreCase);
      return numeric((operator === "==" ? order === 0 : operator === "!=" ? order !== 0 : operator === "<" ? order < 0 : operator === "<=" ? order <= 0 : operator === ">" ? order > 0 : order >= 0) ? 1 : 0);
    }
    return numeric(arithmetic(operator, number(left), number(right)));
  }

  private async evaluateBinaryWithLeftPromise(expression: Extract<Expression, { kind: "binary" }>, leftPromise: Promise<Scalar>): Promise<Scalar> {
    const operator = expression.operator;
    const left = await leftPromise;
    if (operator === "&&" && !truth(left)) return numeric(0);
    if (operator === "||" && truth(left)) return numeric(1);
    const right = await this.scalarExpression(expression.right);
    return this.evaluateBinarySyncOperands(operator, left, right);
  }

  private async evaluateUnarySlow(expression: Extract<Expression, { kind: "unary" }>): Promise<Scalar> {
    if (expression.operator === "++" || expression.operator === "--") {
          const reference = await this.reference(expression.operand);
          const previous = number(scalar(reference.get()));
          const next = previous + (expression.operator === "++" ? 1 : -1);
          await reference.set(numeric(next)); return numeric(expression.postfix ? previous : next);
        }
        const operand = await this.scalarExpression(expression.operand);
        return numeric(expression.operator === "!" ? truth(operand) ? 0 : 1 : expression.operator === "-" ? -number(operand) : number(operand));
  }

  private async evaluateBinarySlow(expression: Extract<Expression, { kind: "binary" }>): Promise<Scalar> {
        const operator = expression.operator;
        if (["=", "+=", "-=", "*=", "/=", "%=", "^="].includes(operator)) {
          const reference = await this.reference(expression.left);
          const previous = operator === "=" ? unset : scalar(reference.get());
          let value = await this.scalarExpression(expression.right);
          if (operator !== "=") value = numeric(arithmetic(operator[0]!, number(previous), number(value)));
          await reference.set(value); return value;
        }
        if (operator === "in") {
          const array = await this.arrayExpression(expression.right);
          const key = expression.left.kind === "tuple" ? await this.key(expression.left.items) : this.asText(await this.scalarExpression(expression.left));
          return numeric(array.entries.has(key) ? 1 : 0);
        }
        const left = await this.scalarExpression(expression.left);
        if (operator === "~" || operator === "!~") {
          const matched = (await (await this.regex(expression.right)).find(this.asText(left), this.budget)) !== undefined;
          return numeric((operator === "~" ? matched : !matched) ? 1 : 0);
        }
        const right = await this.scalarExpression(expression.right);
        return this.evaluateBinarySyncOperands(operator, left, right);
  }

  private async getline(expression: Extract<Expression, { kind: "getline" }>): Promise<Scalar> {
    if (expression.pipe) {
      const command = textDecoder.decode(latin1Bytes(this.asText(await this.scalarExpression(expression.pipe))));
      await this.flushNamedOutput();
      const result = await (this.pipes ??= new AwkPipes(this.context, this.budget, this.retention, this.flushStdout)).read(command, this.varText("RS"), this.ignoreCase, expression.coprocess);
      if (result === undefined) return numeric(0);
      if (!this.program.compatibility) this.set("RT", string(result.terminator));
      if (expression.target) await (await this.reference(expression.target)).set(inputValue(result.record));
      else await this.setRecord(result.record);
      return numeric(1);
    }
    if (!expression.file) {
      if (this.phase === "BEGINFILE" || this.phase === "ENDFILE") throw new ProgramError(`getline without redirection is not allowed in ${this.phase}`);
      const target = expression.target ? await this.reference(expression.target) : undefined;
      target?.get();
      await this.flushNamedOutput();
      const record = await this.readMainRecord();
      if (record === undefined) return numeric(0);
      if (target) await target.set(inputValue(record));
      else await this.setRecord(record);
      return numeric(1);
    }
    const target = expression.target ? await this.reference(expression.target) : undefined;
    target?.get();
    const file = textDecoder.decode(latin1Bytes(this.asText(await this.scalarExpression(expression.file))));
    if (!file) throw new ProgramError("getline requires a nonempty filename");
    let path: string;
    try { path = virtualPath(this.context, file); }
    catch (error) {
      if (!(error instanceof FsError)) throw error;
      this.set("ERRNO", string(byteString(error.message)));
      return numeric(-1);
    }
    const useStdin = file === "-" || file === "/dev/stdin";
    if (useStdin) await this.flushNamedOutput();
    const inputs = this.inputs ??= new Map<string, Reader>();
    let reader = inputs.get(path);
    if (!reader) {
      if (inputs.size >= (this.budget.options.maxGetlineFiles ?? Infinity)) throw new ProgramError("getline open-file limit exceeded");
      const { context, budget } = this;
      const name = this.retainName(path);
      const source = (async function* () {
        if (useStdin) yield* context.stdin;
        else {
          budget.step();
          await budget.checkpointSync();
          const handle = await openFuseFile(context.fs, name, { flag: "r", signal: context.signal });
          try {
            let position = 0n;
            // Read the retained inode at its current size. A short read is not
            // EOF: a later getline can see writes flushed between records.
            while (true) {
              budget.step();
              await budget.checkpointSync();
              context.signal.throwIfAborted();
              const size = Math.min(4096, budget.maxBufferBytes + 1);
              const chunk = await context.fs.read(handle.ino, handle.fh, position, size, { signal: context.signal });
              context.signal.throwIfAborted();
              if (!(chunk instanceof Uint8Array) || chunk.length > size) throw new FsError("EIO", { syscall: "read", path: name });
              if (chunk.length === 0) return;
              position += BigInt(chunk.length);
              yield chunk;
            }
          } finally { await handle.release(); }
        }
      })();
      try {
        // Regular-file reads must not publish buffered named output. Keep
        // upstream stdin and stdout publication separate from file visibility.
        reader = new Reader(source, budget, this.retention, useStdin ? this.flushStdout : () => this.flushStdoutBuffer());
        inputs.set(name, reader);
        const output = this.outputs?.get(path);
        if (output) output.readerOpenedLater = true;
      } catch (error) { this.retention.release(shellValueByteLength(name)); throw error; }
    }
    let record: string | undefined;
    try { record = await reader.read(this.varText("RS"), this.ignoreCase); }
    catch (error) {
      this.context.signal.throwIfAborted();
      if (!(error instanceof FsError)) throw error;
      inputs.delete(path);
      this.retention.release(shellValueByteLength(path));
      await reader.close();
      this.set("ERRNO", string(byteString(error.message)));
      return numeric(-1);
    }
    if (record === undefined) return numeric(0);
    if (!this.program.compatibility) this.set("RT", string(reader.terminator));
    if (target) await target.set(inputValue(record));
    else await this.setRecord(record);
    return numeric(1);
  }

  private async invokeFunction(definition: AwkFunction, frame: Map<string, Value>): Promise<Value> {
    if (this.frames.length >= (this.budget.options.maxRecursionDepth ?? Infinity)) {
      this.releaseStore(frame);
      throw new ProgramError("function recursion limit exceeded");
    }
    this.frames.push(frame);
    try { await this.execute(definition.body); return unset; }
    catch (error) { if (error instanceof Flow && error.kind === "return") return error.value; throw error; }
    finally { this.frames.pop(); this.releaseStore(frame); }
  }

  private async sortKeys(array: AwkArray, order: string): Promise<string[]> {
    const modes = ["@ind_str_asc", "@ind_str_desc", "@ind_num_asc", "@ind_num_desc",
      "@val_str_asc", "@val_str_desc", "@val_num_asc", "@val_num_desc", "@val_type_asc", "@val_type_desc"];
    const definition = this.program.functions.get(order);
    if (order && order !== "@unsorted" && !modes.includes(order) && !definition) throw new ProgramError(`invalid sort order '${order}'`);
    const keys: string[] = [];
    let retained = 0;
    try {
      for (const key of array.entries.keys()) {
        this.budget.step();
        if (array === this.symtab && this.entries + keys.length >= (this.budget.options.maxArrayEntries ?? Infinity)) throw new ProgramError("array entry limit exceeded");
        this.retention.admit(0, key.length); retained += key.length;
        keys.push(key);
      }
      if (!order || order === "@unsorted") return keys;
      if (definition) {
        // User functions can await virtual I/O. Bottom-up mergesort keeps their
        // comparisons sequential and bounds work even for inconsistent results.
        let source = keys, target = new Array<string>(keys.length);
        for (let width = 1; width < keys.length; width *= 2) {
          for (let start = 0; start < keys.length; start += width * 2) {
            const middle = Math.min(start + width, keys.length), end = Math.min(start + width * 2, keys.length);
            let left = start, right = middle;
            for (let index = start; index < end; index++) {
              this.budget.step();
              let takeLeft = right === end;
              if (left < middle && right < end) {
                const first = source[left]!, second = source[right]!;
                const values = [inputValue(first), this.arrayValue(array, first) ?? unset, inputValue(second), this.arrayValue(array, second) ?? unset];
                const frame = new Map<string, Value>();
                try {
                  for (let argument = 0; argument < definition.parameters.length; argument++) {
                    const parameter = definition.parameters[argument]!;
                    const value = values[argument] ?? (definition.arrays.has(parameter) ? new AwkArray() : unset);
                    if (value instanceof AwkArray) this.bindArray(frame, parameter, value);
                    else {
                      if (definition.arrays.has(parameter)) throw new ProgramError("scalar used as an array");
                      this.storeScalar(frame, parameter, value);
                    }
                  }
                } catch (error) { this.releaseStore(frame); throw error; }
                const result = await this.invokeFunction(definition, frame);
                takeLeft = number(scalar(result)) <= 0;
              }
              target[index] = left < middle && takeLeft ? source[left++]! : source[right++]!;
            }
          }
          [source, target] = [target, source];
        }
        return source;
      }
      const indices = order.startsWith("@ind_"), numericOrder = order.includes("_num_"), typeOrder = order.includes("_type_");
      const direction = order.endsWith("_desc") ? -1 : 1;
      return keys.sort((first, second) => {
        this.budget.step();
        const left = indices ? string(first) : this.arrayValue(array, first) ?? unset;
        const right = indices ? string(second) : this.arrayValue(array, second) ?? unset;
        let result = 0;
        if (left instanceof AwkArray || right instanceof AwkArray) result = Number(left instanceof AwkArray) - Number(right instanceof AwkArray);
        else {
          if (typeOrder) result = Number(left.kind === "string") - Number(right.kind === "string");
          if (!result) {
            if (numericOrder) {
              this.budget.step(textSize(left) + textSize(right));
              result = compare(numeric(number(left)), numeric(number(right)), this.varText("CONVFMT"), this.budget);
            } else result = compare(typeOrder ? left : string(this.asText(left)), typeOrder ? right : string(this.asText(right)), this.varText("CONVFMT"), this.budget, this.ignoreCase);
          }
          if (!result && !indices) result = compare(string(this.asText(left)), string(this.asText(right)), this.varText("CONVFMT"), this.budget);
        }
        return direction * (result || compare(string(first), string(second), this.varText("CONVFMT"), this.budget));
      });
    } finally { this.retention.release(retained); }
  }

  private async call(name: string, args: readonly Expression[]): Promise<Value> {
    const definition = this.program.functions.get(name);
    if (definition) {
      if (args.length > definition.parameters.length) throw new ProgramError(`invalid argument count for '${name}'`);
      if (this.frames.length >= (this.budget.options.maxRecursionDepth ?? Infinity)) throw new ProgramError("function recursion limit exceeded");
      const frame = new Map<string, Value>();
      try {
        for (let index = 0; index < definition.parameters.length; index++) {
          const parameter = definition.parameters[index]!;
          const argument = args[index];
          if (definition.arrays.has(parameter)) {
            if (argument !== undefined && argument.kind !== "variable" && argument.kind !== "array") throw new ProgramError("array parameter requires an array variable");
            this.bindArray(frame, parameter, argument ? await this.arrayExpression(argument) : new AwkArray());
          } else {
            const value = argument ? await this.evaluate(argument) : unset;
            if (value instanceof AwkArray) this.bindArray(frame, parameter, value);
            else this.storeScalar(frame, parameter, value);
          }
        }
      } catch (error) { this.releaseStore(frame); throw error; }
      return this.invokeFunction(definition, frame);
    }
    if (!Object.hasOwn(this.ordchr ? ordchrArities : builtinArities, name)) throw new ProgramError(`unsupported function '${name}'`);
    if (name === "isarray" || name === "typeof") {
      const value = await this.evaluate(args[0]!);
      if (name === "isarray") return numeric(value instanceof AwkArray ? 1 : 0);
      return string(value instanceof AwkArray ? "array" : value === unassigned ? "unassigned" : value.kind === "unset" ? "untyped" : value.kind === "numeric" ? "strnum" : value.kind);
    }
    if (name === "length") {
      const value = args[0] ? await this.evaluate(args[0]) : string(this.record);
      return numeric(value instanceof AwkArray ? value.entries.size : this.asText(value).length);
    }
    if (name === "gensub") {
      const pattern = await this.regex(args[0]!);
      const rawReplacement = this.asText(await this.scalarExpression(args[1]!));
      let replacement = "";
      for (let index = 0; index < rawReplacement.length; index++) {
        const character = rawReplacement[index]!;
        if (character === "\\" && index + 1 < rawReplacement.length) {
          const next = rawReplacement[++index]!;
          replacement += "0123456789&\\".includes(next) ? "\\" + next : next;
        } else replacement += character;
      }
      this.budget.step(rawReplacement.length);
      const how = await this.scalarExpression(args[2]!);
      const target = args[3] ? this.asText(await this.scalarExpression(args[3])) : this.record;
      const global = this.asText(how).toLowerCase().startsWith("g");
      const occurrence = Math.max(1, Math.trunc(number(how)) || 1);
      return string((await substitute(target, pattern, replacement, this.budget, global, occurrence, "sed")).text);
    }
    if (name === "asort" || name === "asorti") {
      const source = await this.arrayExpression(args[0]!);
      const target = args[1] ? await this.arrayExpression(args[1]!) : source;
      if (source !== target && (this.containsArray(source, target) || this.containsArray(target, source))) throw new ProgramError("sort arrays must not contain each other");
      const order = (args[2] ? this.asText(await this.scalarExpression(args[2])) : "") || (name === "asorti" ? "@ind_str_asc" : "@val_type_asc");
      const values: Value[] = [];
      for (const key of await this.sortKeys(source, order)) {
        this.budget.step();
        values.push(name === "asorti" ? string(key) : this.arrayValue(source, key) ?? unset);
      }
      // Keep subarrays alive when the source and destination are the same.
      for (const value of values) if (value instanceof AwkArray) this.arrays.get(value)!.references++;
      try {
        this.clearArray(target);
        for (let index = 0; index < values.length; index++) {
          const value = values[index]!, key = String(index + 1);
          this.arraySet(target, key, value instanceof AwkArray ? unset : value);
          if (value instanceof AwkArray) {
            if (source === target) {
              this.arrays.get(value)!.references++;
              target.entries.set(key, value);
            } else target.entries.set(key, this.copyArray(value));
          }
        }
      } finally { for (const value of values) if (value instanceof AwkArray) this.releaseArray(value); }
      return numeric(values.length);
    }
    if (name === "sub" || name === "gsub") {
      const pattern = await this.regex(args[0]!);
      const replacement = this.asText(await this.scalarExpression(args[1]!));
      const target = await this.reference(args[2] ?? { kind: "field", index: { kind: "number", value: 0 } });
      const result = await substitute(this.asText(scalar(target.get())), pattern, replacement, this.budget, name === "gsub", 1, "awk");
      if (result.count) await target.set(string(result.text));
      return numeric(result.count);
    }
    if (name === "patsplit") {
      const value = this.asText(await this.scalarExpression(args[0]!));
      const target = await this.arrayExpression(args[1]!);
      const pattern = args[2] ? await this.regex(args[2]) : this.pattern(this.varText("FPAT"));
      const seps = args[3] ? await this.arrayExpression(args[3]) : undefined;
      if (seps && (this.containsArray(target, seps) || this.containsArray(seps, target))) throw new ProgramError("patsplit arrays must be distinct");
      this.clearArray(target); if (seps) this.clearArray(seps);
      let count = 0, end = 0, offset = 0, previousEnd = -1;
      while (value.length > 0 && offset <= value.length) {
        this.budget.step();
        const match = await pattern.find(value, this.budget, offset);
        if (!match) break;
        const empty = match.end === match.start;
        if (empty && match.start === previousEnd) { offset = match.end + 1; continue; }
        if (seps) this.arraySet(seps, String(count), inputValue(value.slice(end, match.start)));
        this.arraySet(target, String(++count), inputValue(value.slice(match.start, match.end)));
        end = previousEnd = match.end;
        offset = match.end + (empty ? 1 : 0);
      }
      if (seps && value.length > 0) this.arraySet(seps, String(count), inputValue(value.slice(end)));
      return numeric(count);
    }
    if (name === "split") {
      const value = this.asText(await this.scalarExpression(args[0]!));
      const target = await this.arrayExpression(args[1]!);
      const separator = args[2]?.kind === "regex" ? this.pattern(args[2]) : args[2] ? this.asText(await this.scalarExpression(args[2])) : this.varText("FS");
      const seps = args[3] ? new Map<number, Scalar>() : undefined;
      const parts = await this.split(value, separator, false, seps);
      const sepsTarget = args[3] ? await this.arrayExpression(args[3]) : undefined;
      if (sepsTarget && (this.containsArray(target, sepsTarget) || this.containsArray(sepsTarget, target))) throw new ProgramError("split arrays must be distinct");
      this.clearArray(target);
      if (sepsTarget) this.clearArray(sepsTarget);
      if (this.entries + parts.length + (seps?.size ?? 0) > (this.budget.options.maxArrayEntries ?? Infinity)) throw new ProgramError("array entry limit exceeded");
      let bytes = 0;
      for (let index = 0; index < parts.length; index++) {
        this.budget.step();
        bytes += String(index + 1).length + textSize(parts[index]);
      }
      if (seps) for (const [index, value] of seps) {
        this.budget.step();
        bytes += String(index).length + textSize(value);
      }
      if (bytes > this.retention.capacity - this.retention.retainedBytes) throw new ProgramError("awk retained text limit exceeded");
      for (let index = 0; index < parts.length; index++) this.arraySet(target, String(index + 1), parts[index]!);
      if (sepsTarget && seps) {
        for (const [index, value] of seps) this.arraySet(sepsTarget, String(index), value);
      }
      return numeric(parts.length);
    }
    if (name === "match") {
      const value = this.asText(await this.scalarExpression(args[0]!));
      const matched = await (await this.regex(args[1]!)).find(value, this.budget);
      if (args[2]) {
        const target = await this.arrayExpression(args[2]!);
        this.clearArray(target);
        if (matched) {
          for (let g = 0; g < matched.groups.length; g++) {
            const grp = matched.groups[g];
            if (grp !== undefined) {
              const start = g === 0 ? matched.start : matched.captureOffsets![g * 2]!;
              this.arraySet(target, String(g), string(grp));
              this.arraySet(target, g + this.varText("SUBSEP") + "start", numeric(start + 1));
              this.arraySet(target, g + this.varText("SUBSEP") + "length", numeric(grp.length));
            }
          }
        }
      }
      this.set("RSTART", numeric(matched ? matched.start + 1 : 0));
      this.set("RLENGTH", numeric(matched ? matched.end - matched.start : -1));
      return this.get("RSTART");
    }
    const values: Scalar[] = [];
    for (const argument of args) values.push(await this.scalarExpression(argument));
    const first = values[0] ?? unset;
    if (name === "strtonum") {
      return numeric(first.kind === "string" ? strtonum(first.text) : number(first));
    }
    if (name === "systime") return numeric(Math.floor(Date.now() / 1000));
    if (name === "strftime" || name === "mktime") {
      const utc = number(values[name === "strftime" ? 2 : 1] ?? unset) !== 0;
      const zone = new TimeZone(utc ? "UTC" : this.context.env.TZ ?? "UTC");
      if (name === "strftime") {
        const timestamp = values[1] ? Math.trunc(number(values[1])) : Math.floor(Date.now() / 1000);
        if (!Number.isFinite(timestamp)) throw new ProgramError("invalid strftime timestamp");
        const format = values.length ? this.asText(first) : "%a %b %e %H:%M:%S %Z %Y";
        this.budget.step(format.length);
        return string(this.budget.check(formatDate(format, BigInt(timestamp) * nanosecondsPerSecond, zone, {
          maxArguments: Infinity, maxArgumentBytes: Infinity, maxEnvironmentEntries: Infinity,
          maxOutputBytes: this.budget.maxBufferBytes + 1, maxFormatWidth: this.budget.maxBufferBytes,
        }).slice(0, -1)));
      }
      const fields = this.asText(first).trim().split(/\s+/u);
      if (fields.length < 6 || fields.length > 7 || fields.some(field => !/^[+-]?\d+$/u.test(field))) return numeric(-1);
      const parts = fields.map(Number);
      const date = new Date(0);
      date.setUTCFullYear(parts[0]!, parts[1]! - 1, parts[2]!);
      date.setUTCHours(parts[3]!, parts[4]!, parts[5]!, 0);
      if (!Number.isFinite(date.getTime())) return numeric(-1);
      try {
        const wall = BigInt(date.getTime()) * 1000000n;
        const offsets = [-183, -2, 0, 2, 183].map(days => zone.fields(wall + BigInt(days * 86400) * nanosecondsPerSecond).offset);
        const daylight = parts[6] ?? -1;
        let offset = daylight > 0 ? Math.max(...offsets) : Math.min(...offsets);
        if (daylight < 0) {
          for (const candidate of [...new Set(offsets)].sort((a, b) => b - a)) {
            const observed = zone.fields(wall - BigInt(candidate) * nanosecondsPerSecond);
            if (observed.year === date.getUTCFullYear() && observed.month === date.getUTCMonth() + 1 && observed.day === date.getUTCDate() && observed.hour === date.getUTCHours() && observed.minute === date.getUTCMinutes() && observed.second === date.getUTCSeconds()) { offset = candidate; break; }
          }
        }
        return numeric(date.getTime() / 1000 - offset);
      } catch { return numeric(-1); }
    }
    if (["and", "or", "xor", "compl", "lshift", "rshift"].includes(name)) {
      return numeric(bitwise(name, values.map(number)));
    }
    if (name === "srand") {
      const previous = this.randomSeed;
      this.randomSeed = values.length ? Math.trunc(number(first)) : Math.floor(Date.now() / 1000);
      this.randomState = this.randomSeed >>> 0;
      return numeric(previous);
    }
    if (name === "rand") {
      // A full-period 32-bit generator; keep state local to this invocation.
      this.randomState = (Math.imul(this.randomState, 1664525) + 1013904223) >>> 0;
      return numeric(this.randomState / 0x100000000);
    }
    if (this.ordchr && name === "ord") return numeric(this.asText(first).charCodeAt(0) || 0);
    if (this.ordchr && name === "chr") {
      const value = number(first);
      if (!Number.isFinite(value)) throw new ProgramError("invalid numeric argument in 'chr'");
      return string(String.fromCharCode(Math.trunc(value) & 255));
    }
    if (name === "sprintf") return string(this.budget.check(formatted(this.asText(first), values.slice(1), value => this.asText(value), this.budget)));
    if (name === "substr") {
      const start = Math.max(0, Math.trunc(number(values[1]!)) - 1);
      const length = values[2] === undefined ? undefined : Math.max(0, Math.trunc(number(values[2])));
      return string(this.asText(first).slice(start, length === undefined ? undefined : start + length));
    }
    if (name === "index") {
      const source = this.asText(first);
      const needle = this.asText(values[1]!);
      if (this.ignoreCase && source.length > 0 && needle.length > 0) {
        this.budget.step(needle.length);
        let escaped = "";
        for (const character of needle) escaped += "\\.^$*+?()[]{}|".includes(character) ? "\\" + character : character;
        const matched = await this.pattern(escaped).find(source, this.budget);
        return numeric(matched ? matched.start + 1 : 0);
      }
      return numeric(source.length === 0 ? 0 : source.indexOf(needle) + 1);
    }
    if (name === "tolower" || name === "toupper") {
      const source = this.asText(first), upper = name === "toupper";
      const env = this.context.env, locale = env.LC_ALL || env.LC_CTYPE || env.LANG;
      const unicode = !this.budget.regexByteMode && locale !== "C" && locale !== "POSIX";
      this.budget.step(source.length);
      const characters = unicode ? decodeByteText(source, this.budget).text : source;
      let result = "";
      for (const character of characters) {
        this.budget.step();
        const code = character.codePointAt(0)!;
        let converted = character;
        if (unicode || code < 128) {
          converted = upper ? character.toUpperCase() : character.toLowerCase();
          // AWK uses one-character mappings, without full-case expansions or
          // contextual final sigma. Unicode's simple exceptions are dotted I
          // and Greek letters with iota subscript.
          if (!upper && character === "İ") converted = "i";
          else if (upper && code >= 0x1f80 && code <= 0x1fa7 && (code & 15) < 8) converted = String.fromCodePoint(code + 8);
          else if (upper && (code === 0x1fb3 || code === 0x1fc3 || code === 0x1ff3)) converted = String.fromCodePoint(code + 9);
          else if ([...converted].length !== 1) converted = character;
        }
        result = this.budget.check(result + (unicode ? encodeByteText(converted) : converted));
      }
      return string(result);
    }
    if (name === "system") {
      if (!this.context.invoke) throw new ProgramError("system requires virtual command invocation");
      const command = textDecoder.decode(latin1Bytes(this.asText(first)));
      this.budget.check(command);
      await this.flushStdout();
      const result = await this.context.invoke("sh", ["-c", command], {
        signal: this.context.signal, stdin: this.context.stdin,
        stdout: this.context.stdout, stderr: this.context.stderr,
      });
      return numeric(result.exitCode);
    }
    if (name === "fflush") {
      const filename = this.asText(first);
      if (args.length === 0 || filename === "" || filename === "/dev/stdout") {
        await this.flushStdoutBuffer();
        if (filename === "/dev/stdout") return numeric(0);
        let status = 0;
        for (const { file } of this.outputs?.values() ?? []) {
          try {
            if (this.pendingOutput?.target.file === file) await this.flushNamedOutput();
            else await file.flush();
          }
          catch (error) {
            this.context.signal.throwIfAborted();
            if (!(error instanceof FsError)) throw error;
            this.set("ERRNO", string(byteString(error.message)));
            status = -1;
          }
        }
        return numeric(status);
      }
      if (filename === "/dev/stderr") return numeric(0);
      const decoded = textDecoder.decode(latin1Bytes(filename));
      const pipeStatus = this.pipes?.flush(decoded);
      if (pipeStatus !== undefined) return numeric(pipeStatus);
      const path = virtualPath(this.context, decoded);
      const output = this.outputs?.get(path);
      const reader = this.inputs?.get(path);
      if (!output || (reader && output.readerOpenedLater)) {
        const message = reader
          ? `fflush: cannot flush: file \`${filename}' opened for reading, not writing`
          : `fflush: \`${filename}' is not an open file, pipe or co-process`;
        await writeBytes(this.context.stderr, bytes(`awk: warning: ${message}\n`), this.context.signal);
        return numeric(-1);
      }
      try {
        if (this.pendingOutput?.target === output) await this.flushNamedOutput();
        else await output.file.flush();
        return numeric(0);
      }
      catch (error) {
        this.context.signal.throwIfAborted();
        if (!(error instanceof FsError)) throw error;
        this.set("ERRNO", string(byteString(error.message)));
        return numeric(-1);
      }
    }
    if (name === "close") {
      const direction = values[1] === undefined ? undefined : this.asText(values[1]);
      if (direction !== undefined && direction !== "to" && direction !== "from") throw new ProgramError("close: second argument must be 'to' or 'from'");
      const pipeStatus = await this.pipes?.close(textDecoder.decode(latin1Bytes(this.asText(first))), direction);
      if (pipeStatus !== undefined) return numeric(pipeStatus);
      const path = virtualPath(this.context, textDecoder.decode(latin1Bytes(this.asText(first))));
      const reader = this.inputs?.get(path);
      const output = this.outputs?.get(path);
      // GNU Awk closes the most recently opened direction, not both streams.
      if (reader && (!output || output.readerOpenedLater)) {
        this.inputs!.delete(path);
        this.retention.release(shellValueByteLength(path));
        await reader.close();
        return numeric(0);
      }
      if (output) {
        try { await this.closeOutput(output); }
        catch (error) {
          this.context.signal.throwIfAborted();
          if (!(error instanceof FsError)) throw error;
          this.set("ERRNO", string(byteString(error.message)));
          return numeric(-1);
        } finally {
          this.outputs!.delete(path);
          this.retention.release(shellValueByteLength(path));
        }
      }
      return numeric(output ? 0 : -1);
    }
    const amount = number(first);
    const result = name === "int" ? Math.trunc(amount) : name === "sqrt" ? Math.sqrt(amount) : name === "exp" ? Math.exp(amount) : name === "log" ? Math.log(amount) : name === "sin" ? Math.sin(amount) : name === "cos" ? Math.cos(amount) : name === "atan2" ? Math.atan2(amount, number(values[1]!)) : NaN;
    return numeric(result);
  }

  private async closeOutput(target: AwkOutput, discard = false): Promise<void> {
    const { file } = target;
    try {
      if (!discard) {
        if (this.pendingOutput?.target === target) await this.flushNamedOutput();
        else await file.flush();
      }
    } catch (error) {
      await file.release({ discard: true }).catch(() => {});
      throw error;
    }
    await file.release({ discard });
  }

  private outputAllowance(): number {
    const owner = this.context.registerCleanup;
    const budget = owner && filesystemOutputBudgets.get(owner);
    return budget ? budget.remainingBytes?.() ?? 0 : Infinity;
  }

  private async writeOutput(target: AwkOutput, data: Uint8Array, recordEnds?: number[]): Promise<void> {
    for (let offset = 0; offset < data.length;) {
      await this.budget.checkpoint();
      const chunk = data.subarray(offset, offset + 65536);
      const options = recordEnds ? { recordEnds } : {};
      const count = target.position === undefined ? (await target.file.append(chunk, options)).count
        : await target.file.write(target.position, chunk, options);
      if (!count) throw new FsError("EIO", { syscall: "write", message: "descriptor write made no progress" });
      if (target.position !== undefined) target.position += BigInt(count);
      offset += count;
      if (recordEnds) {
        let consumed = 0;
        while (consumed < recordEnds.length && recordEnds[consumed]! <= count) consumed++;
        recordEnds.splice(0, consumed);
        for (let index = 0; index < recordEnds.length; index++) recordEnds[index]! -= count;
      }
    }
    await target.file.flush();
  }

  private async flushNamedOutput(): Promise<void> {
    const pending = this.pendingOutput;
    if (!pending) return;
    this.pendingOutput = undefined;
    try {
      const data = new Uint8Array(pending.length);
      const ends: number[] = [];
      let offset = 0;
      for (const chunk of pending.chunks) {
        data.set(chunk, offset);
        offset += chunk.length;
        ends.push(offset);
      }
      await this.writeOutput(pending.target, data, ends);
    } finally { this.retention.release(pending.retained); }
  }

  private async outputRecord(target: AwkOutput, data: Uint8Array): Promise<void> {
    const pending = this.pendingOutput;
    // Drain before the next record can exceed its allowance. Opaque budgets and
    // staged handles retain their per-record admission/publication contract.
    if (pending && (pending.target !== target || data.length === 0 || pending.length + data.length > Math.min(65536, this.budget.maxBufferBytes)
      || pending.length + data.length > this.outputAllowance()
      || 2 * data.length + 16 > this.retention.capacity - this.retention.retainedBytes)) await this.flushNamedOutput();
    if (!target.buffered || data.length === 0 || data.length > Math.min(65536, this.budget.maxBufferBytes)
      || data.length > this.outputAllowance()
      || 2 * data.length + 16 > this.retention.capacity - this.retention.retainedBytes) {
      await this.writeOutput(target, data);
      return;
    }
    // Account both the owned records and their drain buffer, plus boundaries.
    const retained = 2 * data.length + 16;
    this.retention.admit(0, retained);
    const batch = this.pendingOutput ??= { target, chunks: [], length: 0, retained: 0 };
    batch.chunks.push(data);
    batch.length += data.length;
    batch.retained += retained;
  }

  private recordChecks = 0;
  private stdoutBuffer = "";

  private readonly flushStdout = (): void | Promise<void> => {
    if (this.pendingOutput) return this.flushNamedOutput().then(() => this.flushStdoutBuffer());
    return this.flushStdoutBuffer();
  };

  private flushStdoutBuffer(): void | Promise<void> {
    if (this.stdoutBuffer.length === 0) return undefined;
    const chunk = this.stdoutBuffer;
    this.stdoutBuffer = "";
    try {
      const pending = write(this.context, chunk);
      if (!isSyncResolved(pending)) return pending.finally(() => this.retention.release(chunk.length));
    } catch (error) {
      this.retention.release(chunk.length);
      throw error;
    }
    this.retention.release(chunk.length);
  }

  private appendStdout(output: string): void | Promise<void> {
    const threshold = Math.min(16384, this.budget.maxBufferBytes);
    if (this.stdoutBuffer.length > 0 && (output.length > threshold - this.stdoutBuffer.length
      || output.length > this.retention.capacity - this.retention.retainedBytes)) {
      const pending = this.flushStdout();
      if (pending) return pending.then(() => this.appendStdout(output));
    }
    this.stdoutBuffer = this.retention.replace(0, output.length, () => this.stdoutBuffer + output);
    if (this.stdoutBuffer.length >= threshold) return this.flushStdout();
  }

  private executeSync(statement: Statement): void | Promise<void> {
    if (!this.inspection) {
      const count = ++this.recordChecks;
      const p = (count <= 2 || (count & 31) === 0)
        ? this.budget.checkpointSync()
        : undefined;
      if (!p) {
        return this.executeSyncBody(statement);
      } else return this.executeAfterCheckpoint(p, statement);
    }
    return this.execute(statement);
  }

  private tryFastExpressionStatement(expr: Expression): boolean {
    if (this.frames.length !== 0) return false;
    if (expr.kind === "unary" && (expr.operator === "++" || expr.operator === "--") && expr.operand.kind === "variable") {
      const name = expr.operand.name;
      if (name !== "NF" && name !== "NR" && name !== "FNR" && name !== "FS" && name !== "FIELDWIDTHS" && name !== "FPAT" && name !== "RS" && name !== "CONVFMT") {
        this.budget.step();
        const existing = this.variables.get(name);
        if (existing === undefined || !(existing instanceof AwkArray)) {
          const prevNum = existing !== undefined ? (existing.kind === "number" ? existing.number : number(existing)) : 0;
          const rawNext = prevNum + (expr.operator === "++" ? 1 : -1);
          const next = (rawNext | 0) === rawNext && (rawNext !== 0 || 1 / rawNext > 0) ? (rawNext | 0) : rawNext;
          this.retention.admit(textSize(existing), 0);
          const box = numeric(next);
          this.variables.set(name, box);
          return true;
        }
      }
      return false;
    }
    if (
      expr.kind === "binary" &&
      (expr.operator === "+=" || expr.operator === "-=" || expr.operator === "*=" || expr.operator === "/=") &&
      expr.left.kind === "variable"
    ) {
      const name = expr.left.name;
      if (name !== "NF" && name !== "NR" && name !== "FNR" && name !== "FS" && name !== "FIELDWIDTHS" && name !== "FPAT" && name !== "RS" && name !== "CONVFMT") {
        const right = expr.right;
        let rightNum: number | undefined;
        if (right.kind === "field" && right.index.kind === "number") {
          this.budget.step(3);
          const idx = Math.trunc(right.index.value);
          if (idx > 0 && idx <= (this.budget.options.maxFields ?? Infinity)) {
            rightNum = this.getFieldNumber(idx);
          }
        } else if (right.kind === "number") {
          this.budget.step(2);
          rightNum = right.value;
        }
        if (rightNum !== undefined) {
          const existing = this.variables.get(name);
          if (existing === undefined || !(existing instanceof AwkArray)) {
            const prevNum = existing !== undefined ? (existing.kind === "number" ? existing.number : number(existing)) : 0;
            const rawNext = expr.operator === "+=" && Number.isFinite(prevNum) && Number.isFinite(rightNum)
              ? prevNum + rightNum
              : arithmetic(expr.operator[0]!, prevNum, rightNum);
            const next = (rawNext | 0) === rawNext && (rawNext !== 0 || 1 / rawNext > 0) ? (rawNext | 0) : rawNext;
            this.retention.admit(textSize(existing), 0);
            const box = numeric(next);
            this.variables.set(name, box);
            return true;
          }
        }
      }
    }
    return false;
  }

  private executeSyncBody(statement: Statement): void | Promise<void> {
    if (statement.kind === "expression") {
      this.budget.step();
      if (!this.inspection && this.tryFastExpressionStatement(statement.expression)) return undefined;
      const val = this.evaluate(statement.expression);
      return val instanceof Promise ? this.ignorePromiseValue(val) : undefined;
    }
    if (statement.kind === "block") {
      this.budget.step();
      for (let i = 0; i < statement.body.length; i++) {
        const child = statement.body[i]!;
        let res: void | Promise<void>;
        if (child.kind === "expression" && !this.inspection) {
          this.budget.step();
          if (this.tryFastExpressionStatement(child.expression)) continue;
          const val = this.evaluate(child.expression);
          res = val instanceof Promise ? this.ignorePromiseValue(val) : undefined;
        } else {
          res = this.executeSync(child);
        }
        if (res instanceof Promise) {
          return this.executeBlockRemainder(statement.body, i + 1, res);
        }
      }
      return undefined;
    }
    if (statement.kind === "if") {
      this.budget.step();
      const cond = this.scalarExpression(statement.condition);
      if (!(cond instanceof Promise)) {
        const branch = truth(cond) ? statement.yes : statement.no;
        return branch ? this.executeSync(branch) : undefined;
      }
      return this.executeIfAsync(statement, cond);
    }
    if (statement.kind === "print" && !statement.redirect && !statement.formatted) {
      this.budget.step();
      const args = statement.args;
      const ors = args.length === 0 ? this.varText("ORS") : "";
      if (args.length === 0) {
        const output = this.budget.check(this.record + ors);
        return this.appendStdout(output);
      }
      const parts: string[] = [];
      for (let i = 0; i < args.length; i++) {
        const v = this.scalarExpression(args[i]!);
        if (v instanceof Promise) return this.executePrintRemainder(args, i, v, parts);
        parts.push(text(v, this.varText("OFMT"), this.budget));
      }
      const output = this.join(parts, this.varText("OFS"), this.varText("ORS"));
      return this.appendStdout(output);
    }
    return this.execute(statement);
  }

  private async executePrintRemainder(args: readonly Expression[], index: number, pending: Promise<Scalar>, parts: string[]): Promise<void> {
    parts.push(text(await pending, this.varText("OFMT"), this.budget));
    for (let i = index + 1; i < args.length; i++) {
      parts.push(text(await this.scalarExpression(args[i]!), this.varText("OFMT"), this.budget));
    }
    await this.appendStdout(this.join(parts, this.varText("OFS"), this.varText("ORS")));
  }

  private async ignorePromiseValue(promise: Promise<unknown>): Promise<void> {
    await promise;
  }

  private async executeIfAsync(statement: Extract<Statement, { kind: "if" }>, condPromise: Promise<Scalar>): Promise<void> {
    const resolved = await condPromise;
    const branch = truth(resolved) ? statement.yes : statement.no;
    if (branch) {
      const res = this.executeSync(branch);
      if (res instanceof Promise) await res;
    }
  }

  private async executeAfterCheckpoint(checkpoint: Promise<void>, statement: Statement): Promise<void> {
    await checkpoint;
    const res = this.executeSyncBody(statement);
    if (res instanceof Promise) await res;
  }

  private async executeBlockRemainder(body: readonly Statement[], startIndex: number, current: Promise<void>): Promise<void> {
    await current;
    for (let i = startIndex; i < body.length; i++) {
      const res = this.executeSync(body[i]!);
      if (res instanceof Promise) await res;
    }
  }

  private async execute(statement: Statement): Promise<void> {
    this.budget.step();
    if (this.inspection) {
      this.syncSpecialVars();
      await this.inspection.observe(statement, this.phase, this.variables, this.frames.at(-1), this.frames.length);
    }
    const p = this.budget.checkpointSync();
    if (p) await p;
    switch (statement.kind) {
      case "block": for (const child of statement.body) await this.execute(child); return;
      case "expression": await this.evaluate(statement.expression); return;
      case "print": {
        const values: Scalar[] = [];
        const parts: string[] = [];
        for (const argument of statement.args) {
          const value = await this.scalarExpression(argument);
          if (statement.formatted) values.push(value);
          else parts.push(text(value, this.varText("OFMT"), this.budget));
        }
        const output = statement.formatted
          ? this.budget.check(formatted(this.asText(values[0]!), values.slice(1), value => this.asText(value), this.budget))
          : this.join(parts.length ? parts : [this.record], parts.length ? this.varText("OFS") : "", this.varText("ORS"));
        if (!statement.redirect) {
          await this.appendStdout(output);
          return;
        }
        const destination = textDecoder.decode(latin1Bytes(this.asText(await this.scalarExpression(statement.redirect.destination))));
        if (statement.redirect.pipe) {
          await this.flushStdout();
          await (this.pipes ??= new AwkPipes(this.context, this.budget, this.retention, this.flushStdout)).write(destination, output, statement.redirect.coprocess);
          return;
        }
        if (destination === "/dev/stdout") {
          await this.appendStdout(output);
          return;
        }
        if (this.stdoutBuffer.length > 0) await this.flushStdout();
        if (destination === "/dev/stderr") { await this.flushNamedOutput(); this.context.signal.throwIfAborted(); await writeBytes(this.context.stderr, bytes(output), this.context.signal); return; }
        const path = virtualPath(this.context, destination);
        const outputs = this.outputs ??= new Map<string, AwkOutput>();
        let target = outputs.get(path);
        if (!target) {
          if (outputs.size >= (this.budget.options.maxGetlineFiles ?? Infinity)) throw new ProgramError("awk output open-file limit exceeded");
          const name = this.retainName(path);
          try {
            const flag = statement.redirect.append ? "a" : "w";
            const { fs, signal, registerCleanup } = this.context;
            const file = await openCommandFile({ fs, signal, ...(registerCleanup ? { registerCleanup } : {}), descriptorCleanup: "caller" }, name,
              { access: "write", flag, writeOperation: flag === "a" ? "append" : "write" });
            target = { file, position: statement.redirect.append ? undefined : 0n, readerOpenedLater: false, buffered: false };
            try {
              const budget = registerCleanup && filesystemOutputBudgets.get(registerCleanup);
              const routed = (fs as typeof fs & { [budgetedFileOutput]?: (path: string) => boolean })[budgetedFileOutput]?.(path);
              if (file.attr.type === "file" && !routed && (!budget || budget.remainingBytes)) {
                const info = await file.fileInfo();
                target.buffered = info !== undefined && info.publication === undefined;
              }
            } catch (error) { await file.release({ discard: true }).catch(() => {}); throw error; }
            outputs.set(name, target);
          } catch (error) { this.retention.release(shellValueByteLength(name)); throw error; }
        }
        await this.outputRecord(target, bytes(output));
        return;
      }
      case "if": {
        const branch = truth(await this.scalarExpression(statement.condition)) ? statement.yes : statement.no;
        if (branch) await this.execute(branch); return;
      }
      case "flow": {
        if ((statement.flow === "next" || statement.flow === "nextfile") && this.phase !== "record" && !(statement.flow === "nextfile" && this.phase === "BEGINFILE")) throw new ProgramError(`${statement.flow} is not allowed in ${this.phase}`);
        throw new Flow(statement.flow, statement.value ? await this.scalarExpression(statement.value) : unset);
      }
      case "delete": {
        const target = statement.target;
        const array = target.kind === "array" && target.parent ? await this.arrayExpression(target.parent) : this.array(target.name);
        if (array === this.functab) throw new ProgramError("cannot delete from FUNCTAB");
        if (array === this.symtab) throw new ProgramError("cannot delete from SYMTAB");
        if (target.kind === "variable") this.clearArray(array);
        else {
          const key = await this.key(target.indexes);
          const value = this.arrayValue(array, key);
          if (array.entries.delete(key)) {
            if (value instanceof AwkArray) this.releaseArray(value);
            const size = key.length + textSize(value);
            this.retention.release(size); this.arrays.get(array)!.bytes -= size; this.entries--;
          }
        }
        return;
      }
      case "switch": {
        const value = await this.scalarExpression(statement.value);
        let selected = -1, fallback = -1;
        for (let index = 0; index < statement.cases.length; index++) {
          const label = statement.cases[index]!.value;
          if (!label) { fallback = index; continue; }
          const matches = label.kind === "regex"
            ? (await this.pattern(label).find(this.asText(value), this.budget)) !== undefined
            : compare(value, await this.scalarExpression(label), this.varText("CONVFMT"), this.budget, this.ignoreCase) === 0;
          if (matches) { selected = index; break; }
        }
        if (selected < 0) selected = fallback;
        if (selected < 0) return;
        try { for (; selected < statement.cases.length; selected++) for (const child of statement.cases[selected]!.body) await this.execute(child); }
        catch (error) { if (!(error instanceof Flow && error.kind === "break")) throw error; }
        return;
      }
      case "foreach": {
        const array = await this.arrayExpression(statement.array);
        const procinfo = this.variables.get("PROCINFO");
        const order = !this.program.compatibility && procinfo instanceof AwkArray ? this.asText(scalar(procinfo.entries.get("sorted_in") ?? unset)) : "";
        const keys = await this.sortKeys(array, order);
        let retained = 0;
        try {
          // Keep the iteration snapshot charged while an action can suspend.
          for (const key of keys) { this.retention.admit(0, key.length); retained += key.length; }
          for (const key of keys) {
            this.budget.step(); if (!array.entries.has(key)) continue;
            this.set(statement.variable, string(key));
            try {
              const res = this.executeSync(statement.body);
              if (res instanceof Promise) await res;
            }
            catch (error) { if (error instanceof Flow && error.kind === "break") break; if (!(error instanceof Flow && error.kind === "continue")) throw error; }
          }
        } finally { this.retention.release(retained); }
        return;
      }
      case "while": case "do": case "for": {
        if (statement.kind === "for" && statement.initial) {
          const initial = this.evaluate(statement.initial);
          if (initial instanceof Promise) await initial;
        }
        let first = true;
        while (true) {
          this.budget.step();
          if (!(statement.kind === "do" && first) && statement.condition) {
            const condition = this.scalarExpression(statement.condition);
            if (!truth(condition instanceof Promise ? await condition : condition)) break;
          }
          first = false;
          try {
            const body = this.executeSync(statement.body);
            if (body instanceof Promise) await body;
          }
          catch (error) { if (error instanceof Flow && error.kind === "break") break; if (!(error instanceof Flow && error.kind === "continue")) throw error; }
          if (statement.kind === "for" && statement.update) {
            const update = this.evaluate(statement.update);
            if (update instanceof Promise) await update;
          }
        }
        return;
      }
    }
  }

  private assignment(assignment: string): void {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/u.exec(assignment);
    if (!match) throw new ProgramError(`invalid assignment '${assignment}'`);
    this.set(match[1]!, inputValue(decodeString(match[2]!)));
  }
  private exit(flow: Flow): void {
    if (flow.value.kind !== "unset") {
      const status = Math.trunc(number(flow.value));
      if (!Number.isFinite(status)) throw new ProgramError("invalid exit status");
      this.status = (status % 256 + 256) % 256;
    }
  }

  private finishSyncCleanup(status: number): number {
    this.releaseStore(this.variables);
    this.functab = undefined;
    this.retention.release(this.recordLength + this.fieldBytes);
    this.record = "";
    if (this.rawFields.length > 0) this.rawFields.length = 0;
    this.lazyFields.length = 0;
    this.fieldCount = 0; this.fieldsMaterialized = true; this.fieldBytes = 0;
    this.sliceBox.source = "";
    this.recordValue = unset;
    const signal = this.context.signal;
    (this as unknown as { context: CommandContext }).context = RELEASED_AWK_CONTEXT;
    (this.budget as unknown as { context: CommandContext; signal: AbortSignal }).context = RELEASED_AWK_CONTEXT;
    (this.budget as unknown as { context: CommandContext; signal: AbortSignal }).signal = RELEASED_AWK_SIGNAL;
    (this.retention as unknown as { signal: AbortSignal }).signal = RELEASED_AWK_SIGNAL;
    signal.throwIfAborted();
    return status;
  }

  runSyncOrAsync(): number | Promise<number> {
    if (!this.inspection && this.program.begin.length === 0 && this.program.beginFile.length === 0 && this.program.endFile.length === 0) {
      try {
        const progRes = this.tryRunProgramSync();
        if (typeof progRes === "number") {
          if (!this.inputs || this.inputs.size === 0) {
            if (!this.outputs || this.outputs.size === 0) {
              if (this.mainReader) {
                const pendingClose = this.mainReader.closeSyncOrAsync();
                this.mainReader = undefined;
                if (pendingClose) {
                  return this.finishRunAfterSyncProgram(progRes, pendingClose);
                }
              }
              if (this.stdoutBuffer.length > 0) {
                const flushPending = this.flushStdout();
                if (flushPending) {
                  return this.finishRunAfterFlush(progRes, flushPending);
                }
              }
              if (this.inspection) this.syncSpecialVars();
              else {
                this.nrDirty = false;
                this.fnrDirty = false;
                this.nfDirty = false;
              }
              return this.finishSyncCleanup(progRes);
            }
          }
          return this.finishRunAfterSyncProgram(progRes, undefined);
        }
        return this.finishRunFromPromise(progRes);
      } catch (error) {
        return this.finishRunFromPromise(Promise.reject(error));
      }
    }
    return this.run();
  }

  private async finishRunAfterFlush(status: number, flushPending: Promise<void>): Promise<number> {
    let failed = false;
    let failure: unknown;
    try {
      await flushPending;
      this.syncSpecialVars();
    } catch (error) {
      failed = true;
      failure = error;
    }
    const res = this.finishSyncCleanup(status);
    if (failed) throw failure;
    return res;
  }

  private async finishRunAfterSyncProgram(status: number, pendingClose: Promise<void> | undefined): Promise<number> {
    return this.finishRunFromPromise(
      pendingClose ? pendingClose.then(() => status) : Promise.resolve(status),
    );
  }

  private async finishRunFromPromise(programPromise: Promise<number>): Promise<number> {
    let status = 0, failed = false;
    let failure: unknown;
    try {
      status = await programPromise;
      await this.flushStdout();
      this.syncSpecialVars();
      await this.inspection?.publish(this.variables);
    }
    catch (error) { failed = true; failure = error; }
    if (this.pendingOutput) {
      if (this.context.signal.aborted) {
        this.retention.release(this.pendingOutput.retained);
        this.pendingOutput = undefined;
      } else {
        try { await this.flushNamedOutput(); }
        catch (error) { if (!failed) { failed = true; failure = error; } }
      }
    }
    try { await this.pipes?.closeAll(failed); }
    catch (error) { if (!failed) { failed = true; failure = error; } }
    if (this.stdoutBuffer.length > 0) {
      try { await this.flushStdout(); }
      catch (error) { if (!failed) { failed = true; failure = error; } }
    }
    let cleanup: PromiseSettledResult<void>[] | undefined;
    if (this.mainReader && (!this.inputs || this.inputs.size === 0)) {
      const pendingClose = this.mainReader.closeSyncOrAsync();
      this.mainReader = undefined;
      if (pendingClose) {
        try { await pendingClose; }
        catch (error) { if (!failed) { failed = true; failure = error; } }
      }
    } else if (this.mainReader || (this.inputs && this.inputs.size > 0)) {
      const readers = [...this.mainReader ? [this.mainReader] : [], ...this.inputs ? this.inputs.values() : []];
      this.mainReader = undefined;
      if (this.inputs) {
        for (const name of this.inputs.keys()) this.retention.release(shellValueByteLength(name));
        this.inputs.clear();
      }
      cleanup = await Promise.allSettled(readers.map(async reader => { await reader.close(); }));
    }
    if (this.outputs && this.outputs.size > 0) {
      const outputs = [...this.outputs.values()];
      for (const name of this.outputs.keys()) this.retention.release(shellValueByteLength(name));
      this.outputs.clear();
      const closed = await Promise.allSettled(outputs.map(target => this.closeOutput(target, failed)));
      (cleanup ??= []).push(...closed);
    }
    const res = this.finishSyncCleanup(status);
    if (failed) throw failure;
    if (cleanup) for (const result of cleanup) if (result.status === "rejected") throw result.reason;
    return res;
  }

  async run(): Promise<number> {
    return this.finishRunFromPromise(this.runProgram());
  }

  private tryRunProgramSync(): number | Promise<number> {
    this.phase = "record";
    let ranges: Set<number> | undefined;
    if (this.program.rules.length || this.program.end.length) {
      if (!this.mainReader) {
        this.tryOpenNextMainReaderSync();
      }
      while (true) {
        this.budget.step();
        if (this.mainReader && this.mainReader.readSliceSync(this.varText("RS"), this.sliceBox)) {
          if (!this.program.compatibility) this.set("RT", string(this.mainReader.terminator));
          this.incrementCounter("NR");
          this.incrementCounter("FNR");
          const setRecPromise = this.setRecordSliceSync(this.sliceBox.source, this.sliceBox.start, this.sliceBox.end);
          if (setRecPromise instanceof Promise) {
            return this.continueProgramAsyncAfterRecord(setRecPromise, ranges, 0);
          }
        } else if (this.mainReader && this.mainReader.isEnded && this.argument >= number(this.getScalar("ARGC"))) {
          const closePending = this.mainReader.closeSyncOrAsync();
          this.mainReader = undefined;
          if (closePending) {
            return closePending.then(() => this.runEndPhaseSyncOrAsync(0));
          }
          break;
        } else {
          return this.continueProgramSlowAsync(ranges);
        }
        try {
          for (let index = 0; index < this.program.rules.length; index++) {
            const rule = this.program.rules[index]!;
            let selected = !rule.pattern || (ranges !== undefined && ranges.has(index));
            if (!selected) {
              const patVal = this.scalarExpression(rule.pattern!);
              if (patVal instanceof Promise) {
                return this.continueProgramAsyncAtRule(patVal, ranges, index, "pattern");
              }
              selected = truth(patVal);
            }
            if (!selected) continue;
            if (rule.end) {
              const endVal = this.scalarExpression(rule.end);
              if (endVal instanceof Promise) {
                return this.continueProgramAsyncAtRule(endVal, ranges, index, "end");
              }
              if (truth(endVal)) ranges?.delete(index);
              else (ranges ??= new Set<number>()).add(index);
            }
            const execRes = this.executeSync(rule.action);
            if (execRes instanceof Promise) {
              return this.continueProgramAsyncAtRule(execRes, ranges, index, "action");
            }
          }
        } catch (error) {
          if (!(error instanceof Flow)) throw error;
          if (error.kind === "exit") { this.exit(error); break; }
          if (error.kind === "nextfile") {
            const closePending = this.mainReader?.closeSyncOrAsync();
            this.mainReader = undefined;
            if (closePending) return closePending.then(() => this.continueProgramSlowAsync(ranges));
          } else if (error.kind !== "next") throw error;
        }
      }
    }
    return this.runEndPhaseSyncOrAsync(0);
  }

  private runEndPhaseSyncOrAsync(startIdx: number): number | Promise<number> {
    if (this.mainReader && !hasMainGetline(this.program.end) && ![...this.program.functions.values()].some(hasMainGetline)) {
      // Release buffered input now, but await host cleanup alongside named readers.
      void this.mainReader.close().catch(() => undefined);
    }
    this.phase = "END";
    try {
      for (let i = startIdx; i < this.program.end.length; i++) {
        const endRes = this.executeSync(this.program.end[i]!);
        if (endRes instanceof Promise) {
          return this.continueEndPhaseAsync(endRes, i + 1);
        }
      }
    } catch (error) {
      if (error instanceof Flow && error.kind === "exit") this.exit(error);
      else throw error;
    }
    return this.status;
  }

  private async continueEndPhaseAsync(pending: Promise<void>, nextIdx: number): Promise<number> {
    try {
      await pending;
      for (let i = nextIdx; i < this.program.end.length; i++) {
        await this.execute(this.program.end[i]!);
      }
    } catch (error) {
      if (error instanceof Flow && error.kind === "exit") this.exit(error);
      else throw error;
    }
    return this.status;
  }

  private async continueProgramAsyncAfterRecord(pending: Promise<void>, ranges: Set<number> | undefined, startRule: number): Promise<number> {
    await pending;
    return this.continueProgramAsyncRulesAndLoop(ranges, startRule);
  }

  private async continueProgramAsyncAtRule(pending: Promise<unknown>, ranges: Set<number> | undefined, ruleIdx: number, step: "pattern" | "end" | "action"): Promise<number> {
    const rule = this.program.rules[ruleIdx]!;
    try {
      if (step === "pattern") {
        if (truth((await pending) as Scalar)) {
          if (rule.end) {
            const endVal = this.scalarExpression(rule.end);
            if (truth(endVal instanceof Promise ? await endVal : endVal)) ranges?.delete(ruleIdx);
            else (ranges ??= new Set<number>()).add(ruleIdx);
          }
          const execRes = this.executeSync(rule.action);
          if (execRes instanceof Promise) await execRes;
        }
      } else if (step === "end") {
        if (truth((await pending) as Scalar)) ranges?.delete(ruleIdx);
        else (ranges ??= new Set<number>()).add(ruleIdx);
        const execRes = this.executeSync(rule.action);
        if (execRes instanceof Promise) await execRes;
      } else {
        await pending;
      }
    } catch (error) {
      if (!(error instanceof Flow)) throw error;
      if (error.kind === "exit") { this.exit(error); return this.runEndPhaseSyncOrAsync(0); }
      if (error.kind === "nextfile") { await this.mainReader?.close(); this.mainReader = undefined; return this.continueProgramSlowAsync(ranges); }
      if (error.kind !== "next") throw error;
      return this.continueProgramSlowAsync(ranges);
    }
    return this.continueProgramAsyncRulesAndLoop(ranges, ruleIdx + 1);
  }

  private async continueProgramAsyncRulesAndLoop(ranges: Set<number> | undefined, startRule: number): Promise<number> {
    try {
      for (let index = startRule; index < this.program.rules.length; index++) {
        const rule = this.program.rules[index]!;
        let selected = !rule.pattern || (ranges !== undefined && ranges.has(index));
        if (!selected) {
          const patVal = this.scalarExpression(rule.pattern!);
          selected = truth(patVal instanceof Promise ? await patVal : patVal);
        }
        if (!selected) continue;
        if (rule.end) {
          const endVal = this.scalarExpression(rule.end);
          if (truth(endVal instanceof Promise ? await endVal : endVal)) ranges?.delete(index);
          else (ranges ??= new Set<number>()).add(index);
        }
        const execRes = this.executeSync(rule.action);
        if (execRes instanceof Promise) await execRes;
      }
    } catch (error) {
      if (!(error instanceof Flow)) throw error;
      if (error.kind === "exit") { this.exit(error); return this.runEndPhaseSyncOrAsync(0); }
      if (error.kind === "nextfile") { await this.mainReader?.close(); this.mainReader = undefined; }
      else if (error.kind !== "next") throw error;
    }
    return this.continueProgramSlowAsync(ranges);
  }

  private async continueProgramSlowAsync(ranges: Set<number> | undefined): Promise<number> {
    while (true) {
      this.budget.step();
      if (this.mainReader && this.mainReader.readSliceSync(this.varText("RS"), this.sliceBox)) {
        if (!this.program.compatibility) this.set("RT", string(this.mainReader.terminator));
        this.incrementCounter("NR");
        this.incrementCounter("FNR");
        const setRecPromise = this.setRecordSliceSync(this.sliceBox.source, this.sliceBox.start, this.sliceBox.end);
        if (setRecPromise instanceof Promise) await setRecPromise;
      } else if (this.mainReader && this.mainReader.isEnded && this.argument >= number(this.getScalar("ARGC"))) {
        void this.mainReader.close();
        this.mainReader = undefined;
        break;
      } else {
        const recOrPromise = this.readMainRecordSync();
        const record = recOrPromise instanceof Promise ? await recOrPromise : recOrPromise;
        if (record === undefined) break;
        const setRecPromise = this.setRecordSync(record);
        if (setRecPromise instanceof Promise) await setRecPromise;
      }
      try {
        for (let index = 0; index < this.program.rules.length; index++) {
          const rule = this.program.rules[index]!;
          let selected = !rule.pattern || (ranges !== undefined && ranges.has(index));
          if (!selected) {
            const patVal = this.scalarExpression(rule.pattern!);
            selected = truth(patVal instanceof Promise ? await patVal : patVal);
          }
          if (!selected) continue;
          if (rule.end) {
            const endVal = this.scalarExpression(rule.end);
            if (truth(endVal instanceof Promise ? await endVal : endVal)) ranges?.delete(index);
            else (ranges ??= new Set<number>()).add(index);
          }
          const execRes = this.executeSync(rule.action);
          if (execRes instanceof Promise) await execRes;
        }
      } catch (error) {
        if (!(error instanceof Flow)) throw error;
        if (error.kind === "exit") { this.exit(error); break; }
        if (error.kind === "nextfile") { await this.mainReader?.close(); this.mainReader = undefined; }
        else if (error.kind !== "next") throw error;
      }
    }
    return this.runEndPhaseSyncOrAsync(0);
  }

  private async readMainRecord(): Promise<string | undefined> {
    const syncRes = this.readMainRecordSync();
    return syncRes instanceof Promise ? await syncRes : syncRes;
  }

  private incrementCounter(name: string): void {
    if (this.store(name) === this.variables) {
      const value = scalar(this.variables.get(name) ?? unset);
      const size = textSize(value);
      if (size) {
        this.retention.release(size);
        this.variables.set(name, SCALAR_ZERO);
      }
      if (name === "NR") {
        this.nrCount = BigInt.asIntN(64, this.nrCount + 1n);
        this.nrDirty = true;
      } else {
        this.fnrCount = BigInt.asIntN(64, this.fnrCount + 1n);
        this.fnrDirty = true;
      }
      return;
    }
    this.set(name, numeric(number(this.getScalar(name)) + 1));
  }

  private readMainRecordSync(): string | undefined | Promise<string | undefined> {
    if (this.mainReader) {
      this.budget.step();
      const record = this.mainReader.readSync(this.varText("RS"), this.ignoreCase);
      if (typeof record === "string") {
        if (!this.program.compatibility) this.set("RT", string(this.mainReader.terminator));
        this.incrementCounter("NR");
        this.incrementCounter("FNR");
        return record;
      }
      if (record instanceof Promise) {
        return this.readMainRecordAfterPromise(record);
      }
      return this.readMainRecordSlowAfterEof();
    }
    return this.readMainRecordSlow();
  }

  private async readMainRecordAfterPromise(recordPromise: Promise<string | undefined>): Promise<string | undefined> {
    const resolved = await recordPromise;
    if (resolved !== undefined) {
      if (!this.program.compatibility) this.set("RT", string(this.mainReader!.terminator));
      this.incrementCounter("NR");
      this.incrementCounter("FNR");
      return resolved;
    }
    return this.readMainRecordSlowAfterEof();
  }

  private async finishMainFile(): Promise<void> {
    const reader = this.mainReader;
    if (!reader) return;
    this.mainReader = undefined;
    await reader.close();
    const phase = this.phase;
    this.phase = "ENDFILE";
    try { for (const statement of this.program.endFile) await this.execute(statement); }
    finally { this.phase = phase; }
  }

  private async readMainRecordSlowAfterEof(): Promise<string | undefined> {
    await this.finishMainFile();
    return this.readMainRecordSlow();
  }

  private async readMainRecordSlow(): Promise<string | undefined> {
    while (true) {
      this.budget.step();
      if (!this.mainReader) {
        let file: string | undefined;
        while (this.argument < number(this.getScalar("ARGC"))) {
          this.budget.step();
          if (this.argument > (this.budget.options.maxArguments ?? Infinity)) throw new ProgramError("argument count limit exceeded");
          const pending = this.budget.checkpointSync();
          if (pending) await pending;
          const index = this.argument++;
          const next = this.asText(scalar(this.array("ARGV").entries.get(String(index)) ?? unset));
          if (!next) continue;
          if (this.operandAssignments && isOperandAssignment(next)) { if (!next.startsWith("FNR=")) this.assignment(next); continue; }
          file = next;
          this.sawFile = true;
          if (!this.program.compatibility) this.set("ARGIND", numeric(index));
          break;
        }
        if (file === undefined && !this.sawFile && !this.defaultUsed) { file = "-"; this.defaultUsed = true; }
        if (file === undefined) return undefined;
        this.set("FILENAME", string(file));
        if (this.sawFile) this.set("FNR", SCALAR_ZERO);
        this.mainReader = new Reader(mainInput(this.context, decodeBytes(encodeBytes(file, "latin1"), "utf8")), this.budget, this.retention, this.flushStdout);
        if (this.program.beginFile.length) {
          await this.setRecord("");
          const phase = this.phase;
          this.phase = "BEGINFILE";
          try { for (const statement of this.program.beginFile) await this.execute(statement); }
          catch (error) {
            if (!(error instanceof Flow) || error.kind !== "nextfile") throw error;
            await this.finishMainFile();
            continue;
          } finally { this.phase = phase; }
        }
      }
      const reader = this.mainReader!;
      const record = await reader.read(this.varText("RS"), this.ignoreCase);
      if (record === undefined) { await this.finishMainFile(); continue; }
      if (!this.program.compatibility) this.set("RT", string(reader.terminator));
      this.incrementCounter("NR");
      this.incrementCounter("FNR");
      return record;
    }
  }

  private tryOpenNextMainReaderSync(): boolean {
    const argc = number(this.getScalar("ARGC"));
    const argumentOptions = (this.budget as Budget & { readonly options?: { readonly maxArguments?: number } }).options;
    const maxArgs = argumentOptions?.maxArguments ?? Infinity;
    while (this.argument < argc) {
      this.budget.step();
      if (this.argument > maxArgs) throw new ProgramError("argument count limit exceeded");
      { const cp = this.budget.checkpointSync(); if (cp) { cp.catch(() => {}); return false; } }
      const argIdx = this.argument++;
      const argKey = argIdx < SMALL_ARG_KEYS.length ? SMALL_ARG_KEYS[argIdx]! : String(argIdx);
      const next = this.asText(scalar(this.array("ARGV").entries.get(argKey) ?? unset));
      if (!next) continue;
      if (this.operandAssignments && isOperandAssignment(next)) {
        // FNR operand assignments do not change the input counter in GNU awk.
        if (!next.startsWith("FNR=")) this.assignment(next);
        continue;
      }
      this.sawFile = true;
      if (!this.program.compatibility) this.set("ARGIND", numeric(argIdx));
      this.set("FILENAME", string(next));
      if (this.fnrCount !== 0n || this.fnrDirty || this.variables.get("FNR") !== SCALAR_ZERO) {
        this.set("FNR", SCALAR_ZERO);
      }
      const utf8File = isAsciiText(next) ? next : decodeBytes(encodeBytes(next, "latin1"), "utf8");
      this.mainReader = new Reader(mainInput(this.context, utf8File), this.budget, this.retention, this.flushStdout);
      return true;
    }
    if (!this.sawFile && !this.defaultUsed) {
      this.defaultUsed = true;
      this.set("FILENAME", string("-"));
      this.mainReader = new Reader(input(this.context, "-"), this.budget, this.retention, this.flushStdout);
      return true;
    }
    return false;
  }

  private async runProgram(): Promise<number> {
    try {
      for (const statement of this.program.begin) await this.execute(statement);
      this.phase = "record";
      let ranges: Set<number> | undefined;
      if (this.program.rules.length || this.program.end.length || this.program.beginFile.length || this.program.endFile.length) {
        if (!this.mainReader && !this.program.beginFile.length && !this.program.endFile.length) this.tryOpenNextMainReaderSync();
        while (true) {
          this.budget.step();
          if (this.mainReader && this.mainReader.readSliceSync(this.varText("RS"), this.sliceBox)) {
            if (!this.program.compatibility) this.set("RT", string(this.mainReader.terminator));
            this.incrementCounter("NR");
            this.incrementCounter("FNR");
            const pending = this.setRecordSliceSync(this.sliceBox.source, this.sliceBox.start, this.sliceBox.end);
            if (pending instanceof Promise) await pending;
          } else {
            const pending = this.readMainRecordSync();
            const record = pending instanceof Promise ? await pending : pending;
            if (record === undefined) break;
            const setRecord = this.setRecordSync(record);
            if (setRecord instanceof Promise) await setRecord;
          }
          try {
            for (let index = 0; index < this.program.rules.length; index++) {
              const rule = this.program.rules[index]!;
              let selected = !rule.pattern || (ranges !== undefined && ranges.has(index));
              if (!selected) {
                const pattern = this.scalarExpression(rule.pattern!);
                selected = truth(pattern instanceof Promise ? await pattern : pattern);
              }
              if (!selected) continue;
              if (rule.end) {
                const end = this.scalarExpression(rule.end);
                if (truth(end instanceof Promise ? await end : end)) ranges?.delete(index);
                else (ranges ??= new Set<number>()).add(index);
              }
              const pending = this.executeSync(rule.action);
              if (pending instanceof Promise) await pending;
            }
          } catch (error) {
            if (!(error instanceof Flow)) throw error;
            if (error.kind === "nextfile") await this.finishMainFile();
            else if (error.kind !== "next") throw error;
          }
        }
      }
    } catch (error) {
      if (error instanceof Flow && error.kind === "exit") this.exit(error);
      else throw error;
    }
    return this.runEndPhaseSyncOrAsync(0);
  }
}
