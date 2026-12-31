import {createRegexParseState, type RegexParseState} from "../regex/parse.js";
import type {PropertyOperationState} from "../property-operation-state.js";
import type {PrimitiveConversionState} from "../string-coercion.js";
import {reflectionMethods} from "../reflection-frame.js";
import {nativeStringMethods} from "../native-string-frame.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import {
  createSandboxClosure,
  createSandboxRegex,
  isSandboxClosure,
  isSandboxRegex,
  reconcileCompiledValues,
  recompileSandboxRegex,
  type SandboxCallContext,
  type SandboxClosure,
  type SandboxObject,
  type SandboxRegex,
  type SandboxValue
} from "../values.js";
import { CompileScope } from "../regex/compile-guard.js";
import { SandboxError, isFatalSandboxError, resumableBudgetErrors, type Budget, type CompileOwner } from "../budget.js";
import { objectToPrimitive, sandboxNumber, sandboxString } from "../string-coercion.js";
import { createIntrinsicObject, getSandboxPropertyDescriptor, getSandboxPrototype, installRegexPrototype, materializeFunctionProperties, registerIntrinsicObject, setSandboxPrototype, storePrototype } from "../object-model.js";
import { accessorAdapter, readPropertyDescriptor } from "../accessors.js";
import { callRegexMethod, getRegexMember, regexFlagProperties, regexSearch, type RegexMethodName } from "../methods/regex.js";
import { regexMatch, regexReplace } from "../methods/string.js";
import { invokeBuiltinClosure } from "../builtin-call.js";
import { regexpIteratorPrototypes, restoreSandboxRegExpIterator } from "../regexp-iterator.js";
import { getRegExpIteratorMember } from "../methods/regexp-iterator.js";
import { registerBuiltinIdentities, resolveIntrinsicIdentity } from "../intrinsics.js";
import { normalizeLastIndex } from "../regex/engine.js";
import { retainValues } from "../resources.js";
import { setSandboxProperty } from "../interpreter.js";
import { regexSplit } from "../methods/regex-split.js";

type RegexConstructionState = {
  phase: "match" | "constructor" | "source" | "flags" | "prototype" | "source-string" | "flags-string" | "compile";
  property: PropertyOperationState; conversion?: PrimitiveConversionState; regexLike: boolean;
  sourceValue?: SandboxValue; flagsValue?: SandboxValue; prototype?: SandboxValue; source: string; flags?: string; parser?: RegexParseState;
};

type RegexCompileState = {
  phase: "init" | "source" | "flags" | "compile"; pattern: SandboxValue; flags: SandboxValue; source: string;
  conversion?: PrimitiveConversionState; parser?: RegexParseState;
};

type RegexMatchAllState = {
  phase: "input" | "input-admit" | "constructor" | "species" | "flags" | "flags-string" | "flags-admit" | "construct" | "cursor" | "cursor-number" | "set" | "iterator";
  property: PropertyOperationState; conversion?: PrimitiveConversionState;
  string?: string; species?: SandboxValue; field?: SandboxValue; flags?: string; matcher?: SandboxValue; cursor?: number;
};

export function installRegExpIteratorPrototype(budget: Budget): void {
  const prototype: SandboxObject = createIntrinsicObject();
  setSandboxPrototype(prototype, resolveIntrinsicIdentity(budget, '["%IteratorPrototype%"]'));
  Object.defineProperties(prototype, {
    next: { value: getRegExpIteratorMember("next", budget), writable: true, configurable: true },
    [Symbol.toStringTag]: { value: "RegExp String Iterator", configurable: true }
  });
  regexpIteratorPrototypes.set(budget.realm, prototype);
  registerBuiltinIdentities(budget, { "%RegExpStringIteratorPrototype%": prototype });
  registerIntrinsicObject(budget, prototype);
}

export function createRegexGlobals(options: { budget: Budget; compileOwner?: CompileOwner }): { RegExp: SandboxClosure } {
  const invoke = (construct: boolean) => async (args: readonly SandboxValue[], context?: SandboxCallContext) => {
    const budget = context?.execution === undefined ? options.budget : options.budget.forExecution(context.execution.budget);
    const selected = context?.execution === undefined ? options.compileOwner ?? context?.compilation?.owner : context.compilation?.owner;
    if (context?.compilation?.owner !== undefined && selected !== context.compilation.owner) {
      throw new SandboxError("reentry");
    }
    const operation = budget.acquireCompileOwner(false, selected);
    const compilation = context?.compilation?.owner === operation.owner
      ? context.compilation : new CompileScope(operation.owner);
    const frame = context?.reflectionFrame?.operation === "RegExp.create" ? context.reflectionFrame : undefined;
    const state: RegexConstructionState = frame?.state as unknown as RegexConstructionState | undefined
      ?? {phase: "match", property: {phase: "init"}, regexLike: false, source: ""};
    if (frame !== undefined) frame.state = state as unknown as SandboxValue;
    const retained = {};
    budget.setRetainedValues(retained, () => [...args, state.source, state.flags, state.prototype,
      state.conversion?.hook, state.parser,
      ...(state.regexLike && !isSandboxRegex(args[0]) ? [state.sourceValue, state.flagsValue] : [])]);
    const read = async (target: SandboxValue, key: PropertyKey) => {
      const descriptor = context?.getProperty === undefined ? getSandboxPropertyDescriptor(target, key, budget) : undefined;
      const value = await (context?.getProperty !== undefined
        ? context.getProperty(target, key, context.sourceReference, state.property)
        : descriptor === undefined ? undefined : readPropertyDescriptor(descriptor, target, context));
      state.property = {phase: "init"}; return value;
    };
    const string = (value: SandboxValue) => sandboxString(value, budget, context, undefined,
      state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
    try {
      const pattern = args[0], flags = args[1];
      if (state.phase === "match") {
        if (pattern !== null && typeof pattern === "object") {
          const match = await read(pattern, Symbol.match);
          state.regexLike = match === undefined ? isSandboxRegex(pattern) : Boolean(match);
        }
        state.phase = "constructor";
      }
      if (state.phase === "constructor") {
        if (!construct && state.regexLike && flags === undefined && await read(pattern, "constructor") === constructor) return pattern;
        state.phase = "source";
      }
      if (state.phase === "source") {
        if (isSandboxRegex(pattern)) {
          state.sourceValue = pattern.source; state.flagsValue = flags === undefined ? pattern.flags : flags;
          state.phase = "prototype";
        } else if (state.regexLike) {
          state.sourceValue = await read(pattern, "source"); state.phase = "flags";
        } else {
          state.sourceValue = pattern; state.flagsValue = flags; state.phase = "prototype";
        }
      }
      if (state.phase === "flags") {
        state.flagsValue = flags === undefined ? await read(pattern, "flags") : flags; state.phase = "prototype";
      }
      if (state.phase === "prototype") {
        if (construct && context?.newTarget !== undefined && context.newTarget !== constructor)
          state.prototype = await read(context.newTarget, "prototype");
        if (typeof state.prototype !== "object" || state.prototype === null)
          state.prototype = getFunctionRealmPrototype(construct ? context?.newTarget : undefined, "RegExp", prototype);
        state.phase = "source-string";
      }
      if (state.phase === "source-string") {
        state.source = state.sourceValue === undefined ? "" : await string(state.sourceValue);
        delete state.sourceValue; delete state.conversion; state.phase = "flags-string";
      }
      if (state.phase === "flags-string") {
        state.flags = state.flagsValue === undefined ? "" : await string(state.flagsValue);
        delete state.flagsValue; delete state.conversion;
        state.parser = createRegexParseState(); state.phase = "compile";
      }
      const regex = createSandboxRegex(
        state.source,
        state.flags!,
        0,
        compilation,
        state.parser
      );
      const parent = typeof state.prototype === "object" && state.prototype !== null ? state.prototype
        : getFunctionRealmPrototype(construct ? context?.newTarget : undefined, "RegExp", prototype);
      if (getSandboxPrototype(regex, budget) === parent) setSandboxPrototype(regex, parent, budget);
      else storePrototype(regex, parent);
      if (compilation !== context?.compilation) {
        reconcileCompiledValues(budget, [regex], compilation);
      }
      return regex;
    } finally {
      budget.setRetainedValues(retained, undefined);
      if (compilation !== context?.compilation) compilation.dispose();
      operation.release();
    }
  };
  const constructor = createSandboxClosure({ guest: true, sandbox: true, name: "RegExp", length: 2, call: invoke(false), construct: invoke(true) });
  reflectionMethods.set(constructor, "RegExp.create");
  Object.defineProperty(materializeFunctionProperties(constructor), "escape", {
    value: createSandboxClosure({ guest: true, sandbox: true, name: "escape", length: 1,
      call: (args, executionContext) => {
        const budget = options.budget.forExecution(executionContext?.execution?.budget ?? options.budget);
        const input = args[0];
        if (typeof input !== "string") throw new TypeError("RegExp.escape requires a string.");
        const frame = executionContext?.reflectionFrame?.operation === "RegExp.escape" ? executionContext.reflectionFrame : undefined;
        const state = frame?.state as {index: number; text: string} | undefined ?? {index: 0, text: ""};
        if (frame !== undefined) frame.state = state;
        const allocation = {};
        const initialLength = state.text.length;
        try {
          while (state.index < input.length) {
            budget.visitNode();
            const point = input.codePointAt(state.index)!;
            const character = String.fromCodePoint(point);
            let part = character;
            if (state.index === 0 && ((point >= 48 && point <= 57) ||
                (point >= 65 && point <= 90) || (point >= 97 && point <= 122))) {
              part = `\\x${point.toString(16)}`;
            } else if ("^$\\.*+?()[]{}|/".includes(character)) {
              part = "\\" + character;
            } else {
              const control = "\f\n\r\t\v".indexOf(character);
              if (control !== -1) part = "\\" + "fnrtv"[control];
              else if (",-=<>#&!%:;@~'`\"".includes(character) || character.trim() === "" ||
                       (point >= 0xd800 && point <= 0xdfff)) {
                part = point <= 0xff ? `\\x${point.toString(16).padStart(2, "0")}`
                  : `\\u${point.toString(16).padStart(4, "0")}`;
              }
            }
            // Restored text already belongs to the saved frame's measured heap.
            budget.setRetainedDataUsage(allocation, state.text.length + part.length - initialLength);
            state.text = budget.allocateString(state.text + part);
            state.index += character.length;
          }
          return state.text;
        } finally { budget.setRetainedDataUsage(allocation, 0); }
      }
    }), writable: true, configurable: true
  });
  reflectionMethods.set(Object.getOwnPropertyDescriptor(materializeFunctionProperties(constructor), "escape")!.value, "RegExp.escape");
  const prototype = createIntrinsicObject();
  Object.defineProperty(prototype, "compile", {
    value: createSandboxClosure({
      guest: true, sandbox: true, name: "compile", length: 2,
      call: async ([pattern, flags], context) => {
        const budget = context?.execution === undefined ? options.budget : options.budget.forExecution(context.execution.budget);
        const receiver = context?.thisValue;
        if (!isSandboxRegex(receiver)) throw new TypeError("RegExp.compile requires a regex receiver.");
        if (isSandboxRegex(pattern) && flags !== undefined) throw new TypeError("Cannot supply flags with a RegExp pattern.");
        const selected = context?.execution === undefined ? options.compileOwner ?? context?.compilation?.owner : context.compilation?.owner;
        if (context?.compilation?.owner !== undefined && selected !== context.compilation.owner) throw new SandboxError("reentry");
        const operation = budget.acquireCompileOwner(false, selected);
        const compilation = context?.compilation?.owner === operation.owner ? context.compilation : new CompileScope(operation.owner);
        const frame = context?.reflectionFrame?.operation === "RegExp.compile" ? context.reflectionFrame : undefined;
        const state: RegexCompileState = frame?.state as unknown as RegexCompileState | undefined
          ?? {phase: "init", pattern, flags, source: ""};
        if (frame !== undefined) frame.state = state as unknown as SandboxValue;
        const release = retainValues(budget, () => [receiver, state.pattern, state.flags, state.source, state.conversion?.hook, state.parser]);
        const string = (value: SandboxValue) => sandboxString(value, budget, context, undefined,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
        try {
          if (state.phase === "init") {
            if (isSandboxRegex(state.pattern)) {
              state.flags = state.pattern.flags; state.pattern = state.pattern.source;
            }
            state.phase = "source";
          }
          if (state.phase === "source") {
            state.source = state.pattern === undefined ? "" : await string(state.pattern);
            delete state.conversion; state.phase = "flags";
          }
          if (state.phase === "flags") {
            state.flags = state.flags === undefined ? "" : await string(state.flags);
            delete state.conversion; state.parser = createRegexParseState(); state.phase = "compile";
          }
          recompileSandboxRegex(receiver, state.source, state.flags as string, compilation, state.parser);
          return receiver;
        } finally {
          release();
          try {
            if (compilation !== context?.compilation) reconcileCompiledValues(budget, [receiver], compilation);
          } finally {
            if (compilation !== context?.compilation) compilation.dispose();
            operation.release();
          }
        }
      }
    }), writable: true, configurable: true
  });
  reflectionMethods.set(Object.getOwnPropertyDescriptor(prototype, "compile")!.value, "RegExp.compile");
  Object.defineProperty(materializeFunctionProperties(constructor), Symbol.species, {
    get: accessorAdapter(createSandboxClosure({ sandbox: true, name: "get [Symbol.species]", length: 0,
      call: (_args, context) => context?.thisValue }), "get"), configurable: true
  });
  Object.defineProperty(materializeFunctionProperties(constructor), "prototype", { value: prototype, writable: false });
  Object.defineProperty(prototype, "constructor", { value: constructor, writable: true, configurable: true });
  Object.defineProperty(prototype, Symbol.search, {
    value: createSandboxClosure({ guest: true, sandbox: true, name: "[Symbol.search]", length: 1,
      call: (args, context) => {
        const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
        return regexSearch(context?.thisValue, args[0], budget, context);
      } }),
    writable: true, configurable: true
  });
  reflectionMethods.set(Object.getOwnPropertyDescriptor(prototype, Symbol.search)!.value, "RegExp.search");
  Object.defineProperty(prototype, Symbol.match, {
    value: createSandboxClosure({ guest: true, sandbox: true, name: "[Symbol.match]", length: 1,
      call: (args, context) => {
        const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
        return regexMatch(args[0], context?.thisValue, budget, context);
      } }),
    writable: true, configurable: true
  });
  reflectionMethods.set(Object.getOwnPropertyDescriptor(prototype, Symbol.match)!.value, "RegExp.match");
  Object.defineProperty(prototype, Symbol.replace, {
    value: createSandboxClosure({ guest: true, sandbox: true, name: "[Symbol.replace]", length: 2,
      call: (args, context) => {
        const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
        return regexReplace(args[0], context?.thisValue, args[1], budget,
        (closure, values) => invokeBuiltinClosure(closure, values, budget, context, undefined), context);
      } }),
    writable: true, configurable: true
  });
  reflectionMethods.set(Object.getOwnPropertyDescriptor(prototype, Symbol.replace)!.value, "RegExp.replace");
  Object.defineProperty(prototype, Symbol.matchAll, {
    value: createSandboxClosure({ guest: true, sandbox: true, name: "[Symbol.matchAll]", length: 1,
      call: async (args, context) => {
        const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
        const target = context?.thisValue;
        if (target === null || typeof target !== "object") throw new TypeError("RegExp matchAll requires an object receiver.");
        const frame = context?.reflectionFrame?.operation === "RegExp.matchAll" ? context.reflectionFrame : undefined;
        const state: RegexMatchAllState = frame?.state as unknown as RegexMatchAllState | undefined
          ?? {phase: "input", property: {phase: "init"}};
        if (frame !== undefined) frame.state = state as unknown as SandboxValue;
        const release = retainValues(budget, () => [target, state.phase === "input" ? args[0] : undefined,
          state.string, state.species, state.field, state.flags, state.matcher, state.conversion?.hook]);
        const read = async (value: SandboxValue, key: PropertyKey) => {
          const descriptor = context?.getProperty === undefined ? getSandboxPropertyDescriptor(value, key, budget) : undefined;
          const result = await (context?.getProperty !== undefined
            ? context.getProperty(value, key, context.sourceReference, state.property)
            : descriptor === undefined ? undefined : readPropertyDescriptor(descriptor, value, context));
          state.property = {phase: "init"}; return result;
        };
        try {
          if (state.phase === "input") {
            const input = args[0];
            const primitive = input !== null && typeof input === "object"
              ? await objectToPrimitive(input, budget, context, new Set(), "string", false,
                state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : input;
            if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
            state.string = String(primitive); delete state.conversion; state.phase = "input-admit";
          }
          if (state.phase === "input-admit") {
            budget.allocateString(state.string!); state.phase = "constructor";
          }
          if (state.phase === "constructor") {
            state.field = await read(target, "constructor"); state.species = constructor; state.phase = "species";
          }
          if (state.phase === "species") {
            if (state.field !== undefined) {
              if (state.field === null || typeof state.field !== "object") throw new TypeError("Invalid RegExp species constructor.");
              state.species = await read(state.field, Symbol.species);
              if (state.species === null || state.species === undefined) state.species = constructor;
            }
            delete state.field;
            if (!isSandboxClosure(state.species) || state.species.construct === undefined) throw new TypeError("RegExp species must be a constructor.");
            state.phase = "flags";
          }
          if (state.phase === "flags") {state.field = await read(target, "flags"); state.phase = "flags-string";}
          if (state.phase === "flags-string") {
            const value = state.field;
            const primitive = value !== null && typeof value === "object"
              ? await objectToPrimitive(value, budget, context, new Set(), "string", false,
                state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : value;
            if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
            state.flags = String(primitive); delete state.field; delete state.conversion; state.phase = "flags-admit";
          }
          if (state.phase === "flags-admit") {
            budget.allocateString(state.flags!); state.phase = "construct";
          }
          if (state.phase === "construct") {
            state.matcher = await invokeBuiltinClosure(state.species as SandboxClosure, [target, state.flags], budget, context, undefined, true);
            state.phase = "cursor";
          }
          if (state.phase === "cursor") {state.field = await read(target, "lastIndex"); state.phase = "cursor-number";}
          if (state.phase === "cursor-number") {
            state.cursor = normalizeLastIndex(await sandboxNumber(state.field, budget, context, false,
              state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}));
            delete state.field; delete state.conversion; state.phase = "set";
          }
          if (state.phase === "set") {
            await setSandboxProperty(state.matcher, "lastIndex", state.cursor!, budget, true, context, true, state.property);
            state.property = {phase: "init"}; state.phase = "iterator";
          }
          return restoreSandboxRegExpIterator({matcher: state.matcher, input: state.string!, exhausted: false,
            global: state.flags!.includes("g"), unicode: state.flags!.includes("u") || state.flags!.includes("v")}, undefined, budget, state.property.lookup ??= {});
        } catch (error) {
          if (frame !== undefined && (state.phase === "input-admit" || state.phase === "flags-admit") && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
          throw error;
        } finally { release(); }
      } }),
    writable: true, configurable: true
  });
  reflectionMethods.set(Object.getOwnPropertyDescriptor(prototype, Symbol.matchAll)!.value, "RegExp.matchAll");
  Object.defineProperty(prototype, Symbol.split, {
    value: createSandboxClosure({ guest: true, sandbox: true, name: "[Symbol.split]", length: 2,
      call: (args, context) => {
        const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
        return regexSplit(context?.thisValue, args[0], args[1], constructor, budget, context);
      } }),
    writable: true, configurable: true
  });
  reflectionMethods.set(Object.getOwnPropertyDescriptor(prototype, Symbol.split)!.value, "RegExp.split");
  for (const name of ["exec", "test", "toString"] as RegexMethodName[]) {
    Object.defineProperty(prototype, name, {
      value: createSandboxClosure({ sandbox: true, name, length: name === "toString" ? 0 : 1,
        call: (args, context) => {
          const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
          return callRegexMethod(context?.thisValue, name, args, budget, context);
        } }),
      writable: true, configurable: true
    });
  }
  nativeStringMethods.set(Object.getOwnPropertyDescriptor(prototype, "toString")!.value, "regexp-to-string");
  for (const name of ["exec", "test"] as const)
    reflectionMethods.set(Object.getOwnPropertyDescriptor(prototype, name)!.value, name === "exec" ? "RegExp.exec" : "RegExp.test");
  for (const name of ["source", "flags", ...Object.keys(regexFlagProperties)]) {
    const getter = createSandboxClosure({ sandbox: true, name: `get ${name}`, length: 0,
      call: (_args, context) => {
        const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
        const receiver = context?.thisValue;
        if (name === "flags") {
          if (receiver === null || typeof receiver !== "object") throw new TypeError("RegExp flags requires an object receiver.");
          return getRegexMember(receiver as SandboxRegex, name, budget, context);
        }
        if (receiver === prototype) return name === "source" ? "(?:)" : undefined;
        if (!isSandboxRegex(receiver)) throw new TypeError("RegExp accessor requires a regex receiver.");
        return getRegexMember(receiver, name, budget, context);
      }
    });
    if (name === "flags" || name === "source") reflectionMethods.set(getter, name === "flags" ? "RegExp.flags" : "RegExp.source");
    Object.defineProperty(prototype, name, { get: accessorAdapter(getter, "get"), configurable: true });
  }
  installRegexPrototype(options.budget, prototype, constructor);
  return { RegExp: constructor };
}
