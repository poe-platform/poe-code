import { MermaidError, type MermaidBudget, type MermaidDocument } from '../contracts.js';
import { unquoteText, type ScannedStatement } from '../scanner.js';
import { CoreDocument } from './core-document.js';

export function* parseRequirement(statements: readonly ScannedStatement[], budget: MermaidBudget): Generator<void, MermaidDocument, void> {
  const doc = new CoreDocument('requirement', budget);
  let current: { id: string; type: string; fields: string[]; statement: ScannedStatement } | undefined;
  const types = ['requirement', 'functionalRequirement', 'interfaceRequirement', 'performanceRequirement', 'physicalRequirement', 'designConstraint', 'element'];
  const relations = ['contains', 'copies', 'derives', 'satisfies', 'verifies', 'refines', 'traces'];
  for (const statement of statements.slice(1)) {
    yield;
    budget.chargeWork(statement.text.length);
    const text = statement.text;
    if (current) {
      if (text === '}') {
        doc.node([current.id, ...current.fields].join('\n'), current.statement, 'classCard', current.id);
        doc.nodes[doc.nodes.length - 1] = { ...doc.nodes.at(-1)!, stereotype: current.type };
        current = undefined;
        continue;
      }
      const colon = text.indexOf(':');
      const key = text.slice(0, colon).trim().toLowerCase();
      const value = unquoteText(text.slice(colon + 1));
      if (colon < 0 || !['id', 'text', 'risk', 'verifymethod', 'type', 'docref'].includes(key) || !value) throw new MermaidError('E_SYNTAX', 'Invalid requirement property', { span: statement });
      if (key === 'risk' && !['low', 'medium', 'high'].includes(value.toLowerCase())) throw new MermaidError('E_SYNTAX', 'Invalid requirement risk', { span: statement });
      if (key === 'verifymethod' && !['analysis', 'inspection', 'test', 'demonstration'].includes(value.toLowerCase())) throw new MermaidError('E_SYNTAX', 'Invalid verification method', { span: statement });
      current.fields.push(`${key}: ${value}`);
      continue;
    }
    if (text.endsWith('{')) {
      const declaration = text.slice(0, -1).trim();
      const space = declaration.indexOf(' ');
      const type = declaration.slice(0, space);
      const id = unquoteText(declaration.slice(space + 1));
      if (space < 0 || !types.includes(type) || !id) throw new MermaidError('E_SYNTAX', 'Invalid requirement declaration', { span: statement });
      budget.enterDepth(1);
      current = { id, type, fields: [], statement };
      continue;
    }
    let matched = false;
    for (const relation of relations) {
      for (const reverse of [false, true]) {
        const separator = reverse ? ` <- ${relation} - ` : ` - ${relation} -> `;
        const at = text.indexOf(separator);
        if (at < 0) continue;
        const left = unquoteText(text.slice(0, at)), right = unquoteText(text.slice(at + separator.length));
        doc.edge(reverse ? right : left, reverse ? left : right);
        doc.edges[doc.edges.length - 1] = { ...doc.edges.at(-1)!, label: relation, lineStyle: 'dotted' };
        matched = true;
      }
    }
    if (!matched) throw new MermaidError('E_SYNTAX', 'Invalid requirement relationship', { span: statement });
  }
  if (current) throw new MermaidError('E_SYNTAX', 'Unclosed requirement declaration', { span: current.statement });
  for (const edge of doc.edges) {
    yield;
    if (!doc.ids.has(edge.from) || !doc.ids.has(edge.to)) throw new MermaidError('E_SYNTAX', 'Unknown requirement relationship endpoint');
  }
  return doc.finish('TB');
}
