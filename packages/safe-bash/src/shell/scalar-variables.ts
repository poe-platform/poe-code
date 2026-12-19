const stores = new WeakMap<Record<string, string>, ScalarVariables>();

/** A flat shared snapshot plus a bounded set of changed scalar names. */
class ScalarVariables implements ProxyHandler<Record<string, string>> {
  readonly properties: Record<string, string> = Object.create(null);
  readonly proxy: Record<string, string>;
  shape = 0;
  private shared = false;
  private changes = new Map<string, string | undefined>();

  constructor(private base: Record<string, string>) {
    this.proxy = new Proxy(this.properties, this);
    stores.set(this.proxy, this);
  }

  fork(): Record<string, string> {
    // Repeated writes to loop/bookkeeping variables stay small. Fold larger
    // edits into one flat snapshot so neither reads nor forks grow a chain.
    if (this.changes.size > 64) {
      this.base = Object.assign(Object.create(null) as Record<string, string>, this.base);
      for (const [name, value] of this.changes) {
        if (value === undefined) delete this.base[name];
        else this.base[name] = value;
      }
      this.changes.clear();
    }
    this.shared = true;
    const child = new ScalarVariables(this.base);
    child.shared = true;
    child.changes = new Map(this.changes);
    // State-dependent accessors (SHELLOPTS/BASHOPTS) must never enter the
    // shared snapshot. The child monitor installs its own live accessors.
    Object.assign(child.properties, this.properties);
    return child.proxy;
  }

  get(target: Record<string, string>, key: string | symbol): unknown {
    if (typeof key !== "string" || Object.hasOwn(target, key)) return Reflect.get(target, key);
    return this.changes.has(key) ? this.changes.get(key) : this.base[key];
  }

  set(target: Record<string, string>, key: string | symbol, value: string): boolean {
    if (typeof key === "string" && (this.get(target, key) === undefined) !== (value === undefined)) this.shape++;
    if (typeof key !== "string" || Object.hasOwn(target, key)) return Reflect.set(target, key, value);
    if (this.shared) this.changes.set(key, value);
    else this.base[key] = value;
    return true;
  }

  deleteProperty(target: Record<string, string>, key: string | symbol): boolean {
    if (typeof key === "string" && this.has(target, key)) this.shape++;
    if (!Reflect.deleteProperty(target, key)) return false;
    if (typeof key === "string") {
      if (this.shared) this.changes.set(key, undefined);
      else delete this.base[key];
    }
    return true;
  }

  defineProperty(target: Record<string, string>, key: string | symbol, descriptor: PropertyDescriptor): boolean {
    this.shape++;
    return Reflect.defineProperty(target, key, descriptor);
  }

  has(target: Record<string, string>, key: string | symbol): boolean {
    if (Object.hasOwn(target, key)) return true;
    if (typeof key !== "string") return false;
    return this.changes.has(key) ? this.changes.get(key) !== undefined : Object.hasOwn(this.base, key);
  }

  ownKeys(target: Record<string, string>): (string | symbol)[] {
    const keys = new Set<string | symbol>(Object.keys(this.base));
    for (const [key, value] of this.changes) {
      if (value === undefined) keys.delete(key);
      else keys.add(key);
    }
    for (const key of Reflect.ownKeys(target)) keys.add(key);
    return [...keys];
  }

  getOwnPropertyDescriptor(target: Record<string, string>, key: string | symbol): PropertyDescriptor | undefined {
    const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
    if (descriptor) return descriptor;
    if (!this.has(target, key)) return undefined;
    return { value: this.get(target, key), writable: true, configurable: true, enumerable: true };
  }
}

export function createScalarVariables(variables: Record<string, string>): Record<string, string> {
  return stores.has(variables) ? variables : new ScalarVariables(variables).proxy;
}

export function cloneScalarVariables(variables: Record<string, string>): Record<string, string> {
  const store = stores.get(variables);
  return store ? store.fork() : createScalarVariables(Object.assign(Object.create(null) as Record<string, string>, variables));
}

/** Export attributes outlive unset values; cache only their ordered active names. */
export class ExportedVariables extends Set<string> {
  declare private definedNames: string[] | undefined;
  declare private variables: Record<string, string> | undefined;
  declare private shape: number | undefined;

  override add(name: string): this {
    if (!this.has(name)) this.definedNames = undefined;
    return super.add(name);
  }

  override delete(name: string): boolean {
    const removed = super.delete(name);
    if (removed) this.definedNames = undefined;
    return removed;
  }

  override clear(): void {
    this.definedNames = undefined;
    super.clear();
  }

  defined(variables: Record<string, string>): Iterable<string> {
    const store = stores.get(variables);
    if (!store) return this;
    if (!this.definedNames || this.variables !== variables || this.shape !== store.shape) {
      const names: string[] = [];
      for (const name of this) {
        // Live option accessors can change without a scalar assignment.
        if (variables[name] !== undefined || Object.getOwnPropertyDescriptor(store.properties, name)?.get) names.push(name);
      }
      this.definedNames = names;
      this.variables = variables;
      this.shape = store.shape;
    }
    return this.definedNames;
  }
}
