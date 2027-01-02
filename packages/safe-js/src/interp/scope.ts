import type { VariableDeclarationKind } from "../parse.js";
import type { PrivateName } from "./private-state.js";
import type { InterpreterSnapshot, InterpreterValue } from "./interpreter.js";
import type { ResourceScopeState } from "./resource-management.js";
import { builtinGlobalObjects, getIntrinsicIdentity, mutableBuiltinBindings } from "./intrinsics.js";
import { getSandboxPropertyDescriptor } from "./object-model.js";
import type { SandboxClosure, SandboxObject, SandboxValue } from "./values.js";
import { DeferredFunction } from "./deferred-function.js";
import { DeferredArguments } from "./deferred-arguments.js";
import type { ModuleEnvironment } from "../modules/registry.js";
import { hasImmutableEmptyModuleEnvironment } from "../modules/empty-environment.js";
import { appendScopeDataRoot, ScopeDataRootList, scopeDataRoots } from "./scope-data-roots.js";
import { ScopeBindingMap, ScopeBindingSet } from "./scope-binding-storage.js";

type ScopeBinding = {
  // Permits the literal syntax that removes inherited host metadata hooks.
  __proto__?: null;
  kind: VariableDeclarationKind;
  deletable?: true;
  silentImmutable?: true;
  importTarget?: {scope: Scope; name: string};
  value: InterpreterValue | typeof uninitialized;
  deferred?: DeferredFunction | DeferredArguments;
  accounting?: { value: InterpreterValue; root: SandboxObject };
};

type ScopeLookupResult =
  | {
      found: true;
      kind: VariableDeclarationKind;
      silentImmutable?: true;
      value: InterpreterValue;
      object?: SandboxObject;
    }
  | {
      found: false;
    };

const uninitialized = Symbol("uninitialized");
const freezeAccountingRoot = Object.freeze;
const isScopeRootArray = Array.isArray;

// Each synchronous capture reserves its own segment. Native callbacks can reenter
// without sharing pending ancestors; all slots are cleared on success or failure.
const captureAncestors: Array<Scope | undefined> = Object.setPrototypeOf([], null);
let captureAncestorCount = 0;
const MAX_CAPTURE_ANCESTORS = 65536;
const MAX_REUSABLE_CAPTURE_ANCESTORS = 64;


export type BindingReference =
  | {kind: "unresolvable"; name: string}
  | {kind: "binding"; name: string; scope: Scope}
  | {kind: "object"; name: string; object: SandboxObject; withEnvironment: boolean; globalEnvironment?: Scope};

export type BindingLookupState<S = Scope, T = InterpreterValue> = {
  scope: S; lookupPhase: "scope" | "has" | "unscopables" | "blocked";
  globalEnvironment?: S; unscopables?: T;
};

export type BindingOperations = {
  has(object: SandboxObject, name: string): boolean | Promise<boolean>;
  get(object: SandboxObject, key: PropertyKey): InterpreterValue | Promise<InterpreterValue>;
};

type ScopeOptions = {
  simpleCatchParameter?: string;
  globalEnvironment?: boolean;
  functionBoundary?: boolean;
  chargeData?: boolean;
};

export type ScopeFrame = {
  moduleId?: string;
  simpleCatchParameter?: string;
  globalEnvironment?: boolean;
  /** Read only for compatibility with older snapshots. */
  globalVarNames?: string[];
  moduleEnvironment?: ModuleEnvironment;
  objectEnvironment?: SandboxObject;
  withObject?: SandboxObject;
  resourceState?: ResourceScopeState;
  privateNames?: Array<[string, PrivateName]>;
  parent?: Scope;
  importMeta?: InterpreterValue;
  functionBoundary: boolean;
  chargeData: boolean;
  bindings: Array<[string, number]>;
  cells: Array<{ kind: VariableDeclarationKind; silentImmutable?: true; deletable?: true; importTarget?: {scope: Scope; name: string} } & (
    { initialized: false } | { initialized: true; value: InterpreterValue }
  )>;
  restoredBindings?: Array<[string, InterpreterValue]>;
};

/* eslint-disable @typescript-eslint/no-this-alias -- Reassignable cursors traverse scope chains without recursion. */
export class Scope {
  moduleId?: string;
  moduleEnvironment?: ModuleEnvironment;
  private objectEnvironment?: SandboxObject;
  private withEnvironment = false;
  resourceState?: ResourceScopeState;
  privateNames?: Map<string, PrivateName>;
  readonly #bindings = new ScopeBindingMap<string, ScopeBinding>();
  readonly #replacedBindings = new ScopeBindingSet<ScopeBinding>();
  readonly #restoredBindings: Map<string, InterpreterValue>;
  #frameHydrated = false;
  #bindingDataRoot?: SandboxObject | null;

  constructor(
    bindings: Record<string, InterpreterValue> = {},
    private readonly parent?: Scope,
    private importMeta?: InterpreterValue,
    private readonly options: ScopeOptions = {
      functionBoundary: parent === undefined
    },
    restoredBindings?: Record<string, InterpreterValue>
  ) {
    this.#restoredBindings =
      parent === undefined
        ? new Map(Object.entries(restoredBindings ?? {}))
        : parent.#restoredBindings;
    const mutable = mutableBuiltinBindings.get(bindings);
    this.objectEnvironment = builtinGlobalObjects.get(bindings);
    for (const [name, value] of Object.entries(this.objectEnvironment === undefined ? bindings : {})) {
      this.#bindings.set(name, {
        __proto__: null,
        kind: mutable?.has(name) ? "var" : "const",
        value
      });
    }
  }

  child(bindings: Record<string, InterpreterValue> = {}, options: ScopeOptions = {}): Scope {
    return new Scope(bindings, this, undefined, {
      chargeData: true,
      ...options
    });
  }

  withObject(object: SandboxObject): Scope {
    const scope = this.child();
    scope.objectEnvironment = object;
    scope.withEnvironment = true;
    return scope;
  }

  resolveBinding(name: string, operations: BindingOperations, globalEnvironment?: Scope, progress?: BindingLookupState): BindingReference | Promise<BindingReference> {
    let scope: Scope = this;
    for (;;) {
      if (progress !== undefined) {
        progress.scope = scope;
        progress.globalEnvironment = globalEnvironment;
      }
      if ((progress === undefined || progress.lookupPhase === "scope") && scope.#bindings.has(name)) return {kind: "binding", name, scope};
      if (scope.objectEnvironment !== undefined) return scope.resolveObjectBinding(name, scope.objectEnvironment, operations, globalEnvironment, progress);
      if (scope.parent === undefined) break;
      globalEnvironment = scope.options.globalEnvironment === true ? scope : undefined;
      scope = scope.parent;
    }
    if (name === "undefined") return {kind: "binding", name, scope};
    return {kind: "unresolvable", name};
  }

  private async resolveObjectBinding(name: string, object: SandboxObject, operations: BindingOperations, globalEnvironment?: Scope, progress?: BindingLookupState): Promise<BindingReference> {
    const state = progress ?? {scope: this, lookupPhase: "scope"};
    if (state.lookupPhase === "scope") state.lookupPhase = "has";
    if (state.lookupPhase === "has" && await operations.has(object, name)) {
      if (!this.withEnvironment) return {kind: "object", name, object, withEnvironment: false,
        ...(globalEnvironment === undefined ? {} : {globalEnvironment})};
      state.lookupPhase = "unscopables";
    }
    if (state.lookupPhase === "unscopables") {
      state.unscopables = await operations.get(object, Symbol.unscopables);
      state.lookupPhase = "blocked";
    }
    if (state.lookupPhase === "blocked") {
      const unscopables = state.unscopables;
      const blocked = typeof unscopables === "object" && unscopables !== null &&
        Boolean(await operations.get(unscopables as SandboxObject, name));
      if (!blocked) return {kind: "object", name, object, withEnvironment: true};
    }
    state.lookupPhase = "scope";
    delete state.unscopables;
    if (this.parent !== undefined) return this.parent.resolveBinding(name, operations, undefined, progress);
    if (name === "undefined") return {kind: "binding", name, scope: this};
    return {kind: "unresolvable", name};
  }

  declarePrivateName(description: string): PrivateName {
    const names = this.privateNames ??= new Map();
    const existing = names.get(description);
    if (existing !== undefined) return existing;
    const name = { description };
    names.set(description, name);
    return name;
  }

  resolvePrivateName(description: string): PrivateName {
    const ownName = this.privateNames?.get(description);
    if (ownName !== undefined) return ownName;
    let scope: Scope | undefined = this.parent;
    while (scope !== undefined) {
      const name = scope.privateNames?.get(description);
      if (name !== undefined) return name;
      scope = scope.parent;
    }
    throw new SyntaxError(`Undeclared private name #${description}.`);
  }

  visiblePrivateNames(): ReadonlySet<string> {
    const names = new Set(this.privateNames?.keys());
    for (let scope = this.parent; scope !== undefined; scope = scope.parent)
      for (const name of scope.privateNames?.keys() ?? []) names.add(name);
    return names;
  }

  consumeRestoredBinding(
    name: string
  ): { found: true; value: InterpreterValue } | { found: false } {
    if (!this.#restoredBindings.has(name)) {
      return { found: false };
    }

    const value = this.#restoredBindings.get(name);
    this.#restoredBindings.delete(name);
    return { found: true, value };
  }

  hasOwnBinding(name: string): boolean {
    return this.#bindings.has(name);
  }

  deleteBinding(name: string): boolean {
    const binding = this.#bindings.get(name);
    if (binding?.deletable !== true) return false;
    this.#bindings.delete(name);
    let aliased = false;
    for (const remaining of this.#bindings.values()) {
      if (remaining === binding) { aliased = true; break; }
    }
    if (!aliased) this.#replacedBindings.delete(binding);
    this.#bindingDataRoot = undefined;
    return true;
  }

  deleteGlobalBinding(name: string): boolean {
    const object = this.parent?.objectEnvironment;
    if (this.options.globalEnvironment !== true || object === undefined)
      throw new TypeError("Missing global object environment.");
    if (!Object.hasOwn(object, name)) return true;
    return Reflect.deleteProperty(object, name);
  }

  getOwnBindingKind(name: string): VariableDeclarationKind | undefined {
    return this.#bindings.get(name)?.kind;
  }

  isFunctionBoundary(): boolean {
    return this.options.functionBoundary === true;
  }

  iterationChild(names: readonly string[]): Scope {
    const scope = new Scope({}, this.parent);

    for (const name of names) {
      const binding = this.requireInitializedBinding(name);
      if (binding.kind === "var") {
        continue;
      }
      scope.declare(name, binding.kind, binding.value);
    }

    return scope;
  }

  lookupImportMeta(): InterpreterValue {
    for (let scope: Scope | undefined = this; scope !== undefined; scope = scope.parent)
      if (scope.importMeta !== undefined) return scope.importMeta;
    return {};
  }

  lookupThis(): InterpreterValue {
    for (let scope: Scope | undefined = this; scope !== undefined; scope = scope.parent) {
      const binding = scope.#bindings.get("this");
      if (binding !== undefined) {
        if (binding.value === uninitialized) throw new ReferenceError("Cannot access 'this' before initialization.");
        return scope.readBindingValue(binding);
      }
    }
  }

  lookupModuleId(): string {
    for (let scope: Scope | undefined = this; scope !== undefined; scope = scope.parent) {
      const id = scope.moduleId;
      if (id != null) return id;
    }
    return "<input>";
  }

  lookupModuleEnvironment(): ModuleEnvironment | undefined {
    for (let scope: Scope | undefined = this; scope !== undefined; scope = scope.parent) {
      const environment = scope.moduleEnvironment;
      if (environment != null) return environment;
    }
  }

  retainedValues(): InterpreterValue[] {
    const values = this.parent?.retainedValues() ?? [];
    if (this.moduleId !== undefined) values.push(this.moduleId);
    if (this.moduleEnvironment !== undefined) {
      values.push(...Object.values(this.moduleEnvironment.namespaces));
      if (this.moduleEnvironment.input !== undefined) values.push(this.moduleEnvironment.input as unknown as InterpreterValue);
    }
    if (this.resourceState !== undefined) values.push(this.resourceState);
    if (this.options.chargeData !== false) {
      if (this.importMeta !== undefined) values.push(this.importMeta);
      if (this.privateNames !== undefined) values.push(...this.privateNames.values());
      for (const binding of this.#bindings.values()) {
        const value = this.readBindingValue(binding);
        if (value !== uninitialized) values.push(value);
      }
    } else {
      for (const binding of this.#replacedBindings) {
        const value = this.readBindingValue(binding);
        if (value !== uninitialized) values.push(value);
      }
    }
    return values;
  }

  retainedDataRoots(append?: (values: InterpreterValue[]) => void): InterpreterValue[] {
    // Seed own slots for the common short vector. Writes cannot invoke inherited
    // index setters; longer vectors use pinned definitions. No buffer escapes
    // while ancestor metadata is collected.
    const values: InterpreterValue[] = [undefined, undefined, undefined, undefined];
    let index = 0;
    this.#visitRetainedDataRoots(value => {
      index = appendCollectedScopeRoot(values, value, index);
    });
    values.length = index;
    append?.(values);
    return values;
  }

  static captureDataRoots(scope: Scope, append: (values: InterpreterValue[]) => void): InterpreterValue[] {
    const read = scope.retainedDataRoots;
    if (#bindings in scope && read === ownScopeDataRoots) return callScopeDataRoots(read, scope, append);
    const captured = callScopeDataRoots(read, scope);
    const values: InterpreterValue[] = [];
    appendScopeDataRoots(values, captured);
    append(values);
    return values;
  }

  static visitDataRoots(scope: Scope, append: (value: InterpreterValue) => void): void {
    const read = scope.retainedDataRoots;
    if (#bindings in scope && read === ownScopeDataRoots) scope.#visitRetainedDataRoots(append);
    else visitCapturedScopeRoots(callScopeDataRoots(read, scope), append);
  }

  #visitRetainedDataRoots(append: (value: InterpreterValue) => void): void {
    const visited = new ScopeBindingSet<Scope>();
    let imports: ScopeBindingSet<Scope> | undefined;
    let pending: Iterator<Scope> | undefined;
    let root: Scope | undefined;
    do {
      if (root !== undefined && !visited.has(root) && root.retainedDataRoots !== ownScopeDataRoots) {
        visited.add(root);
        visitCapturedScopeRoots(callScopeDataRoots(root.retainedDataRoots, root), append);
        root = pending?.next().value;
        continue;
      }
      const floor = captureAncestorCount;
      if (floor === MAX_CAPTURE_ANCESTORS) throw new RangeError("Too many captured scope ancestors.");
      captureAncestors[captureAncestorCount++] = root ?? this;
      try {
        // Read links and foreign readers in the same order as recursive descent.
        // A native callback can replace a link; this pass keeps the already-read one.
        let current = captureAncestors[floor]!;
        while (true) {
          const parent = current.parent;
          if (parent == null || visited.has(parent)) break;
          const read = parent.retainedDataRoots;
          if (#bindings in parent && read === ownScopeDataRoots) {
            if (captureAncestorCount === MAX_CAPTURE_ANCESTORS)
              throw new RangeError("Too many captured scope ancestors.");
            captureAncestors[captureAncestorCount++] = parent;
            current = parent;
          } else {
            const captured = callScopeDataRoots(read, parent);
            visitCapturedScopeRoots(captured, append);
            break;
          }
        }
        // Every scope's metadata remains fresh, including shared ancestors visited
        // by earlier closures. Only the temporary traversal storage is reused.
        while (captureAncestorCount > floor) {
          current = captureAncestors[--captureAncestorCount]!;
          captureAncestors[captureAncestorCount] = undefined;
          if (visited.has(current)) continue;
          visited.add(current);
          for (const binding of current.#bindings.values()) {
            const target = binding.importTarget?.scope;
            if (target === undefined) continue;
            if (imports === undefined) {
              imports = new ScopeBindingSet<Scope>();
              imports.add(this);
              pending = imports[Symbol.iterator]();
              pending.next();
            }
            imports.add(target);
          }
          if (current.moduleId !== undefined) append(current.moduleId);
          if (current.withEnvironment && current.objectEnvironment !== undefined) append(current.objectEnvironment);
          if (current.moduleEnvironment !== undefined) {
            const environment = current.moduleEnvironment;
            if (environment.input !== undefined) append(environment.input as unknown as InterpreterValue);
            if (!hasImmutableEmptyModuleEnvironment(environment)) {
              const namespaces = Object.values(environment.namespaces);
              for (let key = 0; key < namespaces.length; key++) append(namespaces[key]);
            }
          }
          if (current.resourceState !== undefined) append(current.resourceState);
          if (current.options.chargeData !== false) {
            if (current.importMeta !== undefined) append(current.importMeta);
            if (current.privateNames !== undefined)
              for (const name of current.privateNames.values()) append(name);
          }
          if (current.#bindingDataRoot === undefined) {
            const roots = new ScopeDataRootList();
            const bindings = current.options.chargeData === false ? current.#replacedBindings : current.#bindings.values();
            for (const binding of bindings) {
              if (binding.deferred !== undefined) {
                roots.append(binding.deferred.root);
                continue;
              }
              const value = binding.value;
              if (!isChargedBindingValue(value)) continue;
              // Objects and symbols already have measurement identities. Only strings
              // and bigints need cell roots to preserve independent primitive charges.
              if (typeof value === "object" || typeof value === "symbol") {
                roots.append(value);
                continue;
              }
              if (binding.accounting === undefined) {
                const root = freezeAccountingRoot({});
                scopeDataRoots.set(root, {value});
                binding.accounting = {value, root};
              }
              roots.append(binding.accounting.root);
            }
            const snapshot = roots.snapshot();
            current.#bindingDataRoot = null;
            if (snapshot.length > 0) {
              const group = freezeAccountingRoot({});
              scopeDataRoots.set(group, {values: snapshot});
              current.#bindingDataRoot = group;
            }
          }
          if (current.#bindingDataRoot !== null) append(current.#bindingDataRoot);
        }
      } finally {
        while (captureAncestorCount > floor) captureAncestors[--captureAncestorCount] = undefined;
        if (captureAncestorCount === 0 && captureAncestors.length > MAX_REUSABLE_CAPTURE_ANCESTORS)
          captureAncestors.length = MAX_REUSABLE_CAPTURE_ANCESTORS;
      }
      root = pending?.next().value;
    } while (root !== undefined);
  }


  declare(name: string, kind: VariableDeclarationKind, value: InterpreterValue,
    options?: {silentImmutable: true}
  ): void {
    if (options?.silentImmutable && kind !== "const") throw new TypeError("Silent immutable bindings must be const.");
    const existing = this.#bindings.get(name);
    if (existing !== undefined && existing.value !== uninitialized) {
      throw new Error(`Cannot redeclare binding '${name}' in the same scope.`);
    }
    if (existing !== undefined && existing.kind !== kind) {
      throw new Error(`Cannot redeclare binding '${name}' in the same scope.`);
    }

    if (existing !== undefined) this.writeBindingValue(existing, value);
    else {
      this.#bindings.set(name, { __proto__: null, kind, value, ...options, accounting: undefined });
      if (isChargedBindingValue(value)) this.#bindingDataRoot = undefined;
    }
  }

  declareImport(name: string, target: Scope, targetName: string): void {
    if (this.#bindings.has(name)) throw new SyntaxError(`Cannot redeclare imported binding '${name}'.`);
    this.#bindings.set(name, {__proto__: null, kind: "const", value: undefined, importTarget: {scope: target, name: targetName}});
  }

  declareDeferredFunction(name: string, kind: VariableDeclarationKind,
    create: () => SandboxClosure, collect: (append: (value: SandboxValue) => void) => void
  ): void {
    this.declare(name, kind, undefined);
    this.#bindings.get(name)!.deferred = new DeferredFunction(create, collect);
    this.#bindingDataRoot = undefined;
  }

  declareDeferredArguments(name: string, kind: VariableDeclarationKind, values: readonly SandboxValue[], iterator?: SandboxValue, restricted?: SandboxClosure, prototype?: object | null, mapped?: {scope: Scope; names: readonly string[]; callee: SandboxValue}): void {
    const deferred = new DeferredArguments(values, iterator, restricted, prototype, mapped);
    // Bigint accounting has observable conversion hooks; keep its existing
    // eager descriptor traversal and callback order.
    if (!deferred.eligible) { this.declare(name, kind, deferred.resolve()); return; }
    this.declare(name, kind, undefined);
    this.#bindings.get(name)!.deferred = deferred;
    this.#bindingDataRoot = undefined;
  }

  declareAlias(name: string, target: string): void {
    if (this.#bindings.has(name)) throw new Error(`Cannot redeclare binding '${name}' in the same scope.`);
    const binding = this.#bindings.get(target);
    if (binding === undefined) throw new ReferenceError(`Identifier '${target}' is not defined.`);
    this.#bindings.set(name, binding);
  }

  declareVar(name: string, options?: {functionValue?: InterpreterValue; deletable?: true}): void {
    let scope: Scope = this;
    for (;;) {
      const definesFunction = options !== undefined && "functionValue" in options;
      if (scope.options.globalEnvironment === true) {
        const object = scope.parent?.objectEnvironment;
        if (object === undefined) throw new TypeError("Missing global object environment.");
        const descriptor = Object.getOwnPropertyDescriptor(object, name);
        if (definesFunction || descriptor === undefined) {
          const attributes = definesFunction && descriptor?.configurable === false
            ? {value: options.functionValue}
            : {value: options?.functionValue, writable: true, enumerable: true, configurable: options?.deletable === true};
          if (!Reflect.defineProperty(object, name, attributes)) throw new TypeError(`Cannot declare global '${name}'.`);
        }
        return;
      }
      const boundary = scope.options.functionBoundary === true ? scope : scope.parent;
      if (boundary === undefined) {
        throw new Error("Cannot declare var without a function boundary.");
      }
      if (boundary !== scope) {
        scope = boundary;
        continue;
      }

      const existing = scope.#bindings.get(name);
      if (existing?.kind === "var") {
        if (definesFunction) {
          scope.writeBindingValue(existing, options.functionValue);
          scope.trackReplacement(name, existing);
        }
        return;
      }
      if (existing !== undefined) {
        throw new Error(`Cannot redeclare binding '${name}' in the same scope.`);
      }

      scope.#bindings.set(name, {
        __proto__: null,
        kind: "var",
        ...(options?.deletable ? {deletable: true} : {}),
        value: options?.functionValue
      });
      if (options !== undefined && isChargedBindingValue(options.functionValue)) scope.#bindingDataRoot = undefined;
      if (options !== undefined) scope.trackReplacement(name, scope.#bindings.get(name)!);
      return;
    }
  }

  canDeclareGlobalVar(name: string): boolean {
    const object = this.parent?.objectEnvironment;
    if (this.options.globalEnvironment !== true || object === undefined)
      throw new TypeError("Script execution requires a global environment.");
    return Object.hasOwn(object, name) || Object.isExtensible(object);
  }

  validateScriptDeclarations(lexical: ReadonlySet<string>, names: ReadonlySet<string>, functions: ReadonlySet<string>): void {
    if (this.options.globalEnvironment !== true || this.parent?.objectEnvironment === undefined)
      throw new TypeError("Script execution requires a global environment.");
    const object = this.parent.objectEnvironment;
    for (const name of lexical) {
      if (this.#bindings.has(name) || Object.getOwnPropertyDescriptor(object, name)?.configurable === false)
        throw new SyntaxError(`Cannot redeclare global '${name}'.`);
    }
    for (const name of names) {
      if (this.#bindings.has(name)) throw new SyntaxError(`Cannot redeclare global '${name}'.`);
    }
    this.validateEvalGlobalDeclarations(names, functions);
  }

  validateEvalGlobalDeclarations(names: ReadonlySet<string>, functions: ReadonlySet<string>): void {
    for (let scope: Scope | undefined = this; scope !== undefined; scope = scope.parent) {
      if (scope.options.globalEnvironment === true) {
        const object = scope.parent?.objectEnvironment;
        if (object === undefined) throw new TypeError("Missing global object environment.");
        for (const name of names) {
          const descriptor = Object.getOwnPropertyDescriptor(object, name);
          if (descriptor === undefined ? !Object.isExtensible(object)
            : functions.has(name) && descriptor.configurable !== true &&
              (!("value" in descriptor) || descriptor.writable !== true || descriptor.enumerable !== true))
            throw new TypeError(`Cannot declare global '${name}'.`);
        }
        return;
      }
      if (scope.isFunctionBoundary()) return;
    }
  }

  findEvalVarConflict(names: ReadonlySet<string>): string | undefined {
    for (let scope: Scope | undefined = this; scope !== undefined; scope = scope.parent) {
      for (const name of names) {
        const kind = scope.getOwnBindingKind(name);
        if (kind !== undefined && kind !== "var" && scope.options.simpleCatchParameter !== name) {
          return name;
        }
      }
      if (scope.isFunctionBoundary() || scope.options.globalEnvironment === true) return undefined;
    }
    return undefined;
  }

  assignVar(name: string, value: InterpreterValue,
    setProperty: (object: SandboxObject, key: string, value: InterpreterValue) => void | Promise<void>
  ): void | Promise<void> {
    for (let scope: Scope | undefined = this; scope !== undefined; scope = scope.parent) {
      if (scope.options.globalEnvironment === true) {
        const object = scope.parent?.objectEnvironment;
        if (object === undefined) throw new TypeError("Missing global object environment.");
        return setProperty(object, name, value);
      }
      if (scope.isFunctionBoundary()) {
        scope.assignOwnBinding(name, value, false);
        return;
      }
    }
    throw new Error("Cannot assign var without a function boundary.");
  }

  predeclare(name: string, kind: VariableDeclarationKind): void {
    if (this.#bindings.has(name)) {
      throw new Error(`Cannot redeclare binding '${name}' in the same scope.`);
    }

    this.#bindings.set(name, {
      __proto__: null,
      kind,
      value: uninitialized
    });
  }

  assign(name: string, value: InterpreterValue,
    setProperty?: (object: SandboxObject, key: string, value: InterpreterValue) => void | Promise<void>,
    strict = true
  ): void | Promise<void> {
    const scope = this.resolveScope(name);
    if (scope === undefined) {
      if (name === "undefined") throw new TypeError("Cannot assign to const binding 'undefined'.");
      throw new ReferenceError(`Cannot assign to undeclared binding '${name}'.`);
    }

    if (!scope.#bindings.has(name) && scope.objectEnvironment !== undefined) {
      if (setProperty !== undefined) return setProperty(scope.objectEnvironment, name, value);
      const descriptor = getSandboxPropertyDescriptor(scope.objectEnvironment, name);
      if (descriptor === undefined) throw new ReferenceError(`Cannot assign to undeclared binding '${name}'.`);
      if (!("value" in descriptor)) throw new TypeError("Object environment accessors require a guest call context.");
      if (!Reflect.set(scope.objectEnvironment, name, value)) throw new TypeError(`Cannot assign to read-only binding '${name}'.`);
      return;
    }
    return scope.assignOwnBinding(name, value, strict);
  }

  assignOwnBinding(name: string, value: InterpreterValue, strict = true): void {
    let binding = this.#bindings.get(name);
    if (binding === undefined) {
      if (strict) throw new ReferenceError(`Cannot assign to undeclared binding '${name}'.`);
      binding = {__proto__: null, kind: "var", deletable: true, value};
      this.#bindings.set(name, binding);
      this.#bindingDataRoot = undefined;
      this.trackReplacement(name, binding);
      return;
    }

    if (binding.value === uninitialized) {
      throw new ReferenceError(`Cannot access '${name}' before initialization.`);
    }

    if (binding.kind === "const") {
      if (binding.silentImmutable && !strict) return;
      throw new TypeError(`Cannot assign to const binding '${name}'.`);
    }

    this.writeBindingValue(binding, value);
    this.trackReplacement(name, binding);
  }

  globalScope(): Scope {
    if (this.parent === undefined || this.options.globalEnvironment === true) return this;
    let scope: Scope = this.parent;
    while (scope.parent !== undefined && scope.options.globalEnvironment !== true) scope = scope.parent;
    return scope;
  }

  lookup(name: string): ScopeLookupResult {
    let importedName: string | undefined;
    for (let scope: Scope | undefined = this; scope !== undefined;) {
      const binding = scope.#bindings.get(name);
      if (binding !== undefined) {
        if (binding.importTarget !== undefined) {
          importedName = name;
          name = binding.importTarget.name;
          scope = binding.importTarget.scope;
          continue;
        }
        if (binding.value === uninitialized) {
          throw new ReferenceError(`Cannot access '${name}' before initialization.`);
        }
        return {
          found: true,
          kind: importedName === undefined ? binding.kind : "const",
          ...(importedName === undefined && binding.silentImmutable ? {silentImmutable: true} : {}),
          value: scope.readBindingValue(binding)
        };
      }
      if (scope.objectEnvironment !== undefined) {
        const descriptor = getSandboxPropertyDescriptor(scope.objectEnvironment, name);
        if (descriptor !== undefined) return importedName === undefined
          ? {found: true, kind: "var", value: descriptor.value, object: scope.objectEnvironment}
          : {found: true, kind: "const", value: descriptor.value};
      }
      scope = scope.parent;
    }

    // A virtual default also serves legacy snapshots without adding frame cells.
    if (name === "undefined") return { found: true, kind: "const", value: undefined };
    if (importedName !== undefined) throw new ReferenceError(`Missing imported binding '${importedName}'.`);
    return { found: false };
  }

  snapshot(): InterpreterSnapshot {
    const scopes: Scope[] = [this];
    let parent = this.parent;

    while (parent !== undefined) {
      scopes.push(parent);
      parent = parent.parent;
    }

    const bindings: Record<string, InterpreterValue> = {};

    for (let index = scopes.length - 1; index >= 0; index -= 1) {
      const object = scopes[index].objectEnvironment;
      if (object !== undefined) {
        // Public dump discovery must still see builtin roots and mutations.
        // Accessors are captured through the object, never invoked by a dump.
        for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(object))) {
          if ("value" in descriptor) defineSnapshotBinding(bindings, name, descriptor.value);
        }
      }
      for (const entry of scopes[index].#bindings.entries()) {
        const name = entry[0], binding = entry[1];
        const value = scopes[index].readBindingValue(binding);
        if (value === uninitialized) {
          continue;
        }

        defineSnapshotBinding(bindings, name, value);
      }
    }

    return {
      bindings
    };
  }

  captureFrame(): ScopeFrame {
    const ids = new ScopeBindingMap<ScopeBinding, number>();
    const cells: ScopeFrame["cells"] = [];
    const bindings: ScopeFrame["bindings"] = [];
    for (const entry of this.#bindings) {
      const name = entry[0], binding = entry[1];
      let id = ids.get(binding);
      if (id === undefined) {
        id = cells.length;
        ids.set(binding, id);
        cells.push(binding.importTarget !== undefined
          ? {kind: "const", initialized: true, value: undefined, importTarget: binding.importTarget}
          : binding.value === uninitialized
          ? { kind: binding.kind, initialized: false }
          : { kind: binding.kind, initialized: true, value: this.readBindingValue(binding),
              ...(binding.deletable ? {deletable: true} : {}),
              ...(binding.silentImmutable ? {silentImmutable: true} : {}) });
      }
      bindings.push([name, id]);
    }
    return {
      parent: this.parent,
      ...(this.moduleId === undefined ? {} : {moduleId: this.moduleId}),
      ...(this.options.simpleCatchParameter === undefined ? {} : {simpleCatchParameter: this.options.simpleCatchParameter}),
      ...(this.moduleEnvironment === undefined || this.moduleEnvironment.available.length === 0 ? {} : {moduleEnvironment: this.moduleEnvironment}),
      ...(this.objectEnvironment === undefined ? {} : this.withEnvironment
        ? {withObject: this.objectEnvironment} : {objectEnvironment: this.objectEnvironment}),
      importMeta: this.importMeta,
      functionBoundary: this.isFunctionBoundary(),
      ...(this.options.globalEnvironment === true ? {globalEnvironment: true} : {}),
      chargeData: this.options.chargeData !== false,
      bindings,
      cells,
      ...(this.resourceState === undefined ? {} : {resourceState: this.resourceState}),
      ...(this.privateNames === undefined ? {} : { privateNames: [...this.privateNames] }),
      ...(this.parent === undefined ? { restoredBindings: [...this.#restoredBindings] } : {})
    };
  }

  hydrateFrame(frame: ScopeFrame): void {
    if (this.#frameHydrated || this.#bindings.size !== 0 || this.importMeta !== undefined ||
        (this.parent === undefined && this.#restoredBindings.size !== 0))
      throw new TypeError("Frame hydration requires a fresh scope.");
    if (frame.parent !== this.parent || frame.functionBoundary !== this.isFunctionBoundary() ||
        frame.simpleCatchParameter !== this.options.simpleCatchParameter ||
        (frame.globalEnvironment === true) !== (this.options.globalEnvironment === true) ||
        frame.chargeData !== (this.options.chargeData !== false))
      throw new TypeError("Scope frame does not match its allocation.");
    if (this.parent !== undefined && frame.restoredBindings !== undefined)
      throw new TypeError("Only root scopes own restored bindings.");
    const cells = new ScopeBindingMap<number, ScopeBinding>();
    for (let index = 0; index < frame.cells.length; index++) {
      const cell = frame.cells[index];
      cells.set(index, {
        __proto__: null,
        kind: cell.kind,
        ...(cell.importTarget === undefined ? {} : {importTarget: cell.importTarget}),
        ...(cell.deletable ? {deletable: true as const} : {}),
        ...(cell.silentImmutable ? {silentImmutable: true as const} : {}),
        value: cell.initialized ? cell.value : uninitialized
      });
    }
    const bindings = new ScopeBindingMap<string, ScopeBinding>();
    const referenced = new Set<number>();
    for (const [name, id] of frame.bindings) {
      if (typeof name !== "string" || bindings.has(name) || !Number.isSafeInteger(id) || id < 0 || id >= cells.size)
        throw new TypeError("Invalid scope binding cell.");
      bindings.set(name, cells.get(id)!);
      referenced.add(id);
    }
    if (referenced.size !== cells.size) throw new TypeError("Unreferenced scope binding cell.");
    if (Object.hasOwn(frame, "globalVarNames")) {
      if (!Array.isArray(frame.globalVarNames) || frame.globalEnvironment !== true || frame.functionBoundary ||
        frame.parent === undefined || frame.objectEnvironment !== undefined || frame.withObject !== undefined)
        throw new TypeError("Invalid global declaration history.");
      const globalVarNames = new Set();
      for (const name of frame.globalVarNames) {
        if (typeof name !== "string" || name.length === 0 || globalVarNames.has(name) || bindings.has(name))
          throw new TypeError("Invalid global declaration name.");
        globalVarNames.add(name);
      }
    }
    const restored = new Map(frame.restoredBindings ?? []);
    if (restored.size !== (frame.restoredBindings?.length ?? 0)) throw new TypeError("Duplicate restored binding.");
    this.importMeta = frame.importMeta;
    this.moduleId = frame.moduleId;
    this.moduleEnvironment = frame.moduleEnvironment;
    if (frame.withObject !== undefined && (frame.objectEnvironment !== undefined ||
      frame.parent === undefined || frame.functionBoundary || frame.globalEnvironment === true))
      throw new TypeError("Invalid with scope frame.");
    this.objectEnvironment = frame.withObject ?? frame.objectEnvironment;
    this.withEnvironment = frame.withObject !== undefined;
    this.resourceState = frame.resourceState;
    if (frame.privateNames !== undefined) this.privateNames = new Map(frame.privateNames);
    for (const entry of bindings) {
      const name = entry[0], binding = entry[1];
      this.#bindings.set(name, binding);
      this.trackReplacement(name, binding);
    }
    if (this.parent === undefined)
      for (const [name, value] of restored) this.#restoredBindings.set(name, value);
    this.#frameHydrated = true;
    this.#bindingDataRoot = undefined;
  }

  copyInitializedBindingsFrom(source: Scope, names: readonly string[]): void {
    for (const name of names) {
      const sourceBinding = source.requireInitializedBinding(name);
      const targetScope = this.resolveScope(name);
      if (targetScope === undefined) {
        this.declare(name, sourceBinding.kind, sourceBinding.value);
        continue;
      }

      const targetBinding = targetScope.#bindings.get(name)!;
      targetBinding.kind = sourceBinding.kind;
      targetScope.writeBindingValue(targetBinding, sourceBinding.value);
    }
  }

  private writeBindingValue(binding: ScopeBinding, value: InterpreterValue): void {
    if (binding.deferred !== undefined) {
      binding.deferred = undefined;
      this.#bindingDataRoot = undefined;
    }
    if (!Object.is(binding.value, value)) {
      if (isChargedBindingValue(binding.value) || isChargedBindingValue(value)) this.#bindingDataRoot = undefined;
      // Release obsolete snapshots even without another accounting pass.
      binding.accounting = undefined;
    }
    binding.value = value;
  }

  private readBindingValue(binding: ScopeBinding): InterpreterValue {
    if (binding.importTarget !== undefined) {
      const {scope, name} = binding.importTarget;
      const target = scope.#bindings.get(name);
      if (target === undefined) throw new ReferenceError(`Missing imported binding '${name}'.`);
      return scope.readBindingValue(target);
    }
    const deferred = binding.deferred;
    if (deferred === undefined) return binding.value as InterpreterValue;
    const value = deferred.resolve();
    // A native construction hook may have assigned the binding during creation.
    if (binding.deferred === deferred) {
      binding.value = value;
      binding.deferred = undefined;
      this.#bindingDataRoot = undefined;
    }
    return value;
  }

  private resolveScope(name: string): Scope | undefined {
    for (let scope: Scope | undefined = this; scope !== undefined; scope = scope.parent) {
      if (scope.#bindings.has(name) || (scope.objectEnvironment !== undefined &&
          getSandboxPropertyDescriptor(scope.objectEnvironment, name) !== undefined)) return scope;
    }
  }

  private trackReplacement(name: string, binding: ScopeBinding): void {
    if (this.options.chargeData !== false || binding.kind === "const") return;
    const value = binding.value;
    if (typeof value === "object" && value !== null && getIntrinsicIdentity(value) === JSON.stringify([name])) {
      if (this.#replacedBindings.delete(binding)) this.#bindingDataRoot = undefined;
    } else if (!this.#replacedBindings.has(binding)) {
      this.#replacedBindings.add(binding);
      this.#bindingDataRoot = undefined;
    }
  }

  private requireInitializedBinding(name: string): {
    kind: VariableDeclarationKind;
    value: InterpreterValue;
  } {
    const scope = this.resolveScope(name);
    const binding = scope === undefined ? undefined : scope.#bindings.get(name);

    if (binding === undefined) {
      throw new ReferenceError(`Identifier '${name}' is not defined.`);
    }

    if (binding.value === uninitialized) {
      throw new ReferenceError(`Cannot access '${name}' before initialization.`);
    }

    return {
      kind: binding.kind,
      value: this.readBindingValue(binding)
    };
  }
}

/* eslint-enable @typescript-eslint/no-this-alias */
const ownScopeDataRoots = Scope.prototype.retainedDataRoots;
const callScopeDataRoots = Function.prototype.call.bind(Function.prototype.call) as (
  read: Scope["retainedDataRoots"], scope: Scope, append?: (values: InterpreterValue[]) => void
) => InterpreterValue[];
export const captureScopeDataRoots = Scope.captureDataRoots;
export const visitScopeDataRoots = Scope.visitDataRoots;

export function appendScopeDataRoots(values: InterpreterValue[], captured: Iterable<InterpreterValue>, index = values.length): number {
  if (isScopeRootArray(captured)) {
    for (let key = 0; key < captured.length; key++) index = appendCollectedScopeRoot(values, captured[key], index);
  } else {
    // Foreign providers can also return iterables at runtime. Preserve their
    // observations and errors instead of silently treating them as empty arrays.
    for (const value of captured) index = appendCollectedScopeRoot(values, value, index);
  }
  return index;
}

function visitCapturedScopeRoots(captured: Iterable<InterpreterValue>, append: (value: InterpreterValue) => void): void {
  if (isScopeRootArray(captured)) {
    for (let index = 0; index < captured.length; index++) append(captured[index]);
  } else {
    for (const value of captured) append(value);
  }
}

function appendCollectedScopeRoot(values: InterpreterValue[], value: InterpreterValue, index: number): number {
  if (value === undefined) return index;
  if (index < values.length) values[index] = value;
  else appendScopeDataRoot(values, value);
  return index + 1;
}

function isChargedBindingValue(value: ScopeBinding["value"]): value is InterpreterValue {
  return value !== uninitialized && value != null && typeof value !== "number" && typeof value !== "boolean";
}

function defineSnapshotBinding(
  target: Record<string, InterpreterValue>,
  name: string,
  value: InterpreterValue
): void {
  Object.defineProperty(target, name, {
    configurable: true,
    enumerable: true,
    value,
    writable: true
  });
}
