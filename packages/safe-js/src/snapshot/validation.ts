import {hashCompilationSource} from "../parse/hash.js";
import { validateRegexPattern } from "./regex-pattern.js";
import {isNumericTypedArray} from "../interp/typed-array.js";
import { retainedAccessorClosures } from "../interp/accessors.js";
import { SnapshotValidationError, type SnapshotValidationCode, sandboxErrorNames, type SandboxErrorName } from "../error/shape.js";
import { validateBigIntData } from "./bigint.js";
import { validateRegexProperties, type RegexPropertyData } from "./regexp-properties.js";
import { wellKnownSymbols } from "../interp/symbols.js";
import { types } from "#safe-js-platform";
import type { Budget, CompileOwner } from "../interp/budget.js";
import { createSourceModule, createModuleSource, createDynamicSource, createEvalSource, type DynamicSource, type EvalSourceContext } from "../parse/dynamic-source.js";
import {builtinSources} from "../parse/function-source.js";
import { parseExecutableModule, parseSourceModule, type ParseResult } from "../parse/parser.js";
import { validateGuestHeapSource } from "./guest-heap-source.js";
import { ParseError } from "../parse/format-error.js";
import { DUMP_FORMAT_VERSION, EXECUTION_SEMANTICS, inMemoryRunSnapshots } from "./dump-format.js";
import { validateTypedArrayStorage } from "./typed-array.js";
import { validateArrayBufferStorage } from "./array-buffer.js";
import { validateSharedArrayBufferStorage } from "./shared-array-buffer.js";
import { validateDataViewStorage } from "./data-view.js";
import { restoreDateTime } from "../interp/date.js";
import { validateBoxedProperties } from "./boxed.js";
import { hasGuestObjectState, isGuestClosure, isTrackedIntrinsicObject } from "../interp/object-model.js";
import { getIntrinsicIdentity } from "../interp/intrinsics.js";
import { isSandboxModuleNamespace } from "../interp/module-namespace.js";
import { isSandboxClosure, snapshotRuntimeGetters } from "../interp/values.js";
import { validateGuestHeapNode, validateGuestHeapGraphs } from "./guest-heap-validation.js";
import { isConstructibleGuestFunction, validateGuestFunctionAst } from "./guest-ast-validation.js";
import { validateTemplateObjects } from "./template-validation.js";

const TAGGED_VALUE_KINDS = new Set([
  "arguments",
  "array",
  "fn",
  "generator",
  "host-call-side-effect",
  "map",
  "number",
  "object",
  "promise",
  "ref",
  "regex",
  "set",
  "undefined"
]);

export {SnapshotValidationError, type SnapshotValidationCode} from "../error/shape.js";

type ValidationLimits = {
  maxCallDepth: number;
  maxDepth: number;
  maxEntries: number;
  maxDataSize: number;
};

type ValidationState = {
  allowFunctions: boolean;
  allowUndefined: boolean;
  dataSize: number;
  limits: ValidationLimits;
  validateTaggedPayloads: boolean;
  dataPropertiesOnly?: boolean;
  dataPrototypes?: WeakSet<object>;
  allowHostFunctionState?: boolean;
  scopeResourceNodes?: ReadonlySet<unknown>;
  compilationStates?: ReadonlySet<unknown>;
  compilationRoot?: unknown;
};

export function validateSnapshotData(value: unknown): void {
  validateGenericValue(value, "$", 0, {
    allowFunctions: false,
    allowUndefined: false,
    dataSize: 0,
    limits: limitsFromBudget(),
    validateTaggedPayloads: false,
    dataPropertiesOnly: true,
    dataPrototypes: new WeakSet()
  });
}

export function validateDumpEnvelope(
  snapshot: unknown,
  options: { resume?: boolean; source?: string } = {}
): asserts snapshot is Record<string, unknown> {
  const limits = limitsFromBudget();
  const root = requireRecord(snapshot, "$");
  const trusted = inMemoryRunSnapshots.has(root);
  const state: ValidationState = {
    allowHostFunctionState: trusted,
    allowFunctions: trusted,
    allowUndefined: true,
    dataSize: 0,
    limits,
    validateTaggedPayloads: false,
    dataPropertiesOnly: !trusted,
    dataPrototypes: new WeakSet()
  };
  if (canPreflightRunSnapshotScalars(root)) validateRunSnapshotScalars(root);
  // run() returns a mutable envelope. Its provenance permits runtime values,
  // but cannot authorize accessors subsequently installed by its caller.
  if (types.isProxy(root)) fail("invalidType", "$", "proxy objects are not snapshot data");
  snapshotDataEntries(root, "$", state.dataPrototypes);
  if (root.version !== 1 && root.version !== DUMP_FORMAT_VERSION) {
    fail("unsupportedVersion", "$.version", `expected ${DUMP_FORMAT_VERSION}`);
  }
  requireNonEmptyString(root.sourceHash, "$.sourceHash");
  if (root.sourceType !== undefined && root.sourceType !== "module") fail("invalidValue", "$.sourceType", "unknown source grammar");
  const replayError = Object.getOwnPropertyDescriptor(root, "replayError");
  if (replayError !== undefined) {
    if (!("value" in replayError)) fail("invalidType", "$.replayError", "must be a data property");
    const reason = requireNonEmptyString(replayError.value, "$.replayError");
    fail("invalidState", "$.replayError", `snapshot is not replayable: ${reason}`);
  }
  const semanticsDescriptor = Object.getOwnPropertyDescriptor(root, "executionSemantics");
  if (semanticsDescriptor !== undefined && !("value" in semanticsDescriptor))
    fail("invalidType", "$.executionSemantics", "must be a data property");
  const semantics = semanticsDescriptor?.value;
  if (
    options.resume === true &&
    semantics !== EXECUTION_SEMANTICS && semantics !== "jobs-v6" && semantics !== "jobs-v7" && semantics !== "jobs-v8" &&
    (semantics !== undefined || ["promiseReplay", "replay", "initialInputs", "execution", "moduleGraph"].some(key => {
      const descriptor = Object.getOwnPropertyDescriptor(root, key);
      return descriptor !== undefined && (!("value" in descriptor) || descriptor.value !== undefined);
    }))
  ) {
    fail("unsupportedVersion", "$.executionSemantics",
      "incompatible execution semantics; resume with the SafeJS version that created this snapshot. Migration requires explicit reconciliation, not changing its version marker.");
  }
  validateGenericValue(root, "$", 0, state);
  validateRunSnapshotState(root, state);
  if (!trusted && root.execution !== undefined) {
    const execution = requireRecord(root.execution, "$.execution");
    if (execution.kind !== "ref") fail("invalidValue", "$.execution", "expected a saved execution frame reference");
  }
  validateDumpHeap(root, state);
  if (options.source !== undefined && root.heap !== undefined) {
    try {
      if ((root.sourceHash as string).startsWith("raw:")) {
        const execution = root.execution as {id: number};
        const compiler = (root.heap as Record<string, {syntax: {body: string}}>)[String(execution.id)];
        if (compiler.syntax.body !== options.source) throw new TypeError("Initial compilation source differs from the supplied source.");
      } else validateGuestHeapSource(root.heap as Record<string, unknown>, root.sourceType === "module"
        ? parseSourceModule(options.source).module : parseExecutableModule(options.source));
    }
    catch (error) { fail("invalidValue", "$.heap", String(error)); }
  }
}

function validateDumpHeap(root: Record<string, unknown>, state: ValidationState): void {
  const heap = root.heap === undefined ? Object.create(null) : requireRecord(root.heap, "$.heap");
  const heapIds = new Set<number>();

  for (const [key, value] of Object.entries(heap)) {
    const path = `$.heap${formatKey(key)}`;
    const id = parseHeapId(key, path);
    addUnique(heapIds, id, path);
    const entry = requireRecord(value, path);
    validateErrorType(entry, path);
    validateSymbolEntries(entry, path, state, heap);
    try {
      if (validateGuestHeapNode(entry, heap, state.limits.maxEntries)) {
        if (root.version !== 2) fail("unsupportedVersion", path, "guest heap records require dump version 2");
        continue;
      }
    } catch (error) {
      if (error instanceof SnapshotValidationError) throw error;
      fail("invalidValue", path, error instanceof Error ? error.message : "invalid guest heap record");
    }
    if (entry.kind === "regexp-iterator" || (root.version === 2 && (entry.kind === "map" || entry.kind === "set"))) {
      validateHeapValue(entry, path, state, heap);
      continue;
    }
    if (entry.kind === "regex-object") {
      validateTaggedValue(entry, path, state);
      try { if (entry.pattern !== undefined) validateRegexPattern(entry.pattern, entry.source as string, entry.flags as string, heap); }
      catch (error) { fail("invalidValue", path, String(error)); }
      continue;
    }
    if (entry.kind === "boxed") {
      validateBoxedRecord(entry, path, heap);
      continue;
    }
    if (entry.kind === "date") {
      validateDateRecord(entry, path);
      continue;
    }
    if (entry.kind === "arraybuffer" || entry.kind === "sharedarraybuffer" || entry.kind === "dataview") {
      if (entry.kind === "dataview") validateDataViewStorage(entry);
      else if (entry.kind === "sharedarraybuffer") validateSharedArrayBufferStorage(entry);
      else validateArrayBufferStorage(entry);
      validateGuestHeapNode({kind:"guest-object",state:entry.state}, heap, state.limits.maxEntries);
      continue;
    }
    if (entry.kind === "float32array" || entry.kind === "typedarray") {
      validateTypedArrayStorage(entry);
      requireRecord(entry.entries, `${path}.entries`);
      if (Object.hasOwn(entry, "state")) {
        if (Object.keys(entry.entries as object).length !== 0) fail("invalidValue", path, "ambiguous Float32Array property state");
        validateGuestHeapNode({kind:"guest-object",state:entry.state}, heap, state.limits.maxEntries);
      }
      continue;
    }
    if (entry.kind === "arguments") {
      validateArgumentsProperties(entry, path);
      continue;
    }
    if (entry.kind === "array") {
      validateArrayHeap(entry, path, state);
      continue;
    }
    if (entry.kind === "object") {
      if (Object.hasOwn(entry, "nullPrototype") && entry.nullPrototype !== false)
        fail("invalidValue", `${path}.nullPrototype`, "invalid object prototype");
      if (Object.hasOwn(entry, "sandboxNullPrototype") && entry.sandboxNullPrototype !== true)
        fail("invalidValue", `${path}.sandboxNullPrototype`, "invalid object prototype");
      requireRecord(entry.entries, `${path}.entries`);
      continue;
    }
    if (entry.kind === "symbol") {
      validateSymbolRecord(entry, path);
      continue;
    }
    fail("unknownTag", `${path}.kind`, "unknown dump heap tag");
  }

  validateDumpReferences(root, "$", 0, state, heapIds, heap, "root");
  try { validateGuestHeapGraphs(heap); }
  catch (error) { fail("invalidCycle", "$.heap", error instanceof Error ? error.message : "invalid guest scope parent graph"); }
}

const internalContinuationReferences: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "scope-frame": {moduleInput: "host-input"},
  intrinsic: { symbolRegistry: "symbol-registry" },
  "reflection-frame": {aggregate: "promise-aggregate", state: "async-cleanup"},
  "disposable-stack": {cleanup: "reflection-frame"},
  "aggregate-entry": { aggregate: "promise-aggregate" },
  "aggregate-handler": { entry: "aggregate-entry" },
  "async-function-handler": { driver: "async-function-driver" },
  "async-generator-handler": { driver: "async-generator-driver" },
  "async-generator-driver": { frame: "reflection-frame" },
  "guest-generator": { driver: "async-generator-driver" },
  "guest-promise": { generatorOwner: "async-generator-driver", asyncOwner: "async-function-driver" },
  "thenable-state": {resolution: "reflection-frame"},
  "pending-promise": { resolution: "reflection-frame", generatorOwner: "async-generator-driver", asyncOwner: "async-function-driver", adoption: "promise-adoption" },
  "async-cleanup-handler": { cleanup: "async-cleanup" },
  "async-cleanup": {frame: "reflection-frame"},
  "adoption-resolver": { bridge: "promise-adoption" }
};
const internalContinuationKinds = new Set(["host-input", "dynamic-compilation", ...Object.values(internalContinuationReferences).flatMap(Object.values), "iterator-consumer", "native-string-frame", "promise-then-frame", "iterator-helper-frame", "reflection-frame"]);
const propertyMapHeapKinds: ReadonlySet<unknown> = new Set([
  "object", "array", "regexp-iterator", "collection-iterator", "float32array", "typedarray"
]);

function validateDumpReferences(
  value: unknown,
  path: string,
  depth: number,
  state: ValidationState,
  heapIds: Set<number>,
  heap: Record<string, unknown>,
  role: "completed-node" | "completed-result" | "completed-reference" | "module-records" | "module-record" | "root" | "heap" | "heap-node" | "scope-chain" | "scope" | "scope-map" | "scope-cells" | "scope-cell" | "namespace-bindings" | "import-target" | "expressions" | "expression" | "continuation-call" | "function-environment" | "instance-fields" | "resource-state" | "property-map" | "host-call" | "data" = "data",
  allowScopeReference = false,
  allowConstructionReference = false,
  allowThenableReference = false,
  allowSourceReference = false,
  allowedContinuationKind?: string
): void {
  if (role === "root") {
    if (typeof value === "object" && value !== null && "sourceHash" in value &&
        typeof value.sourceHash === "string" && value.sourceHash.startsWith("raw:")) {
      const root = value as Record<string, unknown>;
      const scopes = root.scopeChain as Array<{bindings: Record<string, unknown>}> | undefined;
      const execution = root.execution ?? scopes?.[0]?.bindings.execution;
      const reference = requireRecord(execution, "$.execution");
      const compiler = heap[String(reference.id)] as {kind?: string; syntax?: {kind?: string; body?: string; importSpecifiers?: string[]; compactAst?: boolean; sharedPositions?: boolean}; parsing?: boolean} | undefined;
      if (reference.kind !== "ref" || compiler?.kind !== "dynamic-compilation" || compiler.parsing !== undefined ||
          compiler.syntax?.kind !== (root.sourceType === "module" ? "module" : "executable"))
        fail("invalidValue", "$.execution", "expected pending initial compilation");
      const syntax = compiler.syntax!;
      if (typeof syntax.body !== "string" ||
          hashCompilationSource(syntax.body, root.sourceType as "module" | undefined, syntax.importSpecifiers) !== root.sourceHash ||
          (root.sourceType === "module" ? syntax.compactAst !== true || syntax.sharedPositions !== true || syntax.importSpecifiers !== undefined
            : syntax.compactAst !== undefined || syntax.sharedPositions !== undefined))
        fail("invalidValue", "$.execution", "initial compilation does not match its source and grammar");
      const allowed = new Set(["version", "executionSemantics", "sourceHash", "sourceType", "bindings", "execution", "heap",
        ...(scopes === undefined ? [] : ["scopeChain", "currentAstNodeId", "callStack", "pendingPromises", "moduleBindings"])]);
      if (Object.keys(root).some(key => root[key] !== undefined && !allowed.has(key)) ||
          Object.keys(root.bindings ?? {}).length !== 0 ||
          scopes !== undefined && (scopes.length !== 1 || Object.keys(scopes[0].bindings).join() !== "execution" ||
            root.currentAstNodeId !== 0 || (root.callStack as unknown[]).length !== 0 ||
            (root.pendingPromises as unknown[]).length !== 0 || Object.keys(root.moduleBindings as object).length !== 0) ||
          Object.values(heap).some(raw => !["dynamic-compilation", "object", "array", "map", "set"].includes(String((raw as {kind?: string}).kind))))
        fail("invalidValue", "$", "initial compilation cannot contain execution state");
      state.compilationRoot = execution;
    }
    const resources = new Set<unknown>();
    for (const rawNode of Object.values(heap)) {
      const node = rawNode as Record<string, unknown>;
      if (node.kind !== "scope-frame" || node.resourceState === null || typeof node.resourceState !== "object") continue;
      const reference = node.resourceState as Record<string, unknown>;
      if (reference.kind === "ref") resources.add(heap[String(reference.id)]);
    }
    state.scopeResourceNodes = resources;
    const compilations = new Set<unknown>();
    const root = value as Record<string, unknown>;
    const preparation = root.sourcePreparation ?? (root.scopeChain as Array<{bindings: Record<string, unknown>}> | undefined)?.[0]?.bindings.sourcePreparation;
    if (preparation !== undefined) {
      const reference = requireRecord(preparation, "$.sourcePreparation");
      const saved = reference.kind === "ref"
        ? requireRecord((heap[String(reference.id)] as {entries?: unknown})?.entries, "$.sourcePreparation") : reference;
      if (Object.keys(saved).some(key => !["source", "filename", "compilation"].includes(key)) ||
          typeof saved.source !== "string" || typeof saved.filename !== "string")
        fail("invalidValue", "$.sourcePreparation", "expected saved realm source and filename");
      const cursor = requireRecord(saved.compilation, "$.sourcePreparation.compilation");
      const compiler = requireRecord(heap[String(cursor.id)], "$.sourcePreparation.compilation");
      if (cursor.kind !== "ref" || compiler.kind !== "dynamic-compilation" ||
          typeof compiler.index !== "number" || compiler.index > saved.source.length)
        fail("invalidValue", "$.sourcePreparation.compilation", "expected a realm compiler cursor");
      if (compiler.syntax !== undefined) {
        const syntax = requireRecord(compiler.syntax, "$.sourcePreparation.compilation.syntax");
        const classic = root.realm === undefined ? undefined : requireRecord(root.realm, "$.realm").classicScripts;
        if (syntax.body !== saved.source || !["eval", "executable"].includes(String(syntax.kind)) ||
            classic !== undefined && syntax.kind !== (classic ? "eval" : "executable") ||
            syntax.kind === "executable" && syntax.importSpecifiers !== undefined)
          fail("invalidValue", "$.sourcePreparation.compilation.syntax", "pending compilation does not match realm source and grammar");
        if (syntax.kind === "eval") {
          const context = requireRecord(syntax.context, "$.sourcePreparation.compilation.syntax.context");
          if (syntax.compactAst !== true || context.strict !== false || context.newTarget !== false ||
              context.superProperty !== false || context.superCall !== false || context.arguments !== true ||
              !Array.isArray(context.privateNames) || context.privateNames.length !== 0)
            fail("invalidValue", "$.sourcePreparation.compilation.syntax", "pending compilation does not match realm context");
        }
      }
      compilations.add(saved);
    }
    for (const raw of Object.values(heap)) {
      const frame = raw as Record<string, unknown>;
      if (frame.kind === "source-module-graph") for (const progress of frame.preparing as unknown[] ?? []) compilations.add(progress);
      if (frame.kind === "pending-promise") for (const progress of (frame.hostCall as {nested?: Array<{compilation?: unknown}>} | undefined)?.nested ?? [])
        if (progress.compilation !== undefined) compilations.add(progress);
      if (frame.kind !== "reflection-frame" || !["Function.create", "AsyncFunction.create", "GeneratorFunction.create", "AsyncGeneratorFunction.create"].includes(String(frame.operation))) continue;
      const owner = heap[String((frame.state as {id?: number})?.id)] as {entries?: unknown} | undefined;
      if (owner?.entries !== undefined) compilations.add(owner.entries);
    }
    state.compilationStates = compilations;
  }
  if (value === null || typeof value !== "object") return;
  if (depth > state.limits.maxDepth)
    fail("budgetExceeded", path, `exceeds nesting limit ${state.limits.maxDepth}`);
  if (Array.isArray(value)) {
    value.forEach((entry, index) =>
      validateDumpReferences(entry, `${path}[${index}]`, depth + 1, state, heapIds, heap,
        role === "module-records" ? "module-record" : role === "scope-cells" ? "scope-cell" : role === "scope-chain" ? "scope" : "data")
    );
    return;
  }

  const record = value as Record<string, unknown>;
  if (role !== "property-map" && record.kind === "ref") {
    const id = requireSafeInteger(record.id, `${path}.id`, 1);
    if (!heapIds.has(id)) fail("danglingReference", `${path}.id`, `unknown heap value ${id}`);
    const targetKind = String((heap[String(id)] as Record<string, unknown>).kind);
    if (targetKind === "guest-generator" && (heap[String(id)] as Record<string, unknown>).syncFrame !== undefined && allowedContinuationKind !== "sync-frame")
      fail("invalidValue", path, "Internal call frames cannot be guest data");
    if (internalContinuationKinds.has(targetKind) && targetKind !== allowedContinuationKind && !(["native-string-frame", "promise-then-frame", "iterator-helper-frame", "reflection-frame"].includes(targetKind) && allowedContinuationKind === "sync-frame"))
      fail("invalidValue", path, "Internal continuation records cannot be guest data");
    if (state.scopeResourceNodes?.has(heap[String(id)]) && allowedContinuationKind !== "resource-scope")
      fail("invalidValue", path, "Internal continuation records cannot be guest data");
    if ((heap[String(id)] as Record<string, unknown>).kind === "scope-frame" && !allowScopeReference)
      fail("invalidValue", path, "Internal scopes cannot be guest data");
    if (["guest-source", "guest-script", "builtin-source"].includes(String((heap[String(id)] as Record<string, unknown>).kind)) && !allowSourceReference)
      fail("invalidValue", path, "Internal source records cannot be guest data");
    if ((heap[String(id)] as Record<string, unknown>).kind === "construction-environment" && !allowConstructionReference)
      fail("invalidValue", path, "Internal construction environments cannot be guest data");
    if ((heap[String(id)] as Record<string, unknown>).kind === "thenable-state" && !allowThenableReference)
      fail("invalidValue", path, "Internal thenable states cannot be guest data");
  }
  for (const [key, entry] of Object.entries(record)) {
    const childRole = role === "root" && key === "heap" ? "heap" : role === "heap" ? "heap-node"
      : role === "root" && key === "scopeChain" ? "scope-chain"
      : (role === "root" || role === "scope") && key === "bindings" ? "property-map"
      : role === "heap-node" && record.kind === "pending-promise" && key === "hostCall" ? "host-call"
      : role === "heap-node" && key === "entries" && state.scopeResourceNodes?.has(record) ? "resource-state"
      : role === "heap-node" && propertyMapHeapKinds.has(record.kind) && key === "entries" ? "property-map"
      : role === "heap-node" && (record.kind === "guest-function" || record.kind === "guest-generator") && key === "environment" ? "function-environment"
      : role === "heap-node" && record.kind === "guest-generator" && key === "blockScopes" ? "scope-map"
      : role === "heap-node" && record.kind === "guest-generator" && key === "expressionStates" ? "expressions"
      : role === "heap-node" && record.kind === "guest-generator" && key === "completedNode" ? "completed-node"
      : role === "completed-node" && key === "reference" ? "completed-reference"
      : role === "completed-node" && key === "result" ? "completed-result"
      : role === "completed-result" && key === "tailCall" ? "continuation-call"
      : role === "heap-node" && record.kind === "guest-generator" && key === "returnResolution" ? "continuation-call"
      : role === "heap-node" && record.kind === "source-module-graph" && key === "records" ? "module-records"
      : role === "heap-node" && record.kind === "scope-frame" && key === "cells" ? "scope-cells"
      : role === "heap-node" && record.kind === "module-namespace" && key === "bindings" ? "namespace-bindings"
      : role === "namespace-bindings" || role === "scope-cell" && key === "importTarget" ? "import-target"
      : role === "expression" && (record.kind === "declaration" || record.kind === "update" || record.kind === "unary" || record.kind === "template" || record.kind === "identifier-assignment" || record.kind === "member-assignment" || record.kind === "binary" || record.kind === "iterator-acquire" || record.kind === "for-in" || record.kind === "for-of-iterator" || record.kind === "yield-delegate" || record.kind === "spread" || record.kind === "object-spread" || record.kind === "object-rest" || record.kind === "array-pattern" || record.kind === "object-pattern" || record.kind === "object") && key === "call" ? "continuation-call"
      : role === "heap-node" && ["promise-reaction", "thenable-state", "iterator-consumer", "native-string-frame", "promise-then-frame", "iterator-helper-frame", "reflection-frame"].includes(String(record.kind)) && key === "call" ? "continuation-call"
      : role === "heap-node" && record.kind === "construction-environment" && key === "fields" ? "instance-fields"
      : role === "expressions" ? "expression" : "data";
    const scopeField = (role === "completed-reference" && ["scope", "globalEnvironment"].includes(key)) || (role === "instance-fields" && key === "scope") || (role === "root" && key === "rootScope") || (role === "module-record" && key === "scope") || (role === "import-target" && key === "scope") || role === "scope-map" || (role === "expression" && (
      (["binding", "update", "identifier-assignment", "array-pattern", "object-pattern"].includes(String(record.kind)) && key === "referenceScope") ||
      (record.kind === "binding" && ["scope", "globalEnvironment"].includes(key)) || (record.kind === "class" && ["initializerScope", "privateScope"].includes(key)) ||
      (record.kind === "for" && ["loopScope", "activeScope"].includes(key)) || (["class", "switch", "for-in", "for-of-array", "for-of-iterator"].includes(String(record.kind)) && key === "scope")
    )) || role === "heap-node" && (
      (record.kind === "scope-frame" && key === "parent") ||
      (record.kind === "intrinsic" && key === "globalScope") ||
      ((record.kind === "source-module-graph" || record.kind === "module-namespace") && key === "scope") ||
      (record.kind === "construction-environment" && key === "thisScope") ||
      ((record.kind === "guest-function" || record.kind === "guest-class" || record.kind === "mapped-arguments") && key === "scope") ||
      (record.kind === "guest-generator" && ["scope", "closureScope", "suspendedScope"].includes(key))
    );
    validateDumpReferences(entry, `${path}${formatKey(key)}`, depth + 1, state, heapIds, heap, childRole, scopeField,
      (role === "function-environment" || role === "continuation-call" || role === "expression" && ["call", "new", "tagged"].includes(String(record.kind))) && key === "construction",
      role === "heap-node" && ((record.kind === "thenable-resolver" && key === "continuation") ||
        (record.kind === "pending-promise" && key === "thenable")),
      role === "heap-node" && ["guest-function", "guest-class", "guest-generator", "guest-array"].includes(String(record.kind)) && key === "dynamicSource",
      ((role === "host-call" && key === "output") || (role === "heap-node" && record.kind === "reflection-frame" && record.operation === "Host.output" && key === "state") || (key === "execution" && (role === "root" || role === "property-map")) || (role === "heap-node" && record.kind === "host-input" && key === "previous")) && (heap[String((entry as {id?: number})?.id)] as {kind?: string})?.kind === "host-input" ? "host-input" :
      entry === state.compilationRoot || role === "heap-node" && record.kind === "reflection-frame" && record.operation === "Eval.parse" && key === "state" ||
        state.compilationStates?.has(record) && key === "compilation" ? "dynamic-compilation"
        : (role === "continuation-call" || role === "expression" && (record.kind === "call" || record.kind === "tagged" || record.kind === "new")) && key === "consumer" ? "iterator-consumer"
        : (role === "continuation-call" || role === "expression" && (record.kind === "field" || record.kind === "class" || record.kind === "await" || record.kind === "yield-delegate" || record.kind === "for-of-iterator" || record.kind === "dynamic-import" || record.kind === "array-call" || record.kind === "binding" || record.kind === "identifier-assignment" || record.kind === "update" || record.kind === "call" || record.kind === "tagged" || record.kind === "new" || record.kind === "member" || record.kind === "member-assignment" || record.kind === "binary")) && key === "frame" ? "sync-frame"
        : role === "resource-state" && key === "cleanup" ? "async-cleanup"
        : role === "resource-state" && key === "awaitFrame" ? "reflection-frame"
        : role === "heap-node" && record.kind === "scope-frame" && key === "resourceState" ? "resource-scope"
        : role === "heap-node" && record.kind === "reflection-frame" && String(record.operation).startsWith("AsyncGenerator.") && key === "state" ? "async-generator-driver"
        : role === "heap-node" ? internalContinuationReferences[String(record.kind)]?.[key] : undefined);
  }
}

function hasPlainDataFields(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || types.isProxy(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) return false;
  return keys.every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor === undefined
      ? prototype === null || Object.getOwnPropertyDescriptor(prototype, key) === undefined
      : Object.hasOwn(descriptor, "value");
  });
}

function canPreflightRunSnapshotScalars(root: Record<string, unknown>): boolean {
  if (!hasPlainDataFields(root, ["clock", "random"])) return false;
  return (root.clock === undefined || hasPlainDataFields(root.clock, ["next"])) &&
    (root.random === undefined || hasPlainDataFields(root.random, ["seed", "state", "initialState", "resumeState"]));
}

function validateRunSnapshotScalars(root: Record<string, unknown>): void {
  if (root.clock !== undefined) {
    const clock = requireRecord(root.clock, "$.clock");
    requireSafeInteger(clock.next, "$.clock.next", 0);
  }
  if (root.random !== undefined) {
    const random = requireRecord(root.random, "$.random");
    requireSafeInteger(random.seed, "$.random.seed", 0);
    requireSafeInteger(random.state, "$.random.state", 0);
    for (const field of ["initialState", "resumeState"]) {
      if (random[field] !== undefined) requireSafeInteger(random[field], `$.random.${field}`, 0);
    }
  }
}

function validateRunSnapshotState(root: Record<string, unknown>, state: ValidationState): void {
  if (root.entryPointArgs !== undefined && !Array.isArray(root.entryPointArgs)) {
    if (root.entryPointArgs === null || typeof root.entryPointArgs !== "object")
      fail("invalidType", "$.entryPointArgs", "entry-point arguments must be an array");
    const reference = root.entryPointArgs as Record<string, unknown>;
    const heap = root.heap as Record<string, {kind?: string}> | undefined;
    if (reference.kind !== "ref" || !["array", "guest-array"].includes(heap?.[String(reference.id)]?.kind ?? ""))
      fail("invalidValue", "$.entryPointArgs", "entry-point arguments must be an array");
  }
  validateRunSnapshotScalars(root);
  if (root.loopIterations !== undefined) {
    const iterations = requireRecord(root.loopIterations, "$.loopIterations");
    for (const [nodeId, value] of Object.entries(iterations)) {
      const path = `$.loopIterations${formatKey(nodeId)}`;
      requireSafeInteger(Number(nodeId), `${path}#key`, 0);
      if (typeof value === "number") {
        requireSafeInteger(value, path, 0);
        continue;
      }
      const iteration = requireRecord(value, path);
      requireSafeInteger(iteration.index, `${path}.index`, 0);
      requireArray(iteration.values, `${path}.values`, state);
    }
  }
  if (root.pendingAwaits !== undefined) {
    const pendingAwaits = requireArray(root.pendingAwaits, "$.pendingAwaits", state);
    pendingAwaits.forEach((value, index) => {
      const path = `$.pendingAwaits[${index}]`;
      const pending = requireRecord(value, path);
      if (pending.nodeId !== undefined) requireSafeInteger(pending.nodeId, `${path}.nodeId`, 0);
      const span = requireRecord(pending.span, `${path}.span`);
      const start = validatePosition(span.start, `${path}.span.start`);
      const end = validatePosition(span.end, `${path}.span.end`);
      if (start > end) {
        fail("invalidValue", `${path}.span`, "start must not exceed end");
      }
    });
  }
}

function validatePosition(value: unknown, path: string): number {
  const position = requireRecord(value, path);
  requireSafeInteger(position.line, `${path}.line`, 1);
  requireSafeInteger(position.column, `${path}.column`, 0);
  return requireSafeInteger(position.offset, `${path}.offset`, 0);
}

export function validateInterpreterSnapshot(
  snapshot: unknown,
  nodeById: ReadonlyMap<number, ParseResult>,
  budget: Budget,
  dynamicSources: Map<number, DynamicSource> = new Map(),
  owner?: CompileOwner
): asserts snapshot is Record<string, unknown> {
  // Wire nesting describes object and frame metadata, not active guest calls.
  const limits = {...limitsFromBudget(budget), maxDepth: Infinity};
  const state: ValidationState = {
    allowFunctions: false,
    allowUndefined: false,
    dataSize: 0,
    limits,
    validateTaggedPayloads: true
  };
  const dataState: ValidationState = {
    ...state, allowUndefined: true, validateTaggedPayloads: false, dataPropertiesOnly: true,
    dataPrototypes: new WeakSet(), limits: limitsFromBudget()
  };
  // Wire metadata is not guest data. Check its shape here, then enforce guest
  // collection limits below and retained data usage when restoring the graph.
  validateGenericValue(snapshot, "$", 0, dataState);
  const root = requireRecord(snapshot, "$");
  requireNonEmptyString(root.sourceHash, "$.sourceHash");
  if (root.sourceType !== undefined && root.sourceType !== "module") fail("invalidValue", "$.sourceType", "unknown source grammar");
  requireNodeId(root.currentAstNodeId, "$.currentAstNodeId", nodeById);
  const scopes = requireArray(root.scopeChain, "$.scopeChain", state);
  const calls = requireArray(root.callStack, "$.callStack", state);
  const promises = requireArray(root.pendingPromises, "$.pendingPromises", state);
  const moduleBindings = requireRecord(root.moduleBindings, "$.moduleBindings");
  const heap = root.heap === undefined ? Object.create(null) : requireRecord(root.heap, "$.heap");

  if (root.rootScope !== undefined) {
    const reference = requireRecord(root.rootScope, "$.rootScope");
    const id = requireSafeInteger(reference.id, "$.rootScope.id", 1);
    if (reference.kind !== "ref" || (heap[String(id)] as {kind?: unknown} | undefined)?.kind !== "scope-frame")
      fail("invalidValue", "$.rootScope", "expected a scope frame reference");
  }

  if (calls.length > limits.maxCallDepth) {
    fail("budgetExceeded", "$.callStack", `exceeds call-depth limit ${limits.maxCallDepth}`);
  }

  const scopeIds = new Set<string | number>();
  const parentById = new Map<string | number, string | number>();
  scopes.forEach((value, index) => {
    const path = `$.scopeChain[${index}]`;
    const scope = requireRecord(value, path);
    const id = requireSnapshotId(scope.id, `${path}.id`);
    addUnique(scopeIds, id, `${path}.id`);
    if (scope.parentId !== undefined) {
      parentById.set(id, requireSnapshotId(scope.parentId, `${path}.parentId`));
    }
    const bindings = requireRecord(scope.bindings, `${path}.bindings`);
    validateGenericValue(bindings, `${path}.bindings`, 1, state, true);
    // Older snapshots can embed caller data directly instead of using heap references.
    // Keep their data-nesting limit separate from encoded frame and property metadata.
    for (const [name, binding] of Object.entries(bindings)) {
      if (binding !== null && typeof binding === "object" && !isTaggedValueShape(binding as Record<string, unknown>))
        validateGenericValue(binding, `${path}.bindings${formatKey(name)}`, 2, {...state, dataSize: 0, limits: limitsFromBudget(budget)});
    }
  });
  for (const [id, parentId] of parentById) {
    if (!scopeIds.has(parentId))
      fail("danglingReference", scopeParentPath(scopes, id), `unknown scope ${String(parentId)}`);
  }
  validateScopeCycles(scopeIds, parentById);

  const promiseIds = new Set<string | number>();
  promises.forEach((value, index) => {
    const path = `$.pendingPromises[${index}]`;
    const promise = requireRecord(value, path);
    addUnique(promiseIds, requireSnapshotId(promise.id, `${path}.id`), `${path}.id`);
    validateValue(promise, path, 1, state);
    if (
      promise.status !== undefined &&
      !["pending", "fulfilled", "rejected"].includes(String(promise.status))
    ) {
      fail("invalidState", `${path}.status`, "unknown promise state");
    }
    if (
      promise.status === "pending" &&
      (Object.hasOwn(promise, "value") || Object.hasOwn(promise, "reason"))
    ) {
      fail("invalidState", path, "pending promise cannot contain a settled value");
    }
    if (promise.status === "fulfilled") {
      if (!Object.hasOwn(promise, "value")) {
        fail("invalidState", `${path}.value`, "fulfilled promise must contain a value");
      }
      if (Object.hasOwn(promise, "reason")) {
        fail("invalidState", path, "fulfilled promise cannot contain a rejection reason");
      }
    }
    if (promise.status === "rejected") {
      if (!Object.hasOwn(promise, "reason")) {
        fail("invalidState", `${path}.reason`, "rejected promise must contain a reason");
      }
      if (Object.hasOwn(promise, "value")) {
        fail("invalidState", path, "rejected promise cannot contain a fulfilled value");
      }
    }
    validatePendingHostCall(promise, path);
  });

  calls.forEach((value, index) => {
    const path = `$.callStack[${index}]`;
    const frame = requireRecord(value, path);
    requireNodeId(frame.astNodeId, `${path}.astNodeId`, nodeById);
    const scopeId = requireSnapshotId(frame.scopeId, `${path}.scopeId`);
    if (!scopeIds.has(scopeId))
      fail("danglingReference", `${path}.scopeId`, `unknown scope ${String(scopeId)}`);
    if (frame.awaitingPromiseId !== undefined) {
      const promiseId = requireSnapshotId(frame.awaitingPromiseId, `${path}.awaitingPromiseId`);
      if (!promiseIds.has(promiseId))
        fail(
          "danglingReference",
          `${path}.awaitingPromiseId`,
          `unknown promise ${String(promiseId)}`
        );
    }
  });

  for (const [key, value] of Object.entries(moduleBindings)) {
    requireNonEmptyString(key, `$.moduleBindings${formatKey(key)}`);
    requireNonEmptyString(value, `$.moduleBindings${formatKey(key)}`);
  }

  const heapIds = new Set<number>();
  for (const [key, value] of Object.entries(heap)) {
    const id = parseHeapId(key, `$.heap${formatKey(key)}`);
    addUnique(heapIds, id, `$.heap${formatKey(key)}`);
    validateHeapValue(value, `$.heap${formatKey(key)}`, state, heap);
    validateSymbolEntries(requireRecord(value, `$.heap${formatKey(key)}`), `$.heap${formatKey(key)}`, state, heap);
  }
  const propertyMaps = new Set<object>(scopes.map(scope => (scope as { bindings: object }).bindings));
  for (const value of Object.values(heap)) {
    const record = value as Record<string, unknown>;
    if (propertyMapHeapKinds.has(record.kind) && record.entries !== undefined) propertyMaps.add(record.entries as object);
  }
  validateReferences(root, "$", 0, state, { heapIds, nodeById, promiseIds, scopeIds, propertyMaps });
  validateDumpReferences(root, "$", 0, state, heapIds, heap, "root");
  try { validateGuestHeapGraphs(heap); }
  catch (error) { fail("invalidValue", "$.heap", String(error)); }
  for (const [key, value] of Object.entries(heap)) {
    const source = value as Record<string, unknown>;
    if (source.kind === "builtin-source") {
      const registered = builtinSources.get(String(source.name));
      if (registered === undefined) fail("invalidValue", `$.heap${formatKey(key)}`, "Unknown built-in source revision.");
      dynamicSources.set(Number(key), registered);
    }
    if (source.kind === "guest-source" || source.kind === "guest-script") {
      try {
        const compiled = source.kind === "guest-script"
          ? createEvalSource(source.body as string, source.context as EvalSourceContext, owner, undefined, {admittedSource: true})
          : source.functionKind === "source-module" ? createSourceModule(source.body as string, owner, undefined, undefined, true)
          : source.functionKind === "module" ? createModuleSource(source.body as string, owner, true)
          : createDynamicSource(source.functionKind as Exclude<DynamicSource["kind"], "eval" | "module" | "source-module">,
            source.parameters as string, source.body as string, owner, undefined, true);
        dynamicSources.set(Number(key), compiled.source);
      } catch (error) {
        if (!(error instanceof SyntaxError) && !(error instanceof ParseError)) throw error;
        fail("invalidValue", `$.heap${formatKey(key)}`, error.message);
      }
    }
  }
  const constructibility = new Map<string, boolean>();
  for (const [key, value] of Object.entries(heap)) {
    const record = value as Record<string, unknown>;
    if (record.kind === "guest-function" || record.kind === "guest-class" || record.kind === "guest-generator") {
      const nodes = record.dynamicSource === undefined ? nodeById
        : dynamicSources.get((record.dynamicSource as {id: number}).id)!.nodes;
      const id = requireNodeId(record.astNodeId, `$.heap${formatKey(key)}.astNodeId`, nodes);
      const node = nodes.get(id);
      try {
        validateGuestFunctionAst(record, node, heap, callee =>
          (callee.dynamicSource === undefined ? nodeById : dynamicSources.get((callee.dynamicSource as {id: number}).id)!.nodes).get(callee.astNodeId as number));
        if (record.kind === "guest-function") constructibility.set(key, isConstructibleGuestFunction(node as unknown as Record<string, unknown>, record));
      }
      catch (error) { fail("invalidValue", `$.heap${formatKey(key)}`, String(error)); }
    }
  }
  try { validateGuestHeapGraphs(heap, constructibility); }
  catch (error) { fail("invalidValue", "$.heap", String(error)); }
  try { validateTemplateObjects(heap, nodeById.values(), dynamicSources); }
  catch (error) { fail("invalidValue", "$.heap", String(error)); }
}

function validatePendingHostCall(
  promise: Record<string, unknown>,
  path: string
): void {
  if (promise.sideEffectTag === undefined) return;
  const tag = requireRecord(promise.sideEffectTag, `${path}.sideEffectTag`);
  if (tag.kind !== "host-call-side-effect") {
    fail("unknownTag", `${path}.sideEffectTag.kind`, "unknown host-call tag");
  }
  const callId = requireNonEmptyString(tag.callId, `${path}.sideEffectTag.callId`);
  const moduleId = requireNonEmptyString(
    tag.moduleId,
    `${path}.sideEffectTag.moduleId`
  );
  const operation = requireNonEmptyString(
    tag.operation,
    `${path}.sideEffectTag.operation`
  );
  if (String(promise.id) !== callId) {
    fail("invalidState", `${path}.sideEffectTag.callId`, "must match pending promise id");
  }
  if (promise.moduleId !== moduleId) {
    fail("invalidState", `${path}.sideEffectTag.moduleId`, "must match pending module id");
  }
  if (promise.operation !== operation) {
    fail("invalidState", `${path}.sideEffectTag.operation`, "must match pending operation");
  }
}

export function validateSnapshotSourceHash(
  snapshot: unknown
): asserts snapshot is { sourceHash: string } {
  const root = requireRecord(snapshot, "$");
  if (types.isProxy(root)) fail("invalidType", "$", "proxy objects are not snapshot data");
  snapshotDataEntries(root, "$");
  requireNonEmptyString(root.sourceHash, "$.sourceHash");
  if (root.sourceType !== undefined && root.sourceType !== "module") fail("invalidValue", "$.sourceType", "unknown source grammar");
}

function validateReferences(
  value: unknown,
  path: string,
  depth: number,
  state: ValidationState,
  refs: {
    heapIds: Set<number>;
    nodeById: ReadonlyMap<number, ParseResult>;
    promiseIds: Set<string | number>;
    scopeIds: Set<string | number>;
    propertyMaps: Set<object>;
  }
): void {
  if (value === null || typeof value !== "object") return;
  if (depth > state.limits.maxDepth)
    fail("budgetExceeded", path, `exceeds nesting limit ${state.limits.maxDepth}`);
  if (Array.isArray(value)) {
    value.forEach((entry, index) =>
      validateReferences(entry, `${path}[${index}]`, depth + 1, state, refs)
    );
    return;
  }
  const record = value as Record<string, unknown>;
  if (!refs.propertyMaps.has(record) && typeof record.kind === "string") {
    if (record.kind === "ref") {
      const id = requireSafeInteger(record.id, `${path}.id`, 1);
      if (!refs.heapIds.has(id))
        fail("danglingReference", `${path}.id`, `unknown heap value ${id}`);
    } else if (record.kind === "promise") {
      const id = requireSnapshotId(record.id, `${path}.id`);
      if (!refs.promiseIds.has(id))
        fail("danglingReference", `${path}.id`, `unknown promise ${String(id)}`);
    } else if (record.kind === "fn" || record.kind === "generator") {
      if (record.state !== "done") {
        requireNodeId(record.astNodeId, `${path}.astNodeId`, refs.nodeById);
        const scopeId = requireSnapshotId(record.capturedScopeId, `${path}.capturedScopeId`);
        if (!refs.scopeIds.has(scopeId))
          fail("danglingReference", `${path}.capturedScopeId`, `unknown scope ${String(scopeId)}`);
      }
      if (record.kind === "generator") validateGenerator(record, path, refs.nodeById);
    }
  }
  for (const [key, entry] of Object.entries(record)) {
    // Pending syntax is scalar compiler metadata, already shape-checked above.
    // Its function kind is not a legacy generator value tag.
    if (record.kind === "dynamic-compilation" && key === "syntax") continue;
    validateReferences(entry, `${path}${formatKey(key)}`, depth + 1, state, refs);
  }
}

function validateValue(value: unknown, path: string, depth: number, state: ValidationState): void {
  validateGenericValue(value, path, depth, state);
}

function validateTaggedValue(
  record: Record<string, unknown>,
  path: string,
  state: ValidationState
): void {
  switch (record.kind) {
    case "bigint":
      requireString(record.value, `${path}.value`);
      try { validateBigIntData(record.value); }
      catch { fail("invalidValue", `${path}.value`, "invalid BigInt value"); }
      return;
    case "undefined":
      return;
    case "number":
      if (!["-Infinity", "Infinity", "NaN", "-0"].includes(String(record.value))) {
        fail("invalidValue", `${path}.value`, "unknown non-finite number value");
      }
      return;
    case "fn":
      requireSafeInteger(record.astNodeId, `${path}.astNodeId`, 0);
      requireSnapshotId(record.capturedScopeId, `${path}.capturedScopeId`);
      return;
    case "generator":
      validateGeneratorShape(record, path, state);
      return;
    case "promise":
      requireSnapshotId(record.id, `${path}.id`);
      return;
    case "ref":
      requireSafeInteger(record.id, `${path}.id`, 1);
      return;
    case "regex":
      requireString(record.source, `${path}.source`);
      requireString(record.flags, `${path}.flags`);
      requireSafeInteger(record.lastIndex, `${path}.lastIndex`, 0);
      return;
    case "regex-object":
      requireString(record.source, `${path}.source`);
      requireString(record.flags, `${path}.flags`);
      if (!Object.hasOwn(record, "lastIndex")) fail("invalidValue", `${path}.lastIndex`, "missing regex cursor");
      try { validateRegexProperties(record as RegexPropertyData<unknown>); }
      catch { fail("invalidValue", path, "invalid RegExp property data"); }
      return;
    case "array":
    case "arguments":
      return;
    case "object":
      if (Object.hasOwn(record, "sandboxNullPrototype") && record.sandboxNullPrototype !== true)
        fail("invalidValue", `${path}.sandboxNullPrototype`, "invalid object prototype");
      return;
    case "map":
    case "set":
    case "collection-iterator":
    case "regexp-iterator":
      return;
  }
}

function validateGeneratorShape(
  record: Record<string, unknown>,
  path: string,
  state: ValidationState
): void {
  if (record.async !== undefined && typeof record.async !== "boolean") {
    fail("invalidType", `${path}.async`, "generator async flag must be a boolean");
  }
  if (!["start", "suspended", "done"].includes(String(record.state))) {
    fail("invalidState", `${path}.state`, "unknown generator state");
  }
  if (record.state === "done") {
    if (
      record.astNodeId !== undefined ||
      record.capturedScopeId !== undefined ||
      record.sent !== undefined ||
      record.yieldNodeId !== undefined
    ) {
      fail("invalidState", path, "done generator cannot contain resume state");
    }
    return;
  }

  requireSafeInteger(record.astNodeId, `${path}.astNodeId`, 0);
  requireSnapshotId(record.capturedScopeId, `${path}.capturedScopeId`);
  if (record.state === "start") {
    if (record.sent !== undefined || record.yieldNodeId !== undefined) {
      fail("invalidState", path, "unstarted generator cannot contain a resume cursor");
    }
    return;
  }

  requireSafeInteger(record.yieldNodeId, `${path}.yieldNodeId`, 0);
  const sent = requireArray(record.sent, `${path}.sent`, state);
  sent.forEach((completion, index) => {
    const completionPath = `${path}.sent[${index}]`;
    const candidate = requireRecord(completion, completionPath);
    if (!Object.hasOwn(candidate, "type")) {
      fail("invalidValue", `${completionPath}.type`, "completion type is required");
    }
    if (!["normal", "return", "throw"].includes(String(candidate.type))) {
      fail("invalidState", `${completionPath}.type`, "unknown generator completion type");
    }
    if (!Object.hasOwn(candidate, "value")) {
      fail("invalidValue", `${completionPath}.value`, "completion value is required");
    }
  });
}

function validateHeapValue(value: unknown, path: string, state: ValidationState, heap: Record<string, unknown>): void {
  const record = requireRecord(value, path);
  try {
    if (validateGuestHeapNode(record, heap, state.limits.maxEntries)) {
      // Guest collection lengths were checked above; these arrays encode frame and property metadata.
      validateValue(record, path, 1, {...state, validateTaggedPayloads: false, dataSize: 0,
        limits: {...state.limits, maxEntries: Infinity, maxDataSize: Infinity}});
      return;
    }
  } catch (error) {
    if (error instanceof SnapshotValidationError) throw error;
    fail("invalidValue", path, String(error));
  }
  try { if (record.kind === "regex-object" && record.pattern !== undefined) validateRegexPattern(record.pattern, record.source as string, record.flags as string, heap); }
  catch (error) { fail("invalidValue", path, String(error)); }
  validateErrorType(record, path);
  if (!["symbol", "arguments", "array", "object", "map", "set", "float32array", "typedarray", "arraybuffer", "sharedarraybuffer", "dataview", "date", "boxed", "collection-iterator", "regexp-iterator", "regex-object"].includes(String(record.kind)))
    fail("unknownTag", `${path}.kind`, "unknown heap tag");
  validateValue(record, path, 1, state);
  if (record.kind === "symbol") validateSymbolRecord(record, path);
  if (record.kind === "arguments") validateArgumentsProperties(record, path);
  if (record.kind === "array") validateArrayHeap(record, path, state);
  if (record.kind === "object") {
    if (Object.hasOwn(record, "nullPrototype") && record.nullPrototype !== false)
      fail("invalidValue", `${path}.nullPrototype`, "invalid object prototype");
    requireRecord(record.entries, `${path}.entries`);
  }
  if (record.kind === "boxed") validateBoxedRecord(record, path, heap);
  if (record.kind === "date") validateDateRecord(record, path);
  if (record.kind === "arraybuffer" || record.kind === "sharedarraybuffer" || record.kind === "dataview") {
    if (record.kind === "dataview") validateDataViewStorage(record);
    else if (record.kind === "sharedarraybuffer") validateSharedArrayBufferStorage(record);
    else validateArrayBufferStorage(record);
    validateGuestHeapNode({kind:"guest-object",state:record.state}, heap, state.limits.maxEntries);
  }
  if (record.kind === "float32array" || record.kind === "typedarray") {
    validateTypedArrayStorage(record);
    requireRecord(record.entries, `${path}.entries`);
    if (Object.hasOwn(record, "state")) {
      if (Object.keys(record.entries as object).length !== 0) fail("invalidValue", path, "ambiguous Float32Array property state");
      validateGuestHeapNode({kind:"guest-object",state:record.state}, heap, state.limits.maxEntries);
    }
  }
  if (record.kind === "map") {
    const entries = requireArray(record.entries, `${path}.entries`, state);
    entries.forEach((entry, index) => {
      if (!Array.isArray(entry) || entry.length !== 2)
        fail("invalidValue", `${path}.entries[${index}]`, "map entry must contain two values");
    });
  }
  if (record.kind === "set") requireArray(record.values, `${path}.values`, state);
  if (record.kind === "regexp-iterator") {
    if ((record.global !== undefined || record.unicode !== undefined) && (typeof record.global !== "boolean" || typeof record.unicode !== "boolean"))
      fail("invalidValue", path, "invalid RegExp iterator modes");
    if (typeof record.exhausted !== "boolean") fail("invalidValue", `${path}.exhausted`, "invalid iterator exhaustion");
    if (!Object.hasOwn(record, "matcher") || !Object.hasOwn(record, "input")) fail("invalidValue", path, "missing RegExp iterator state");
    requireRecord(record.entries, `${path}.entries`);
  }
  if (record.kind === "collection-iterator") {
    if (record.collectionKind !== "map" && record.collectionKind !== "set") fail("invalidValue", `${path}.collectionKind`, "invalid iterator brand");
    if (record.method !== "keys" && record.method !== "values" && record.method !== "entries") fail("invalidValue", `${path}.method`, "invalid iteration method");
    if (typeof record.exhausted !== "boolean") fail("invalidValue", `${path}.exhausted`, "invalid iterator exhaustion");
    requireSafeInteger(record.index, `${path}.index`, 0);
    if (!Object.hasOwn(record, "collection")) fail("invalidValue", `${path}.collection`, "missing iterator source");
    requireRecord(record.entries, `${path}.entries`);
  }
}

function validateSymbolEntries(
  record: Record<string, unknown>,
  path: string,
  state: ValidationState,
  heap: Record<string, unknown>
): void {
  if (record.symbolEntries === undefined) return;
  if (record.kind !== "object" && record.kind !== "array" && record.kind !== "date" && record.kind !== "boxed" && record.kind !== "regex-object" && record.kind !== "regexp-iterator")
    fail("invalidValue", `${path}.symbolEntries`, "symbol properties are unsupported for this heap kind");
  const entries = requireArray(record.symbolEntries, `${path}.symbolEntries`, state);
  const keys = new Set<number>();
  entries.forEach((entry, index) => {
    const entryPath = `${path}.symbolEntries[${index}]`;
    if (!Array.isArray(entry) || entry.length !== 2)
      fail("invalidValue", entryPath, "symbol entry must contain a key and value");
    const reference = requireRecord(entry[0], `${entryPath}[0]`);
    if (reference.kind !== "ref") fail("invalidValue", `${entryPath}[0]`, "expected a symbol heap reference");
    const id = requireSafeInteger(reference.id, `${entryPath}[0].id`, 1);
    const symbol = requireRecord(heap[String(id)], `${entryPath}[0]`);
    if (symbol.kind !== "symbol") fail("invalidValue", `${entryPath}[0]`, "property key must reference a symbol");
    if (keys.has(id)) fail("invalidValue", entryPath, "duplicate symbol property key");
    keys.add(id);
    validateDataDescriptor(requireRecord(entry[1], `${entryPath}[1]`), `${entryPath}[1]`);
  });
}

function validateSymbolRecord(record: Record<string, unknown>, path: string): void {
  if (record.description !== undefined)
    requireString(record.description, `${path}.description`);
  if (record.wellKnown !== undefined) {
    requireString(record.wellKnown, `${path}.wellKnown`);
    if (!Object.hasOwn(wellKnownSymbols, String(record.wellKnown)))
      fail("invalidValue", `${path}.wellKnown`, "unknown well-known symbol");
    if (Object.hasOwn(record, "description"))
      fail("invalidValue", path, "well-known symbol cannot specify a description");
  }
}

function validateBoxedRecord(record: Record<string, unknown>, path: string, heap: Record<string, unknown>): void {
  try { validateBoxedProperties(record); }
  catch { fail("invalidValue", path, "invalid boxed primitive properties"); }
  const value = record.value;
  if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") return;
  const number = requireRecord(value, `${path}.value`);
  if (number.kind === "bigint") {
    try { validateBigIntData(number.value); }
    catch { fail("invalidValue", `${path}.value`, "invalid boxed BigInt payload"); }
    return;
  }
  if (number.kind === "ref") {
    const id = requireSafeInteger(number.id, `${path}.value.id`, 1);
    const target = requireRecord(heap[String(id)], `${path}.value`);
    if (target.kind !== "symbol") fail("invalidValue", `${path}.value`, "boxed payload must reference a symbol");
    return;
  }
  if (number.kind !== "number" || !["NaN", "Infinity", "-Infinity", "-0"].includes(String(number.value)))
    fail("invalidValue", `${path}.value`, "invalid boxed primitive payload");
}

function validateDateRecord(record: Record<string, unknown>, path: string): void {
  if (Object.keys(record).some(key => !["kind", "time", "properties", "symbolEntries", "extensible", "nullPrototype"].includes(key))) fail("invalidValue", path, "invalid Date fields");
  if (record.nullPrototype !== undefined && record.nullPrototype !== true) fail("invalidValue", path, "invalid Date prototype");
  try { restoreDateTime(record.time); }
  catch { fail("invalidValue", `${path}.time`, "invalid Date epoch"); }
  if (record.extensible !== undefined && typeof record.extensible !== "boolean") fail("invalidType", `${path}.extensible`, "invalid Date extensibility");
  if (record.properties !== undefined) {
    for (const [key, value] of Object.entries(requireRecord(record.properties, `${path}.properties`))) {
      const propertyPath = `${path}.properties${formatKey(key)}`;
      validateDataDescriptor(requireRecord(value, propertyPath), propertyPath);
    }
  }
}

function validateDataDescriptor(descriptor: Record<string, unknown>, path: string): void {
  if (!Object.hasOwn(descriptor, "value")) fail("invalidValue", path, "missing property value");
  for (const flag of ["enumerable", "writable", "configurable"]) {
    if (typeof descriptor[flag] !== "boolean") fail("invalidType", `${path}.${flag}`, "property flag must be a boolean");
  }
  if (Object.keys(descriptor).some(key => !["value", "enumerable", "writable", "configurable"].includes(key)))
    fail("invalidValue", path, "unsupported property descriptor field");
}

function validateArrayHeap(
  record: Record<string, unknown>,
  path: string,
  state: ValidationState
): void {
  if (Object.hasOwn(record, "items")) {
    requireArray(record.items, `${path}.items`, state);
    if (Object.hasOwn(record, "length") || Object.hasOwn(record, "entries"))
      fail("invalidValue", path, "array must use either items or length and entries");
    return;
  }

  const length = requireSafeInteger(record.length, `${path}.length`, 0);
  if (length > 0xffff_ffff) fail("invalidValue", `${path}.length`, "exceeds maximum array length");
  if (length > state.limits.maxEntries)
    fail(
      "budgetExceeded",
      `${path}.length`,
      `exceeds collection entry limit ${state.limits.maxEntries}`, "arrayLength"
    );
  const entries = requireRecord(record.entries, `${path}.entries`);
  for (const key of Object.keys(entries)) {
    if (key === "length")
      fail("invalidValue", `${path}.entries.length`, "array length is stored separately");
    const index = Number(key);
    if (
      String(index) === key &&
      Number.isInteger(index) &&
      index >= 0 &&
      index < 0xffff_ffff &&
      index >= length
    )
      fail("invalidValue", `${path}.entries${formatKey(key)}`, "array index exceeds its length");
  }
}

function validateErrorType(record: Record<string, unknown>, path: string): void {
  if (!Object.hasOwn(record, "errorType")) return;
  if (
    (record.kind !== "object" && record.kind !== "guest-object") ||
    !sandboxErrorNames.includes(record.errorType as SandboxErrorName)
  ) {
    fail("invalidValue", `${path}.errorType`, "invalid error metadata");
  }
}

export function validateArgumentsProperties(record: Record<string, unknown>, path: string): void {
  if (typeof record.extensible !== "boolean") {
    fail("invalidType", `${path}.extensible`, "expected boolean");
  }
  if (typeof record.lengthBeforeCallee !== "boolean") {
    fail("invalidType", `${path}.lengthBeforeCallee`, "expected boolean");
  }
  const properties = requireRecord(record.properties, `${path}.properties`);
  if (record.iterator !== null) {
    const iterator = requireRecord(record.iterator, `${path}.iterator`);
    for (const key of Object.keys(iterator)) {
      if (!["configurable", "enumerable", "writable"].includes(key)) {
        fail(
          "invalidValue",
          `${path}.iterator${formatKey(key)}`,
          "unknown iterator descriptor field"
        );
      }
    }
    for (const flag of ["configurable", "enumerable", "writable"]) {
      if (typeof iterator[flag] !== "boolean")
        fail("invalidType", `${path}.iterator.${flag}`, "expected boolean");
    }
  }
  if (record.lengthBeforeCallee && !Object.hasOwn(properties, "length")) {
    fail("invalidValue", `${path}.properties`, "initial length property is required");
  }
  for (const [key, value] of Object.entries(properties)) {
    const propertyPath = `${path}.properties${formatKey(key)}`;
    if (key === "callee")
      fail("invalidValue", propertyPath, "strict callee accessor cannot be replaced");
    const descriptor = requireRecord(value, propertyPath);
    for (const field of Object.keys(descriptor)) {
      if (!["value", "configurable", "enumerable", "writable"].includes(field)) {
        fail(
          "invalidValue",
          `${propertyPath}${formatKey(field)}`,
          "unknown property descriptor field"
        );
      }
    }
    if (!Object.hasOwn(descriptor, "value"))
      fail("invalidValue", propertyPath, "property value is required");
    for (const flag of ["configurable", "enumerable", "writable"]) {
      if (typeof descriptor[flag] !== "boolean")
        fail("invalidType", `${propertyPath}.${flag}`, "expected boolean");
    }
  }
}

function validateGenerator(
  record: Record<string, unknown>,
  path: string,
  nodeById: ReadonlyMap<number, ParseResult>
): void {
  if (record.state === "suspended") {
    requireNodeId(record.yieldNodeId, `${path}.yieldNodeId`, nodeById);
  }
}

function validateSnapshotProxy(value: unknown, path: string, dataPropertiesOnly = false): void {
  if (!types.isProxy(value)) return;
  if (!dataPropertiesOnly && isNumericTypedArray(value)) return;
  if (!dataPropertiesOnly && isTrackedIntrinsicObject(value as object)) {
    // Owned wrappers expose inert native tables. Guest prototype links live in
    // private runtime state; a caller-installed native prototype is not that state.
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== null && prototype !== (Array.isArray(value) ? Array.prototype : Object.prototype))
      fail("invalidType", path, "runtime snapshot objects must not have a custom native prototype");
    return;
  }
  if (dataPropertiesOnly || (getIntrinsicIdentity(value as object) === undefined && !isSandboxModuleNamespace(value))) {
    fail("invalidType", path, "proxy objects are not snapshot data");
  }
}

function validateGenericValue(
  value: unknown,
  path: string,
  depth: number,
  state: ValidationState,
  propertyMap = false
): void {
  type Frame = { value: unknown; path: string; depth: number; key?: string; propertyMap?: boolean } | { exit: object };
  const pending: Frame[] = [{ value, path, depth, propertyMap }];
  const ancestors = new WeakSet<object>();
  while (pending.length > 0) {
    const frame = pending.pop()!;
    if ("exit" in frame) {
      ancestors.delete(frame.exit);
      continue;
    }
    const { value, path, depth, key } = frame;
    if (key !== undefined) {
      state.dataSize += key.length;
    }
    validateSnapshotProxy(value, path, state.dataPropertiesOnly);
    if (typeof value === "object" && value !== null && hasGuestObjectState(value) &&
        !(state.allowHostFunctionState && (isSandboxModuleNamespace(value) ||
          (isSandboxClosure(value) && !isGuestClosure(value))))) {
      fail("invalidState", path, "guest function properties, prototype links and custom descriptors cannot be restored");
    }
    if (depth > state.limits.maxDepth)
      fail("budgetExceeded", path, `exceeds nesting limit ${state.limits.maxDepth}`);
    if (typeof value === "object" && value !== null) {
      if (ancestors.has(value)) {
        if (state.dataPropertiesOnly) fail("invalidCycle", path, "snapshot data cannot contain cycles");
        continue;
      }
      ancestors.add(value);
      pending.push({ exit: value });
    }
    if (typeof value === "string") {
      state.dataSize += value.length;
    } else if (Array.isArray(value)) {
      if (value.length > state.limits.maxEntries) fail("budgetExceeded", path, "array is too large", "arrayLength");
      if (state.dataPropertiesOnly) {
        const entries = snapshotDataEntries(value, path, state.dataPrototypes).filter(([key]) => key !== "length");
        if (entries.length !== value.length)
          fail("invalidType", path, "snapshot arrays must be dense");
        for (const [key, entry] of entries.reverse()) {
          const index = Number(key);
          if (
            !Number.isInteger(index) ||
            index < 0 ||
            index >= value.length ||
            String(index) !== key
          ) {
            fail("invalidType", path, "snapshot arrays cannot have named properties");
          }
          pending.push({ value: entry, path: `${path}[${key}]`, depth: depth + 1 });
        }
      } else {
        for (const [key, entry] of ownSnapshotDataEntries(value, path, true).reverse()) {
          const index = Number(key);
          if (Number.isInteger(index) && index >= 0 && index < value.length && String(index) === key)
            pending.push({ value: entry, path: `${path}[${index}]`, depth: depth + 1 });
        }
      }
    } else if (value !== null && typeof value === "object") {
      const record = value as Record<string, unknown>;
      if (state.validateTaggedPayloads && !frame.propertyMap && isTaggedValueShape(record)) {
        validateTaggedValue(record, path, state);
      }
      const entries = state.dataPropertiesOnly
        ? snapshotDataEntries(value, path, state.dataPrototypes)
        : ownSnapshotDataEntries(value, path, true);
      if (state.dataPropertiesOnly) {
        // Registered intrinsics carry realm state even when an earlier sibling
        // is an ordinary runtime closure. Diagnose that state before rejecting
        // the closure's transport shape; identity lookup never reads input keys.
        for (const [key, entry] of entries) {
          if (typeof entry === "object" && entry !== null &&
              getIntrinsicIdentity(entry) !== undefined && hasGuestObjectState(entry))
            fail("invalidState", `${path}${formatKey(key)}`, "mutated intrinsics require a serialized snapshot");
        }
      }
      for (const [key, entry] of entries.reverse()) {
        const entryPath = `${path}${formatKey(key)}`;
        pending.push({ value: entry, path: entryPath, depth: depth + 1, key,
          propertyMap: !frame.propertyMap && propertyMapHeapKinds.has(record.kind) && key === "entries" });
      }
    } else if (
      !["boolean", "number"].includes(typeof value) &&
      !(state.allowFunctions && typeof value === "function") &&
      !(state.allowUndefined && value === undefined) &&
      value !== null
    ) {
      fail("invalidType", path, "contains an unsupported value");
    }
    if (state.dataSize > state.limits.maxDataSize)
      fail("budgetExceeded", path, `exceeds aggregate data limit ${state.limits.maxDataSize}`, "dataSize");
  }
}

// A guest-state fallback must not discard active caller data that occurs after
// the first value requiring portable serialization. Inspect descriptors without
// following cycles or consulting caller Proxy traps before conversion begins.
export function validateRuntimeSnapshotDescriptors(snapshot: object, budget?: Budget): void {
  const pending = [{ value: snapshot, path: "$", depth: 0 }];
  const seen = new WeakSet<object>();
  const limits = limitsFromBudget(budget);
  while (pending.length > 0) {
    const { value, path, depth } = pending.pop()!;
    validateSnapshotProxy(value, path);
    if (seen.has(value)) continue;
    seen.add(value);
    if (depth > limits.maxDepth)
      fail("budgetExceeded", path, `exceeds nesting limit ${limits.maxDepth}`);
    for (const [key, entry] of ownSnapshotDataEntries(value, path, true, true)) {
      if (entry !== null && typeof entry === "object")
        pending.push({ value: entry, path: `${path}${formatKey(key)}`, depth: depth + 1 });
    }
  }
}

function snapshotDataEntries(value: object, path: string, checkedPrototypes?: WeakSet<object>): Array<[string, unknown]> {
  const prototype = Object.getPrototypeOf(value);
  if (
    prototype !== null &&
    prototype !== (Array.isArray(value) ? Array.prototype : Object.prototype)
  ) {
    fail("invalidType", path, "snapshot data must not have a custom prototype");
  }
  if (prototype !== null && !checkedPrototypes?.has(prototype)) {
    for (const key of Object.getOwnPropertyNames(prototype)) {
      if (key !== "__proto__" && !("value" in Object.getOwnPropertyDescriptor(prototype, key)!))
        fail("invalidType", path, "snapshot data must not inherit accessors");
    }
    checkedPrototypes?.add(prototype);
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    fail("invalidType", path, "snapshot data must not have symbol properties");
  }
  return ownSnapshotDataEntries(value, path);
}

function ownSnapshotDataEntries(value: object, path: string, runtime = false, guestDescriptors = false): Array<[string, unknown]> {
  const entries: Array<[string, unknown]> = [];
  for (const key of Object.getOwnPropertyNames(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    // Only engine-created wrapper getters may be read in runtime snapshots.
    // Caller accessors, including non-enumerable ones, never gain that authority.
    const runtimeGetter = runtime && descriptor.get !== undefined &&
      descriptor.set === undefined && snapshotRuntimeGetters.has(descriptor.get);
    if (guestDescriptors && !("value" in descriptor) && !runtimeGetter) {
      const closures = retainedAccessorClosures(descriptor);
      const adapters = [descriptor.get, descriptor.set].filter(adapter => adapter !== undefined);
      if (closures.length > 0 && closures.length === adapters.length) {
        // Inspect engine-owned guest accessor state without executing either
        // adapter. Caller getters have no entry in the private identity table.
        closures.forEach((closure, index) => entries.push([`${key}.accessor${index}`, closure]));
        continue;
      }
    }
    if (!("value" in descriptor) && !runtimeGetter)
      fail("invalidType", `${path}${formatKey(key)}`, "must be a data property; snapshot data must not have accessors");
    if (!runtime || descriptor.enumerable)
      entries.push([key, runtimeGetter ? Reflect.apply(descriptor.get!, value, []) : descriptor.value]);
  }
  return entries;
}

function validateScopeCycles(
  ids: Set<string | number>,
  parentById: Map<string | number, string | number>
): void {
  const validated = new Set<string | number>();
  for (const id of ids) {
    const seen = new Set<string | number>();
    let current: string | number | undefined = id;
    while (current !== undefined && !validated.has(current)) {
      if (seen.has(current))
        fail("invalidCycle", "$.scopeChain", `scope parent cycle includes ${String(current)}`);
      seen.add(current);
      current = parentById.get(current);
    }
    for (const scope of seen) validated.add(scope);
  }
}

function limitsFromBudget(budget?: Budget): ValidationLimits {
  return {
    maxCallDepth: budget?.limits.maxCallDepth ?? Infinity,
    maxDepth: budget?.limits.maxCallDepth ?? Infinity,
    maxEntries: budget?.limits.arrayLength ?? Infinity,
    maxDataSize: budget?.limits.dataSize ?? Infinity
  };
}

function requireArray(value: unknown, path: string, state: ValidationState): unknown[] {
  if (!Array.isArray(value)) fail("invalidType", path, "must be an array");
  if (value.length > state.limits.maxEntries)
    fail("budgetExceeded", path, `exceeds collection entry limit ${state.limits.maxEntries}`, "arrayLength");
  return value;
}

function requireRecord(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    fail("invalidType", path, "must be an object");
  return value as Record<string, unknown>;
}

function requireNodeId(
  value: unknown,
  path: string,
  nodeById: ReadonlyMap<number, ParseResult>
): number {
  const id = requireSafeInteger(value, path, 0);
  if (!nodeById.has(id)) fail("danglingReference", path, `unknown AST node ${id}`);
  return id;
}

function requireSnapshotId(value: unknown, path: string): string | number {
  if (typeof value === "string") {
    if (value.length === 0) fail("invalidValue", path, "id must not be empty");
    return value;
  }
  return requireSafeInteger(value, path, 0);
}

function requireSafeInteger(value: unknown, path: string, minimum: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum)
    fail("invalidValue", path, `must be a safe integer >= ${minimum}`);
  return value;
}

function requireNonEmptyString(value: unknown, path: string): string {
  const text = requireString(value, path);
  if (text.length === 0) fail("invalidValue", path, "must not be empty");
  return text;
}

function requireString(value: unknown, path: string): string {
  if (typeof value !== "string") fail("invalidType", path, "must be a string");
  return value;
}

function addUnique<T>(values: Set<T>, value: T, path: string): void {
  if (values.has(value)) fail("duplicateId", path, `duplicate id ${String(value)}`);
  values.add(value);
}

function parseHeapId(value: string, path: string): number {
  if (String(Number(value)) !== value)
    fail("invalidValue", path, "heap key must be a canonical positive integer");
  return requireSafeInteger(Number(value), path, 1);
}

function scopeParentPath(scopes: unknown[], id: string | number): string {
  const index = scopes.findIndex(
    (entry) =>
      typeof entry === "object" &&
      entry !== null &&
      !Array.isArray(entry) &&
      (entry as Record<string, unknown>).id === id
  );
  return `$.scopeChain[${index}].parentId`;
}

function formatKey(key: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`;
}

function isTaggedValueShape(value: Record<string, unknown>): boolean {
  return typeof value.kind === "string" && TAGGED_VALUE_KINDS.has(value.kind);
}

function fail(code: SnapshotValidationCode, path: string, detail: string, budget?: import("../interp/budget.js").BudgetName): never {
  throw new SnapshotValidationError(code, path, detail, budget);
}
