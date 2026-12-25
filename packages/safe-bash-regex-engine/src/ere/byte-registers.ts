import { foldAscii } from '../ascii.js';
import { simpleCaseFold } from '../text/rust-syntax.js';
import type { EreByteText } from './bytes.js';
import { EreLedger } from './limits.js';
import type { EreSpan } from './types.js';

export type ByteRegisterEvent =
  | { readonly kind: 'open'; readonly group: number }
  | { readonly kind: 'close'; readonly group: number; readonly optional: boolean }
  | { readonly kind: 'reference'; readonly group: number; readonly insensitive: boolean }
  | { readonly kind: 'consume' | 'epsilon' | 'pass' | 'end' };

export interface ByteMatchTrace {
  readonly node: string;
  readonly position: number;
  readonly event: ByteRegisterEvent;
  readonly previous: ByteMatchTrace | undefined;
}

interface RegisterNode {
  readonly node: string;
  readonly position: number;
  readonly event: ByteRegisterEvent;
  readonly edges: Set<string>;
}

/** Fill GNU capture registers over paths that reach the chosen match end. */
export async function resolveByteCaptures(paths: readonly ByteMatchTrace[], accepted: readonly ByteMatchTrace[], width: number, end: number, decoded: EreByteText,
  unicode: boolean, ledger: EreLedger, signal?: AbortSignal): Promise<readonly (EreSpan | null)[] | undefined> {
  const graph = new Map<string, RegisterNode>(), visited = new Set<ByteMatchTrace>();
  let root = '';
  for (const path of paths) {
    let next: string | undefined;
    for (let trace: ByteMatchTrace | undefined = path; trace; trace = trace.previous) {
      const key = `${trace.position}:${trace.node}`;
      ledger.charge('work', key.length + 1, signal); ledger.charge('allocationUnits', key.length + 8, signal);
      { const pending = ledger.checkpoint(signal); if (pending) await pending; }
      let node = graph.get(key);
      if (!node) { node = { node: trace.node, position: trace.position, event: trace.event, edges: new Set() }; graph.set(key, node); }
      if (next !== undefined) node.edges.add(next);
      if (!trace.previous) root = key;
      if (visited.has(trace)) break;
      visited.add(trace); next = key;
    }
  }
  if (!root) return undefined;
  const validEdges = new Map<string, Set<string>>(), validNodes = new Set<string>();
  const acceptedVisits = new Set<ByteMatchTrace>();
  for (const path of accepted) {
    let next: string | undefined;
    for (let trace: ByteMatchTrace | undefined = path; trace; trace = trace.previous) {
      const key = `${trace.position}:${trace.node}`;
      ledger.charge('work', key.length + 1, signal); ledger.charge('allocationUnits', key.length + 4, signal);
      { const checkpoint = ledger.checkpoint(signal); if (checkpoint) await checkpoint; }
      validNodes.add(key);
      if (next !== undefined) {
        let edges = validEdges.get(key);
        if (!edges) { edges = new Set(); validEdges.set(key, edges); }
        edges.add(next);
      }
      if (acceptedVisits.has(trace)) break;
      acceptedVisits.add(trace); next = key;
    }
  }
  // Recover zero-length loops omitted by the match walk's progress guard.
  // Only loops connected to an accepting path participate in register filling.
  const epsilonEdges = new Map<string, string[]>(), reverse = new Map<string, string[]>();
  for (const [key, node] of graph) {
    const edges: string[] = [];
    for (const edge of node.edges) {
      ledger.charge('work', 1, signal); ledger.charge('allocationUnits', 3, signal);
      { const checkpoint = ledger.checkpoint(signal); if (checkpoint) await checkpoint; }
      if (node.position !== graph.get(edge)!.position || node.event.kind === 'consume') continue;
      edges.push(edge);
      const prior = reverse.get(edge); if (prior) prior.push(key); else reverse.set(edge, [key]);
    }
    epsilonEdges.set(key, edges);
  }
  const seen = new Set<string>(), order: string[] = [];
  for (const key of graph.keys()) {
    const pending: { key: string; leave: boolean }[] = [{ key, leave: false }];
    while (pending.length) {
      ledger.charge('work', 1, signal);
      { const checkpoint = ledger.checkpoint(signal); if (checkpoint) await checkpoint; }
      const current = pending.pop()!;
      if (current.leave) { order.push(current.key); continue; }
      if (seen.has(current.key)) continue;
      seen.add(current.key);
      const edges = epsilonEdges.get(current.key)!;
      ledger.charge('allocationUnits', edges.length * 3 + 4, signal);
      pending.push({ key: current.key, leave: true });
      for (const edge of edges) pending.push({ key: edge, leave: false });
    }
  }
  const components = new Map<string, number>(), active = new Set<number>();
  for (let index = order.length - 1; index >= 0; index--) {
    const pending = [order[index]!];
    while (pending.length) {
      ledger.charge('work', 1, signal);
      { const checkpoint = ledger.checkpoint(signal); if (checkpoint) await checkpoint; }
      const key = pending.pop()!;
      if (components.has(key)) continue;
      components.set(key, index);
      if (validNodes.has(key)) active.add(index);
      const edges = reverse.get(key) ?? [];
      ledger.charge('allocationUnits', edges.length + 2, signal);
      for (const edge of edges) pending.push(edge);
    }
  }
  for (const [key, node] of graph) for (const edge of node.edges) {
    ledger.charge('work', 1, signal);
    { const checkpoint = ledger.checkpoint(signal); if (checkpoint) await checkpoint; }
    if (!validEdges.get(key)?.has(edge) && !(components.get(key) === components.get(edge) && active.has(components.get(key)!))) node.edges.delete(edge);
  }
  interface Registers {
    readonly key: string;
    readonly values: readonly (EreSpan | null)[];
    readonly saved: readonly (EreSpan | null)[];
    readonly epsilon: ReadonlySet<string>;
  }
  ledger.charge('allocationUnits', width + 8, signal);
  const empty = new Array<EreSpan | null>(width).fill(null);
  const pending: Registers[] = [{ key: root, values: empty, saved: empty, epsilon: new Set() }];
  const codeAt = (offset: number): number | undefined => decoded.codes.get(offset) ?? decoded.text.codePointAt(offset);
  let resumeTransition = false;
  while (pending.length) {
    const transitionOnly = resumeTransition; resumeTransition = false;
    ledger.charge('states', 1, signal); ledger.charge('work', 1, signal);
    { const checkpoint = ledger.checkpoint(signal); if (checkpoint) await checkpoint; }
    const state = pending.pop()!, node = graph.get(state.key)!;
    let values = state.values, saved = state.saved;
    const event = node.event;
    if (!transitionOnly && (event.kind === 'open' || event.kind === 'close')) {
      ledger.charge('work', width, signal); ledger.charge('allocationUnits', width + 3, signal);
      const updated = values.slice();
      if (event.kind === 'open') updated[event.group] = { start: node.position, end: -1 };
      else {
        const previous = updated[event.group];
        if (!previous) continue;
        updated[event.group] = { start: previous.start, end: node.position };
        if (previous.start < node.position) saved = updated;
        else if (event.optional && saved[event.group]) { values = saved; }
      }
      if (values === state.values) values = updated;
    }
    const epsilon = event.kind !== 'consume' && event.kind !== 'reference' && event.kind !== 'pass';
    if (!transitionOnly && (event.kind === 'end' && node.position === end || epsilon && state.epsilon.has(node.node))) {
      ledger.charge('work', width, signal);
      if (values.every(span => span === null || span.end >= span.start)) return values;
      // A GNU epsilon-cycle backtrack resumes the saved transition directly;
      // its destination register operation has not been reached again yet.
      resumeTransition = true;
      continue;
    }
    let targetPosition = node.position;
    if (event.kind === 'reference') {
      const span = values[event.group];
      if (!span || span.end < span.start) continue;
      let cursor = span.start;
      while (cursor < span.end) {
        ledger.charge('work', 1, signal);
        { const checkpoint = ledger.checkpoint(signal); if (checkpoint) await checkpoint; }
        const expected = codeAt(cursor)!, actual = codeAt(targetPosition);
        if (actual === undefined) break;
        const equal = !event.insensitive ? expected === actual : !unicode ? foldAscii(expected) === foldAscii(actual)
          : expected > 0x10ffff || actual > 0x10ffff ? expected === actual : simpleCaseFold(String.fromCodePoint(expected)) === simpleCaseFold(String.fromCodePoint(actual));
        if (!equal) break;
        cursor += expected > 65535 ? 2 : 1; targetPosition += actual > 65535 ? 2 : 1;
      }
      if (cursor !== span.end || targetPosition > end) continue;
    }
    ledger.charge('work', state.epsilon.size + node.edges.size, signal);
    ledger.charge('allocationUnits', state.epsilon.size + node.edges.size + 3, signal);
    const traversed = event.kind === 'consume' || targetPosition !== node.position ? new Set<string>() : event.kind === 'pass' ? state.epsilon : new Set(state.epsilon).add(node.node);
    const edges = [...node.edges];
    for (let index = edges.length - 1; index >= 0; index--) {
      let key = edges[index]!;
      if (event.kind === 'reference') {
        const destination = graph.get(key)!;
        ledger.charge('work', destination.node.length + 1, signal);
        ledger.charge('allocationUnits', destination.node.length + 16, signal);
        key = `${targetPosition}:${destination.node}`;
        if (!graph.has(key) || !validNodes.has(key)) continue;
      }
      ledger.charge('allocationUnits', 5, signal);
      pending.push({ key, values, saved, epsilon: traversed });
    }
  }
  return undefined;
}
