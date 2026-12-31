import { isFatalSandboxError, resumableBudgetErrors, type Budget } from "../budget.js";
import type {PropertyOperationState} from "../property-operation-state.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import { arrayBufferDetached, arrayBufferLength, arrayBufferOptions, arrayBufferPrototypes, isSandboxArrayBuffer } from "../array-buffer.js";
import { accessorAdapter } from "../accessors.js";
import { createSandboxClosure, isSandboxClosure, type SandboxCallContext, type SandboxClosure, type SandboxObject, type SandboxValue } from "../values.js";
import { createIntrinsicObject, getSandboxPrototype, materializeFunctionProperties, registerIntrinsicFunction, registerIntrinsicObject, setSandboxPrototype } from "../object-model.js";
import { invokeBuiltinClosure } from "../builtin-call.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { registerBuiltinIdentities } from "../intrinsics.js";
import {reflectionMethods} from "../reflection-frame.js";
import { sandboxNumber, type PrimitiveConversionState } from "../string-coercion.js";
import { retainValues } from "../resources.js";
import { createDataCheckpoint } from "../data-checkpoint.js";

const resizeBuffer = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "resize")?.value as ((length: number) => void) | undefined;
const transferBuffer = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "transfer")?.value as ((length?: number) => ArrayBuffer) | undefined;

export function createArrayBufferGlobal(realmBudget: Budget): SandboxClosure {
  const prototype: SandboxObject = createIntrinsicObject();
  const constructor = createSandboxClosure({
    guest: true, sandbox: true, name: "ArrayBuffer", length: 1,
    call: () => { throw new TypeError("ArrayBuffer requires new."); },
    construct: async (args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const frame = context?.reflectionFrame;
      const initial = {phase: "length"};
      const state = (frame === undefined ? initial : frame.state ??= initial) as {
        phase: string; length?: number; maximum?: number; current?: SandboxValue; prototype?: SandboxValue; result?: ArrayBuffer;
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
      const release = retainValues(budget, () => [state as unknown as SandboxValue, ...args]);
      try {
        if (state.phase === "length") {
          const number = await sandboxNumber(args[0], budget, bridge, false,
            state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
          state.length = Number.isNaN(number) ? 0 : Math.trunc(number) + 0;
          if (state.length < 0 || !Number.isSafeInteger(state.length)) throw new RangeError("Invalid ArrayBuffer length.");
          delete state.conversion;
          state.phase = "options";
        }
        if (state.phase === "options") {
          if (args[1] !== null && typeof args[1] === "object")
            state.current = await bridge.getProperty!(args[1], "maxByteLength", undefined, state.property ??= {phase: "init"});
          delete state.property;
          state.phase = "maximum";
        }
        if (state.phase === "maximum") {
          if (state.current !== undefined) {
            const number = await sandboxNumber(state.current, budget, bridge, false,
              state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
            state.maximum = Number.isNaN(number) ? 0 : Math.trunc(number) + 0;
            if (!Number.isSafeInteger(state.maximum) || state.maximum < state.length!)
              throw new RangeError("Invalid ArrayBuffer maximum length.");
          }
          delete state.conversion;
          delete state.current;
          state.phase = "prototype";
        }
        if (state.phase === "prototype") {
          const target = context?.newTarget ?? constructor;
          state.prototype = await bridge.getProperty!(target, "prototype", undefined, state.property ??= {phase: "init"});
          if (state.prototype === null || typeof state.prototype !== "object")
            state.prototype = getFunctionRealmPrototype(target, "ArrayBuffer", prototype);
          delete state.property;
          state.phase = "allocate";
        }
        if (state.phase === "allocate") {
          if (state.maximum !== undefined && resizeBuffer === undefined)
            throw new TypeError("Resizable ArrayBuffer requires host runtime support.");
          try {
            budget.allocateArrayLength(state.maximum ?? state.length!);
            budget.provisionDataUsage(state.length! + 1)();
          } catch (error) {
            if (frame !== undefined && isFatalSandboxError(error) &&
                (error.budget === "arrayLength" || error.budget === "dataSize")) resumableBudgetErrors.add(error);
            throw error;
          }
          state.result = Reflect.construct(ArrayBuffer, [state.length!, state.maximum === undefined ? undefined : {maxByteLength: state.maximum}]) as ArrayBuffer;
          state.phase = "install";
        }
        setSandboxPrototype(state.result!, state.prototype as object, budget, true, state.lookup ??= {});
        return state.result!;
      } finally { release(); }
    }
  });
  reflectionMethods.set(constructor, "ArrayBuffer.create");
  Object.defineProperty(materializeFunctionProperties(constructor), "prototype", { value: prototype, writable: false });
  Object.defineProperty(materializeFunctionProperties(constructor), "isView", {
    writable: true, configurable: true,
    value: createSandboxClosure({ guest: true, sandbox: true, name: "isView", length: 1,
      call: args => ArrayBuffer.isView(args[0]) || isNumericTypedArray(args[0]) })
  });
  Object.defineProperties(prototype, {
    constructor: { value: constructor, writable: true, configurable: true },
    [Symbol.toStringTag]: { value: "ArrayBuffer", configurable: true }
  });
  const getters: SandboxClosure[] = [];
  const species = createSandboxClosure({ guest: true, sandbox: true, name: "get [Symbol.species]", length: 0,
    call: (_args, context) => context?.thisValue });
  getters.push(species);
  Object.defineProperty(materializeFunctionProperties(constructor), Symbol.species, {
    get: accessorAdapter(species, "get"), configurable: true
  });
  Object.defineProperty(prototype, "slice", { writable: true, configurable: true,
    value: createSandboxClosure({ guest: true, sandbox: true, name: "slice", length: 2,
      call: async (args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const receiver = context?.thisValue;
        if (!isSandboxArrayBuffer(receiver)) throw new TypeError("ArrayBuffer slice requires a buffer receiver.");
        const frame = context?.reflectionFrame;
        const initial = {phase: "init", index: 0};
        const state = (frame === undefined ? initial : frame.state ??= initial) as {
          phase: string; index: number; length?: number; start?: number; size?: number; count?: number;
          candidate?: SandboxValue; result?: SandboxValue; property?: PropertyOperationState;
          conversion?: PrimitiveConversionState; lookup?: {value?: SandboxValue; depth?: number};
        };
        const callerContext: SandboxCallContext = {
          ...context, stack: context?.stack ?? [], thisValue: receiver,
          getProperty: context?.getProperty ?? ((value, key, _source, progress) => sandboxGetProperty(value, key, value, budget, bridge, undefined, progress))
        };
        const bridge: SandboxCallContext = {
          ...callerContext,
          invokeClosure: context?.invokeClosure ?? ((callee, values, thisValue, construct, newTarget) =>
            invokeBuiltinClosure(callee, values, budget, callerContext, thisValue, construct, newTarget))
        };
        const release = retainValues(budget, () => [receiver, state as unknown as SandboxValue, ...args]);
        const clamp = (number: number) => {
          const integer = Number.isNaN(number) ? 0 : Math.trunc(number) + 0;
          return integer < 0 ? Math.max(state.length! + integer, 0) : Math.min(integer, state.length!);
        };
        try {
          if (state.phase === "init") {
            new Uint8Array(receiver, 0, 0);
            state.length = arrayBufferLength(receiver);
            state.phase = "start";
          }
          if (state.phase === "start") {
            state.start = clamp(await sandboxNumber(args[0], budget, bridge, false,
              state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}));
            delete state.conversion;
            state.phase = "end";
          }
          if (state.phase === "end") {
            const end = args[1] === undefined ? state.length! : clamp(await sandboxNumber(args[1], budget, bridge, false,
              state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}));
            state.size = Math.max(end - state.start!, 0);
            delete state.conversion;
            state.phase = "constructor";
          }
          if (state.phase === "constructor") {
            state.candidate = await bridge.getProperty!(receiver, "constructor", undefined, state.property ??= {phase: "init"});
            delete state.property;
            state.phase = "species";
          }
          if (state.phase === "species") {
            if (state.candidate !== undefined) {
              if (state.candidate === null || typeof state.candidate !== "object")
                throw new TypeError("ArrayBuffer constructor must be an object.");
              state.candidate = await bridge.getProperty!(state.candidate, Symbol.species, undefined, state.property ??= {phase: "init"});
              if (state.candidate !== undefined && state.candidate !== null &&
                  (!isSandboxClosure(state.candidate) || state.candidate.construct === undefined))
                throw new TypeError("ArrayBuffer species must be a constructor.");
            }
            delete state.property;
            state.phase = "allocate";
          }
          if (state.phase === "allocate") {
            if (state.candidate === undefined || state.candidate === null || state.candidate === constructor) {
              budget.allocateArrayLength(state.size!);
              budget.provisionDataUsage(state.size! + 1)();
              state.result = new ArrayBuffer(state.size!);
              state.phase = "install";
            } else {
              state.result = await invokeBuiltinClosure(state.candidate as SandboxClosure, [state.size!], budget, bridge, undefined, true);
              state.phase = "validate";
            }
          }
          if (state.phase === "install") {
            setSandboxPrototype(state.result as object, prototype, budget, true, state.lookup ??= {});
            delete state.lookup;
            state.phase = "validate";
          }
          if (state.phase === "validate") {
            if (!isSandboxArrayBuffer(state.result) || state.result === receiver || arrayBufferLength(state.result) < state.size!)
              throw new TypeError("ArrayBuffer species must return distinct sufficient buffer storage.");
            new Uint8Array(state.result, 0, 0);
            new Uint8Array(receiver, 0, 0);
            state.count = Math.min(state.size!, Math.max(arrayBufferLength(receiver) - state.start!, 0));
            state.phase = "copy";
          }
          if (state.count! > 0) {
            const from = new Uint8Array(receiver, state.start!, state.count!);
            const to = new Uint8Array(state.result as ArrayBuffer, 0, state.count!);
            while (state.index < state.count!) {
              budget.visitNode();
              to[state.index] = from[state.index]!;
              state.index++;
            }
          }
          return state.result;
        } finally { release(); }
      }
    })
  });
  reflectionMethods.set(prototype.slice as SandboxClosure, "ArrayBuffer.slice");
  for (const key of ["transfer", "transferToFixedLength"] as const) {
    const transfer = createSandboxClosure({ guest: true, sandbox: true, name: key, length: 0,
      call: async (args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const receiver = context?.thisValue;
        if (!isSandboxArrayBuffer(receiver)) throw new TypeError("ArrayBuffer transfer requires a buffer receiver.");
        const initial = {phase: "length", index: 0};
        const frame = context?.reflectionFrame;
        const state = (frame === undefined ? initial : frame.state ??= initial) as {
          phase: string; index: number; length?: number; count?: number; result?: ArrayBuffer;
          conversion?: PrimitiveConversionState; lookup?: {value?: SandboxValue; depth?: number};
        };
        const release = retainValues(budget, () => [receiver, state as unknown as SandboxValue, ...args]);
        const checkData = createDataCheckpoint(budget, context);
        try {
          if (state.phase === "length") {
            const number = args[0] === undefined ? arrayBufferLength(receiver) : await sandboxNumber(args[0], budget, context, false,
              state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
            state.length = Number.isNaN(number) ? 0 : Math.trunc(number) + 0;
            if (!Number.isSafeInteger(state.length) || state.length < 0) throw new RangeError("Invalid ArrayBuffer transfer length.");
            delete state.conversion;
            state.phase = "step";
          }
          if (state.phase === "step") {
            budget.visitNode();
            state.phase = "allocate";
          }
          if (state.phase === "allocate") {
            if (arrayBufferDetached(receiver)) throw new TypeError("Cannot transfer a detached ArrayBuffer.");
            const options = key === "transfer" ? arrayBufferOptions(receiver) : undefined;
            if (options !== undefined && state.length! > options.maxByteLength) throw new RangeError("Transfer length exceeds ArrayBuffer capacity.");
            budget.allocateArrayLength(options?.maxByteLength ?? state.length!);
            checkData(receiver, 0, true);
            budget.provisionDataUsage(state.length! + 1)();
            state.result = Reflect.construct(ArrayBuffer, [state.length!, options]) as ArrayBuffer;
            state.count = Math.min(state.length!, arrayBufferLength(receiver));
            state.phase = "prototype";
          }
          if (state.phase === "prototype") {
            setSandboxPrototype(state.result!, prototype, budget, true, state.lookup ??= {});
            delete state.lookup;
            state.phase = "copy";
            checkData(state.result!, 0, true);
          }
          if (state.phase === "copy") {
            const from = new Uint8Array(receiver);
            const to = new Uint8Array(state.result!);
            while (state.index < state.count!) {
              budget.visitNode();
              to[state.index] = from[state.index]!;
              state.index++;
            }
            state.phase = "detach";
          }
          if (transferBuffer !== undefined) {
            budget.provisionDataUsage(1)();
            Reflect.apply(transferBuffer, receiver, [0]);
          } else {
            // Some old hosts copy non-detachable buffers instead of throwing.
            budget.provisionDataUsage(arrayBufferLength(receiver) + 1)();
            while (state.index < state.count! + arrayBufferLength(receiver)) {
              budget.visitNode();
              state.index++;
            }
            structuredClone(receiver, { transfer: [receiver] });
            if (!arrayBufferDetached(receiver)) throw new TypeError("ArrayBuffer cannot be detached.");
          }
          return state.result!;
        } finally { release(); }
      }
    });
    reflectionMethods.set(transfer, `ArrayBuffer.${key}`);
    Object.defineProperty(prototype, key, {writable: true, configurable: true, value: transfer});
  }
  Object.defineProperty(prototype, "resize", { writable: true, configurable: true,
    value: createSandboxClosure({ guest: true, sandbox: true, name: "resize", length: 1,
      call: async (args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const receiver = context?.thisValue;
        const frame = context?.reflectionFrame;
        if (resizeBuffer === undefined || !isSandboxArrayBuffer(receiver) || arrayBufferOptions(receiver) === undefined)
          throw new TypeError("ArrayBuffer resize requires a resizable buffer receiver.");
        const conversion = frame === undefined ? undefined : frame.conversion ??= {phase: "exotic-get", index: 0, hook: undefined};
        const release = retainValues(budget, () => [receiver, conversion?.hook, conversion?.property, ...args]);
        try {
          const number = await sandboxNumber(args[0], budget, context, false, conversion);
          const length = Number.isNaN(number) ? 0 : Math.trunc(number);
          if (!Number.isSafeInteger(length) || length < 0)
            throw new RangeError("Invalid ArrayBuffer resize length.");
          if (arrayBufferDetached(receiver)) throw new TypeError("Cannot resize a detached ArrayBuffer.");
          if (length > arrayBufferOptions(receiver)!.maxByteLength)
            throw new RangeError("Invalid ArrayBuffer resize length.");
          budget.allocateArrayLength(length);
          budget.provisionDataUsage(Math.max(length - arrayBufferLength(receiver), 0))();
          Reflect.apply(resizeBuffer, receiver, [length]);
          return undefined;
        } finally { release(); }
      }
    })
  });
  reflectionMethods.set(prototype.resize as SandboxClosure, "ArrayBuffer.resize");
  for (const key of ["byteLength", "maxByteLength", "resizable", "detached"] as const) {
    const getter = createSandboxClosure({ guest: true, sandbox: true, name: `get ${key}`, length: 0,
      call: (_args, context) => {
        if (!isSandboxArrayBuffer(context?.thisValue)) throw new TypeError(`ArrayBuffer ${key} requires a buffer receiver.`);
        if (key === "byteLength") return arrayBufferLength(context.thisValue);
        if (key === "detached") return arrayBufferDetached(context.thisValue);
        const options = arrayBufferOptions(context.thisValue);
        return key === "resizable" ? options !== undefined : options?.maxByteLength ?? arrayBufferLength(context.thisValue);
      }
    });
    Object.defineProperty(prototype, key, { get: accessorAdapter(getter, "get"), configurable: true });
    getters.push(getter);
  }
  setSandboxPrototype(prototype, getSandboxPrototype(Object.create(null), realmBudget));
  arrayBufferPrototypes.set(realmBudget.realm, prototype);
  registerBuiltinIdentities(realmBudget, { ArrayBuffer: constructor });
  registerIntrinsicFunction(realmBudget, constructor);
  for (const getter of getters) registerIntrinsicFunction(realmBudget, getter);
  registerIntrinsicObject(realmBudget, prototype);
  return constructor;
}
import { isNumericTypedArray } from "../typed-array.js";
