import { createConsoleJsonGlobals } from "./globals/console-json.js";
import { createCollectionGlobals } from "./globals/collections.js";
import { createWeakCollectionGlobals } from "./globals/weak-collections.js";
import { installCollectionIteratorPrototypes } from "./globals/collection-prototypes.js";
import { createNumericTypedArrayGlobal, createNumericTypedArrayPrototypes } from "./globals/numeric-typed-array.js";
import { numericTypedArrayConstructors } from "./typed-array.js";
import type { SandboxClosure } from "./values.js";
import { declareHostOperation, wrapCallerInjectedBindings } from "./host-bridge.js";
import { createErrorGlobals, createErrorPrototypes } from "./globals/error.js";
import { createMathGlobals } from "./globals/math.js";
import { createRegexGlobals, installRegExpIteratorPrototype } from "./globals/regex.js";
import { createMiscGlobals } from "./globals/misc.js";
import { createNumericParsers } from "./globals/numeric-parsers.js";
import { createUriGlobals } from "./globals/uri.js";
import { createObjectArrayGlobals } from "./globals/object-array.js";
import { createArrayFromAsync } from "./globals/array-from-async.js";
import { createFunctionPrototype, installDynamicFunctionConstructors } from "./globals/function.js";
import { createEvalGlobal } from "./globals/eval.js";
import { createGeneratorPrototypes } from "./globals/generator.js";
import { createPromiseGlobals } from "./promise.js";
import { createDateGlobal } from "./globals/date.js";
import { createTemporalGlobal } from "./globals/temporal.js";
import { createIteratorGlobal } from "./globals/iterator.js";
import { createDisposableStackGlobal } from "./globals/disposable-stack.js";
import { createAsyncDisposableStackGlobal } from "./globals/async-disposable-stack.js";
import { createSymbolGlobal } from "./globals/symbol.js";
import { createBigIntGlobal } from "./globals/bigint.js";
import { createArrayBufferGlobal } from "./globals/array-buffer.js";
import { createDataViewGlobal } from "./globals/data-view.js";
import { createTextEncoderGlobal } from "./globals/text-encoder.js";
import { createReflectGlobal } from "./globals/reflect.js";
import { createAtomicsGlobal } from "./globals/atomics.js";
import { createSharedArrayBufferGlobal } from "./globals/shared-array-buffer.js";
import { createWeakRefGlobal } from "./globals/weak-ref.js";
import { createFinalizationRegistryGlobal } from "./globals/finalization-registry.js";
import { createProxyGlobal } from "./globals/proxy.js";
import { activeFunctionRealmPrototypes } from "./function-realm.js";
import { createIntlGlobal } from "./globals/intl.js";
import type { RunClock } from "../run.js";
import { builtinGlobalObjects, mutableBuiltinBindings, registerBuiltinIdentities } from "./intrinsics.js";
import { completeIntrinsicObjectInitialization, createIntrinsicObject, getSandboxPrototype, registerIntrinsicFunction, registerIntrinsicObject, setSandboxPrototype } from "./object-model.js";

const readTimeZone = () => new Intl.DateTimeFormat().resolvedOptions().timeZone;

export function createBuiltinBindings(
  options: Parameters<typeof createConsoleJsonGlobals>[0] & { random?: () => number; clock?: RunClock; functionHasInstance?: boolean; errorPrototypes?: boolean; typedArrayPrototypes?: boolean }
) {
  activeFunctionRealmPrototypes.delete(options.budget.realm);
  const numericParsers = createNumericParsers(options.budget);
  const objectArrayGlobals = createObjectArrayGlobals({ ...options, numericParsers });
  const date = createDateGlobal(options);
  const temporalZone = wrapCallerInjectedBindings({ timeZoneId: declareHostOperation(readTimeZone, "re-issue") },
    { ...options, moduleId: "<Temporal.Now>" }).timeZoneId as SandboxClosure;
  const baseBindings = {
    eval: createEvalGlobal(options.budget),
    ...createConsoleJsonGlobals(options),
    ...createCollectionGlobals(options),
    ...createWeakCollectionGlobals(options.budget),
    ...Object.fromEntries(Object.entries(numericTypedArrayConstructors).map(([name, Native]) =>
      [name, createNumericTypedArrayGlobal(options.budget, options.typedArrayPrototypes !== false, Native)])) as Record<keyof typeof numericTypedArrayConstructors, SandboxClosure>,
    Date: date,
    Temporal: createTemporalGlobal(options.budget, date.properties!.now as SandboxClosure, temporalZone),
    Symbol: createSymbolGlobal(options.budget),
    BigInt: createBigIntGlobal(options.budget),
    ...createErrorGlobals({ ...options, errorPrototypes: options.errorPrototypes !== false }),
    ...createMathGlobals({ random: options.random, budget: options.budget }),
    ...objectArrayGlobals,
    Iterator: createIteratorGlobal(options.budget),
    DisposableStack: createDisposableStackGlobal(options.budget),
    AsyncDisposableStack: createAsyncDisposableStackGlobal(options.budget),
    Reflect: createReflectGlobal(options.budget),
    Atomics: createAtomicsGlobal(options.budget),
    SharedArrayBuffer: createSharedArrayBufferGlobal(options.budget),
    WeakRef: createWeakRefGlobal(options.budget),
    FinalizationRegistry: createFinalizationRegistryGlobal(options.budget),
    Proxy: createProxyGlobal(options.budget),
    Intl: createIntlGlobal(options.budget, date.properties!.now as SandboxClosure),
    ArrayBuffer: createArrayBufferGlobal(options.budget),
    DataView: createDataViewGlobal(options.budget),
    TextEncoder: createTextEncoderGlobal(options.budget),
    ...createMiscGlobals({ ...options, numericParsers }),
    ...createUriGlobals(options.budget),
    ...createPromiseGlobals(options),
    ...createRegexGlobals(options)
  };
  installCollectionIteratorPrototypes(options.budget);
  installRegExpIteratorPrototype(options.budget);
  const bindings = {...baseBindings, Function: createFunctionPrototype(options.budget, options.functionHasInstance)};
  Object.defineProperty(bindings.Array.properties!, "fromAsync", {
    value: createArrayFromAsync(options.budget, {
      call: bindings.Reflect.apply, define: bindings.Object.properties!.defineProperty,
      object: bindings.Object, array: bindings.Array, TypeError: bindings.TypeError
    }), writable: true, configurable: true
  });
  if (options.typedArrayPrototypes !== false) createNumericTypedArrayPrototypes(options.budget, bindings);
  if (options.errorPrototypes !== false) createErrorPrototypes(options.budget, bindings);
  createGeneratorPrototypes(options.budget, {call: bindings.Reflect.apply, TypeError: bindings.TypeError});
  installDynamicFunctionConstructors(options.budget, bindings.Function);
  registerBuiltinIdentities(options.budget, bindings);
  registerIntrinsicFunction(options.budget, bindings.Array.properties!.fromAsync as SandboxClosure);
  completeIntrinsicObjectInitialization(options.budget, bindings.Array);
  mutableBuiltinBindings.set(bindings, new Set(Object.keys(bindings).filter(name =>
    name !== "Infinity" && name !== "NaN" && name !== "undefined")));
  const globalObject = createIntrinsicObject();
  // Builtins already have canonical identities; register only the new root.
  registerBuiltinIdentities(options.budget, {globalThis: globalObject});
  for (const [name, value] of Object.entries({...bindings, undefined})) {
    const mutable = name !== "Infinity" && name !== "NaN" && name !== "undefined";
    Object.defineProperty(globalObject, name, {value, writable: mutable, configurable: mutable});
  }
  Object.defineProperty(globalObject, "globalThis", {value: globalObject, writable: true, configurable: true});
  setSandboxPrototype(globalObject, getSandboxPrototype(globalObject, options.budget), options.budget);
  registerIntrinsicObject(options.budget, globalObject, false);
  builtinGlobalObjects.set(bindings, globalObject);
  return bindings;
}
