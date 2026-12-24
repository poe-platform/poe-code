import { MermaidError, type DocumentNode, type MermaidBudget, type MermaidDocument } from '../contracts.js';
import { checkSafeLabelText, unquoteText, type ScannedStatement } from '../scanner.js';

export function* parsePacket(statements: readonly ScannedStatement[], budget: MermaidBudget): Generator<void, MermaidDocument, void> {
  const nodes: DocumentNode[] = [];
  const packet: { start: number; end: number }[] = [];
  let title: string | undefined, description: string | undefined;
  let next = 0;
  if (!['packet', 'packet-beta'].includes(statements[0]!.text)) throw new MermaidError('E_SYNTAX', 'Invalid packet header', { span: statements[0] });
  for (let i = 1; i < statements.length; i++) {
    yield;
    const statement = statements[i]!, text = statement.text;
    budget.chargeWork(text.length);
    const fail = (message: string): never => { throw new MermaidError('E_SYNTAX', message, { span: statement }); };
    if (statement.line === statements[i - 1]!.line) fail('Packet statements require separate lines');
    if (text.startsWith('title ') || text.startsWith('accTitle:') || text.startsWith('accDescr:')) {
      const value = checkSafeLabelText(text.slice(text.startsWith('title ') ? 6 : 9).trim(), budget, statement);
      if (text.startsWith('accDescr:')) description = value;
      else title = value;
      continue;
    }
    const colon = text.indexOf(':');
    if (colon < 0) fail('Packet fields require a bit range and quoted label');
    const range = text.slice(0, colon).trim(), raw = text.slice(colon + 1).trim();
    const quote = raw[0];
    if ((quote !== '"' && quote !== "'") || raw.length < 2 || raw.at(-1) !== quote) fail('Packet labels must be quoted');
    for (let j = 1; j < raw.length - 1; j++) {
      if (j % 256 === 0) yield;
      if (raw[j] === '\\') j++;
      else if (raw[j] === quote) fail('Unexpected text after packet label');
    }
    const integer = (raw: string): number => {
      const digits = raw.trim();
      if (!digits || (digits.length > 1 && digits[0] === '0')) return fail('Invalid packet bit number');
      for (const ch of digits) if (ch < '0' || ch > '9') return fail('Invalid packet bit number');
      const value = Number(digits);
      if (!Number.isSafeInteger(value)) return fail('Packet bit number exceeds numeric range');
      return value;
    };
    const dash = range.indexOf('-');
    const relative = range.startsWith('+');
    const start = relative ? next : integer(dash < 0 ? range : range.slice(0, dash));
    const end = relative ? start + integer(range.slice(1)) - 1 : dash < 0 ? start : integer(range.slice(dash + 1));
    if (!Number.isSafeInteger(end) || end < start || start !== next) fail('Packet fields must be positive, contiguous ranges starting at bit 0');
    if (end >= 320000) throw new MermaidError('E_LIMIT', 'Packet exceeds 10000 rows', { span: statement });
    // Charge all row pieces before expanding a potentially enormous field.
    budget.chargeNodes(Math.floor(end / 32) - Math.floor(start / 32) + 1);
    const label = checkSafeLabelText(unquoteText(raw), budget, statement);
    nodes.push({ id: `packet_${nodes.length}`, label, shape: 'rect', span: statement });
    packet.push({ start, end });
    next = end + 1;
  }
  return { family: 'packet', direction: 'LR', nodes, packet, title, description, edges: [], groups: [], notes: [] };
}
