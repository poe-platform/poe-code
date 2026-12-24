import { MermaidError, type MermaidBudget, type MermaidDocument } from '../contracts.js';
import { checkSafeLabelText, unquoteText, type ScannedStatement } from '../scanner.js';
import { CoreDocument } from './core-document.js';

export function* parseTreemap(statements: readonly ScannedStatement[], budget: MermaidBudget): Generator<void, MermaidDocument, void> {
  const document = new CoreDocument('treemap', budget);
  const treemap: { parent: number; value: number }[] = [];
  const parents: { column: number; index: number }[] = [];
  if (!['treemap', 'treemap-beta'].includes(statements[0]!.text)) throw new MermaidError('E_SYNTAX', 'Invalid treemap header', { span: statements[0]! });
  for (const statement of statements.slice(1)) {
    yield;
    budget.chargeWork(statement.text.length);
    if (statement.text.startsWith('title ') || statement.text.startsWith('accTitle:')) {
      document.title = checkSafeLabelText(unquoteText(statement.text.slice(statement.text.startsWith('title ') ? 6 : 9).trim()), budget, statement);
      continue;
    }
    if (statement.text.startsWith('accDescr:')) {
      checkSafeLabelText(statement.text.slice(9).trim(), budget, statement);
      continue;
    }
    const text = statement.text;
    if (!text.startsWith('"')) throw new MermaidError('E_SYNTAX', 'Treemap names must be quoted', { span: statement });
    let end = 1;
    for (; end < text.length; end++) {
      if (text[end] === '\\') end++;
      else if (text[end] === '"') break;
    }
    if (end >= text.length) throw new MermaidError('E_SYNTAX', 'Unclosed treemap name', { span: statement });
    const rest = text.slice(end + 1).trim();
    let value = 0;
    if (rest) {
      const raw = rest.slice(1).trim();
      if (![':', ','].includes(rest[0]!) || !raw || [...raw].some(c => (c < '0' || c > '9') && c !== '.') || !Number.isFinite(Number(raw))) {
        throw new MermaidError('E_SYNTAX', 'Treemap values must be nonnegative finite decimals', { span: statement });
      }
      value = Number(raw);
    }
    while (parents.length && parents.at(-1)!.column >= statement.column) parents.pop();
    budget.enterDepth(parents.length + 1);
    const parent = parents.at(-1)?.index ?? -1;
    document.node(unquoteText(text.slice(0, end + 1)), statement, 'rect');
    treemap.push({ parent, value });
    // Leaves never become parents, even when a later row has greater indentation.
    if (!rest) parents.push({ column: statement.column, index: treemap.length - 1 });
  }
  return { family: 'treemap', direction: 'TD', title: document.title, nodes: document.nodes, edges: [], groups: [], notes: [], treemap };
}
