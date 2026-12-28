import type {PropertyOperationState} from "../property-operation-state.js";
import {reflectionMethods} from "../reflection-frame.js";
import {invokeBuiltinClosure} from "../builtin-call.js";
import {sandboxGetProperty} from "../guest-proxy-get.js";
import type { Budget } from "../budget.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import { arrayBufferDetached, arrayBufferLength, arrayBufferOptions, isSandboxArrayBuffer } from "../array-buffer.js";
import { isSandboxSharedArrayBuffer } from "../shared-array-buffer.js";
import { dataViewGetters, dataViewLayouts, dataViewPrototypes, isSandboxDataView } from "../data-view.js";
import { accessorAdapter } from "../accessors.js";
import { createSandboxClosure, type SandboxCallContext, type SandboxClosure, type SandboxObject, type SandboxValue } from "../values.js";
import { createIntrinsicObject, getSandboxPrototype, materializeFunctionProperties, registerIntrinsicFunction, registerIntrinsicObject, setSandboxPrototype } from "../object-model.js";
import { registerBuiltinIdentities } from "../intrinsics.js";
import { sandboxNumber, type PrimitiveConversionState } from "../string-coercion.js";
import { retainValues } from "../resources.js";
import { sandboxBigInt } from "./bigint.js";
import { f16round } from "./math.js";

const methods = Object.fromEntries(["Int8", "Uint8", "Int16", "Uint16", "Int32", "Uint32", "Float32", "Float64", "BigInt64", "BigUint64"].flatMap(type =>
  ["get", "set"].map(operation => [operation + type, Object.getOwnPropertyDescriptor(DataView.prototype, operation + type)!.value]))) as Record<string, (...args: unknown[]) => unknown>;
const readUint16 = DataView.prototype.getUint16;
const writeUint16 = DataView.prototype.setUint16;
methods.getFloat16 = function (this: DataView, ...args: unknown[]) {
  const bits = Reflect.apply(readUint16, this, args);
  const sign = bits & 0x8000 ? -1 : 1;
  const exponent = (bits >> 10) & 31, fraction = bits & 1023;
  if (exponent === 31) return fraction === 0 ? sign * Infinity : NaN;
  return sign * (exponent === 0 ? fraction * 2 ** -24 : (1 + fraction / 1024) * 2 ** (exponent - 15));
};
methods.setFloat16 = function (this: DataView, ...args: unknown[]) {
  const rounded = f16round(args[1] as number);
  const sign = rounded < 0 || Object.is(rounded, -0) ? 0x8000 : 0;
  const magnitude = Math.abs(rounded);
  let bits: number;
  if (Number.isNaN(magnitude)) bits = 0x7e00;
  else if (magnitude === Infinity) bits = 0x7c00;
  else if (magnitude < 2 ** -14) bits = magnitude * 2 ** 24;
  else {
    const exponent = Math.floor(Math.log2(magnitude));
    bits = ((exponent + 15) << 10) | ((magnitude / 2 ** exponent - 1) * 1024);
  }
  return Reflect.apply(writeUint16, this, [args[0], sign | bits, args[2]]);
};

export function createDataViewGlobal(realmBudget: Budget): SandboxClosure {
  const prototype: SandboxObject = createIntrinsicObject();
  const constructor = createSandboxClosure({
    guest: true, sandbox: true, name: "DataView", length: 1,
    call: () => { throw new TypeError("DataView requires new."); },
    construct: async (args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const buffer = args[0];
      if (!isSandboxArrayBuffer(buffer) && !isSandboxSharedArrayBuffer(buffer)) throw new TypeError("DataView requires supported backing storage.");
      const frame = context?.reflectionFrame;
      const initial = {phase: "offset"};
      const state = (frame === undefined ? initial : frame.state ??= initial) as {
        phase: string; offset?: number; length?: number; size?: number; prototype?: SandboxValue; result?: DataView;
        conversion?: PrimitiveConversionState; property?: PropertyOperationState; lookup?: {value?: SandboxValue; depth?: number};
      };
      const callerContext: SandboxCallContext = {
        ...context, stack: context?.stack ?? [], thisValue: undefined,
        getProperty: context?.getProperty ?? ((value, key, _source, progress) => sandboxGetProperty(value, key, value, budget, bridge, undefined, progress))
      };
      const bridge: SandboxCallContext = {
        ...callerContext,
        invokeClosure: context?.invokeClosure ?? ((callee, values, receiver, construct, newTarget) =>
          invokeBuiltinClosure(callee, values, budget, callerContext, receiver, construct, newTarget))
      };
      const release = retainValues(budget, () => [...args, state as unknown as SandboxValue]);
      try {
        if (state.phase === "offset") {
          state.offset = await dataViewIndex(args[1], budget, bridge,
            state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
          delete state.conversion;
          if (arrayBufferDetached(buffer)) throw new TypeError("Cannot view a detached buffer.");
          state.length = arrayBufferLength(buffer);
          if (state.offset > state.length) throw new RangeError("DataView offset exceeds buffer length.");
          state.phase = "size";
        }
        if (state.phase === "size") {
          if (args[2] !== undefined) {
            state.size = await dataViewIndex(args[2], budget, bridge,
              state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
            if (state.offset! + state.size > state.length!) throw new RangeError("DataView length exceeds buffer length.");
          }
          delete state.conversion;
          state.phase = "prototype";
        }
        if (state.phase === "prototype") {
          const target = context?.newTarget ?? constructor;
          state.prototype = await bridge.getProperty!(target, "prototype", undefined, state.property ??= {phase: "init"});
          if (state.prototype === null || typeof state.prototype !== "object")
            state.prototype = getFunctionRealmPrototype(target, "DataView", prototype);
          delete state.property;
          state.phase = "allocate";
        }
        if (state.phase === "allocate") {
          budget.provisionDataUsage(1)();
          state.result = new DataView(buffer, state.offset!, state.size);
          if (arrayBufferOptions(buffer) !== undefined)
            dataViewLayouts.set(state.result, {byteOffset: state.offset!, ...(state.size === undefined ? {} : {byteLength: state.size})});
          state.phase = "install";
        }
        setSandboxPrototype(state.result!, state.prototype as object, budget, true, state.lookup ??= {});
        return state.result!;
      } finally { release(); }
    }
  });
  reflectionMethods.set(constructor, "DataView.create");
  Object.defineProperty(materializeFunctionProperties(constructor), "prototype", { value: prototype, writable: false });
  Object.defineProperties(prototype, {
    constructor: { value: constructor, writable: true, configurable: true },
    [Symbol.toStringTag]: { value: "DataView", configurable: true }
  });
  const getters: SandboxClosure[] = [];
  for (const [name, getter] of Object.entries(dataViewGetters)) {
    const closure = createSandboxClosure({ guest: true, sandbox: true, name: `get ${name}`, length: 0,
      call: (_args, context) => {
        if (!isSandboxDataView(context?.thisValue)) throw new TypeError("DataView getter requires a DataView receiver.");
        try { return Reflect.apply(getter, context.thisValue, []) as SandboxValue; }
        catch (error) {
          // Older hosts throw for detached or out-of-bounds size getters.
          if (name !== "buffer" && error instanceof TypeError) return 0;
          throw error;
        }
      } });
    Object.defineProperty(prototype, name, { get: accessorAdapter(closure, "get"), configurable: true });
    getters.push(closure);
  }
  for (const [name, method] of Object.entries(methods)) {
    const setter = name.startsWith("set");
    Object.defineProperty(prototype, name, { writable: true, configurable: true,
      value: createSandboxClosure({ guest: true, sandbox: true, name, length: setter ? 2 : 1,
        call: async (args, context) => {
          const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
          const receiver = context?.thisValue;
          if (!isSandboxDataView(receiver)) throw new TypeError("DataView method requires a DataView receiver.");
          const release = retainValues(budget, () => [receiver, ...args]);
          try {
            const offset = await dataViewIndex(args[0], budget, context);
            const value = setter ? name.startsWith("setBig") ? await sandboxBigInt(args[1], budget, context)
              : await sandboxNumber(args[1], budget, context) : undefined;
            return Reflect.apply(method, receiver, setter ? [offset, value, Boolean(args[2])] : [offset, Boolean(args[1])]) as SandboxValue;
          } finally { release(); }
        } }) });
  }
  setSandboxPrototype(prototype, getSandboxPrototype(Object.create(null), realmBudget));
  dataViewPrototypes.set(realmBudget.realm, prototype);
  registerBuiltinIdentities(realmBudget, { DataView: constructor });
  registerIntrinsicFunction(realmBudget, constructor);
  for (const getter of getters) registerIntrinsicFunction(realmBudget, getter);
  registerIntrinsicObject(realmBudget, prototype);
  return constructor;
}

async function dataViewIndex(value: SandboxValue, budget: Budget, context?: SandboxCallContext, progress?: PrimitiveConversionState): Promise<number> {
  const number = await sandboxNumber(value, budget, context, false, progress);
  const index = Number.isNaN(number) ? 0 : Math.trunc(number) + 0;
  if (!Number.isSafeInteger(index) || index < 0) throw new RangeError("Invalid DataView index.");
  return index;
}
