import {retainValues} from "../resources.js";
import {isFatalSandboxError, resumableBudgetErrors, type Budget, type CompileOwner} from "../budget.js";
import {stringifyJson} from "./json-stringify.js";
import { parseJson } from "./json-parse.js";
import {reflectionMethods} from "../reflection-frame.js";
import { createRawJson, isRawJson } from "../raw-json.js";
import { createIntrinsicObject, getSandboxPrototype, materializeFunctionProperties, registerIntrinsicFunction, registerIntrinsicObject, setSandboxPrototype } from "../object-model.js";
import { hostFunctionMetadata } from "../host-function-metadata.js";
import { registerBuiltinIdentities } from "../intrinsics.js";
import { objectToPrimitive, type PrimitiveConversionState } from "../string-coercion.js";
import { CompileScope } from "../regex/compile-guard.js";
import type { HostCallJournal } from "../host-call.js";
import { wrapCallerInjectedBindings } from "../host-bridge.js";
import {
  createSandboxClosure,
  deepCopyFromSandbox,
  type SandboxClosure,
  type SandboxObject,
  type SandboxValue
} from "../values.js";

export type ConsoleSink = {
  error: (...args: unknown[]) => void;
  log: (...args: unknown[]) => void;
};

export type ConsoleJsonGlobalsOptions = {
  budget: Budget;
  compileOwner?: CompileOwner;
  sink?: ConsoleSink;
  hostCalls?: HostCallJournal;
};

const journalConsoles = new WeakMap<HostCallJournal, Record<string, SandboxValue>>();

export function createConsoleJsonGlobals(
  options: ConsoleJsonGlobalsOptions
): Record<"JSON" | "console", SandboxObject> {
  const sink = options.sink ?? console;

  let journalConsole = options.hostCalls === undefined ? undefined : journalConsoles.get(options.hostCalls);
  if (options.hostCalls !== undefined && journalConsole === undefined) {
    journalConsole = wrapCallerInjectedBindings(
      {
        error: (...args: unknown[]) => {
          sink.error(...args);
          return undefined;
        },
        log: (...args: unknown[]) => {
          sink.log(...args);
          return undefined;
        }
      },
      {
        budget: options.budget,
        compileOwner: options.compileOwner,
        hostCalls: options.hostCalls,
        moduleId: "<console>"
      }
    );
    journalConsoles.set(options.hostCalls, journalConsole);
  }

  const globals = {
    JSON: createIntrinsicObject({
      rawJSON: createSandboxClosure({
        sandbox: true,
        guest: true,
        name: "rawJSON",
        length: 1,
        call: async ([value], context) => {
          const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
          const initial = {phase: "text", index: 0};
          const frame = context?.reflectionFrame;
          const state = (frame === undefined ? initial : frame.state ??= initial) as {
            phase: string; index: number; text?: string; conversion?: PrimitiveConversionState;
          };
          const release = retainValues(budget, () => [value, state as unknown as SandboxValue]);
          try {
            if (state.phase === "text") {
              const primitive = value !== null && typeof value === "object"
                ? await objectToPrimitive(value, budget, context, new Set(), "string", false,
                  state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : value;
              if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
              if (typeof primitive === "function") throw new TypeError("Expected a sandbox value.");
              state.text = String(primitive);
              delete state.conversion;
              state.phase = "admit";
            }
            if (state.phase === "admit") {
              budget.allocateString(state.text!);
              state.phase = "scan";
            }
            while (state.index < state.text!.length) {budget.visitNode(); state.index++;}
            return createRawJson(budget.allocateString(state.text!));
          } catch (error) {
            if (frame !== undefined && state.phase !== "text" && isFatalSandboxError(error) && error.budget === "stringLength")
              resumableBudgetErrors.add(error);
            throw error;
          } finally {release();}
        }
      }),
      isRawJSON: createSandboxClosure({
        sandbox: true,
        guest: true,
        name: "isRawJSON",
        length: 1,
        call: ([value]) => isRawJson(value)
      }),
      parse: createSandboxClosure({
        sandbox: true,
        guest: true,
        length: 2,
        call: async ([text, reviver], context) => {
          const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
          return parseJson(text, reviver, budget, context);
        },
        name: "parse"
      }),
      stringify: createSandboxClosure({
        sandbox: true,
        guest: true,
        length: 3,
        call: async ([value, replacer, indent], context) => {
          const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
          return stringifyJson(value, replacer, indent, budget, context);
        },
        name: "stringify"
      })
    }),
    console: {
      error: createSandboxClosure({
        sandbox: true,
        retainedValues: () => journalConsole === undefined ? [] : [journalConsole.error],
        call: async (args, context) => {
          const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
          if (journalConsole !== undefined) return (journalConsole.error as SandboxClosure).call(args, context);
          const operation = budget.acquireCompileOwner(
            false,
            options.compileOwner ?? context?.compilation?.owner
          );
          const compilation = new CompileScope(operation.owner);
          try {
            sink.error(...args.map((value) => deepCopyFromSandbox(value, { compilation })));
            return undefined;
          } finally {
            compilation.dispose();
            operation.release();
          }
        },
        name: "error"
      }),
      log: createSandboxClosure({
        sandbox: true,
        retainedValues: () => journalConsole === undefined ? [] : [journalConsole.log],
        call: async (args, context) => {
          const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
          if (journalConsole !== undefined) return (journalConsole.log as SandboxClosure).call(args, context);
          const operation = budget.acquireCompileOwner(
            false,
            options.compileOwner ?? context?.compilation?.owner
          );
          const compilation = new CompileScope(operation.owner);
          try {
            sink.log(...args.map((value) => deepCopyFromSandbox(value, { compilation })));
            return undefined;
          } finally {
            compilation.dispose();
            operation.release();
          }
        },
        name: "log"
      })
    }
  };
  for (const method of Object.values(globals.console)) {
    const properties = materializeFunctionProperties(method as SandboxClosure);
    hostFunctionMetadata.set(properties, new Map(Object.entries(Object.getOwnPropertyDescriptors(properties))));
  }
  reflectionMethods.set(globals.JSON.parse as SandboxClosure, "JSON.parse");
  reflectionMethods.set(globals.JSON.stringify as SandboxClosure, "JSON.stringify");
  reflectionMethods.set(globals.JSON.rawJSON as SandboxClosure, "JSON.rawJSON");
  const jsonMethods = Object.entries(globals.JSON);
  for (const [name] of jsonMethods) {
    Object.defineProperty(globals.JSON, name, { enumerable: false });
  }
  Object.defineProperty(globals.JSON, Symbol.toStringTag, { value: "JSON", configurable: true });
  registerBuiltinIdentities(options.budget, { JSON: globals.JSON });
  for (const [, method] of jsonMethods) registerIntrinsicFunction(options.budget, method as SandboxClosure);
  registerIntrinsicObject(options.budget, globals.JSON);
  return globals;
}

export function copyJsonToSandbox(value: unknown, budget: Budget): SandboxValue {
  if (
    value === null ||
    value === undefined ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return value;
  }

  if (typeof value === "string") {
    return budget.allocateString(value);
  }

  if (Array.isArray(value)) {
    const leave = budget.enterCall();
    try {
      budget.allocateArrayLength(value.length);
      const copy = value.map((entry) => copyJsonToSandbox(entry, budget));
      const prototype = getSandboxPrototype(copy, budget);
      if (prototype !== null) setSandboxPrototype(copy, prototype, budget);
      return copy;
    } finally {leave();}
  }

  if (isPlainObject(value)) {
    const leave = budget.enterCall();
    try {
      const entries = Object.entries(value);
      budget.allocateCollectionEntries(entries.length);
      const copy = Object.create(null) as SandboxObject;
      const prototype = getSandboxPrototype(copy, budget);
      if (prototype !== null) setSandboxPrototype(copy, prototype, budget);
      for (const [key, entry] of entries) defineDataProperty(copy, key, copyJsonToSandbox(entry, budget));
      return copy;
    } finally {leave();}
  }

  throw new TypeError("JSON.parse(text) produced an unsupported value.");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function defineDataProperty(target: SandboxObject, key: string, value: SandboxValue): void {
  Object.defineProperty(target, key, {
    configurable: true,
    enumerable: true,
    value,
    writable: true
  });
}
