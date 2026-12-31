import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "../budget.js";
import {retainValues} from "../resources.js";
import {guestProxyStates} from "../guest-proxy.js";
import {sandboxIsArray} from "../guest-proxy-array.js";
import {sandboxOwnKeys} from "../guest-proxy-own-keys.js";
import {sandboxGetOwnPropertyDescriptor} from "../guest-proxy-descriptor.js";
import {sandboxGetProperty} from "../guest-proxy-get.js";
import {invokeBuiltinClosure} from "../builtin-call.js";
import {isRawJson} from "../raw-json.js";
import {boxedValue, isSandboxBox} from "../boxed.js";
import {objectToPrimitive, sandboxNumber, type PrimitiveConversionState} from "../string-coercion.js";
import type {PropertyOperationState} from "../property-operation-state.js";
import {getSandboxPrototype, setSandboxPrototype} from "../object-model.js";
import {
  allocateProducedSandboxValue, createSandboxSet, isSandboxClosure, isSandboxPromise, ownEnumerableSandboxKeys,
  type SandboxCallContext, type SandboxClosure, type SandboxObject, type SandboxSet, type SandboxValue
} from "../values.js";

type StringifyFrame = {
  phase: string; holder: SandboxValue; key: string; indent: string; index: number;
  value?: SandboxValue; hook?: SandboxValue; array?: boolean; length?: number;
  keys?: Array<string | symbol>; enumerable?: string[]; entries?: string[];
};

export async function stringifyJson(
  input: SandboxValue, replacer: SandboxValue, indent: SandboxValue, budget: Budget, context?: SandboxCallContext
): Promise<SandboxValue> {
  const initial = {phase: "init", index: 0, gap: "", propertySize: 0, walkers: []};
  const state = (context?.reflectionFrame === undefined ? initial : context.reflectionFrame.state ??= initial) as {
    phase: string; index: number; gap: string; propertySize: number; walkers: StringifyFrame[]; propertyList?: string[]; seen?: SandboxSet;
    length?: number; value?: SandboxValue; result?: string; conversion?: PrimitiveConversionState; text?: string;
    property?: PropertyOperationState; quote?: {text: string; index: number; length: number};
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
  const allocation = {};
  const release = retainValues(budget, () => [input, replacer, indent, state as unknown as SandboxValue]);
  try {
    budget.setRetainedDataUsage(allocation, state.propertySize);
    for (;;) {
      switch (state.phase) {
        case "init":
          if (!isSandboxClosure(replacer) && sandboxIsArray(replacer, budget)) {
            state.propertyList = [];
            state.seen = createSandboxSet();
            state.phase = "list-length";
          } else state.phase = "indent";
          break;
        case "list-length":
          state.value = await bridge.getProperty!(replacer, "length");
          state.phase = "list-number";
          break;
        case "list-number":
          state.length = await length(state.value);
          delete state.value;
          state.phase = "list-next";
          break;
        case "list-next":
          if (state.index === state.length) state.phase = "indent";
          else {budget.visitNode(); state.phase = "list-get";}
          break;
        case "list-get": {
          state.value = await bridge.getProperty!(replacer, String(state.index));
          const primitive = isSandboxBox(state.value) ? boxedValue(state.value) : state.value;
          if (typeof primitive === "string" || typeof primitive === "number") state.phase = "list-convert";
          else {delete state.value; state.index++; state.phase = "list-next";}
          break;
        }
        case "list-convert":
          state.value = await string(state.value);
          state.phase = "list-add";
          break;
        case "list-add": {
          const key = state.value as string;
          if (!state.seen!.values.has(key)) {
            budget.allocateArrayLength(state.propertyList!.length + 1);
            budget.setRetainedDataUsage(allocation, state.propertySize + key.length + 2);
            state.propertySize += key.length + 2;
            state.propertyList!.push(key);
            state.seen!.values.add(key);
          }
          delete state.value;
          state.index++;
          state.phase = "list-next";
          break;
        }
        case "indent": {
          delete state.seen;
          let space = indent;
          if (isSandboxBox(space)) {
            const primitive = boxedValue(space);
            if (typeof primitive === "number") space = await number(space);
            else if (typeof primitive === "string") space = await string(space);
          }
          state.gap = typeof space === "number" ? " ".repeat(Math.min(10, Math.max(0, Math.trunc(space))))
            : typeof space === "string" ? space.slice(0, 10) : "";
          const holder: SandboxObject = {"": input};
          const prototype = getSandboxPrototype(holder, budget);
          if (prototype !== null) setSandboxPrototype(holder, prototype, budget);
          state.walkers.push({phase: "get", holder, key: "", indent: "", index: 0});
          state.phase = "walk";
          break;
        }
        case "walk": {
          const frame = state.walkers.at(-1)!;
          switch (frame.phase) {
            case "get":
              frame.value = await bridge.getProperty!(frame.holder, frame.key);
              frame.phase = typeof frame.value === "bigint" || isSandboxClosure(frame.value) || container(frame.value) ? "tojson-get" : "replacer";
              break;
            case "tojson-get":
              frame.hook = await bridge.getProperty!(frame.value, "toJSON");
              frame.phase = isSandboxClosure(frame.hook) ? "tojson-call" : "replacer";
              break;
            case "tojson-call":
              frame.value = await call(frame.hook as SandboxClosure, [frame.key], frame.value);
              delete frame.hook;
              frame.phase = "replacer";
              break;
            case "replacer":
              if (isSandboxClosure(replacer)) frame.value = await call(replacer, [frame.key, frame.value], frame.holder);
              frame.phase = "unbox";
              break;
            case "unbox":
              if (isSandboxBox(frame.value)) {
                const primitive = boxedValue(frame.value);
                if (typeof primitive === "number") frame.value = await number(frame.value);
                else if (typeof primitive === "string") frame.value = await string(frame.value);
                else if (typeof primitive !== "symbol") frame.value = primitive;
              }
              frame.phase = "value";
              break;
            case "value": {
              const value = frame.value;
              if (isRawJson(value)) finish(value.rawJSON);
              else if (value === null) finish("null");
              else if (typeof value === "string") frame.phase = "quote";
              else if (typeof value === "number") finish(Number.isFinite(value) ? String(value) : "null");
              else if (typeof value === "boolean") finish(value ? "true" : "false");
              else if (typeof value === "bigint") throw new TypeError("Do not know how to serialize a BigInt.");
              else if (!container(value)) finish(undefined);
              else {
                if (state.walkers.slice(0, -1).some(parent => parent.value === value)) throw new TypeError("Converting circular structure to JSON.");
                frame.array = sandboxIsArray(value, budget);
                frame.entries = [];
                if (frame.array) frame.phase = "length";
                else if (state.propertyList !== undefined) {frame.keys = state.propertyList; frame.phase = "children";}
                else if (guestProxyStates.has(value)) frame.phase = "keys";
                else {frame.keys = ownEnumerableSandboxKeys(value); frame.phase = "children";}
              }
              break;
            }
            case "quote": finish(quote(frame.value as string)); break;
            case "length":
              state.value = await bridge.getProperty!(frame.value, "length");
              frame.phase = "length-number";
              break;
            case "length-number":
              frame.length = await length(state.value);
              delete state.value;
              frame.phase = "children";
              break;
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
              if (state.property === undefined) budget.visitNode();
              if (typeof key === "string") {
                const descriptor = await sandboxGetOwnPropertyDescriptor(frame.value, key, budget, bridge, state.property ??= {phase: "init"});
                delete state.property;
                if (descriptor?.enumerable) frame.enumerable!.push(key);
              }
              frame.index++;
              break;
            }
            case "children":
              if (frame.index === (frame.array ? frame.length : frame.keys!.length)) frame.phase = "join";
              else {
                budget.visitNode();
                frame.phase = "child";
                state.walkers.push({phase: "get", holder: frame.value, key: frame.array ? String(frame.index) : frame.keys![frame.index] as string,
                  indent: frame.indent + state.gap, index: 0});
              }
              break;
            case "child":
              if (frame.array) {frame.entries!.push(state.result ?? "null"); delete state.result; frame.index++; frame.phase = "children";}
              else if (state.result === undefined) {frame.index++; frame.phase = "children";}
              else frame.phase = "entry";
              break;
            case "entry":
              frame.entries!.push(`${quote(frame.keys![frame.index] as string)}:${state.gap === "" ? "" : " "}${state.result}`);
              delete state.result;
              frame.index++;
              frame.phase = "children";
              break;
            case "join": {
              const open = frame.array ? "[" : "{", close = frame.array ? "]" : "}";
              const entries = frame.entries!;
              finish(entries.length === 0 ? open + close : state.gap === "" ? open + entries.join(",") + close
                : `${open}\n${frame.indent + state.gap}${entries.join(`,\n${frame.indent + state.gap}`)}\n${frame.indent}${close}`);
              break;
            }
            default: throw new TypeError("Invalid JSON stringify traversal phase.");
          }
          break;
        }
        case "finish": return state.result === undefined ? undefined : budget.allocateString(state.result);
        default: throw new TypeError("Invalid JSON stringify phase.");
      }
    }
  } catch (error) {
    if (context?.reflectionFrame !== undefined && isFatalSandboxError(error) &&
        (error.budget === "stringLength" && (state.phase === "finish" || state.quote !== undefined || state.text !== undefined) ||
         state.phase === "list-add" && (error.budget === "arrayLength" || error.budget === "dataSize"))) resumableBudgetErrors.add(error);
    throw error;
  } finally {budget.setRetainedDataUsage(allocation, 0); release();}

  function finish(value: string | undefined): void {
    state.result = value;
    state.walkers.pop();
    if (state.walkers.length === 0) state.phase = "finish";
  }

  async function string(value: SandboxValue): Promise<string> {
    if (state.text === undefined) {
      const primitive = value !== null && typeof value === "object"
        ? await objectToPrimitive(value, budget, bridge, new Set(), "string", false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : value;
      if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
      if (typeof primitive === "function") throw new TypeError("Expected a sandbox value.");
      state.text = String(primitive);
      delete state.conversion;
    }
    const result = budget.allocateString(state.text);
    delete state.text;
    return result;
  }

  async function number(value: SandboxValue): Promise<number> {
    const result = await sandboxNumber(value, budget, bridge, false, state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
    delete state.conversion;
    return result;
  }

  async function length(value: SandboxValue): Promise<number> {
    const result = await number(value);
    return Number.isNaN(result) || result <= 0 ? 0 : Math.min(Math.trunc(result), Number.MAX_SAFE_INTEGER);
  }

  async function call(closure: SandboxClosure, args: SandboxValue[], receiver: SandboxValue): Promise<SandboxValue> {
    const result = await invokeBuiltinClosure(closure, args, budget, bridge, receiver);
    if (isSandboxPromise(result) && result.synchronousPrefix !== undefined) await result.synchronousPrefix;
    return allocateProducedSandboxValue(result, budget);
  }

  function quote(text: string): string {
    const progress = state.quote ??= {text, index: 0, length: 2};
    budget.allocateStringLength(progress.length);
    while (progress.index < text.length) {
      const index = progress.index, code = text.charCodeAt(index);
      let size = 1;
      if ([0x22, 0x5c, 8, 9, 10, 12, 13].includes(code)) size = 2;
      else if (code < 0x20) size = 6;
      else if (code >= 0xd800 && code <= 0xdbff) {
        const next = text.charCodeAt(index + 1);
        if (!(next >= 0xdc00 && next <= 0xdfff)) size = 6;
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        const previous = text.charCodeAt(index - 1);
        if (!(previous >= 0xd800 && previous <= 0xdbff)) size = 6;
      }
      budget.allocateStringLength(progress.length + size);
      budget.visitNode();
      progress.length += size;
      progress.index++;
    }
    const release = budget.provisionDataUsage(progress.length);
    try {const result = JSON.stringify(text); delete state.quote; return result;}
    finally {release();}
  }
}

function container(value: SandboxValue): value is SandboxObject {
  return typeof value === "object" && value !== null && !isSandboxClosure(value);
}
