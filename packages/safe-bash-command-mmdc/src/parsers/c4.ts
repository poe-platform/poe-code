import { splitArguments } from "../parser-utils.js";
import { MermaidError, type MermaidBudget, type MermaidDocument } from '../contracts.js';
import { checkSafeLabelText, type ScannedStatement } from '../scanner.js';
import { CoreDocument } from './core-document.js';

export function* parseC4(statements: readonly ScannedStatement[], budget: MermaidBudget): Generator<void, MermaidDocument, void> {
  const doc = new CoreDocument('c4', budget);
  const stack: string[] = [];
  for (const statement of statements.slice(1)) {
    yield;
    budget.chargeWork(statement.text.length);
    const text = statement.text;
    if (doc.heading(statement)) continue;
    if (text === '}') {
      if (!stack.length) throw new MermaidError('E_SYNTAX', 'Unexpected C4 boundary close', { span: statement });
      stack.pop(); doc.groupId = stack.at(-1); continue;
    }
    const open = text.indexOf('('), close = text.lastIndexOf(')');
    if (open < 0 || close < open) throw new MermaidError('E_SYNTAX', 'Expected C4 declaration', { span: statement });
    const kind = text.slice(0, open).trim(), tail = text.slice(close + 1).trim();
    const args = splitArguments(text.slice(open + 1, close));
    if (kind.endsWith('_Boundary') || kind === 'Boundary' || kind === 'Deployment_Node' || kind === 'Deployment_Node_L' || kind === 'Deployment_Node_R') {
      if (tail !== '{' || !args[0] || !args[1] || doc.ids.has(args[0])) throw new MermaidError('E_SYNTAX', 'Invalid C4 boundary', { span: statement });
      budget.chargeNodes(); budget.enterDepth(stack.length + 1);
      const id = args[0];
      doc.ids.add(id);
      const label = checkSafeLabelText(args[1], budget, statement);
      doc.groups.push({ id, label, kind: 'subgraph', parentId: stack.at(-1) });
      stack.push(id); doc.groupId = id; continue;
    }
    if (tail) throw new MermaidError('E_SYNTAX', 'Unexpected C4 declaration suffix', { span: statement });
    if (kind === 'Rel' || kind === 'BiRel' || kind.startsWith('Rel_')) {
      if (args.length < 3 || !args[0] || !args[1]) throw new MermaidError('E_SYNTAX', 'Invalid C4 relationship', { span: statement });
      doc.edge(args[0], args[1]);
      const label = checkSafeLabelText(args.slice(2).filter(Boolean).join('\n'), budget, statement);
      doc.edges[doc.edges.length - 1] = { ...doc.edges.at(-1)!, label, startMarker: kind === 'BiRel' ? 'arrow' : 'none' };
      continue;
    }
    const base = kind.endsWith('_Ext') ? kind.slice(0, -4) : kind;
    if (!['Person', 'System', 'SystemDb', 'SystemQueue', 'Container', 'ContainerDb', 'ContainerQueue', 'Component', 'ComponentDb', 'ComponentQueue'].includes(base)) throw new MermaidError('E_UNSUPPORTED', `Unsupported C4 declaration '${kind}'`, { span: statement });
    if (args.length < 2 || !args[0] || !args[1]) throw new MermaidError('E_SYNTAX', 'Invalid C4 element', { span: statement });
    doc.node(args.slice(1).filter(Boolean).join('\n'), statement, base.endsWith('Db') ? 'cylinder' : base === 'Person' ? 'circle' : 'rounded', args[0]);
  }
  if (stack.length) throw new MermaidError('E_SYNTAX', 'Unclosed C4 boundary');
  for (const edge of doc.edges) {
    yield;
    if (!doc.ids.has(edge.from) || !doc.ids.has(edge.to)) throw new MermaidError('E_SYNTAX', 'Unknown C4 relationship endpoint');
  }
  return doc.finish('TB');
}
