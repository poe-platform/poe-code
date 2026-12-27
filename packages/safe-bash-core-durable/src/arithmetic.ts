import { identifier } from './parse.js';
import { equalValues, joinValues, sliceValue, type Value } from './value.js';

export interface ArithmeticReference { local?: number; origin?: string; name: string; key: Value | null; arrayKind?: 'indexed' | 'associative'; unreadable?: true }
export interface ArithmeticToken {
  kind: 'name' | 'literal' | 'operator' | 'end';
  context: 'operand' | 'name' | 'value' | 'group' | 'prefix';
  text: Value;
  start: number;
  end: number;
  literal: boolean;
  subscript: Value | null;
  value: string;
  selected: ArithmeticReference | null;
}
export type ArithmeticFrame = {
  kind: 'program'; program: number; name: string | null; key: Value | null; arrayKind?: 'indexed' | 'associative';
  cursor: number; previous: number; token: ArithmeticToken | null; phase: 'start' | 'expression' | 'finish';
} | {
  kind: 'node'; role: 'expression' | 'token'; afterIncrement: 'prefix' | 'postfix' | null; program: number; minimum: number; skip: boolean;
  phase: 'enter' | 'primary' | 'loop' | 'operand' | 'group' | 'right' | 'yes' | 'no' | 'variable' | 'select' | 'selected' | 'write-select' | 'write' | 'written';
  left: string; written: string | null; selected: ArithmeticReference | null; target: ArithmeticToken | null;
  operator: string | null; operation: number; offset: number; postfix: boolean; branch: string | null;
};
export interface ArithmeticState {
  sources: Value[];
  frames: ArithmeticFrame[];
  value: string;
  error: { message: Value; name: string | null; syntax?: true } | null;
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


class ArithmeticSyntax extends Error {
  constructor(readonly reason: string, readonly offset: number, readonly end?: number) { super(reason); }
}

// Tokens retain their lexical mode. Evaluation may change that mode before a
// later token is read, or before this token is selected again for an assignment.
export function arithmeticToken(source: Value, position: number, context: ArithmeticToken['context'], literal: (name: string) => boolean,
  work: (amount: number) => void, maxDepth: number): ArithmeticToken {
  const unit = (offset: number): Value => sliceValue(source, offset, offset + 1);
  while (position < source.length && typeof unit(position) === 'string' && ' \t\n'.includes(unit(position) as string)) { position++; work(1); }
  const start = position, character = unit(position);
  const token: ArithmeticToken = { kind: 'operator', context, text: character, start, end: position + 1, literal: false, subscript: null, value: '0', selected: null };
  if (position === source.length) return { ...token, kind: 'end', end: position, text: '' };
  work(1);
  if (identifier(character)) {
    while (++position < source.length && typeof unit(position) === 'string' && (identifier(unit(position)) || '0123456789'.includes(unit(position) as string))) work(1);
    token.kind = 'name'; token.text = sliceValue(source, start, position);
    if (unit(position) === '[') {
      token.literal = literal(token.text as string);
      const content = ++position, ends = [']'];
      while (position < source.length && ends.length) {
        work(1);
        const current = unit(position), next = unit(position + 1), end = ends.at(-1)!;
        if (current === end) { ends.pop(); position++; continue; }
        if (token.literal) { position++; continue; }
        if (current === '\\' && end !== "'") { position += Math.min(2, source.length - position); continue; }
        if (end === "'") { position++; continue; }
        if (current === '$' && (next === '(' || next === '{')) { ends.push(next === '(' ? ')' : '}'); position += 2; }
        else if (end === '"' || end === '`') position++;
        else {
          if (current === "'" || current === '"' || current === '`') ends.push(current);
          else if (current === '[' || end !== ']' && (current === '(' || current === '{')) ends.push(current === '[' ? ']' : current === '(' ? ')' : '}');
          position++;
        }
        if (ends.length > maxDepth) throw new RangeError('Arithmetic depth limit exceeded');
      }
      if (ends.length) throw new ArithmeticSyntax('bad array subscript', start);
      token.subscript = sliceValue(source, content, position - 1);
    }
    token.end = position; return token;
  }
  if (typeof character === 'string' && character >= '0' && character <= '9') {
    while (++position < source.length && typeof unit(position) === 'string' && '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ@_#'.includes(unit(position) as string)) work(1);
    const text = sliceValue(source, start, position) as string;
    let base = 10, cursor = 0, specified = false, result = 0n;
    const invalid = (reason: string): never => { throw new ArithmeticSyntax(reason, start, position); };
    if (text.startsWith('0') && text.length > 1) {
      specified = true;
      if (text[1] === 'x' || text[1] === 'X') { base = 16; cursor = 2; }
      else { base = 8; cursor = 1; }
    }
    for (; cursor < text.length; cursor++) {
      work(1);
      const character = text[cursor]!;
      if (character === '#') {
        if (specified) invalid('invalid number');
        if (result < 2n || result > 64n) invalid('invalid arithmetic base');
        base = Number(result); result = 0n; specified = true;
        if (cursor + 1 === text.length || text[cursor + 1] === '#') invalid('invalid integer constant');
        continue;
      }
      const digit = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ@_'.indexOf(base <= 36 ? character.toLowerCase() : character);
      if (digit < 0 || digit >= base) invalid('value too great for base');
      result = BigInt.asIntN(64, result * BigInt(base) + BigInt(digit));
    }
    return { ...token, kind: 'literal', text, end: position, value: String(result) };
  }
  const pair = sliceValue(source, position, position + 2);
  if (typeof pair === 'string' && ['++', '--', '**', '<<', '>>', '&&', '||', '==', '!=', '<=', '>=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^='].includes(pair)) token.text = pair;
  if ((token.text === '<<' || token.text === '>>') && unit(position + 2) === '=') token.text += '=';
  if (context === 'prefix' && (token.text === '++' || token.text === '--')) throw new ArithmeticSyntax(`${token.text}: assignment requires lvalue`, start);
  if (context !== 'name' && (token.text === '++' || token.text === '--')) {
    let next = position + 2;
    while (next < source.length && typeof unit(next) === 'string' && ' \t\n'.includes(unit(next) as string)) { next++; work(1); }
    if (!identifier(unit(next))) token.text = token.text[0]!;
  }
  token.end = position + token.text.length;
  if (typeof token.text !== 'string' || !Object.hasOwn(precedence, token.text) && !['++', '--', '(', ')', ':', '!', '~'].includes(token.text))
    throw new ArithmeticSyntax(context === 'operand' || context === 'group' ? 'syntax error: operand expected' : 'syntax error: invalid arithmetic operator', position);
  return token;
}

function expression(program: number, minimum: number, skip: boolean): Extract<ArithmeticFrame, { kind: 'node' }> {
  return { kind: 'node', role: 'expression', afterIncrement: null, program, minimum, skip, phase: 'enter', left: '0', written: null, selected: null,
    target: null, operator: null, operation: 0, offset: 0, postfix: false, branch: null };
}

export function createArithmetic(source: Value): ArithmeticState {
  return { sources: [source], frames: [{ kind: 'program', program: 0, name: null, key: null, cursor: 0, previous: 0, token: null, phase: 'start' }],
    value: '0', error: null };
}

export function advanceArithmetic(state: ArithmeticState, options: {
  literal: (name: string) => boolean;
  read: (reference: ArithmeticReference) => Value | undefined;
  write: (reference: ArithmeticReference, value: string) => void;
  work: (amount: number) => void;
  nounset: boolean;
  nameref: (name: string) => boolean;
  maxDepth: number;
}): { kind: 'write'; name: string; key: Value | null; value: string } | { kind: 'select'; name: string; subscript: Value | null } | { kind: 'error' } | { kind: 'done' } {
  const fail = (message: Value, name: string | null = null): { kind: 'error' } => { state.error = { message, name }; return { kind: 'error' }; };
  const push = (frame: ArithmeticFrame): void => {
    if (frame.kind === 'node' && frame.role === 'expression' && state.frames.filter(entry => entry.kind === 'node' && entry.role === 'expression').length >= options.maxDepth) throw new RangeError('Arithmetic depth limit exceeded');
    state.frames.push(frame);
  };
  const readToken = (program: number, skip: boolean, afterIncrement: 'prefix' | 'postfix' | null = null): void => { push({ ...expression(program, 0, skip), role: 'token', afterIncrement }); };
  const finish = (frame: Extract<ArithmeticFrame, { kind: 'node' }>): void => {
    state.value = frame.left; state.frames.pop();
  };
  const beginWrite = (frame: Extract<ArithmeticFrame, { kind: 'node' }>, value: bigint): ReturnType<typeof advanceArithmetic> | null => {
    frame.written = String(BigInt.asIntN(64, value));
    if (frame.skip) { frame.phase = 'written'; return null; }
    const target = frame.target!;
    if (frame.operator === '=' || target.subscript !== null && frame.selected?.arrayKind === 'associative' || options.nameref(target.text as string) && !(target.subscript !== null && frame.selected?.local !== undefined)) {
      if (target.subscript !== null || options.nameref(target.text as string)) {
        frame.phase = 'write-select'; return { kind: 'select', name: target.text as string, subscript: target.subscript };
      }
      frame.selected = { name: target.text as string, key: null };
    }
    frame.phase = 'write'; return { kind: 'write', ...frame.selected!, value: frame.written };
  };
  while (state.frames.length) {
    options.work(1);
    const frame = state.frames.at(-1)!;
    const program = (frame.kind === 'program' ? frame : state.frames.findLast(entry => entry.kind === 'program' && entry.program === frame.program)) as Extract<ArithmeticFrame, { kind: 'program' }>;
    const source = state.sources[frame.program]!;
    const syntax = (reason: string, offset: number, end?: number): ReturnType<typeof fail> => {
      const selected = end === undefined ? source : sliceValue(source, 0, end);
      const result = fail(joinValues([trimLeading(selected), `: ${reason} (error token is "`, sliceValue(selected, offset), '")']));
      if (reason !== 'division by 0' && reason !== 'exponent less than 0') state.error!.syntax = true;
      return result;
    };
    try {
      if (frame.kind === 'program') {
        if (frame.phase === 'start') { options.work(source.length + 1); frame.phase = 'expression'; readToken(frame.program, false); continue; }
        if (frame.phase === 'expression') {
          frame.phase = 'finish';
          if (program.token!.kind === 'end') { state.value = '0'; }
          else push(expression(frame.program, 1, false));
          continue;
        }
        if (program.token!.kind !== 'end') return syntax('syntax error in expression', program.token!.start);
        state.frames.pop(); continue;
      }
      if (frame.role === 'token') {
        if (frame.phase === 'enter') {
          const prior = program.token;
          const context = frame.afterIncrement === 'prefix' ? 'prefix' : frame.afterIncrement === 'postfix' ? 'value' : prior?.kind === 'name' ? 'name' : prior?.kind === 'literal' ? 'value' : prior?.text === ')' ? 'group' : 'operand';
          const token = arithmeticToken(source, program.cursor, context, options.literal, options.work, options.maxDepth);
          frame.target = token;
          // Name lookahead is lexical only. Re-read it after selection because
          // an indexed subscript can change the expansion context.
          if (token.kind === 'name') {
            let peek = token;
            do { peek = arithmeticToken(source, peek.end, 'name', options.literal, options.work, options.maxDepth); } while (peek.kind === 'name');
            const next = arithmeticToken(source, token.end, 'name', options.literal, options.work, options.maxDepth);
            if (!frame.skip && (next.text !== '=' || prior?.text === '++' || prior?.text === '--')) {
              frame.phase = token.subscript === null && !options.nameref(token.text as string) ? 'selected' : 'select';
              if (frame.phase === 'select') return { kind: 'select', name: token.text as string, subscript: token.subscript };
              frame.selected = { name: token.text as string, key: null }; continue;
            }
          }
          frame.left = token.value; frame.phase = 'variable';
        }
        if (frame.phase === 'select') throw new Error('Unresolved arithmetic reference');
        if (frame.phase === 'selected') {
          const selected = frame.selected!;
          if (state.frames.some(entry => entry.kind === 'program' && entry.name === selected.name &&
            (entry.key === null ? selected.key === null || selected.key === '0' : selected.key === null ? entry.key === '0' : equalValues(entry.key, selected.key)))) return fail(`${selected.name}: arithmetic variable recursion`);
          if (state.frames.filter(entry => entry.kind === 'program').length >= options.maxDepth) throw new RangeError('Arithmetic depth limit exceeded');
          const value = options.read(selected);
          if (value === undefined && options.nounset) return fail(`${selected.name}: unbound variable`, selected.name);
          const index = state.sources.push(value ?? '') - 1;
          frame.phase = 'variable';
          push({ kind: 'program', program: index, name: selected.name, key: selected.key, ...(selected.arrayKind ? { arrayKind: selected.arrayKind } : {}), cursor: 0, previous: 0, token: null, phase: 'start' });
          continue;
        }
        if (frame.phase === 'variable') {
          const token = frame.target!;
          if (frame.selected) frame.left = state.value;
          token.value = frame.left; token.selected = frame.selected;
          program.previous = program.token?.start ?? 0; program.cursor = token.end; program.token = token;
          state.frames.pop(); continue;
        }
        throw new Error('Invalid arithmetic token continuation');
      }
      const token = program.token!;
      if (frame.phase === 'write-select') { frame.phase = 'write'; return { kind: 'write', ...frame.selected!, value: frame.written! }; }
      if (frame.phase === 'write') { options.write(frame.selected!, frame.written!); frame.phase = 'written'; }
      if (frame.phase === 'written') {
        if (!frame.postfix) frame.left = frame.written!;
        frame.target = null; frame.selected = null; frame.written = null;
        const increment = frame.operator === '++' || frame.operator === '--';
        frame.operator = null; frame.phase = 'loop';
        if (increment) { readToken(frame.program, frame.skip, frame.postfix ? 'postfix' : 'prefix'); continue; }
      }
      if (frame.phase === 'enter') {
        const parent = state.frames.at(-2);
        if (parent?.kind === 'node' && parent.role === 'expression' &&
          (parent.phase === 'yes' && (token.kind === 'end' || token.text === ':') || parent.phase === 'no' && token.kind === 'end'))
          return syntax('expression expected', token.kind === 'end' ? program.previous : token.start);
        if (token.kind === 'literal' || token.kind === 'name') {
          frame.left = token.value; frame.selected = token.selected; frame.target = token.kind === 'name' ? token : null;
          // Increment writes precede the next real token read.
          const next = token.kind === 'name' ? arithmeticToken(source, token.end, 'name', options.literal, options.work, options.maxDepth) : null;
          if (next && (next.text === '++' || next.text === '--')) {
            frame.operator = next.text; frame.postfix = true; frame.offset = next.start; frame.operation = next.start;
            program.previous = token.start; program.cursor = next.end; program.token = next;
            const event = beginWrite(frame, BigInt(frame.left) + (next.text === '++' ? 1n : -1n)); if (event) return event; continue;
          }
          frame.phase = 'loop'; readToken(frame.program, frame.skip); continue;
        }
        if (token.text === '(') { frame.phase = 'primary'; frame.operator = '('; readToken(frame.program, frame.skip); continue; }
        if (typeof token.text === 'string' && ['+', '-', '!', '~', '++', '--'].includes(token.text)) {
          frame.phase = 'primary'; frame.operator = token.text; frame.offset = token.start; frame.operation = token.start; readToken(frame.program, frame.skip); continue;
        }
        return syntax('syntax error: operand expected', token.kind === 'end' ? program.previous : token.start);
      }
      if (frame.phase === 'primary') {
        if (frame.operator === '++' || frame.operator === '--') {
          if (token.kind !== 'name') return syntax('attempted assignment to non-variable', frame.offset);
          frame.left = token.value; frame.selected = token.selected; frame.target = token;
          const event = beginWrite(frame, BigInt(frame.left) + (frame.operator === '++' ? 1n : -1n)); if (event) return event; continue;
        }
        frame.phase = frame.operator === '(' ? 'group' : 'operand';
        push(expression(frame.program, frame.operator === '(' ? 1 : 15, frame.skip)); continue;
      }
      if (frame.phase === 'group') {
        if (token.text !== ')') return syntax("missing `)'", token.kind === 'end' ? program.previous : token.start);
        frame.left = state.value; frame.target = null; frame.selected = null; frame.operator = null; frame.phase = 'loop';
        readToken(frame.program, frame.skip); continue;
      }
      if (frame.phase === 'operand') {
        const value = BigInt(state.value);
        frame.left = String(BigInt.asIntN(64, frame.operator === '+' ? value : frame.operator === '-' ? -value : frame.operator === '!' ? BigInt(value === 0n) : ~value));
        frame.target = null; frame.selected = null; frame.operator = null; frame.phase = 'loop';
      }
      if (frame.phase === 'yes') {
        if (token.text !== ':') return syntax("`:' expected for conditional expression", token.kind === 'end' ? program.previous : token.start);
        frame.branch = state.value; frame.phase = 'no';
        push(expression(frame.program, 3, frame.skip || frame.left !== '0')); readToken(frame.program, frame.skip || frame.left !== '0'); continue;
      }
      if (frame.phase === 'no') {
        frame.left = frame.left === '0' ? state.value : frame.branch!; frame.branch = null;
        frame.target = null; frame.selected = null; frame.operator = null; frame.phase = 'loop';
      }
      if (frame.phase === 'right') {
        const operator = frame.operator!;
        let result: bigint | string;
        if (operator === ',' || operator === '=') result = BigInt(state.value);
        else if (operator === '&&') result = BigInt(frame.left !== '0' && state.value !== '0');
        else if (operator === '||') result = BigInt(frame.left !== '0' || state.value !== '0');
        else {
          const operation = precedence[operator] === 2 ? operator.slice(0, -1) : operator;
          // Skipped operands suppress reads and writes, but still calculate
          // numeric values. Only a zero divisor is substituted in this mode;
          // negative exponents remain errors, even in an unselected branch.
          const right = frame.skip && state.value === '0' && (operation === '/' || operation === '%') ? 1n : BigInt(state.value);
          result = binary(operation, BigInt(frame.left), right, options.work);
        }
        if (typeof result === 'string') return syntax(result, precedence[operator] === 2 || operator === '**' ? token.kind === 'end' ? program.previous : token.start : frame.offset);
        if (precedence[operator] === 2) { const event = beginWrite(frame, result); if (event) return event; continue; }
        frame.left = String(BigInt.asIntN(64, result)); frame.selected = null; frame.target = null; frame.operator = null; frame.phase = 'loop';
      }
      if (frame.phase === 'loop') {
        const priority = typeof token.text === 'string' && Object.hasOwn(precedence, token.text) ? precedence[token.text]! : 0;
        if (priority < frame.minimum) { finish(frame); continue; }
        if (priority === 2 && frame.target === null) return syntax('attempted assignment to non-variable', token.start);
        frame.operator = token.text as string; frame.operation = token.start;
        if (frame.operator === '?') {
          frame.phase = 'yes'; const skip = frame.skip || frame.left === '0';
          push(expression(frame.program, 1, skip)); readToken(frame.program, skip); continue;
        }
        const skip = frame.skip || frame.operator === '&&' && frame.left === '0' || frame.operator === '||' && frame.left !== '0';
        frame.phase = 'right';
        // The right operand offset is lexical, before effects in that operand.
        frame.offset = arithmeticToken(source, token.end, 'operand', options.literal, options.work, options.maxDepth).start;
        push(expression(frame.program, priority + (priority === 2 || frame.operator === '**' ? 0 : 1), skip)); readToken(frame.program, skip); continue;
      }
      throw new Error('Invalid arithmetic expression continuation');
    } catch (reason) {
      if (!(reason instanceof ArithmeticSyntax)) throw reason;
      return syntax(reason.reason, reason.offset, reason.end);
    }
  }
  return { kind: 'done' };
}
