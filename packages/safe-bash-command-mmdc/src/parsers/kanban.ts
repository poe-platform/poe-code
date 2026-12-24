import { parseDocument } from 'yaml';
import { MermaidError, type MermaidBudget, type MermaidDocument } from '../contracts.js';
import { checkSafeLabelText, isIdentifierChar, unquoteText, type ScannedStatement } from '../scanner.js';
import { CoreDocument } from './core-document.js';

export function* parseKanban(statements: readonly ScannedStatement[], budget: MermaidBudget): Generator<void, MermaidDocument, void> {
  if (statements[0]!.text !== 'kanban') throw new MermaidError('E_SYNTAX', 'Unexpected Kanban header suffix', { span: statements[0]! });
  const document = new CoreDocument('kanban', budget);
  let column = 0;
  for (const statement of statements.slice(1)) {
    yield; budget.chargeWork(statement.text.length);
    const text = statement.text;
    let end = 0;
    while (isIdentifierChar(text[end] ?? '')) { if (++end % 256 === 0) { yield; budget.check(); } }
    const id = text.slice(0, end);
    if (!id) throw new MermaidError('E_SYNTAX', 'Kanban item requires an identifier', { span: statement });
    let rest = text.slice(end).trim(), label = id;
    if (rest.startsWith('[')) {
      let quote = '', close = -1;
      for (let i = 1; i < rest.length; i++) {
        if (i % 256 === 0) { yield; budget.check(); }
        if (rest[i] === '\\' && quote) { i++; continue; }
        if (quote) { if (rest[i] === quote) quote = ''; }
        else if (rest[i] === '"') quote = rest[i]!;
        else if (rest[i] === ']') { close = i; break; }
      }
      if (close < 0) throw new MermaidError('E_SYNTAX', 'Unclosed Kanban label', { span: statement });
      label = unquoteText(rest.slice(1, close)); rest = rest.slice(close + 1).trim();
    }
    const metadata: Record<string, string> = {};
    if (rest.startsWith('@{') && rest.endsWith('}')) {
      const parsed = parseDocument(rest.slice(1));
      if (parsed.errors.length) throw new MermaidError('E_SYNTAX', 'Invalid Kanban metadata', { span: statement });
      const value: unknown = parsed.toJS({ maxAliasCount: 0 });
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new MermaidError('E_SYNTAX', 'Kanban metadata must be a mapping', { span: statement });
      for (const [key, entry] of Object.entries(value)) {
        if (!['ticket', 'assigned', 'priority'].includes(key)) throw new MermaidError('E_UNSUPPORTED', `Unsupported Kanban metadata '${key}'`, { span: statement });
        if (typeof entry !== 'string' && typeof entry !== 'number') throw new MermaidError('E_SYNTAX', 'Kanban metadata must be text', { span: statement });
        metadata[key] = checkSafeLabelText(String(entry), budget, statement);
      }
      rest = '';
    }
    if (rest) throw new MermaidError('E_SYNTAX', 'Unexpected Kanban item suffix', { span: statement });
    if (!column || statement.column <= column) {
      column = statement.column; document.groupId = undefined;
      document.node(label, statement, 'rounded', id);
      document.groupId = id;
      document.groups.push({ id, label, kind: 'subgraph', span: statement });
    } else {
      budget.enterDepth(2);
      label = [label, metadata.ticket, metadata.assigned].filter(value => value !== undefined).join('\n');
      document.node(label, statement, 'rounded', id);
      const color = ({ 'Very High': '#ef4444', High: '#f97316', Low: '#3b82f6', 'Very Low': '#93c5fd' } as Record<string, string>)[metadata.priority ?? ''];
      if (color) {
        const i = document.nodes.length - 1;
        document.nodes[i] = { ...document.nodes[i]!, style: { stroke: color, strokeWidth: 3 } };
      }
    }
  }
  return document.finish();
}
