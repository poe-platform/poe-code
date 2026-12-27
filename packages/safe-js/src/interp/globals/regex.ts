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
import { SandboxError, type Budget, type CompileOwner } from "../budget.js";
import { sandboxNumber, sandboxString } from "../string-coercion.js";
import { createIntrinsicObject, getSandboxPropertyDescriptor, installRegexPrototype, materializeFunctionProperties, registerIntrinsicObject, setSandboxPrototype } from "../object-model.js";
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
    let source = "";
    let retainedSource: SandboxValue;
    let retainedFlags: SandboxValue;
    let retainedPrototype: SandboxValue;
    const retained = {};
    budget.setRetainedValues(retained, () => [...args, source, retainedSource, retainedFlags, retainedPrototype]);
    try {
      const pattern = args[0];
      const flags = args[1];
      const read = (key: PropertyKey) => {
        const descriptor = getSandboxPropertyDescriptor(pattern, key, budget);
        if (context?.getProperty !== undefined) return context.getProperty(pattern, key);
        return descriptor === undefined ? undefined : readPropertyDescriptor(descriptor, pattern, context);
      };
      let regexLike = false;
      if (pattern !== null && typeof pattern === "object") {
        const match = await read(Symbol.match);
        regexLike = match === undefined ? isSandboxRegex(pattern) : Boolean(match);
      }
      if (!construct && regexLike && flags === undefined && await read("constructor") === constructor) return pattern;
      let sourceValue: SandboxValue = pattern;
      let flagsValue: SandboxValue = flags;
      if (isSandboxRegex(pattern)) {
        sourceValue = pattern.source;
        if (flags === undefined) flagsValue = pattern.flags;
      } else if (regexLike) {
        sourceValue = retainedSource = await read("source");
        if (flags === undefined) flagsValue = retainedFlags = await read("flags");
      }
      if (construct && context?.newTarget !== undefined && context.newTarget !== constructor) {
        retainedPrototype = context.getProperty !== undefined
          ? await context.getProperty(context.newTarget, "prototype")
          : await readPropertyDescriptor(getSandboxPropertyDescriptor(context.newTarget, "prototype", budget) ?? { value: undefined }, context.newTarget, context);
      }
      source = sourceValue === undefined ? "" : await sandboxString(sourceValue, budget, context);
      retainedSource = undefined;
      const flagText = flagsValue === undefined ? "" : await sandboxString(flagsValue, budget, context);
      retainedFlags = undefined;
      const regex = createSandboxRegex(
        source,
        flagText,
        0,
        compilation
      );
      setSandboxPrototype(regex,
        typeof retainedPrototype === "object" && retainedPrototype !== null ? retainedPrototype
          : getFunctionRealmPrototype(construct ? context?.newTarget : undefined, "RegExp", prototype),
        budget);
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
  Object.defineProperty(materializeFunctionProperties(constructor), "escape", {
    value: createSandboxClosure({ guest: true, sandbox: true, name: "escape", length: 1,
      call: (args, executionContext) => {
        const budget = options.budget.forExecution(executionContext?.execution?.budget ?? options.budget);
        const input = args[0];
        if (typeof input !== "string") throw new TypeError("RegExp.escape requires a string.");
        const allocation = {};
        let escaped = "";
        try {
          for (const character of input) {
            budget.visitNode();
            const point = character.codePointAt(0)!;
            let part = character;
            if (escaped.length === 0 && ((point >= 48 && point <= 57) ||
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
            budget.setRetainedDataUsage(allocation, escaped.length + part.length);
            escaped = budget.allocateString(escaped + part);
          }
          return escaped;
        } finally { budget.setRetainedDataUsage(allocation, 0); }
      }
    }), writable: true, configurable: true
  });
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
        let source = "";
        const release = retainValues(budget, () => [receiver, pattern, flags, source]);
        try {
          if (isSandboxRegex(pattern)) {
            flags = pattern.flags;
            pattern = pattern.source;
          }
          source = pattern === undefined ? "" : await sandboxString(pattern, budget, context);
          const flagText = flags === undefined ? "" : await sandboxString(flags, budget, context);
          recompileSandboxRegex(receiver, source, flagText, compilation);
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
        let input: SandboxValue = args[0];
        let string: string | undefined;
        let species: SandboxValue;
        let field: SandboxValue;
        let flags: string | undefined;
        let matcher: SandboxValue;
        const release = retainValues(budget, () => [target, input, string, species, field, flags, matcher]);
        const read = (value: SandboxValue, key: PropertyKey) => {
          if (context?.getProperty !== undefined) return context.getProperty(value, key);
          const descriptor = getSandboxPropertyDescriptor(value, key, budget);
          return descriptor === undefined ? undefined : readPropertyDescriptor(descriptor, value, context);
        };
        try {
          string = await sandboxString(input, budget, context);
          input = undefined;
          field = await read(target, "constructor");
          species = constructor;
          if (field !== undefined) {
            if (field === null || typeof field !== "object") throw new TypeError("Invalid RegExp species constructor.");
            species = await read(field, Symbol.species);
            if (species === null || species === undefined) species = constructor;
          }
          field = undefined;
          if (!isSandboxClosure(species) || species.construct === undefined) throw new TypeError("RegExp species must be a constructor.");
          field = await read(target, "flags");
          flags = await sandboxString(field, budget, context);
          field = undefined;
          matcher = await invokeBuiltinClosure(species, [target, flags], budget, context, undefined, true);
          field = await read(target, "lastIndex");
          const cursor = normalizeLastIndex(await sandboxNumber(field, budget, context));
          field = undefined;
          await setSandboxProperty(matcher, "lastIndex", cursor, budget, true, context);
          return restoreSandboxRegExpIterator({ matcher, input: string, exhausted: false,
            global: flags.includes("g"), unicode: flags.includes("u") || flags.includes("v") }, undefined, budget);
        } finally {
          release();
        }
      } }),
    writable: true, configurable: true
  });
  Object.defineProperty(prototype, Symbol.split, {
    value: createSandboxClosure({ guest: true, sandbox: true, name: "[Symbol.split]", length: 2,
      call: (args, context) => {
        const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
        return regexSplit(context?.thisValue, args[0], args[1], constructor, budget, context);
      } }),
    writable: true, configurable: true
  });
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
    if (name === "flags") nativeStringMethods.set(getter, "regexp-flags");
    Object.defineProperty(prototype, name, { get: accessorAdapter(getter, "get"), configurable: true });
  }
  installRegexPrototype(options.budget, prototype, constructor);
  return { RegExp: constructor };
}
