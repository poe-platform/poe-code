import type { Budget } from "../budget.js";
import { arrayIteratorState, isSandboxArrayIterator } from "../array-iterator.js";
import { typedArrayStorage, isNumericTypedArray } from "../typed-array.js";
import { readPropertyDescriptor } from "../accessors.js";
import { getSandboxPropertyDescriptor, getSandboxPrototype, setSandboxPrototype } from "../object-model.js";
import { retainValues } from "../resources.js";
import { createIteratorResult } from "../iterator-result.js";
import { sandboxNumber, type PrimitiveConversionState } from "../string-coercion.js";
import type {PropertyOperationState} from "../property-operation-state.js";
import type { SandboxCallContext, SandboxValue } from "../values.js";

type ArrayIteratorProgress = {
  source: SandboxValue & object;
  index: number;
  phase: "visit" | "length" | "number" | "entry" | "result";
  property: PropertyOperationState;
  raw?: SandboxValue;
  entry?: SandboxValue;
  conversion?: PrimitiveConversionState;
};

export async function nextArrayIterator(value: SandboxValue, budget: Budget, context?: SandboxCallContext): Promise<SandboxValue> {
  if (!isSandboxArrayIterator(value)) throw new TypeError("Array iterator next requires an Array iterator receiver.");
  const state = arrayIteratorState(value);
  const frame = context?.reflectionFrame?.operation === "ArrayIterator.next" ? context.reflectionFrame : undefined;
  const restored = frame?.state as unknown as ArrayIteratorProgress | undefined;
  const source = restored?.source ?? state.source;
  if (source === undefined) return createIteratorResult(undefined, true, budget);
  const progress: ArrayIteratorProgress = restored ?? {source, index: state.index, phase: "visit", property: {phase: "init"}};
  if (frame !== undefined) frame.state = progress as unknown as SandboxValue;
  const index = progress.index;
  const release = retainValues(budget, () => [value, source, progress.raw, progress.entry, progress.conversion?.hook]);
  const read = (key: string) => context?.getProperty !== undefined ? context.getProperty(source, key, context.sourceReference, progress.property)
    : readPropertyDescriptor((isNumericTypedArray(source) ? Object.getOwnPropertyDescriptor(source, key) : undefined)
      ?? getSandboxPropertyDescriptor(source, key, budget) ?? { value: undefined }, source, context);
  try {
    if (progress.phase === "visit") {
      budget.visitNode();
      progress.phase = "length";
    }
    if (progress.phase === "length") {
      progress.raw = isNumericTypedArray(source) ? typedArrayStorage(source, true).length : await read("length");
      progress.property = {phase: "init"};
      progress.phase = "number";
    }
    if (progress.phase === "number") {
      const number = await sandboxNumber(progress.raw, budget, context, false,
        progress.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      const length = Number.isNaN(number) || number <= 0 ? 0 : Math.min(Math.trunc(number), Number.MAX_SAFE_INTEGER);
      delete progress.raw; delete progress.conversion;
      if (index >= length) {
        state.source = undefined;
        return createIteratorResult(undefined, true, budget);
      }
      state.index = index + 1;
      if (state.method === "keys") return createIteratorResult(index, false, budget);
      progress.phase = "entry";
    }
    if (progress.phase === "entry") {
      progress.entry = await read(String(index));
      progress.property = {phase: "init"};
      progress.phase = "result";
    }
    const entry = progress.entry;
    if (state.method === "entries") {
      budget.allocateArrayLength(2);
      const pair = [index, entry];
      const prototype = getSandboxPrototype(pair, budget);
      if (prototype !== null) setSandboxPrototype(pair, prototype, budget);
      return createIteratorResult(pair, false, budget);
    }
    return createIteratorResult(entry, false, budget);
  } finally {
    release();
  }
}
