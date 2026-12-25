import type { WordPart } from './parse.js';

export type BraceExpression = { count: string } & (
  | { kind: 'literal'; parts: WordPart[] }
  | { kind: 'sequence'; nodes: BraceExpression[] }
  | { kind: 'choice'; nodes: BraceExpression[] }
  | { kind: 'range'; start: string; step: string; width: number; numeric: boolean }
);

function append(parts: WordPart[], part: WordPart): void {
  const previous = parts.at(-1);
  if (part.kind === 'text' && previous?.kind === 'text' && previous.quoted === part.quoted) previous.value += part.value;
  else parts.push({ ...part });
}

function range(value: string): BraceExpression | undefined {
  const pieces = value.split('..');
  if (pieces.length !== 2 && pieces.length !== 3) return;
  const number = (value: string): bigint | undefined => {
    const digits = value[0] === '-' || value[0] === '+' ? value.slice(1) : value;
    if (!digits.length || ![...digits].every(character => character >= '0' && character <= '9')) return;
    const result = BigInt(value);
    if (result < -9223372036854775808n || result > 9223372036854775807n) return;
    return result;
  };
  let start = number(pieces[0]!), end = number(pieces[1]!);
  const numeric = start !== undefined && end !== undefined;
  if (!numeric) {
    if (!pieces.slice(0, 2).every(value => value.length === 1 && (value >= 'a' && value <= 'z' || value >= 'A' && value <= 'Z'))) return;
    start = BigInt(pieces[0]!.charCodeAt(0)); end = BigInt(pieces[1]!.charCodeAt(0));
  }
  let step = pieces.length === 3 ? number(pieces[2]!) : 1n;
  if (step === undefined || step === -9223372036854775808n) return;
  if (step < 0n) step = -step;
  if (step === 0n) step = 1n;
  const distance = end! - start!;
  if (distance > 9223372036854775807n || distance < -9223372036854775808n) return;
  const count = (distance < 0n ? -distance : distance) / step + 1n;
  if (distance < 0n) step = -step;
  const padded = numeric && pieces.slice(0, 2).some(value => value.length > 1 && value[0] === '0' || value.length > 2 && value.startsWith('-0'));
  return { kind: 'range', count: String(count), start: String(start), step: String(step), numeric, width: padded ? Math.max(pieces[0]!.length, pieces[1]!.length) : 0 };
}

export function compileBraces(parts: readonly WordPart[], maxDepth?: number): BraceExpression | undefined {
  const atoms = parts.flatMap<WordPart>(part => part.kind === 'text' && !part.quoted
    ? [...part.value].map(value => ({ kind: 'text' as const, value, quoted: false })) : [part]);
  const groups = new Map<number, { end: number; commas: number[] }>();
  const stack: { start: number; commas: number[] }[] = [];
  for (let index = 0; index < atoms.length; index++) {
    const part = atoms[index]!;
    if (part.kind !== 'text' || part.quoted) continue;
    if (part.value === '{') stack.push({ start: index, commas: [] });
    else if (part.value === ',' && stack.length) stack.at(-1)!.commas.push(index);
    else if (part.value === '}' && stack.length) {
      const group = stack.pop()!;
      groups.set(group.start, { end: index, commas: group.commas });
    }
  }
  let expanded = false;
  const literal = (start: number, end: number): BraceExpression => {
    const parts: WordPart[] = [];
    for (let index = start; index < end; index++) append(parts, atoms[index]!);
    return { kind: 'literal', parts, count: '1' };
  };
  function build(start: number, end: number, depth: number): BraceExpression {
    const nodes: BraceExpression[] = [];
    let retained = start;
    for (let index = start; index < end; index++) {
      const group = groups.get(index);
      if (!group || group.end >= end) continue;
      let node: BraceExpression | undefined;
      if (group.commas.length) {
        if (maxDepth !== undefined && depth >= maxDepth) throw new RangeError('Brace syntax depth limit exceeded');
        const alternatives: BraceExpression[] = [];
        let begin = index + 1;
        for (const comma of [...group.commas, group.end]) {
          alternatives.push(build(begin, comma, depth + 1)); begin = comma + 1;
        }
        node = { kind: 'choice', nodes: alternatives, count: String(alternatives.reduce((sum, alternative) => sum + BigInt(alternative.count), 0n)) };
      } else {
        const interior = atoms.slice(index + 1, group.end);
        if (interior.every(part => part.kind === 'text' && !part.quoted)) node = range(interior.map(part => part.kind === 'text' ? part.value : '').join(''));
      }
      if (!node) continue;
      if (maxDepth !== undefined && depth >= maxDepth) throw new RangeError('Brace syntax depth limit exceeded');
      expanded = true;
      if (retained < index) nodes.push(literal(retained, index));
      nodes.push(node); retained = group.end + 1; index = group.end;
    }
    if (retained < end) nodes.push(literal(retained, end));
    if (nodes.length === 0) return literal(start, end);
    return nodes.length === 1 ? nodes[0]! : { kind: 'sequence', nodes, count: String(nodes.reduce((product, node) => product * BigInt(node.count), 1n)) };
  }
  const expression = build(0, atoms.length, 0);
  return expanded ? expression : undefined;
}

export function selectBrace(expression: BraceExpression, ordinal: bigint, work: (amount: number) => void): WordPart[] {
  if (ordinal < 0n || ordinal >= BigInt(expression.count)) throw new RangeError('Invalid brace ordinal');
  const parts: WordPart[] = [];
  function select(node: BraceExpression, index: bigint): void {
    work(1);
    if (node.kind === 'literal') {
      for (const part of node.parts) { work('value' in part ? part.value.length + 1 : 1); append(parts, part); }
    } else if (node.kind === 'range') {
      const value = BigInt(node.start) + index * BigInt(node.step);
      let text = node.numeric ? value < 0n ? '-' + String(-value).padStart(Math.max(0, node.width - 1), '0') : String(value).padStart(node.width, '0') : String.fromCharCode(Number(value));
      const quoted = text === '\\';
      if (quoted) text = '';
      work(text.length + 1); append(parts, { kind: 'text', value: text, quoted });
    } else if (node.kind === 'choice') {
      for (const choice of node.nodes) {
        work(1);
        if (index < BigInt(choice.count)) { select(choice, index); break; }
        index -= BigInt(choice.count);
      }
    } else {
      let divisor = BigInt(node.count);
      for (const child of node.nodes) {
        divisor /= BigInt(child.count);
        select(child, index / divisor); index %= divisor;
      }
    }
  }
  select(expression, ordinal);
  return parts;
}
