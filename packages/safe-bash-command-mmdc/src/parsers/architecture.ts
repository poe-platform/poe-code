import { MermaidError, type MermaidBudget, type MermaidDocument, type DocumentEdge, type FlowDirection, type NodeShape } from '../contracts.js';
import { checkSafeLabelText, unquoteText, type ScannedStatement } from '../scanner.js';
import { CoreDocument } from './core-document.js';

// Architecture has named sides, declared parents, and no implicit service nodes.
export function* parseArchitecture(statements: readonly ScannedStatement[], budget: MermaidBudget): Generator<void, MermaidDocument, void> {
  const doc = new CoreDocument('architecture', budget);
  const groups = new Map<string, number>();
  const nodes = new Map<string, number>();
  const depths = new Map<string, number>();
  let direction: FlowDirection = 'LR';
  if (!['architecture', 'architecture-beta'].includes(statements[0]!.text)) throw new MermaidError('E_SYNTAX', 'Expected architecture header on its own line', {span:statements[0]});
  for (const statement of statements.slice(1)) {
    yield;
    budget.chargeWork(statement.text.length);
    let rest = statement.text;
    const fail = (): never => { throw new MermaidError('E_SYNTAX', 'Invalid architecture declaration or connection', {span:statement}); };
    const take = (token: string): boolean => {
      rest = rest.trimStart();
      if (!rest.startsWith(token)) return false;
      rest = rest.slice(token.length).trimStart();
      return true;
    };
    const id = (): string => {
      rest = rest.trimStart();
      let i = 0;
      while (i < rest.length && 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_'.includes(rest[i]!)) i++;
      if (!i) return fail();
      const value = rest.slice(0, i);
      rest = rest.slice(i).trimStart();
      return value;
    };
    const text = (open: string, close: string): string | undefined => {
      if (!take(open)) return undefined;
      let i = 0, quote = '';
      for (; i < rest.length; i++) {
        const ch = rest[i]!;
        if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = ''; }
        else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === close) break;
      }
      if (i === rest.length) return fail();
      const value = checkSafeLabelText(unquoteText(rest.slice(0, i)), budget, statement);
      rest = rest.slice(i + close.length).trimStart();
      if (!value) return fail();
      return value;
    };
    const first = id();
    if (first === 'align') throw new MermaidError('E_UNSUPPORTED', 'Architecture alignment directives are unsupported', {span:statement});
    if (['service', 'group', 'junction'].includes(first)) {
      const name = id();
      if (doc.ids.has(name)) fail();
      const icon = first === 'junction' ? undefined : text('(', ')');
      if (icon && !['database', 'disk', 'server', 'internet', 'cloud', 'blank', 'unknown'].includes(icon)) throw new MermaidError('E_UNSUPPORTED', 'Architecture external icon packs are unsupported', {span:statement});
      let iconText: string | undefined;
      if (first === 'service' && !icon && (rest.startsWith('"') || rest.startsWith("'"))) {
        const quote = rest[0]!;
        let end = 1;
        while (end < rest.length && rest[end] !== quote) {
          if (rest[end] === '\\') end++;
          end++;
        }
        if (end >= rest.length) fail();
        iconText = checkSafeLabelText(unquoteText(rest.slice(0, end + 1)), budget, statement);
        rest = rest.slice(end + 1).trimStart();
      }
      const label = first === 'junction' ? undefined : text('[', ']');
      let parent: string | undefined;
      if (rest) { if (id() !== 'in') fail(); parent = id(); }
      if (rest || (parent !== undefined && !groups.has(parent))) fail();
      const depth = parent ? depths.get(parent)! + 1 : 1;
      budget.enterDepth(depth);
      depths.set(name, depth);
      if (first === 'group') {
        budget.chargeNodes();
        doc.ids.add(name);
        groups.set(name, doc.groups.length);
        doc.groups.push({id:name,label:checkSafeLabelText(icon ? `${label ?? name} (${icon})` : label ?? name, budget, statement),parentId:parent,kind:'subgraph',span:statement});
      } else {
        const shape: NodeShape = first === 'junction' ? 'stateStart' : icon === 'database' || icon === 'disk' ? 'cylinder' : icon === 'internet' ? 'circle' : icon === 'server' ? 'subroutine' : 'rounded';
        doc.groupId = parent;
        nodes.set(name, doc.nodes.length);
        const caption = first === 'junction' ? '' : [label ?? name, iconText ?? (icon ? `(${icon})` : undefined)].filter(value => value !== undefined).join('\n');
        doc.node(caption, statement, shape, name);
      }
      continue;
    }
    const from = first;
    const sourceGroup = take('{group}');
    if (!take(':')) fail();
    const side = (): NonNullable<DocumentEdge['sourceSide']> => {
      const value = rest[0];
      rest = rest.slice(1).trimStart();
      switch (value) { case 'L': return 'left'; case 'R': return 'right'; case 'T': return 'top'; case 'B': return 'bottom'; default: return fail(); }
    };
    const sourceSide = side();
    const startMarker = take('<') || take('>') ? 'arrow' : 'none';
    let label: string | undefined;
    if (!take('--')) {
      if (!take('-')) fail();
      label = text('[', ']');
      if (label === undefined || !take('-')) fail();
    }
    const endMarker = take('>') || take('<') ? 'arrow' : 'none';
    const targetSide = side();
    if (!take(':')) fail();
    const to = id();
    const targetGroup = take('{group}');
    if (rest || !nodes.has(from) || !nodes.has(to)) fail();
    const a = doc.nodes[nodes.get(from)!]!, b = doc.nodes[nodes.get(to)!]!;
    if ((sourceGroup && (!a.groupId || a.groupId === b.groupId)) || (targetGroup && (!b.groupId || a.groupId === b.groupId))) fail();
    if (!doc.edges.length) direction = sourceSide === 'left' ? 'RL' : sourceSide === 'top' ? 'BT' : sourceSide === 'bottom' ? 'TB' : 'LR';
    doc.edge(from, to, false);
    doc.edges[doc.edges.length - 1] = {...doc.edges.at(-1)!, sourceSide, targetSide, sourceGroup, targetGroup, startMarker, endMarker, label, span:statement};
  }
  return doc.finish(direction);
}
