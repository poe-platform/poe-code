import { createMappedSandboxArguments, createSandboxArguments, type SandboxArguments } from "./arguments.js";
import { recordDeferredMaterialization, scopeDataRoots, type DeferredArgumentsData } from "./scope-data-roots.js";
import type { Scope } from "./scope.js";
import type { SandboxClosure, SandboxObject, SandboxValue } from "./values.js";

const freeze = Object.freeze;
const setPrototypeOf = Object.setPrototypeOf;
const indexString = String;
const iterator = Symbol.iterator;

type ArgumentMapping = { scope: Scope; names: readonly string[]; callee: SandboxValue };

// Unread arguments retain their initial slots without constructing a guest
// object or accounting metadata. Mapped parameters can change, so measurement
// must materialize them; unmapped slots have an immutable accounting layout.
export class DeferredArguments {
  readonly eligible: boolean;
  #root?: SandboxObject;
  #value?: SandboxArguments;
  #resolving = false;
  #snapshot?: ReturnType<DeferredArgumentsData["capture"]>;
  #pending?: {
    values: readonly SandboxValue[];
    iteratorValue: SandboxValue;
    restricted?: SandboxClosure;
    prototype?: object | null;
    mapped?: ArgumentMapping;
  };

  constructor(values: readonly SandboxValue[], iteratorValue?: SandboxValue, restricted?: SandboxClosure, prototype?: object | null, mapped?: ArgumentMapping) {
    const captured: SandboxValue[] = setPrototypeOf([], null);
    let eligible = true;
    for (let index = 0; index < values.length; index++) {
      const value = values[index];
      captured[index] = value;
      if (typeof value === "bigint") eligible = false;
    }
    if (mapped !== undefined) {
      const names: string[] = setPrototypeOf([], null);
      for (let index = 0; index < mapped.names.length; index++) names[index] = mapped.names[index];
      mapped = {scope: mapped.scope, names: freeze(names), callee: mapped.callee};
    }
    this.eligible = eligible;
    this.#pending = {values: freeze(captured), iteratorValue, restricted, prototype, mapped};
  }

  get root(): SandboxObject {
    if (this.#root === undefined) {
      this.#root = freeze({ __proto__: null });
      scopeDataRoots.set(this.#root, {
        arguments: {
          read: () => this.#pending?.mapped === undefined ? this.#value : this.resolve(),
          capture: () => this.capture()
        }
      });
    }
    return this.#root;
  }

  private capture(): ReturnType<DeferredArgumentsData["capture"]> {
    const pending = this.#pending;
    if (pending === undefined) return undefined;
    if (this.#snapshot !== undefined) return this.#snapshot;
    const references: SandboxValue[] = setPrototypeOf([], null);
    // Object unit and length property. Symbol properties use the fresh internal
    // symbol registry during measurement. Native callee accessors have no charge;
    // guest accessors retain their creating realm's intrinsic.
    if (pending.prototype !== undefined && pending.prototype !== null) references[references.length] = pending.prototype as SandboxValue;
    let units = 8;
    for (let index = 0; index < pending.values.length; index++) {
      const value = pending.values[index];
      units += 1 + indexString(index).length;
      if (typeof value === "string") units += value.length;
      else if (typeof value === "symbol" || (typeof value === "object" && value !== null))
        references[references.length] = value;
    }
    if (pending.restricted !== undefined) {
      units += 7;
      references[references.length] = pending.restricted;
    }
    return this.#snapshot = freeze({references: freeze(references), units, iterator, iteratorValue: pending.iteratorValue});
  }

  resolve(): SandboxArguments {
    if (this.#value !== undefined) return this.#value;
    if (this.#resolving) throw new TypeError("Cannot reenter deferred arguments initialization.");
    this.#resolving = true;
    try {
      const pending = this.#pending!;
      const value = pending.mapped === undefined
        ? createSandboxArguments(pending.values, undefined, pending.iteratorValue, pending.restricted, pending.prototype)
        : createMappedSandboxArguments(pending.values, pending.mapped.names, pending.mapped.scope, pending.mapped.callee, pending.iteratorValue, pending.prototype);
      if (value.length !== pending.values.length) value.length = pending.values.length;
      this.#value = value;
      this.#pending = undefined;
      this.#snapshot = undefined;
      recordDeferredMaterialization();
      return value;
    } finally {
      this.#resolving = false;
    }
  }
}
