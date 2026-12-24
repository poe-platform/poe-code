import { identifier } from "./parse.js";
import { joinValues, sliceValue, type Value } from './value.js';

type Node = { kind: "literal"; value: string } | { kind: "name"; name: string }
  | { kind: "unary"; operator: string; operand: Node; postfix: boolean }
  | { kind: "binary"; operator: string; left: Node; right: Node }
  | { kind: "conditional"; condition: Node; yes: Node; no: Node }
  | { kind: "error"; message: Value; operand: Node | null };
export interface ArithmeticProgram { tree: Node; error: Value | null }
export type ArithmeticFrame = { kind: "program"; program: number; name: string | null }
  | { kind: "node"; program: number; path: number[]; phase: "enter" | "operand" | "left" | "right" | "condition" | "variable" | "write"; left: string | null; written: string | null };
export interface ArithmeticState {
  sources: Value[];
  frames: ArithmeticFrame[];
  value: string;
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
    if (typeof character !== 'string' || !' \t\r\n'.includes(character)) break;
    start++;
  }
  return sliceValue(source, start);
}

export function parseArithmetic(source: Value, work: (amount: number) => void, maxDepth: number): ArithmeticProgram {
  work(source.length + 1);
  const tokens: { value: Value; offset: number }[] = [];
  let operand = true;
  for (let position = 0; position < source.length;) {
    const character = sliceValue(source, position, position + 1);
    if (typeof character === 'string' && ' \t\r\n'.includes(character)) { position++; continue; }
    if (character === '[' || character === ']') throw new SyntaxError('Unsupported arithmetic arrays');
    const start = position;
    let value = character;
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
          if (typeof character !== 'string' || !' \t\r\n'.includes(character)) break;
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
      if ((token.value === '++' || token.value === '--') && left.operand.kind !== 'name') left = failure('attempted assignment to non-variable', token.offset, left.operand);
    } else if (token.value === '(') {
      left = expression(1, depth + 1);
      if (left.kind === 'name') left = { kind: 'unary', operator: '+', operand: left, postfix: false };
      if (current() !== ')') left = failure('expected closing arithmetic parenthesis', tokens[cursor]?.offset ?? source.length, left);
      else cursor++;
    } else if (identifier(token.value)) left = { kind: 'name', name: token.value };
    else if (token.value[0]! >= '0' && token.value[0]! <= '9') left = integer(token.value, token.offset);
    else return failure('syntax error: operand expected', token.offset);
    for (;;) {
      const operator = current();
      if (typeof operator !== 'string') break;
      if (operator === '++' || operator === '--') {
        const offset = tokens[cursor++]!.offset;
        work(1);
        left = left.kind === 'name' ? { kind: 'unary', operator, operand: left, postfix: true }
          : failure('syntax error: operand expected', offset + 1, left);
        continue;
      }
      const priority = Object.hasOwn(precedence, operator) ? precedence[operator]! : 0;
      if (priority === 0 || priority < minimum) break;
      const offset = tokens[cursor++]!.offset;
      work(1);
      if (operator === '?') {
        const yes = expression(1, depth + 1);
        let no: Node;
        if (current() !== ':') no = failure('expected arithmetic colon', tokens[cursor]?.offset ?? source.length);
        else { cursor++; no = expression(3, depth + 1); }
        left = { kind: 'conditional', condition: left, yes, no };
      } else {
        const right = expression(priority + (priority === 2 || operator === '**' ? 0 : 1), depth + 1);
        left = priority === 2 && left.kind !== 'name' ? failure('attempted assignment to non-variable', offset, left)
          : { kind: 'binary', operator, left, right };
      }
    }
    return left;
  };
  const tree: Node = tokens.length ? expression(1, 1) : { kind: 'literal', value: '0' };
  if (cursor < tokens.length) failure('syntax error: unexpected token', tokens[cursor]!.offset);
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
  read: (name: string) => Value | undefined;
  write: (name: string, value: string) => void;
  work: (amount: number) => void;
  nounset: boolean;
  maxDepth: number;
}): { kind: 'write'; name: string; value: string } | { kind: 'error' } | { kind: 'done' } {
  const fail = (message: Value, name: string | null = null): { kind: 'error' } => {
    state.error = { message, name };
    return { kind: 'error' };
  };
  const push = (program: number, path: readonly number[], index?: number): void => {
    options.work(path.length + 1);
    if (path.length + (index === undefined ? 0 : 1) > options.maxDepth) throw new RangeError('Arithmetic depth limit exceeded');
    state.frames.push({ kind: 'node', program, path: index === undefined ? [...path] : [...path, index], phase: 'enter', left: null, written: null });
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
      const target = node.kind === 'unary' ? node.operand : node.kind === 'binary' ? node.left : undefined;
      if (target?.kind !== 'name') throw new Error('Invalid arithmetic write');
      options.write(target.name, frame.written!);
      state.value = node.kind === 'unary' && node.postfix ? frame.left! : frame.written!;
      state.frames.pop();
      continue;
    }
    if (frame.phase === 'enter') {
      if (node.kind === 'literal') { state.value = node.value; state.frames.pop(); }
      else if (node.kind === 'error') {
        if (!node.operand) return fail(node.message);
        frame.phase = 'operand'; push(frame.program, frame.path, 0);
      } else if (node.kind === 'name') {
        if (state.frames.some(entry => entry.kind === 'program' && entry.name === node.name)) return fail(`${node.name}: arithmetic variable recursion`);
        if (state.frames.filter(entry => entry.kind === 'program').length >= options.maxDepth) throw new RangeError('Arithmetic depth limit exceeded');
        const value = options.read(node.name);
        if (value === undefined && options.nounset) return fail(`${node.name}: unbound variable`, node.name);
        options.prepare(value ?? '', true);
        const index = state.sources.push(value ?? '') - 1;
        frame.phase = 'variable';
        state.frames.push({ kind: 'program', program: index, name: node.name });
        push(index, []);
      } else if (node.kind === 'unary') { frame.phase = 'operand'; push(frame.program, frame.path, 0); }
      else if (node.kind === 'conditional') { frame.phase = 'condition'; push(frame.program, frame.path, 0); }
      else { frame.phase = node.operator === '=' ? 'right' : 'left'; push(frame.program, frame.path, node.operator === '=' ? 1 : 0); }
      continue;
    }
    if (frame.phase === 'variable') { state.frames.pop(); continue; }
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
      frame.left = state.value; frame.phase = 'right'; push(frame.program, frame.path, 1); continue;
    }
    let result: bigint | string;
    let target: Node | undefined;
    if (node.kind === 'unary') {
      const value = BigInt(state.value);
      result = node.operator === '+' ? value : node.operator === '-' ? -value : node.operator === '!' ? BigInt(value === 0n)
        : node.operator === '~' ? ~value : value + (node.operator === '++' ? 1n : -1n);
      if (node.operator === '++' || node.operator === '--') { target = node.operand; frame.left = state.value; }
    } else if (node.kind === 'binary') {
      if (node.operator === ',') { state.frames.pop(); continue; }
      if (node.operator === '&&' || node.operator === '||') result = BigInt(state.value !== '0');
      else if (node.operator === '=') result = BigInt(state.value);
      else result = binary(precedence[node.operator] === 2 ? node.operator.slice(0, -1) : node.operator, BigInt(frame.left!), BigInt(state.value), options.work);
      if (precedence[node.operator] === 2) target = node.left;
    } else throw new Error('Invalid arithmetic continuation');
    if (typeof result === 'string') return fail(joinValues([trimLeading(state.sources[frame.program]!), `: ${result}`]));
    const value = String(BigInt.asIntN(64, result));
    if (target?.kind === 'name') {
      frame.written = value; frame.phase = 'write';
      return { kind: 'write', name: target.name, value };
    }
    state.value = value; state.frames.pop();
  }
  return { kind: 'done' };
}
