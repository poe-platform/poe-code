import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "../budget.js";
import {getSandboxPrototype, setSandboxPrototype} from "../object-model.js";
import {defineDataProperty, objectProperties} from "./object-array.js";
import {guestProxyStates} from "../guest-proxy.js";
import {sandboxIsArray} from "../guest-proxy-array.js";
import {sandboxOwnKeys} from "../guest-proxy-own-keys.js";
import {sandboxGetOwnPropertyDescriptor} from "../guest-proxy-descriptor.js";
import {sandboxGetProperty} from "../guest-proxy-get.js";
import {sandboxDeleteProperty} from "../guest-proxy-delete.js";
import {sandboxNumber, sandboxString, type PrimitiveConversionState} from "../string-coercion.js";
import {isNumericTypedArray} from "../typed-array.js";
import {retainValues} from "../resources.js";
import {invokeBuiltinClosure} from "../builtin-call.js";
import type {PropertyOperationState} from "../property-operation-state.js";
import {admitJson, type JsonAdmissionState} from "./json-admission.js";
import {
  allocateProducedSandboxValue, isSandboxClosure, ownEnumerableSandboxKeys,
  type SandboxCallContext, type SandboxClosure, type SandboxObject, type SandboxValue
} from "../values.js";

type ParseRecord = {value: SandboxValue; source?: string; children?: Record<string, ParseRecord>};
type ReadFrame = {phase: string; record?: ParseRecord; key?: string; index: number};
type WalkFrame = {
  phase: string; holder: SandboxValue; key: string; record?: ParseRecord; value?: SandboxValue;
  context?: SandboxObject; keys?: Array<string | symbol>; index: number; enumerable?: string[];
};

export async function parseJson(
  input: SandboxValue, reviver: SandboxValue, budget: Budget, context?: SandboxCallContext
): Promise<SandboxValue> {
  const initial = {phase: "text", position: 0, readers: [], walkers: []};
  const state = (context?.reflectionFrame === undefined ? initial : context.reflectionFrame.state ??= initial) as {
    phase: string; text?: string; position: number; root?: ParseRecord; readers: ReadFrame[]; walkers: WalkFrame[];
    result?: SandboxValue; admission?: JsonAdmissionState; conversion?: PrimitiveConversionState; property?: PropertyOperationState;
  };
  const caller: SandboxCallContext = {
    ...context, stack: context?.stack ?? [], thisValue: context?.thisValue,
    getProperty: context?.getProperty ?? ((value, key, _source, progress) => sandboxGetProperty(value, key, value, budget, bridge, undefined, progress))
  };
  const bridge: SandboxCallContext = {
    ...caller,
    getProperty: async (value, key, source, progress) => {
      const result = await caller.getProperty!(value, key, source, progress ?? (state.property ??= {phase: "init"}));
      if (progress === undefined) delete state.property;
      return result;
    },
    invokeClosure: caller.invokeClosure ?? ((callee, args, receiver, construct, newTarget) =>
      invokeBuiltinClosure(callee, args, budget, caller, receiver, construct, newTarget))
  };
  const leaves: Array<() => void> = [];
  const release = retainValues(budget, () => [input, reviver, state as unknown as SandboxValue]);
  try {
    for (const frame of [...state.readers, ...state.walkers]) {
      if (frame.phase !== "start" && frame.phase !== "invoke") leaves.push(budget.enterCall());
    }
    for (;;) {
      switch (state.phase) {
        case "text":
          state.text = await sandboxString(input, budget, bridge, new Set(), state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
          delete state.conversion;
          state.phase = "admit";
          break;
        case "admit":
          admitJson(state.text!, budget, state.admission ??= {charged: 0, index: 0, quoted: false, escaped: false, frames: []});
          delete state.admission;
          // Keep grammar validation native, and preserve source ourselves on all supported runtimes.
          JSON.parse(state.text!);
          state.readers.push({phase: "start", index: 0});
          state.phase = "read";
          break;
        case "read": {
          const frame = state.readers.at(-1)!;
          switch (frame.phase) {
            case "start": {
              budget.visitNode();
              whitespace();
              const opening = state.text![state.position];
              if (isSandboxClosure(reviver) || opening === "[" || opening === "{") leaves.push(budget.enterCall());
              if (opening !== "[" && opening !== "{") {
                const source = token();
                const value = JSON.parse(source) as SandboxValue;
                if (typeof value === "string") budget.allocateString(value);
                finishRead({value, source});
              } else {
                const value = opening === "[" ? [] : Object.create(null) as SandboxObject;
                const prototype = getSandboxPrototype(value, budget);
                if (prototype !== null) setSandboxPrototype(value, prototype, budget);
                frame.record = {value, children: Object.create(null)};
                state.position++;
                frame.phase = "key";
              }
              break;
            }
            case "key": {
              whitespace();
              const array = Array.isArray(frame.record!.value);
              if (state.text![state.position] === (array ? "]" : "}")) {
                state.position++;
                finishRead(frame.record!);
                break;
              }
              if (array) {
                budget.allocateArrayLength(frame.index + 1);
                frame.key = String(frame.index++);
              } else {
                frame.key = JSON.parse(token()) as string;
                whitespace();
                state.position++;
              }
              frame.phase = "child";
              state.readers.push({phase: "start", index: 0});
              break;
            }
            case "after":
              whitespace();
              if (state.text![state.position] === ",") state.position++;
              frame.phase = "key";
              break;
            default: throw new TypeError("Invalid JSON parse reader phase.");
          }
          break;
        }
        case "revive": {
          const frame = state.walkers.at(-1)!;
          switch (frame.phase) {
            case "start": {
              budget.visitNode();
              leaves.push(budget.enterCall());
              frame.context = {};
              const prototype = getSandboxPrototype(frame.context, budget);
              if (prototype !== null) setSandboxPrototype(frame.context, prototype, budget);
              frame.phase = "get";
              break;
            }
            case "get":
              frame.value = await bridge.getProperty!(frame.holder, frame.key);
              if (frame.record !== undefined && !Object.is(frame.value, frame.record.value)) delete frame.record;
              if (frame.record?.source !== undefined) frame.context!.source = budget.allocateString(frame.record.source);
              frame.phase = "classify";
              break;
            case "classify":
              if (typeof frame.value !== "object" || frame.value === null) frame.phase = "call";
              else if (sandboxIsArray(frame.value, budget)) frame.phase = "length";
              else if (guestProxyStates.has(frame.value)) frame.phase = "keys";
              else {frame.keys = ownEnumerableSandboxKeys(frame.value); frame.phase = "children";}
              break;
            case "length":
              state.result = Array.isArray(frame.value) ? frame.value.length : await bridge.getProperty!(frame.value, "length");
              frame.phase = "length-number";
              break;
            case "length-number": {
              const number = await sandboxNumber(state.result, budget, bridge, false, state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
              delete state.conversion; delete state.result;
              const length = Number.isNaN(number) || number <= 0 ? 0 : Math.min(Math.trunc(number), Number.MAX_SAFE_INTEGER);
              budget.allocateArrayLength(length);
              frame.keys = Array.from({length}, (_, index) => String(index));
              frame.phase = "children";
              break;
            }
            case "keys":
              frame.keys = await sandboxOwnKeys(frame.value, budget, bridge, state.property ??= {phase: "init"});
              delete state.property;
              frame.enumerable = [];
              frame.phase = "descriptors";
              break;
            case "descriptors": {
              if (frame.index === frame.keys!.length) {
                frame.keys = frame.enumerable!;
                delete frame.enumerable;
                frame.index = 0;
                frame.phase = "children";
                break;
              }
              const key = frame.keys![frame.index]!;
              if (typeof key === "string") {
                if (state.property === undefined) budget.visitNode();
                const descriptor = await sandboxGetOwnPropertyDescriptor(frame.value, key, budget, bridge, state.property ??= {phase: "init"});
                delete state.property;
                if (descriptor?.enumerable) frame.enumerable!.push(key);
              }
              frame.index++;
              break;
            }
            case "children":
              budget.allocateArrayLength(frame.keys!.length);
              if (frame.index === frame.keys!.length) frame.phase = "call";
              else {
                const key = frame.keys![frame.index] as string;
                frame.phase = "define";
                state.walkers.push({phase: "start", holder: frame.value, key, record: frame.record?.children?.[key], index: 0});
              }
              break;
            case "define": {
              const key = frame.keys![frame.index] as string;
              if (state.result === undefined) await sandboxDeleteProperty(frame.value, key, budget, bridge, state.property ??= {phase: "init"});
              else if (guestProxyStates.has(frame.value as object) || isNumericTypedArray(frame.value)) {
                await defineDataProperty(frame.value, key, {value: state.result, configurable: true, enumerable: true, writable: true}, budget, bridge, false, state.property ??= {phase: "init"});
              } else Reflect.defineProperty(objectProperties(frame.value, true), key, {value: state.result, configurable: true, enumerable: true, writable: true});
              delete state.property; delete state.result;
              frame.phase = "check";
              break;
            }
            case "check":
              budget.checkDeadline();
              context?.reconcileData?.(frame.value);
              budget.checkDeadline();
              frame.index++;
              frame.phase = "children";
              break;
            case "call":
              // The guest callback takes over this traversal frame's depth.
              leaves.pop()!();
              frame.phase = "invoke";
              break;
            case "invoke":
              state.result = await invokeBuiltinClosure(reviver as SandboxClosure, [frame.key, frame.value, frame.context], budget, bridge, frame.holder);
              allocateProducedSandboxValue(state.result, budget);
              state.walkers.pop();
              if (state.walkers.length === 0) state.phase = "finish";
              break;
            default: throw new TypeError("Invalid JSON reviver phase.");
          }
          break;
        }
        case "finish":
          budget.checkDeadline();
          return allocateProducedSandboxValue(state.result, budget);
        default: throw new TypeError("Invalid JSON parse phase.");
      }
    }
  } catch (error) {
    if (context?.reflectionFrame !== undefined && isFatalSandboxError(error) &&
        (state.phase === "admit" && (error.budget === "dataSize" || error.budget === "arrayLength" || error.budget === "callDepth") ||
         state.phase === "revive" && state.walkers.at(-1)?.phase === "check" && (error.budget === "dataSize" || error.budget === "deadline") ||
         state.phase === "finish" && error.budget === "deadline")) resumableBudgetErrors.add(error);
    throw error;
  } finally {
    for (const leave of leaves) leave();
    release();
  }

  function whitespace(): void {
    while (state.position < state.text!.length && " \t\r\n".includes(state.text![state.position]!)) state.position++;
  }

  function token(): string {
    const text = state.text!, start = state.position;
    if (text[state.position] === '"') {
      state.position++;
      while (text[state.position] !== '"') state.position += text[state.position] === "\\" ? 2 : 1;
      state.position++;
    } else {
      while (state.position < text.length && !",]} \t\r\n".includes(text[state.position]!)) state.position++;
    }
    return text.slice(start, state.position);
  }

  function finishRead(record: ParseRecord): void {
    const finished = state.readers.pop()!;
    if (finished.record !== undefined || isSandboxClosure(reviver)) leaves.pop()!();
    const parent = state.readers.at(-1);
    if (parent !== undefined) {
      parent.record!.children![parent.key!] = record;
      Object.defineProperty(parent.record!.value, parent.key!, {value: record.value, configurable: true, enumerable: true, writable: true});
      delete parent.key;
      parent.phase = "after";
    } else {
      state.root = record;
      if (isSandboxClosure(reviver)) {
        const holder: SandboxObject = {"": record.value};
        const prototype = getSandboxPrototype(holder, budget);
        if (prototype !== null) setSandboxPrototype(holder, prototype, budget);
        state.walkers.push({phase: "start", holder, key: "", record, index: 0});
        state.phase = "revive";
      } else {state.result = record.value; state.phase = "finish";}
    }
  }
}
