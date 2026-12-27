import { identifier } from "./parse.js";
import { equalValues, joinValues, sliceValue, type Value } from './value.js';

export interface ArithmeticReference { local?: number; origin?: string; name: string; key: Value | null; arrayKind?: 'indexed' | 'associative'; unreadable?: true }

type Node = { kind: "literal"; value: string } | { kind: "name"; name: string }
  | { kind: "element"; name: string; subscript: Value }
  | { kind: "unary"; operator: string; operand: Node; postfix: boolean }
  | { kind: "binary"; operator: string; left: Node; right: Node; errorOffset: number }
  | { kind: "conditional"; condition: Node; yes: Node; no: Node }
  | { kind: "error"; message: Value; operand: Node | null };
export interface ArithmeticProgram { tree: Node; error: Value | null }
export type ArithmeticFrame = { kind: "program"; program: number; name: string | null; key: Value | null; arrayKind?: 'indexed' | 'associative' }
  | { kind: "node"; program: number; path: number[]; phase: "enter" | "operand" | "left" | "right" | "condition" | "variable" | "select" | "selected" | "write-select" | "write"; left: string | null; written: string | null; selected: ArithmeticReference | null };
export interface ArithmeticState {
  sources: Value[];
  frames: ArithmeticFrame[];
  value: string;
  reference: ArithmeticReference | null;
  error: { message: Value; name: string | null } | null;
}
const precedence: Record<string, number> = {
  ",": 1, "=": 2, "+=": 2, "-=": 2, "*=": 2, "/=": 2, "%=": 2, "<<=": 2, ">>=": 2, "&=": 2, "^=": 2, "|=": 2,
  "?": 3, "||": 4, "&&": 5, "|": 6, "^": 7, "&": 8, "==": 9, "!=": 9, "<": 10, "<=": 10, ">": 10, ">=": 10,
  "<<": 11, ">>": 11, "+": 12, "-": 12, "*": 13, "/": 13, "%": 13, "**": 14,
};

function trimLeading(source: Value): Value {
  let start = 0;
  while (start < source.length) {
    const character = sliceValue(source, start, start + 1);
    if (typeof character !== 'string' || !' \t\n'.includes(character)) break;
    start++;
  }
  return sliceValue(source, start);
}

export function parseArithmetic(source: Value, work: (amount: number) => void, maxDepth: number): ArithmeticProgram {
  work(source.length + 1);
  const tokens: { value: Value; offset: number; subscript?: Value }[] = [];
  let operand = true;
  for (let position = 0; position < source.length;) {
    const character = sliceValue(source, position, position + 1);
    if (typeof character === 'string' && ' \t\n'.includes(character)) { position++; continue; }
    const start = position;
    let value = character;
    if (character === '[' && identifier(tokens.at(-1)?.value ?? '') && tokens.at(-1)!.offset + tokens.at(-1)!.value.length === position) {
      const ends = [']'];
      position++;
      const content = position;
      while (position < source.length && ends.length) {
        work(1);
        const unit = sliceValue(source, position, position + 1), next = sliceValue(source, position + 1, position + 2);
        const end = ends.at(-1)!;
        if (unit === end) { ends.pop(); position++; continue; }
        if (unit === '\\' && end !== "'") { position += Math.min(2, source.length - position); continue; }
        if (end === "'") { position++; continue; }
        if (unit === '$' && (next === '(' || next === '{')) { ends.push(next === '(' ? ')' : '}'); position += 2; }
        else if (end === '"' || end === '`') position++;
        else {
          if (unit === "'" || unit === '"' || unit === '`') ends.push(unit);
          else if (unit === '[' || end !== ']' && (unit === '(' || unit === '{')) ends.push(unit === '[' ? ']' : unit === '(' ? ')' : '}');
          position++;
        }
        if (ends.length > maxDepth) throw new RangeError('Arithmetic depth limit exceeded');
      }
      tokens.push({ value: '[', subscript: sliceValue(source, content, ends.length ? position : position - 1), offset: start });
      if (ends.length) tokens.push({ value: 'unclosed-subscript', offset: tokens[tokens.length - 2]!.offset });
      operand = false;
      continue;
    }
    if (typeof character === 'string' && character >= '0' && character <= '9') {
      while (++position < source.length) {
        const next = sliceValue(source, position, position + 1);
        if (typeof next !== 'string' || !'0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ@_#'.includes(next)) break;
        work(1);
      }
      value = sliceValue(source, start, position);
    } else if (identifier(character)) {
      while (++position < source.length) {
        const next = sliceValue(source, position, position + 1);
        if (typeof next !== 'string' || !identifier(next) && !'0123456789'.includes(next)) break;
        work(1);
      }
      value = sliceValue(source, start, position);
    } else {
      const pair = sliceValue(source, position, position + 2);
      if (typeof pair === 'string' && ['++', '--', '**', '<<', '>>', '&&', '||', '==', '!=', '<=', '>=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^='].includes(pair)) value = pair;
      if ((value === '<<' || value === '>>') && sliceValue(source, position + 2, position + 3) === '=') value += '=';
      if (operand && (value === '++' || value === '--')) {
        let next = position + 2;
        while (next < source.length) {
          const character = sliceValue(source, next, next + 1);
          if (typeof character !== 'string' || !' \t\n'.includes(character)) break;
          next++;
        }
        if (!identifier(sliceValue(source, next, next + 1))) value = value[0]!;
      }
      position += value.length;
    }
    work(1);
    tokens.push({ value, offset: start });
    operand = value === '(' || value === ':' || value === '!' || value === '~' || typeof value === 'string' && Object.hasOwn(precedence, value) || operand && (value === '++' || value === '--');
  }
  let cursor = 0;
  let error: Value | null = null;
  const current = (): Value => tokens[cursor]?.value ?? '';
  const afterNames = () => {
    let lookahead = cursor;
    while (identifier(tokens[lookahead]?.value ?? '')) {
      work(1);
      lookahead++;
      if (tokens[lookahead]?.subscript !== undefined) lookahead++;
    }
    return tokens[lookahead];
  };
  const failure = (reason: string, offset: number, child: Node | null = null): Node => {
    const message = joinValues([trimLeading(source), `: ${reason} (error token is "`, sliceValue(source, offset), '")']);
    error ??= message;
    return { kind: 'error', message, operand: child };
  };
  const integer = (text: string, offset: number): Node => {
    let base = 10;
    let digits = text;
    const marker = text.indexOf('#');
    if (marker >= 0) {
      const radix = text.slice(0, marker);
      base = Number(radix);
      if (radix.startsWith('0') || ![...radix].every(character => character >= '0' && character <= '9') || base < 2 || base > 64) return failure('invalid arithmetic base', offset);
      digits = text.slice(marker + 1);
      if (!digits) return failure('invalid integer constant', offset);
    } else if (text.startsWith('0x') || text.startsWith('0X')) { base = 16; digits = text.slice(2) || '0'; }
    else if (text.startsWith('0') && text.length > 1) { base = 8; digits = text.slice(1); }
    let result = 0n;
    for (const character of digits) {
      work(1);
      const digit = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ@_'.indexOf(base <= 36 ? character.toLowerCase() : character);
      if (digit < 0 || digit >= base) return failure('value too great for base', offset);
      result = BigInt.asIntN(64, result * BigInt(base) + BigInt(digit));
    }
    return { kind: 'literal', value: String(result) };
  };
  const expression = (minimum: number, depth: number): Node => {
    if (depth > maxDepth) throw new RangeError('Arithmetic depth limit exceeded');
    work(1);
    const token = tokens[cursor++];
    if (!token) return failure('syntax error: operand expected', tokens.at(-1)?.offset ?? source.length);
    if (typeof token.value !== 'string') return failure('syntax error: operand expected', token.offset);
    let left: Node;
    if (['+', '-', '!', '~', '++', '--'].includes(token.value)) {
      left = { kind: 'unary', operator: token.value, operand: expression(15, depth + 1), postfix: false };
      if ((token.value === '++' || token.value === '--') && left.operand.kind !== 'name' && left.operand.kind !== 'element') left = failure('attempted assignment to non-variable', token.offset, left.operand);
    } else if (token.value === '(') {
      left = expression(1, depth + 1);
      if (left.kind === 'name' || left.kind === 'element') left = { kind: 'unary', operator: '+', operand: left, postfix: false };
      if (current() !== ')') left = failure('expected closing arithmetic parenthesis', tokens[cursor]?.offset ?? source.length, left);
      else cursor++;
    } else if (identifier(token.value)) {
      const subscript = tokens[cursor];
      if (subscript?.value === '[' && subscript.subscript !== undefined) { cursor++; left = { kind: 'element', name: token.value, subscript: subscript.subscript }; }
      else left = { kind: 'name', name: token.value };
      const next = afterNames();
      if (next?.value === 'unclosed-subscript') return failure('bad array subscript', next.offset);
      if (next && typeof next.value === 'string' && next.value[0]! >= '0' && next.value[0]! <= '9') {
        const number = integer(next.value, next.offset);
        if (number.kind === 'error') return number;
      }
      else if (next && (typeof next.value !== 'string' || !identifier(next.value) && !(next.value[0]! >= '0' && next.value[0]! <= '9') &&
        !Object.hasOwn(precedence, next.value) && !['++', '--', '(', ')', ':', '!', '~'].includes(next.value))) left = failure('syntax error: invalid arithmetic operator', next.offset);
    }
    else if (token.value[0]! >= '0' && token.value[0]! <= '9') left = integer(token.value, token.offset);
    else return failure('syntax error: operand expected', token.offset);
    for (;;) {
      const operator = current();
      const next = afterNames();
      if (next?.value === 'unclosed-subscript') return failure('bad array subscript', next.offset, left);
      if (next && typeof next.value === 'string' && next.value[0]! >= '0' && next.value[0]! <= '9') {
        const number = integer(next.value, next.offset);
        if (number.kind === 'error') return { ...number, operand: left };
      }
      const invalidOperator = tokens[cursor - 1]?.value === ')' ? 'syntax error: operand expected' : 'syntax error: invalid arithmetic operator';
      if (typeof operator !== 'string') return failure(invalidOperator, tokens[cursor]!.offset, left);
      if (operator === '++' || operator === '--') {
        const offset = tokens[cursor++]!.offset;
        work(1);
        left = left.kind === 'name' || left.kind === 'element' ? { kind: 'unary', operator, operand: left, postfix: true }
          : failure('syntax error: operand expected', offset + 1, left);
        continue;
      }
      const priority = Object.hasOwn(precedence, operator) ? precedence[operator]! : 0;
      if (priority === 0) {
        if (operator && !identifier(operator) && !(operator[0]! >= '0' && operator[0]! <= '9') && !['(', ')', ':', '!', '~'].includes(operator))
          return failure(invalidOperator, tokens[cursor]!.offset, left);
        break;
      }
      if (priority < minimum) break;
      const offset = tokens[cursor++]!.offset;
      work(1);
      if (operator === '?') {
        const yes = expression(1, depth + 1);
        let no: Node;
        if (current() !== ':') no = failure(current() === 'unclosed-subscript' ? 'bad array subscript' : 'expected arithmetic colon', tokens[cursor]?.offset ?? source.length);
        else { cursor++; no = expression(3, depth + 1); }
        left = { kind: 'conditional', condition: left, yes, no };
      } else {
        const rightOffset = tokens[cursor]?.offset ?? source.length;
        const right = expression(priority + (priority === 2 || operator === '**' ? 0 : 1), depth + 1);
        left = priority === 2 && left.kind !== 'name' && left.kind !== 'element' ? failure('attempted assignment to non-variable', offset, left)
          : { kind: 'binary', operator, left, right, errorOffset: priority === 2 || operator === '**' ? tokens[cursor - 1]?.offset ?? source.length : rightOffset };
      }
    }
    return left;
  };
  const tree: Node = tokens.length ? expression(1, 1) : { kind: 'literal', value: '0' };
  if (cursor < tokens.length) failure('syntax error in expression', tokens[cursor]!.offset);
  return { tree, error };
}

export function arithmeticAt(program: ArithmeticProgram, path: readonly number[]): Node | undefined {
  let node: Node | undefined = program.tree;
  for (const index of path) {
    if (node?.kind === 'unary' || node?.kind === 'error') node = index === 0 ? node.operand ?? undefined : undefined;
    else if (node?.kind === 'binary') node = index === 0 ? node.left : index === 1 ? node.right : undefined;
    else if (node?.kind === 'conditional') node = index === 0 ? node.condition : index === 1 ? node.yes : index === 2 ? node.no : undefined;
    else return undefined;
  }
  return node;
}

function binary(operator: string, left: bigint, right: bigint, work: (amount: number) => void): bigint | string {
  switch (operator) {
    case '+': return left + right;
    case '-': return left - right;
    case '*': return left * right;
    case '/': return right === 0n ? 'division by 0' : left / right;
    case '%': return right === 0n ? 'division by 0' : left % right;
    case '**': {
      if (right < 0n) return 'exponent less than 0';
      let result = 1n;
      while (right) {
        work(1);
        if (right & 1n) result = BigInt.asIntN(64, result * left);
        right >>= 1n;
        left = BigInt.asIntN(64, left * left);
      }
      return result;
    }
    case '<<': return left << (right & 63n);
    case '>>': return left >> (right & 63n);
    case '&': return left & right;
    case '|': return left | right;
    case '^': return left ^ right;
    case '==': return BigInt(left === right);
    case '!=': return BigInt(left !== right);
    case '<': return BigInt(left < right);
    case '<=': return BigInt(left <= right);
    case '>': return BigInt(left > right);
    case '>=': return BigInt(left >= right);
    default: throw new Error('Invalid arithmetic operator');
  }
}

export function advanceArithmetic(state: ArithmeticState, options: {
  prepare: (source: Value, charge: boolean) => ArithmeticProgram;
  read: (reference: ArithmeticReference) => Value | undefined;
  write: (reference: ArithmeticReference, value: string) => void;
  work: (amount: number) => void;
  nounset: boolean;
  nameref: (name: string) => boolean;
  maxDepth: number;
}): { kind: 'write'; name: string; key: Value | null; value: string } | { kind: 'select'; name: string; subscript: Value | null } | { kind: 'error' } | { kind: 'done' } {
  const fail = (message: Value, name: string | null = null): { kind: 'error' } => {
    state.error = { message, name };
    return { kind: 'error' };
  };
  const push = (program: number, path: readonly number[], index?: number): void => {
    options.work(path.length + 1);
    if (path.length + (index === undefined ? 0 : 1) > options.maxDepth) throw new RangeError('Arithmetic depth limit exceeded');
    state.frames.push({ kind: 'node', program, path: index === undefined ? [...path] : [...path, index], phase: 'enter', left: null, written: null, selected: null });
  };
  while (state.frames.length) {
    options.work(1);
    const frame = state.frames.at(-1)!;
    const program = options.prepare(state.sources[frame.program]!, false);
    if (frame.kind === 'program') {
      if (program.error) return fail(program.error);
      state.frames.pop();
      continue;
    }
    const node = arithmeticAt(program, frame.path)!;
    if (frame.phase === 'write') {
      if (!frame.selected) throw new Error('Invalid arithmetic write');
      options.write(frame.selected, frame.written!);
      state.reference = null;
      state.value = node.kind === 'unary' && node.postfix ? frame.left! : frame.written!;
      state.frames.pop();
      continue;
    }
    if (frame.phase === 'enter') {
      if (node.kind === 'literal') { state.value = node.value; state.frames.pop(); }
      else if (node.kind === 'error') {
        if (!node.operand) return fail(node.message);
        frame.phase = 'operand'; push(frame.program, frame.path, 0);
      } else if (node.kind === 'name' || node.kind === 'element') {
        frame.phase = node.kind === 'name' && !options.nameref(node.name) ? 'selected' : 'select';
        if (frame.phase === 'select') return { kind: 'select', name: node.name, subscript: node.kind === 'element' ? node.subscript : null };
        frame.selected = { name: node.name, key: null };
      } else if (node.kind === 'unary') { frame.phase = 'operand'; push(frame.program, frame.path, 0); }
      else if (node.kind === 'conditional') { frame.phase = 'condition'; push(frame.program, frame.path, 0); }
      else { frame.phase = node.operator === '=' ? 'right' : 'left'; push(frame.program, frame.path, node.operator === '=' ? 1 : 0); }
      continue;
    }
    if (frame.phase === 'selected') {
      const selected = frame.selected!;
      if (state.frames.some(entry => entry.kind === 'program' && entry.name === selected.name &&
        (entry.key === null ? selected.key === null || selected.key === '0' : selected.key === null ? entry.key === '0' : equalValues(entry.key, selected.key)))) return fail(`${selected.name}: arithmetic variable recursion`);
      if (state.frames.filter(entry => entry.kind === 'program').length >= options.maxDepth) throw new RangeError('Arithmetic depth limit exceeded');
      const value = options.read(selected);
      if (value === undefined && options.nounset) return fail(`${selected.name}: unbound variable`, selected.name);
      options.prepare(value ?? '', true);
      const index = state.sources.push(value ?? '') - 1;
      frame.phase = 'variable';
      state.frames.push({ kind: 'program', program: index, name: selected.name, key: selected.key, ...(selected.arrayKind ? { arrayKind: selected.arrayKind } : {}) });
      push(index, []); continue;
    }
    if (frame.phase === 'write-select') {
      frame.phase = 'write';
      return { kind: 'write', ...frame.selected!, value: frame.written! };
    }
    if (frame.phase === 'select') throw new Error('Unresolved arithmetic reference');
    if (frame.phase === 'variable') { state.reference = frame.selected; state.frames.pop(); continue; }
    if (frame.phase === 'condition' && node.kind === 'conditional') {
      state.frames.pop(); push(frame.program, frame.path, state.value === '0' ? 2 : 1); continue;
    }
    if (node.kind === 'error') return fail(node.message);
    if (frame.phase === 'left' && node.kind === 'binary') {
      if (node.operator === '&&' || node.operator === '||') {
        if (node.operator === '&&' ? state.value === '0' : state.value !== '0') {
          state.value = state.value === '0' ? '0' : '1'; state.frames.pop(); continue;
        }
      }
      frame.selected = state.reference; frame.left = state.value; frame.phase = 'right'; push(frame.program, frame.path, 1); continue;
    }
    let result: bigint | string;
    let target: Node | undefined;
    if (node.kind === 'unary') {
      const value = BigInt(state.value);
      result = node.operator === '+' ? value : node.operator === '-' ? -value : node.operator === '!' ? BigInt(value === 0n)
        : node.operator === '~' ? ~value : value + (node.operator === '++' ? 1n : -1n);
      if (node.operator === '++' || node.operator === '--') { target = node.operand; frame.left = state.value; frame.selected = state.reference; }
    } else if (node.kind === 'binary') {
      if (node.operator === ',') { state.frames.pop(); continue; }
      if (node.operator === '&&' || node.operator === '||') result = BigInt(state.value !== '0');
      else if (node.operator === '=') result = BigInt(state.value);
      else result = binary(precedence[node.operator] === 2 ? node.operator.slice(0, -1) : node.operator, BigInt(frame.left!), BigInt(state.value), options.work);
      if (precedence[node.operator] === 2) target = node.left;
    } else throw new Error('Invalid arithmetic continuation');
    if (typeof result === 'string' && node.kind === 'binary') return fail(joinValues([trimLeading(state.sources[frame.program]!), `: ${result} (error token is "`, sliceValue(state.sources[frame.program]!, node.errorOffset), '")']));
    if (typeof result === 'string') throw new Error('Invalid arithmetic result');
    const value = String(BigInt.asIntN(64, result));
    if (target?.kind === 'name' || target?.kind === 'element') {
      frame.written = value;
      if (node.kind === 'binary' && node.operator === '=' || target.kind === 'element' && frame.selected?.arrayKind === 'associative' || options.nameref(target.name) && !(target.kind === 'element' && frame.selected?.local !== undefined)) {
        if (target.kind === 'element' || options.nameref(target.name)) {
          frame.phase = 'write-select';
          return { kind: 'select', name: target.name, subscript: target.kind === 'element' ? target.subscript : null };
        }
        frame.selected = { name: target.name, key: null };
      }
      frame.phase = 'write';
      return { kind: 'write', ...frame.selected!, value };
    }
    state.reference = null; state.value = value; state.frames.pop();
  }
  return { kind: 'done' };
}
