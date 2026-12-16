import { MermaidError, type MermaidBudget, type MermaidDocument } from '../contracts.js';
import { splitArguments } from '../parser-utils.js';
import { type ScannedStatement } from '../scanner.js';
import { CoreDocument } from './core-document.js';

export function* parseSankey(statements: readonly ScannedStatement[], budget: MermaidBudget): Generator<void, MermaidDocument, void> {
  const doc = new CoreDocument('sankey', budget);
  const weights: number[] = [];
  const outgoing = new Map<string, string[]>(), incoming = new Map<string, number>();
  for (const statement of statements.slice(1)) {
    yield;
    budget.chargeWork(statement.text.length);
    const fields = splitArguments(statement.text);
    const [from, to, raw] = fields;
    const value = Number(raw);
    if (fields.length !== 3 || !from || !to || !raw || !Number.isFinite(value) || value <= 0) throw new MermaidError('E_SYNTAX', 'Sankey rows require source,target,positive value', { span: statement });
    for (const id of [from, to]) if (!doc.ids.has(id)) { doc.node(id, statement, 'rect', id); outgoing.set(id, []); incoming.set(id, 0); }
    doc.edge(from, to, false);
    doc.edges[doc.edges.length - 1] = { ...doc.edges.at(-1)!, label: raw };
    weights.push(value);
    outgoing.get(from)!.push(to);
    incoming.set(to, incoming.get(to)! + 1);
  }
  const queue = [...incoming].filter(([, count]) => count === 0).map(([id]) => id);
  let visited = 0;
  for (let i = 0; i < queue.length; i++) {
    yield;
    visited++;
    for (const next of outgoing.get(queue[i]!)!) {
      budget.chargeWork();
      const count = incoming.get(next)! - 1;
      incoming.set(next, count);
      if (!count) queue.push(next);
    }
  }
  if (visited !== doc.nodes.length) throw new MermaidError('E_SYNTAX', 'Sankey flows must be acyclic');
  return { ...doc.finish(), weights };
}
