import { utf8ByteLength } from "./bytes.js";
const ONCE_ABORT_OPTIONS = Object.freeze({ once: true });
const defaultPerfNow = performance.now;
import { hasYieldCheckpoint, monotonicNow, runYieldCheckpoint, yieldTurn } from "safe-bash-contracts/yield";
import { Decimal, isNumber, numberText } from "./numbers.js";

export type Json = null | boolean | number | Decimal | string | Json[] | { [key: string]: Json };
export interface JqLimits {
  readonly maxInputBytes: number;
  readonly maxValueBytes: number;
  readonly maxOutputBytes: number;
  readonly maxSourceBytes: number;
  readonly maxDepth: number;
  readonly maxAstDepth: number;
  readonly maxSteps: number;
  readonly maxResults: number;
  readonly maxCollectionSize: number;
}
export interface StructuredCommandsOptions {
  readonly replace?: boolean;
  readonly limits?: Partial<JqLimits>;
}
export const defaultJqLimits: Readonly<JqLimits> = Object.freeze({
  maxInputBytes: Infinity, maxValueBytes: Infinity,
  maxOutputBytes: Infinity, maxSourceBytes: Infinity,
  maxDepth: Infinity, maxAstDepth: Infinity, maxSteps: Infinity,
  maxResults: Infinity, maxCollectionSize: Infinity,
});
export class JqHalt extends Error {
  constructor(readonly exitCode: number, readonly stderr: string) { super("jq halted"); }
}
export class JqError extends Error {
  constructor(message: string, readonly exitCode = 5) { super(message); }
}
export class JqLimitError extends JqError {
  constructor(name: keyof JqLimits) { super(`${name} limit exceeded`); }
}
export interface InputLocation {
  name: string | null;
  line: number;
  complete: boolean;
}
export function resolveJqLimits(options: Partial<JqLimits> = {}): JqLimits {
  const limits = { ...defaultJqLimits, ...options };
  for (const [name, value] of Object.entries(limits)) {
    if ((value !== Infinity && !Number.isSafeInteger(value)) || value < 1) throw new RangeError(`${name} must be a positive safe integer`);
  }
  return Object.freeze(limits);
}
export class Budget {
  readsInput = false;
  readingFilterInput = false;
  writeDiagnostic?: (text: string) => Promise<void>;
  readModuleMetadata?: (name: string) => Promise<Json>;
  private steps = 0;
  private readonly yieldTimes = new Float64Array([monotonicNow()]);
  private lastYieldSteps = 0;
  private readonly unlimitedSteps: boolean;
  private readonly maxStepsSmi: number;
  private aborted = false;
  private pollSignal = false;
  readonly maxInputBytesSmi: number;
  readonly maxValueBytesSmi: number;
  readonly maxOutputBytesSmi: number;
  readonly maxDepthSmi: number;
  readonly maxAstDepthSmi: number;
  readonly maxResultsSmi: number;
  readonly maxCollectionSizeSmi: number;
  readonly unlimitedValueCheck: boolean;
  inputBytes = 0;
  outputBytes = 0;
  results = 0;
  inputLocation: InputLocation = { name: null, line: 0, complete: true };
  constructor(readonly limits: JqLimits, readonly signal: AbortSignal) {
    this.unlimitedSteps = limits.maxSteps === Infinity;
    this.maxStepsSmi = !this.unlimitedSteps && limits.maxSteps <= 0x3fffffff ? (limits.maxSteps | 0) : 0x3fffffff;
    this.maxInputBytesSmi = limits.maxInputBytes <= 0x3fffffff ? (limits.maxInputBytes | 0) : 0x3fffffff;
    this.maxValueBytesSmi = limits.maxValueBytes <= 0x3fffffff ? (limits.maxValueBytes | 0) : 0x3fffffff;
    this.maxOutputBytesSmi = limits.maxOutputBytes <= 0x3fffffff ? (limits.maxOutputBytes | 0) : 0x3fffffff;
    this.maxDepthSmi = limits.maxDepth <= 0x3fffffff ? (limits.maxDepth | 0) : 0x3fffffff;
    this.maxAstDepthSmi = limits.maxAstDepth <= 0x3fffffff ? (limits.maxAstDepth | 0) : 0x3fffffff;
    this.maxResultsSmi = limits.maxResults <= 0x3fffffff ? (limits.maxResults | 0) : 0x3fffffff;
    this.maxCollectionSizeSmi = limits.maxCollectionSize <= 0x3fffffff ? (limits.maxCollectionSize | 0) : 0x3fffffff;
    this.unlimitedValueCheck = limits.maxValueBytes === Infinity && limits.maxDepth === Infinity && limits.maxCollectionSize === Infinity;
    this.bindSignal(signal);
  }
  private readonly onAbortBound = (): void => {
    this.aborted = true;
  };
  private bindSignal(signal: AbortSignal): void {
    this.aborted = Boolean(signal?.aborted);
    this.pollSignal = true;
  }
  resetForRun(signal: AbortSignal): void {
    (this as unknown as { signal: AbortSignal }).signal = signal;
    this.bindSignal(signal);
    this.steps = 0;
    this.lastYieldSteps = 0;
    this.yieldTimes[0] = monotonicNow();
    this.inputBytes = 0;
    this.outputBytes = 0;
    this.results = 0;
    this.inputLocation.name = null;
    this.inputLocation.line = 0;
    this.inputLocation.complete = true;
  }
  resetForSyncFastRun(signal: AbortSignal): void {
    (this as unknown as { signal: AbortSignal }).signal = signal;
    this.bindSignal(signal);
    this.steps = 0;
    this.lastYieldSteps = 0;
    this.yieldTimes[0] = (performance.now !== defaultPerfNow || hasYieldCheckpoint(signal)) ? monotonicNow() : -1;
    this.inputBytes = 0;
    this.outputBytes = 0;
    this.results = 0;
    this.inputLocation.name = null;
    this.inputLocation.line = 0;
    this.inputLocation.complete = true;
  }
  step(count = 1): void {
    if (this.aborted || (this.pollSignal && this.signal.aborted)) {
      this.aborted = true;
      this.signal.throwIfAborted();
    }
    const next = this.steps + count;
    this.steps = next;
    if (!this.unlimitedSteps && next > this.maxStepsSmi && next > this.limits.maxSteps) throw new JqLimitError("maxSteps");
  }
  get currentSteps(): number { return this.steps; }
  restoreSteps(steps: number): void { this.steps = steps; }
  needsYield(checkTime = false): boolean {
    const checkpoint = hasYieldCheckpoint(this.signal);
    if (checkTime || checkpoint) {
      const now = monotonicNow();
      if (this.yieldTimes[0]! < 0) this.yieldTimes[0] = now;
      if (now - this.yieldTimes[0]! >= 25) return true;
      if (checkpoint) return this.steps - this.lastYieldSteps >= 1024;
    }
    return this.steps - this.lastYieldSteps >= 65536;
  }
  ensureFreshWindow(): Promise<void> | undefined {
    const now = monotonicNow();
    if (this.yieldTimes[0]! < 0) this.yieldTimes[0] = now;
    if (now - this.yieldTimes[0]! < 15) {
      runYieldCheckpoint(this.signal);
      return undefined;
    }
    return this.yieldTickSync();
  }
  tickSync(count = 1): Promise<void> | undefined {
    this.step(count);
    // Charged ticks retain their work bound even inside the fast polling window.
    if (this.steps - this.lastYieldSteps >= 65536 || this.needsYield(count === 0)) return this.yieldTickSync();
    return undefined;
  }
  private yieldTickSync(): Promise<void> {
    return yieldTurn(this.signal).then(() => {
      this.signal.throwIfAborted();
      this.yieldTimes[0] = monotonicNow();
      this.lastYieldSteps = this.steps;
    });
  }
  async tick(count = 1): Promise<void> {
    this.step(count);
    if (this.needsYield(true)) await this.yieldTickSync();
  }
  collection(size: number): void {
    if (size > this.maxCollectionSizeSmi && size > this.limits.maxCollectionSize) throw new JqLimitError("maxCollectionSize");
  }
  text(text: string): void {
    if (text.length > this.maxValueBytesSmi || (text.length * 3 > this.maxValueBytesSmi && utf8ByteLength(text) > this.limits.maxValueBytes)) throw new JqLimitError("maxValueBytes");
  }
  checkValue(value: Json): void {
    if (this.unlimitedValueCheck) {
      this.step();
      return;
    }
    this.visitValue(value, 0, 0);
  }
  value(value: Json): number {
    if (this.unlimitedValueCheck && this.unlimitedSteps) {
      this.step();
      return 0;
    }
    return this.visitValue(value, 0, 0);
  }
  private visitValue(current: Json, depth: number, bytes: number): number {
    const startSteps = this.steps;
    this.step();
    if (depth > this.limits.maxDepth) throw new JqLimitError("maxDepth");
    if (current !== null && typeof current === "object" && !(current instanceof Decimal)) {
      const cached = cachedValueMetrics.get(current);
      if (cached !== undefined) {
        this.step(cached.steps - 1);
        if (depth + cached.maxRelDepth > this.limits.maxDepth) throw new JqLimitError("maxDepth");
        this.collection(cached.maxCol);
        const total = bytes + cached.bytes;
        if (total > this.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
        return total;
      }
      if (depth + 1 > this.limits.maxDepth) throw new JqLimitError("maxDepth");
      const startBytes = bytes;
      let maxRelDepth = 1;
      let maxCol = 0;
      if (Array.isArray(current)) {
        maxCol = current.length;
        this.collection(maxCol);
        bytes += 2 + Math.max(0, current.length - 1);
        for (let index = 0; index < current.length; index++) {
          if (bytes > this.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
          const child = current[index]!;
          bytes = this.visitValue(child, depth + 1, bytes);
          if (child !== null && typeof child === "object" && !(child instanceof Decimal)) {
            const cm = cachedValueMetrics.get(child);
            if (cm) {
              if (cm.maxRelDepth + 1 > maxRelDepth) maxRelDepth = cm.maxRelDepth + 1;
              if (cm.maxCol > maxCol) maxCol = cm.maxCol;
            }
          }
        }
      } else {
        const keys = keyOrders.get(current);
        if (keys !== undefined) {
          maxCol = keys.length;
          this.collection(maxCol);
          bytes += 2 + Math.max(0, keys.length - 1);
          for (let index = 0; index < keys.length; index++) {
            const key = keys[index]!;
            this.text(key);
            bytes += scalarJsonByteLength(key, this) + 1;
            if (bytes > this.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
            const child = current[key]!;
            bytes = this.visitValue(child, depth + 1, bytes);
            if (child !== null && typeof child === "object" && !(child instanceof Decimal)) {
              const cm = cachedValueMetrics.get(child);
              if (cm) {
                if (cm.maxRelDepth + 1 > maxRelDepth) maxRelDepth = cm.maxRelDepth + 1;
                if (cm.maxCol > maxCol) maxCol = cm.maxCol;
              }
            }
          }
        } else {
          let count = 0;
          for (const key in current) {
            if (!Object.hasOwn(current, key)) continue;
            this.collection(++count);
            this.text(key);
            bytes += scalarJsonByteLength(key, this) + 1 + (count > 1 ? 1 : 0);
            if (bytes > this.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
            const child = current[key]!;
            bytes = this.visitValue(child, depth + 1, bytes);
            if (child !== null && typeof child === "object" && !(child instanceof Decimal)) {
              const cm = cachedValueMetrics.get(child);
              if (cm) {
                if (cm.maxRelDepth + 1 > maxRelDepth) maxRelDepth = cm.maxRelDepth + 1;
                if (cm.maxCol > maxCol) maxCol = cm.maxCol;
              }
            }
          }
          if (count > maxCol) maxCol = count;
          bytes += 2;
        }
      }
      cachedValueMetrics.set(current, { bytes: bytes - startBytes, maxRelDepth, maxCol, steps: this.steps - startSteps });
    } else {
      if (typeof current === "string") { this.step(current.length); this.text(current); }
      bytes += scalarJsonByteLength(current, this);
    }
    if (bytes > this.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
    return bytes;
  }
}
const keyOrders = new WeakMap<Record<string, Json>, string[]>();
let cachedValueMetrics = new WeakMap<object, { bytes: number; maxRelDepth: number; maxCol: number; steps: number }>();
export function invalidateCachedValueMetrics(target: object): void {
  // Cached ancestors include this subtree. Reset all metrics so shared parents
  // cannot retain stale sizes, depths, or work counts after a nested mutation.
  if (cachedValueMetrics.has(target)) cachedValueMetrics = new WeakMap();
}
export function hasCustomKeyOrder(value: Record<string, Json>): boolean {
  return keyOrders.has(value);
}
export function object(): Record<string, Json> {
  return {} as Record<string, Json>;
}
export function objectKeys(value: Record<string, Json>): string[] { return keyOrders.get(value)?.slice() ?? Object.keys(value); }
export function* objectKeyIterator(value: Record<string, Json>): IterableIterator<string> {
  const keys = keyOrders.get(value);
  if (keys) yield* keys;
  else for (const key in value) if (Object.hasOwn(value, key)) yield key;
}
export function objectSize(value: Record<string, Json>): number { return keyOrders.get(value)?.length ?? Object.keys(value).length; }
export function put(value: Record<string, Json>, key: string, item: Json): void {
  invalidateCachedValueMetrics(value);
  const existing = Object.hasOwn(value, key);
  let keys = keyOrders.get(value);
  if (keys !== undefined) {
    if (!existing) keys.push(key);
  } else if (!existing && key.length > 0) {
    const first = key.charCodeAt(0);
    if (first >= 48 && first <= 57) {
      keys = Object.keys(value);
      keys.push(key);
      keyOrders.set(value, keys);
    }
  }
  if (key === "__proto__") {
    Object.defineProperty(value, "__proto__", { value: item, writable: true, enumerable: true, configurable: true });
  } else {
    value[key] = item;
  }
}
export function remove(value: Record<string, Json>, key: string): void {
  if (!Object.hasOwn(value, key)) return;
  invalidateCachedValueMetrics(value);
  let keys = keyOrders.get(value);
  if (!keys) {
    keys = Object.keys(value);
    keyOrders.set(value, keys);
  }
  delete value[key];
  const index = keys.indexOf(key);
  if (index >= 0) keys.splice(index, 1);
}
export function copyObject(...sources: (Record<string, Json> | null)[]): Record<string, Json> {
  const result = object();
  for (const source of sources) if (source) for (const key of objectKeys(source)) put(result, key, source[key]!);
  return result;
}
export function wellFormed(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(++index);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
}
export function isObject(value: Json): value is Record<string, Json> { return value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Decimal); }
export function truth(value: Json): boolean { return value !== null && value !== false; }
export function scalarJson(value: null | boolean | number | Decimal | string, budget: Budget): string {
  if (value instanceof Decimal) budget.step(Math.ceil(value.text.length / 32));
  return isNumber(value) ? numberText(value) : JSON.stringify(value);
}
function scalarJsonByteLength(value: null | boolean | number | Decimal | string, budget: Budget): number {
  if (value === null || value === true) return 4;
  if (value === false) return 5;
  if (typeof value === "number") {
    return numberText(value).length;
  }
  if (value instanceof Decimal) {
    budget.step(Math.ceil(value.text.length / 32));
    return utf8ByteLength(numberText(value));
  }
  let extra = 2;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code >= 0x80) return utf8ByteLength(JSON.stringify(value));
    if (code === 34 || code === 92 || code === 8 || code === 9 || code === 10 || code === 12 || code === 13) extra++;
    else if (code < 32) extra += 5;
  }
  return value.length + extra;
}
export async function interruptible<Result>(operation: () => PromiseLike<Result>, signal: AbortSignal): Promise<Result> {
  signal.throwIfAborted();
  return new Promise<Result>((resolve, reject) => {
    const aborted = (): void => { signal.removeEventListener("abort", aborted); reject(signal.reason); };
    signal.addEventListener("abort", aborted, { once: true });
    try {
      Promise.resolve(operation()).then(
        result => { signal.removeEventListener("abort", aborted); resolve(result); },
        error => { signal.removeEventListener("abort", aborted); reject(error); },
      );
    } catch (error) { signal.removeEventListener("abort", aborted); reject(error); }
  });
}
