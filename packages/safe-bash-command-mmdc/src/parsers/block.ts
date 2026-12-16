import { MermaidError, type MermaidBudget, type MermaidDocument } from '../contracts.js';
import { isAsciiWhitespace, type ScannedStatement } from '../scanner.js';
import { parseFlowchartSteps } from './flowchart.js';

export function* parseBlock(statements: readonly ScannedStatement[], budget: MermaidBudget): Generator<void, MermaidDocument, void> {
  const translated: ScannedStatement[] = [{ ...statements[0]!, text: 'flowchart TB' }];
  const cells: { id: string; span: number; groupId?: string | undefined }[] = [];
  const columns: Record<string, number> = Object.create(null) as Record<string, number>;
  const stack: string[] = [];
  columns[''] = 0;
  for (const statement of statements.slice(1)) {
    yield;
    const text = statement.text;
    budget.chargeWork(text.length);
    const groupId = stack.at(-1);
    if (text.startsWith('columns ')) {
      const raw = text.slice(8).trim(), value = raw === 'auto' ? 0 : Number(raw);
      if (!Number.isSafeInteger(value) || value < 0 || (value === 0 && raw !== 'auto')) throw new MermaidError('E_SYNTAX', 'Block columns must be a positive integer or auto');
      columns[groupId ?? ''] = value;
      continue;
    }
    if (text === 'end') {
      if (!stack.length) throw new MermaidError('E_SYNTAX', 'Unexpected block end');
      stack.pop(); translated.push(statement); continue;
    }
    if (text.startsWith('block:') || text === 'block') {
      const raw = text === 'block' ? `block_${cells.length}` : text.slice(6);
      const colon = raw.lastIndexOf(':');
      const id = colon < 0 ? raw : raw.slice(0, colon);
      const span = colon < 0 ? 1 : Number(raw.slice(colon + 1));
      if (!id || !Number.isSafeInteger(span) || span < 1) throw new MermaidError('E_SYNTAX', 'Invalid composite block');
      cells.push({ id, span, groupId });
      columns[id] = 0;
      stack.push(id); budget.enterDepth(stack.length);
      translated.push({ ...statement, text: `subgraph ${id}[" "]` });
      continue;
    }
    if (text.includes('-->') || text.includes('---') || text.startsWith('style ') || text.startsWith('classDef ') || text.startsWith('class ')) {
      translated.push(statement); continue;
    }
    // Node shapes use the same delimiters as flowcharts. Split only outside them.
    let start = 0, depth = 0, quote = '';
    for (let i = 0; i <= text.length; i++) {
      if (i % 256 === 0) yield;
      const ch = text[i] ?? ' ';
      if (quote) {
        if (ch === '\\') { i++; continue; }
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") quote = ch;
      else if ('[({'.includes(ch)) depth++;
      else if ('])}'.includes(ch)) depth--;
      if (depth < 0) throw new MermaidError('E_SYNTAX', 'Invalid block shape');
      if (quote || depth || !isAsciiWhitespace(ch)) continue;
      let token = text.slice(start, i).trim();
      start = i + 1;
      if (!token) continue;
      const colon = token.lastIndexOf(':');
      let span = 1;
      if (colon >= 0 && !token.slice(colon).includes('"') && !token.slice(colon).includes(']') && !token.slice(colon).includes(')') && !token.slice(colon).includes('}')) {
        span = Number(token.slice(colon + 1)); token = token.slice(0, colon);
      }
      if (!Number.isSafeInteger(span) || span < 1) throw new MermaidError('E_SYNTAX', 'Invalid block span');
      let end = 0;
      while (end < token.length && !'[({'.includes(token[end]!)) end++;
      const id = token.slice(0, end);
      if (id === 'space') {
        budget.chargeNodes();
        cells.push({ id: '', span, groupId });
      } else {
        cells.push({ id, span, groupId });
        translated.push({ ...statement, text: token });
      }
    }
    if (quote || depth) throw new MermaidError('E_SYNTAX', 'Unclosed block shape');
  }
  if (stack.length) throw new MermaidError('E_SYNTAX', 'Unclosed composite block');
  const document = yield* parseFlowchartSteps(translated, budget);
  return { ...document, family: 'block', block: { cells, columns } };
}
