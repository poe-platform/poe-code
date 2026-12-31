import { runResources, type RunResources } from "../interp/resources.js";
import {hostInputStates, type HostInputProgress, type HostInputIdentity} from "../interp/host-input-state.js";
import { attachErrorSpan } from "../error/shape.js";
import { createModuleNamespace } from "../interp/module-namespace.js";
import { isFatalSandboxError, resumableBudgetErrors, type Budget, type CompileOwner } from "../interp/budget.js";
import { UnresolvedReplayCapabilityError, type HostCallJournal } from "../interp/host-call.js";
import { wrapCancelableBindings } from "../interp/cancel.js";
import {
  readHostOperationPolicy,
  wrapCallerInjectedBindings,
  type RealmBridge,
  type HostBridgeOptions,
  type CallerInjectedBinding
} from "../interp/host-bridge.js";
import type { SandboxValue, SandboxClosure, SandboxPromise } from "../interp/values.js";
import type { ModuleFunctionOrigin } from "../interp/module-function-origin.js";
import type {
  ImportDeclaration,
  ImportDefaultSpecifier,
  ImportNamespaceSpecifier,
  ImportSpecifier,
  Module,
  SourceSpan
} from "../parse/parser.js";
import { registerPendingHostCallPolicy } from "../snapshot/policy.js";

import {
  registerImmutableEmptyModuleEnvironment,
  revokeImmutableEmptyModuleEnvironment
} from "./empty-environment.js";

const freezeEmptyEnvironment = Object.freeze;
const ownEmptyEnvironmentKeys = Reflect.ownKeys;

export type ModuleExports =
  | ReadonlyMap<string, CallerInjectedBinding>
  | Record<string, CallerInjectedBinding>;

export type ModuleRegistry = ReadonlyMap<string, ModuleExports> | Record<string, ModuleExports>;

type NormalizedModuleRegistry = Map<string, Map<string, CallerInjectedBinding>>;

export type ModuleEnvironment = {
  available: string[];
  namespaces: Record<string, SandboxValue>;
  input?: HostInputProgress;
};

export type ModuleEnvironmentOptions = {
  input?: HostInputProgress;
  hostInputIdentity?: HostInputIdentity;
  prepareInputPromise?: HostBridgeOptions["prepareInputPromise"];
  resources?: RunResources;
  budget: Budget;
  realm?: RealmBridge;
  wrappedModules?: Map<string, Record<string, SandboxValue>>;
  compileOwner?: CompileOwner;
  hostCalls?: HostCallJournal;
  nativePromises?: WeakMap<object, SandboxPromise>;
  promiseReplacements?: WeakMap<SandboxPromise, SandboxPromise>;
  signal?: AbortSignal;
  prepareNamespace?: (namespace: Record<string,SandboxValue>, moduleName: string) => Record<string,SandboxValue>;
};

const moduleEnvironments = new WeakMap<ModuleEnvironment, {
  registry: NormalizedModuleRegistry;
  resources?: RunResources;
  options: ModuleEnvironmentOptions;
  prepared: Set<string>;
  capabilities: Map<string, SandboxClosure>;
}>();

export function createModuleEnvironment(modules: ModuleRegistry | undefined, options: ModuleEnvironmentOptions, restored?: ModuleEnvironment): ModuleEnvironment {
  options.input ??= restored?.input;
  let preparation = options.input;
  while (preparation?.previous !== undefined) preparation = preparation.previous as unknown as HostInputProgress;
  const registry = preparation?.modules === undefined ? normalizeModuleRegistry(modules)
    : new Map(preparation.modules.map(([name, entries]) => [name, new Map(entries as Array<[string, CallerInjectedBinding]>)]));
  if (preparation?.modules !== undefined) registerModuleHostOperationPolicies(registry);
  if (preparation !== undefined && preparation.modules === undefined)
    preparation.modules = [...registry].map(([name, entries]) => [name, [...entries]]);
  const environment: ModuleEnvironment = restored ?? {
    available: [...registry.keys()],
    namespaces: createBindingRecord(Object.fromEntries(options.wrappedModules ?? []))
  };
  revokeImmutableEmptyModuleEnvironment(environment);
  moduleEnvironments.set(environment, {registry,options,resources:options.resources ?? runResources.getStore(),prepared:new Set(),capabilities:new Map()});
  for (let input = options.input?.previous as unknown as HostInputProgress | undefined; input !== undefined; input = input.previous as unknown as HostInputProgress | undefined) {
    if (input.section === "module" && !Object.hasOwn(environment.namespaces, input.moduleName!)) environment.namespaces[input.moduleName!] = createModuleNamespace(
      wrapCancelableBindings(input.copied as Record<string, SandboxValue>, options.signal));
  }
  return environment;
}

export function createImmutableEmptyModuleEnvironment(options: ModuleEnvironmentOptions): ModuleEnvironment {
  const environment = createModuleEnvironment(undefined, options);
  freezeEmptyEnvironment(environment.available);
  freezeEmptyEnvironment(environment.namespaces);
  // Frozen proxy targets cannot conceal their own entries through ownKeys traps.
  if (environment.available.length !== 0 || ownEmptyEnvironmentKeys(environment.namespaces).length !== 0)
    throw new TypeError("An immutable empty module environment cannot contain wrapped modules.");
  freezeEmptyEnvironment(environment);
  registerImmutableEmptyModuleEnvironment(environment);
  return environment;
}

export function resolveModuleNamespace(environment: ModuleEnvironment, moduleName: string, prepare = true): Record<string, SandboxValue> {
  const backend = moduleEnvironments.get(environment);
  if (backend === undefined) throw new TypeError("Module environment has not been attached to a runtime.");
  if (!environment.available.includes(moduleName))
    throw new Error(createUnknownModuleMessage(moduleName, environment.available));
  const {options} = backend;
  if (Object.hasOwn(environment.namespaces,moduleName)) {
    let namespace = environment.namespaces[moduleName] as Record<string, SandboxValue>;
    if (prepare && options.prepareNamespace !== undefined && !backend.prepared.has(moduleName)) {
      namespace = options.prepareNamespace(namespace,moduleName);
      environment.namespaces[moduleName] = namespace;
      options.wrappedModules?.set(moduleName,namespace);
      backend.prepared.add(moduleName);
    }
    return namespace;
  }
  const exports = backend.registry.get(moduleName);
  if (exports === undefined) throw new Error(createUnknownModuleMessage(moduleName,[...backend.registry.keys()]));
  if (options.input === undefined) {
    options.input = {index: 0, copied: {}, frames: [], copies: [],
      modules: [...backend.registry].map(([name, entries]) => [name, [...entries]])};
    hostInputStates.set(options.input, {seen: new Map(), identity: options.hostInputIdentity});
  }
  if (options.input.section !== "module" || options.input.moduleName !== moduleName) {
    options.input = {section: "module", moduleName, previous: options.input as unknown as SandboxValue,
      index: 0, copied: {}, frames: [], copies: []};
    hostInputStates.set(options.input, {seen: new Map(), identity: options.hostInputIdentity});
  }
  environment.input = options.input;
  try {
    let namespace = createModuleNamespace(wrapCancelableBindings(
      wrapCallerInjectedBindings(Object.fromEntries(exports), {
        resources: backend.resources, realm: options.realm, budget: options.budget, compileOwner: options.compileOwner,
        hostCalls: options.hostCalls, moduleId: moduleName, signal: options.signal,
        moduleCapabilities: backend.capabilities, nativePromises: options.nativePromises,
        promiseReplacements: options.promiseReplacements, prepareInputPromise: options.prepareInputPromise
      }, options.input, options.hostInputIdentity),options.signal
    ));
    if (prepare && options.prepareNamespace !== undefined) {
      namespace = options.prepareNamespace(namespace,moduleName);
      backend.prepared.add(moduleName);
    }
    environment.namespaces[moduleName] = namespace;
    options.wrappedModules?.set(moduleName,namespace);
    delete environment.input;
    return namespace;
  } catch (error) {
    if (isFatalSandboxError(error) && error.code === "budgetExceeded") resumableBudgetErrors.add(error);
    throw error;
  }
}

export function resolveModuleFunction(environment: ModuleEnvironment, origin: ModuleFunctionOrigin): SandboxClosure {
  if (environment.available.includes(origin.module)) resolveModuleNamespace(environment, origin.module, false);
  const backend = moduleEnvironments.get(environment)!;
  const key = JSON.stringify([origin.module, ...origin.path]);
  const capability = backend.capabilities.get(key) ?? (backend.options.hostCalls ?? backend.options.realm?.hostCalls)?.resolveCapability(`host:${key}`);
  if (capability === undefined) throw new UnresolvedReplayCapabilityError(`host:${key}`);
  return capability;
}

export function createUnknownModuleMessage(
  moduleName: string,
  moduleNames: readonly string[]
): string {
  if (moduleNames.length === 0) {
    return `Unknown module '${moduleName}'. No modules are registered.`;
  }

  return `Unknown module '${moduleName}'. Available modules: ${moduleNames.join(", ")}.`;
}

export function createUnknownExportMessage(
  moduleName: string,
  exportName: string,
  availableExports: readonly string[]
): string {
  if (availableExports.length === 0) {
    return `Module '${moduleName}' does not export '${exportName}'. The module exports nothing.`;
  }

  return `Module '${moduleName}' does not export '${exportName}'. Available exports: ${availableExports.join(", ")}.`;
}

export function resolveModuleImports(
  module: Module,
  modules: ModuleRegistry | undefined,
  options: ModuleEnvironmentOptions & {
    environment?: ModuleEnvironment;
    allowMissing?: boolean;
  }
): Record<string, SandboxValue> {
  const environment = options.environment ?? createModuleEnvironment(modules,options);
  const bindings = createBindingRecord();

  for (const statement of module.body) {
    if (statement.type !== "ImportDeclaration") {
      continue;
    }

    bindImportDeclaration(statement, environment, bindings, options);
  }

  return bindings;
}

function bindImportDeclaration(
  declaration: ImportDeclaration,
  environment: ModuleEnvironment,
  bindings: Record<string, SandboxValue>,
  options: {
    budget: Budget;
    realm?: RealmBridge;
    compileOwner?: CompileOwner;
    hostCalls?: HostCallJournal;
    signal?: AbortSignal;
    allowMissing?: boolean;
  }
): void {
  const moduleName = declaration.source.value;
  if (!environment.available.includes(moduleName)) {
    if (options.allowMissing) return;
    throw createModuleImportError(
      createUnknownModuleMessage(moduleName, environment.available),
      declaration.source.span
    );
  }

  const wrappedExports = resolveModuleNamespace(environment,moduleName);

  for (const specifier of declaration.specifiers) {
    const localName = specifier.local.name;

    if (Object.hasOwn(bindings, localName)) {
      throw createModuleImportError(
        `Cannot redeclare imported binding '${localName}'.`,
        specifier.local.span
      );
    }

    if (options.allowMissing && specifier.type !== "ImportNamespaceSpecifier") {
      const exportName =
        specifier.type === "ImportDefaultSpecifier" ? "default" : specifier.imported.name;
      if (!Object.hasOwn(wrappedExports, exportName)) continue;
    }
    bindings[localName] = resolveImportSpecifier(moduleName, specifier, wrappedExports);
  }
}

function resolveImportSpecifier(
  moduleName: string,
  specifier: ImportDefaultSpecifier | ImportNamespaceSpecifier | ImportSpecifier,
  wrappedExports: Record<string, SandboxValue>
): SandboxValue {
  if (specifier.type === "ImportNamespaceSpecifier") {
    return wrappedExports;
  }

  const exportName =
    specifier.type === "ImportDefaultSpecifier" ? "default" : specifier.imported.name;
  const exportedValue = wrappedExports[exportName];

  if (exportedValue !== undefined || Object.hasOwn(wrappedExports, exportName)) {
    return exportedValue;
  }

  throw createModuleImportError(
    createUnknownExportMessage(moduleName, exportName, Object.keys(wrappedExports).sort()),
    specifier.span
  );
}

function createModuleImportError(message: string, span: SourceSpan): Error {
  const error = new Error(message);
  attachErrorSpan(error, span);
  return error;
}

function normalizeModuleRegistry(modules: ModuleRegistry | undefined): NormalizedModuleRegistry {
  if (modules === undefined) {
    return new Map();
  }

  const entries = modules instanceof Map ? [...modules.entries()] : Object.entries(modules);
  const registry = new Map(
    entries
      .map(
        ([moduleName, moduleExports]) =>
          [moduleName, normalizeModuleExports(moduleExports)] as const
      )
      .sort(([left], [right]) => left.localeCompare(right))
  );

  registerModuleHostOperationPolicies(registry);
  return registry;
}

function registerModuleHostOperationPolicies(registry: NormalizedModuleRegistry): void {
  for (const [moduleId, moduleExports] of registry) {
    for (const [operation, value] of moduleExports) {
      if (typeof value !== "function") {
        continue;
      }

      const policy = readHostOperationPolicy(value);
      if (policy !== undefined) {
        registerPendingHostCallPolicy({ moduleId, operation, policy });
      }
    }
  }
}

function normalizeModuleExports(moduleExports: ModuleExports): Map<string, CallerInjectedBinding> {
  const entries =
    moduleExports instanceof Map ? [...moduleExports.entries()] : Object.entries(moduleExports);

  return new Map(
    entries
      .sort(([left], [right]) => left.localeCompare(right))
  );
}

function createBindingRecord<TValue extends SandboxValue>(
  entries?: Record<string, TValue>
): Record<string, TValue> {
  return Object.assign(Object.create(null) as Record<string, TValue>, entries);
}

export type SourceImportCapability = {promise: SandboxPromise; resolve: SandboxClosure; reject: SandboxClosure};

const sourceLoaders = new WeakMap<ModuleEnvironment, (specifier: string, referrer: string, capability?: SourceImportCapability, attributes?: Array<[string, string]>) => Promise<Record<string, SandboxValue>>>();

export function attachSourceLoader(environment: ModuleEnvironment,
  loader: (specifier: string, referrer: string, capability?: SourceImportCapability, attributes?: Array<[string, string]>) => Promise<Record<string, SandboxValue>>,
  options?: { preserveImmutableNamespaces?: true }): void {
  if (options?.preserveImmutableNamespaces !== true)
    revokeImmutableEmptyModuleEnvironment(environment);
  sourceLoaders.set(environment,loader);
}

export function importModuleNamespace(environment: ModuleEnvironment, specifier: string, referrer: string, capability?: SourceImportCapability, attributes: Array<[string, string]> = []):
  Record<string, SandboxValue> | Promise<Record<string, SandboxValue>> {
  const loader = sourceLoaders.get(environment);
  if (loader === undefined || environment.available.includes(specifier)) {
    if (attributes.length !== 0) throw new TypeError("Registered modules do not support import attributes.");
    return resolveModuleNamespace(environment,specifier);
  }
  return loader(specifier,referrer,capability,attributes);
}
