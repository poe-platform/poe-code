import { MermaidError, type MermaidBudget, type MermaidDocument } from '../contracts.js';
import { readWord } from '../parser-utils.js';
import { checkSafeLabelText, type ScannedStatement } from '../scanner.js';

export function* parseInfo(statements: readonly ScannedStatement[], budget: MermaidBudget): Generator<void, MermaidDocument, void> {
  let title: string | undefined, description: string | undefined;
  let allowShowInfo = true;
  for (let i = 0; i < statements.length; i++) {
    yield;
    const statement = statements[i]!;
    let text = statement.text;
    budget.chargeWork(text.length);
    const fail = (): never => { throw new MermaidError('E_SYNTAX', 'Expected info, optional showInfo, or title/accessibility metadata', { span: statement }); };
    if (i === 0) {
      const word = readWord(text, 0);
      if (word.word !== 'info') fail();
      text = text.slice(word.next).trimStart();
    }
    if (allowShowInfo && readWord(text, 0).word === 'showInfo') {
      text = text.slice(8).trimStart();
      allowShowInfo = false;
    }
    if (!text) continue;
    allowShowInfo = false;
    if (text.startsWith('title ') || text.startsWith('title\t')) {
      checkSafeLabelText(text.slice(6).trim(), budget, statement);
    } else if (text.startsWith('accTitle:')) {
      title = checkSafeLabelText(text.slice(9).trim(), budget, statement) || undefined;
    } else if (text.startsWith('accDescr:')) {
      description = checkSafeLabelText(text.slice(9).trim(), budget, statement) || undefined;
    } else if (text.startsWith('accDescr') && text.slice(8).trimStart().startsWith('{')) {
      const parts = [text.slice(text.indexOf('{') + 1)];
      while (!parts.at(-1)!.includes('}')) {
        yield;
        if (++i >= statements.length) fail();
        const next = statements[i]!.text;
        budget.chargeWork(next.length);
        parts.push(next);
      }
      const last = parts.at(-1)!;
      if (last.slice(last.indexOf('}') + 1).trim()) fail();
      parts[parts.length - 1] = last.slice(0, last.indexOf('}'));
      description = checkSafeLabelText(parts.join('\n').trim(), budget, statement) || undefined;
    } else fail();
  }
  // The info family reports the explicitly targeted Mermaid compatibility version.
  const label = checkSafeLabelText('v13.0.0', budget);
  budget.chargeNodes();
  return { family: 'info', direction: 'LR', title, description,
    nodes: [{ id: 'info', label, shape: 'rect' }], edges: [], groups: [], notes: [] };
}
