import { MermaidError, type MermaidBudget, type MermaidDocument, type RadarData } from '../contracts.js';
import { checkSafeLabelText, unquoteText, type ScannedStatement } from '../scanner.js';

export function* parseRadar(statements: readonly ScannedStatement[], budget: MermaidBudget): Generator<void, MermaidDocument, void> {
  const header = statements[0]!.text.trim();
  if (!['radar', 'radar:', 'radar :', 'radar-beta', 'radar-beta:', 'radar-beta :'].includes(header)) throw new MermaidError('E_SYNTAX', 'Invalid radar header');
  const source = statements.slice(1).map(s => s.text).join('\n');
  const tokens: string[] = [];
  for (let i = 0; i < source.length;) {
    yield; budget.chargeWork();
    const start = i, ch = source[i++]!;
    if (ch === ' ' || ch === '\t' || ch === '\r') continue;
    if ('\n,[]{}:'.includes(ch)) { tokens.push(ch); }
    else if (ch === '"' || ch === "'") {
      while (i < source.length && source[i] !== ch) {
        yield; budget.chargeWork();
        if (source[i] === '\\') i++;
        i++;
      }
      if (source[i++] !== ch) throw new MermaidError('E_SYNTAX', 'Unclosed radar label');
      tokens.push(source.slice(start, i));
    } else {
      while (i < source.length && !' \t\r\n,[]{}:'.includes(source[i]!)) { yield; budget.chargeWork(); i++; }
      tokens.push(source.slice(start, i));
    }
    budget.chargeTokens();
  }
  let at = 0;
  const fail = (): never => { throw new MermaidError('E_SYNTAX', `Invalid radar statement near '${tokens[at] ?? 'end'}'`); };
  const take = (): string => tokens[at++] ?? fail();
  const expect = (value: string): void => { if (take() !== value) fail(); };
  const name = (): string => {
    const value = take();
    if (!value || !'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_'.includes(value[0]!) || value.endsWith('-') || [...value].some(c => !'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_0123456789-'.includes(c)) || ['true', 'false', 'circle', 'polygon', 'title'].some(keyword => value.startsWith(keyword))) fail();
    return value;
  };
  const number = (): number => {
    const raw = take(), parts = raw.split('.');
    if (parts.length > 2 || parts.some(part => !part || [...part].some(c => c < '0' || c > '9')) || (parts[0]!.length > 1 && parts[0]![0] === '0')) fail();
    const value = Number(raw);
    if (!Number.isFinite(value)) fail();
    return value;
  };
  const label = (fallback: string): string => {
    if (tokens[at] !== '[') return checkSafeLabelText(fallback, budget);
    at++;
    const raw = take();
    if (!raw.startsWith('"') && !raw.startsWith("'")) fail();
    expect(']');
    return checkSafeLabelText(unquoteText(raw), budget);
  };
  const newlines = (): void => { while (tokens[at] === '\n') at++; };
  const radar: RadarData = { axes: [], curves: [], min: 0, ticks: 5, showLegend: true, graticule: 'circle' };
  let title: string | undefined;
  while (at < tokens.length) {
    yield; budget.chargeWork(); newlines();
    if (at === tokens.length) break;
    const command = take();
    if (command === 'title' || command === 'accTitle' || command === 'accDescr') {
      if (tokens[at] === ':') at++;
      const words: string[] = [];
      while (at < tokens.length && tokens[at] !== '\n') words.push(take());
      const value = checkSafeLabelText(unquoteText(words.join(' ')), budget);
      if (command !== 'accDescr') title = value;
    } else {
      let option = command;
      do {
        if (command === 'axis') {
          const id = name(); budget.chargeNodes();
          radar.axes.push({ id, label: label(id) });
        } else if (command === 'curve') {
          const id = name(), text = label(id);
          budget.chargeNodes(); expect('{'); newlines();
          const values: number[] = [], named = new Map<string, number>();
          const references = !'0123456789'.includes(tokens[at]?.[0] ?? '');
          do {
            yield; budget.chargeWork(); budget.chargeNodes(); budget.chargeEdges();
            if (references) {
              const axis = name(); if (tokens[at] === ':') at++;
              const value = number(); if (!named.has(axis)) named.set(axis, value);
            } else values.push(number());
            if (tokens[at] !== ',') break;
            at++; newlines();
          } while (true);
          newlines(); expect('}');
          if (references) {
            if (!radar.axes.length) fail();
            for (const axis of radar.axes) {
              yield; budget.chargeWork(); budget.chargeMemoryBytes(8);
              const value = named.get(axis.id) ?? fail();
              values.push(value);
            }
          }
          radar.curves.push({ label: text, values });
        } else {
          if (option === 'showLegend') { const value = take(); if (value !== 'true' && value !== 'false') fail(); radar.showLegend = value === 'true'; }
          else if (option === 'graticule') { const value = take(); if (value !== 'circle' && value !== 'polygon') fail(); radar.graticule = value === 'circle' ? 'circle' : 'polygon'; }
          else if (option === 'min') radar.min = number();
          else if (option === 'max') radar.max = number();
          else if (option === 'ticks') radar.ticks = Math.min(32, number());
          else fail();
        }
        if (tokens[at] !== ',') break;
        at++;
        if (command !== 'axis' && command !== 'curve') option = take();
      } while (true);
    }
    if (at < tokens.length && tokens[at] !== '\n') fail();
  }
  return { family: 'radar', direction: 'LR', title, radar, nodes: [], edges: [], groups: [], notes: [] };
}
