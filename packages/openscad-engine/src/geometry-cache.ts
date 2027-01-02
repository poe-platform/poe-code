import type { Diagnostic, SourceLocation } from "./ast.js";
import type { GeometryBudget } from "./geometry-budget.js";
import type { Geometry } from "./mesh.js";
import type { SceneNode } from "./scene.js";
import type { ScadValue } from "./values.js";

export interface CachedGeometry { geometry: Geometry | undefined; diagnostics: Diagnostic[] }

/** Intern scene expressions bottom-up. Only repeated expressions retain mesh
 * results; unique intermediate solids can be collected during construction.
 * Shared evaluator locations identify repeated statements without merging
 * diagnostics from distinct statements or hashing unique expressions. */
export function* geometryCache(scene: readonly SceneNode[], budget: GeometryBudget): Generator<void, WeakMap<SceneNode, Map<number, CachedGeometry>>> {
  interface Entry { id: number; count: number; height: number; results?: Map<number, CachedGeometry> }
  const nodes = new Map<SceneNode, Entry>();
  const occurrences = new Map<SourceLocation, number>(), groups = new Map<SourceLocation, Map<number, Entry>>();
  const pending = [...scene];
  let repeated = false;
  while (pending.length) {
    if (budget.step()) yield;
    const node = pending.pop()!;
    if (node.modifiers.includes("*") || node.modifiers.includes("%")) continue;
    const count = (occurrences.get(node.location) ?? 0) + 1;
    occurrences.set(node.location, count); repeated ||= count > 1;
    for (const child of node.children) pending.push(child);
  }
  if (!repeated) return new WeakMap();
  let nextId = 0;
  interface Sequence { id?: number; children?: Map<number, Sequence> }
  const sequences: Sequence = {}, scalars = new Map<ScadValue | symbol, number>(), negativeZero = Symbol();
  function* sequence(values: number[]): Generator<void, number> {
    let current = sequences;
    for (const value of values) {
      if (budget.step()) yield;
      current.children ??= new Map();
      let child = current.children.get(value);
      if (!child) { budget.allocate(1, 0); child = {}; current.children.set(value, child); }
      current = child;
    }
    return current.id ??= nextId++;
  }
  function* encode(value: ScadValue, depth = 0): Generator<void, number | undefined> {
    if (budget.step()) yield;
    if (depth > 512) return undefined;
    if (typeof value === "object") {
      // Functions carry lexical scopes; do not serialize their cyclic graphs.
      // Geometry can still diagnose unsupported values through the normal path.
      if (!Array.isArray(value)) return undefined;
      const parts: number[] = [];
      for (const item of value) {
        const part = yield* encode(item, depth + 1);
        if (part === undefined) return undefined;
        parts.push(part);
      }
      return yield* sequence(parts);
    }
    const key = Object.is(value, -0) ? negativeZero : value;
    let id = scalars.get(key);
    if (id === undefined) {
      if (typeof value === "string" && budget.step(value.length)) yield;
      budget.allocate(1, 0); id = nextId++; scalars.set(key, id);
    }
    return id;
  }
  function* visit(node: SceneNode, depth: number): Generator<void, Entry> {
    if (budget.step()) yield;
    if (depth > 512) throw new RangeError("geometry depth limit exceeded");
    if (node.modifiers.includes("*") || node.modifiers.includes("%")) return { id: nextId++, count: 1, height: 0 };
    const previous = nodes.get(node);
    if (previous) {
      if (depth + previous.height > 512) throw new RangeError("geometry depth limit exceeded");
      previous.count++; return previous;
    }
    const children: number[] = [];
    let height = 0;
    for (const child of node.children) {
      const entry = yield* visit(child, depth + 1);
      children.push(entry.id); height = Math.max(height, entry.height + 1);
    }
    if (occurrences.get(node.location) === 1) {
      const entry = { id: nextId++, count: 1, height };
      nodes.set(node, entry); return entry;
    }
    const expressions = groups.get(node.location) ?? new Map<number, Entry>();
    groups.set(node.location, expressions);
    const parts: number[] = [];
    let supported = true;
    for (const [name, value] of Object.entries(node.parameters)) {
      const encoded = yield* encode(value);
      if (encoded === undefined) { supported = false; break; }
      parts.push((yield* encode(name))!, encoded);
    }
    // Numeric identities avoid repeatedly copying long parameter vectors into
    // textual signatures. Each visited element and retained trie node is charged.
    const key = supported ? yield* sequence([(yield* encode(node.operation))!, (yield* encode(node.modifiers))!, yield* sequence(parts), yield* sequence(children)]) : undefined;
    let entry = key === undefined ? undefined : expressions.get(key);
    if (entry) entry.count++;
    else {
      entry = { id: nextId++, count: 1, height };
      if (key !== undefined) expressions.set(key, entry);
    }
    nodes.set(node, entry); return entry;
  }
  for (const node of scene) yield* visit(node, 0);
  const cache = new WeakMap<SceneNode, Map<number, CachedGeometry>>();
  for (const [node, entry] of nodes) {
    if (budget.step()) yield;
    if (entry.count < 2) continue;
    budget.allocate(1, 0);
    entry.results ??= new Map(); cache.set(node, entry.results);
  }
  return cache;
}
