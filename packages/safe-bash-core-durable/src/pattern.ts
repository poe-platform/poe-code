import { valueCharacters, validCharacters, characterLength, valueBytes, valueFromBytes, equalValues, joinValues, type Value } from './value.js';
import { unicodeClasses } from 'safe-bash-regex-engine/text/regex';
import { convertCaseCharacter } from 'safe-bash-byte-codec-engine/case';

type Token = { kind: "literal"; value: Value } | { kind: "star" | "any" | 'never' }
  | { kind: 'extended'; operator: '?' | '*' | '+' | '@' | '!'; alternatives: Token[][] }
  | { kind: "class"; negate: boolean; names: readonly string[]; ranges: readonly (readonly [number, number, boolean?])[] };

const classes: Record<string, readonly (readonly [number, number])[]> = {
  alnum: [[48, 57], [65, 90], [97, 122]], alpha: [[65, 90], [97, 122]],
  ascii: [[0, 127]], blank: [[9, 9], [32, 32]], cntrl: [[0, 31], [127, 127]],
  digit: [[48, 57]], graph: [[33, 126]], lower: [[97, 122]], print: [[32, 126]],
  punct: [[33, 47], [58, 64], [91, 96], [123, 126]], space: [[9, 13], [32, 32]],
  upper: [[65, 90]], word: [[48, 57], [65, 90], [95, 95], [97, 122]],
  xdigit: [[48, 57], [65, 70], [97, 102]],
};

/** Replace leftmost-longest matches; pattern work also bounds search and output allocation. */
export function replacePattern(value: Value, pattern: Value, replacement: Value, operator: '/' | '//' | '/#' | '/%', work: (amount: number) => void, unicode = false, insensitive = false, extended = false, references = true): Value {
  work(value.length);
  if (pattern === '' && (operator === '/' || operator === '//')) return value;
  const multibyte = unicode && validCharacters(pattern), result: Value[] = [];
  let unicodeStart = 0;
  if (multibyte && typeof value !== 'string') {
    const bytes = valueBytes(value);
    for (let offset = 0; offset < bytes.length;) {
      const width = characterLength(bytes, offset);
      if (width <= 0) unicodeStart = offset + 1;
      offset += Math.max(1, width);
    }
  }
  unicode = multibyte && unicodeStart === 0;
  let characters = valueCharacters(value, unicode), tokens = parsePattern(pattern, work, unicode, extended);
  let cursor = 0;
  while (cursor <= characters.length) {
    // Each global replacement searches the remaining suffix afresh. Once its
    // last malformed byte is consumed, Bash switches back to multibyte matching.
    if (multibyte && !unicode && cursor >= unicodeStart) {
      work(characters.length);
      characters = [...characters.slice(0, cursor), ...valueCharacters(joinValues(characters.slice(cursor)))];
      tokens = parsePattern(pattern, work, true, extended); unicode = true;
    }
    let selected: { start: number; end: number } | undefined;
    if (tokens.some(token => token.kind === 'extended')) {
      for (let start = cursor; start <= characters.length; start++) {
        if (start === characters.length && operator !== '/%' && !(characters.length === 0 && (tokens[0]?.kind === 'star' || tokens[0]?.kind === 'extended' && tokens[0].operator === '*'))) break;
        work(1);
        const ends = matchExtended(characters, tokens, work, unicode, insensitive, start);
        let longest = -1;
        for (const end of ends) { work(1); if (end > longest && (operator !== '/%' || end === characters.length)) longest = end; }
        if (longest >= 0) { selected = { start, end: longest }; break; }
        if (operator === '/#') break;
      }
    } else {
      work((tokens.length + 1) * 2);
      let active: number[] = new Array(tokens.length + 1).fill(-1), next: number[] = new Array(tokens.length + 1).fill(-1);
      for (let position = cursor; position <= characters.length; position++) {
        work(tokens.length * 3 + 1);
        if ((operator !== '/#' || position === cursor) && !selected && active[0] === -1) active[0] = position;
        for (let index = 0; index < tokens.length; index++) {
          if (tokens[index]!.kind === 'star' && active[index]! >= 0 && (active[index + 1] === -1 || active[index]! < active[index + 1]!)) active[index + 1] = active[index]!;
        }
        const start = active[tokens.length]!;
        if (start >= 0 && (operator !== '/%' || position === characters.length) && (!selected || start <= selected.start)) selected = { start, end: position };
        // Each active state retains its earliest start: later starts in the same
        // state cannot beat it. Finish once no earlier/equal start can extend.
        if (position === characters.length || selected && !active.some((start, index) => index < tokens.length && start >= 0 && start <= selected!.start)) break;
        next.fill(-1);
        const character = characters[position]!;
        for (let index = 0; index < tokens.length; index++) {
          if (active[index] === -1) continue;
          const token = tokens[index]!;
          const matches = token.kind === 'star' || token.kind === 'any' || token.kind === 'literal' && matchesCharacter(token.value, character, unicode, insensitive) ||
            token.kind === 'class' && matchesClass(token, character, work, unicode, insensitive);
          if (!matches) continue;
          const target = token.kind === 'star' ? index : index + 1;
          if (next[target] === -1 || active[index]! < next[target]!) next[target] = active[index]!;
        }
        [active, next] = [next, active];
      }
    }
    if (!selected) break;
    work(selected.end - cursor);
    const match = joinValues(characters.slice(selected.start, selected.end));
    result.push(joinValues(characters.slice(cursor, selected.start)));
    work(replacement.length);
    if (!references) result.push(replacement);
    else {
      const replacements = valueCharacters(replacement);
      for (let index = 0; index < replacements.length; index++) {
        const character = replacements[index]!;
        if (character === '&') { work(match.length); result.push(match); }
        else if (character === '\\' && (replacements[index + 1] === '&' || replacements[index + 1] === '\\')) result.push(replacements[++index]!);
        else result.push(character);
      }
    }
    cursor = selected.end;
    if (operator !== '//' || cursor === characters.length) break;
    if (selected.start === selected.end) { work(1); result.push(characters[cursor++]!); }
  }
  work(characters.length - cursor);
  result.push(joinValues(characters.slice(cursor)));
  return joinValues(result);
}

/** Shell case operators use single-character mappings and test only the first character for ^ and ,. */
export function modifyCase(value: Value, pattern: Value | null, operator: '^' | '^^' | ',' | ',,', unicode: boolean, work: (amount: number) => void, extended = false): Value {
  work(value.length);
  if (unicode && typeof value !== 'string') {
    const bytes = valueBytes(value), result: Value[] = [];
    let pending: Uint8Array = new Uint8Array();
    // Bash reuses one libc conversion state for both decoding and cursor
    // advancement. An incomplete tail can therefore complete on a later byte.
    const decode = (offset: number): { length: number; value: Value } => {
      const prefix = pending.length;
      const input = new Uint8Array(prefix + Math.min(6 - prefix, bytes.length - offset));
      input.set(pending); input.set(bytes.subarray(offset, offset + input.length - prefix), prefix);
      const length = characterLength(input, 0);
      if (length < 0) pending = input;
      if (length <= 0) return { length, value: [bytes[offset]!] };
      pending = new Uint8Array();
      return { length: length - prefix, value: valueFromBytes(input.subarray(0, length)) };
    };
    const advance = (offset: number): number => {
      if (bytes[offset]! < 128) return offset + 1;
      const previous = pending, decoded = decode(offset);
      if (decoded.length > 0) return offset + decoded.length;
      pending = previous; return offset + 1;
    };
    for (let offset = 0; offset < bytes.length;) {
      work(1);
      if (pattern !== null) {
        const next = advance(offset), character = valueFromBytes(bytes.subarray(offset, next));
        if (!matchPattern(character, pattern, work, unicode, extended)) { result.push(character); offset = next; continue; }
      }
      const decoded = decode(offset);
      let character = decoded.value;
      if (typeof character === 'string' && (operator.length === 2 || offset === 0)) character = convertCaseCharacter(character, operator[0] === '^', unicode);
      work(valueBytes(character).length); result.push(character);
      offset = advance(offset);
    }
    return joinValues(result);
  }
  const characters = valueCharacters(value, unicode);
  const count = operator.length === 1 ? Math.min(1, characters.length) : characters.length;
  for (let index = 0; index < count; index++) {
    work(1);
    const character = characters[index]!;
    if (typeof character === 'string' && (pattern === null || matchPattern(character, pattern, work, unicode, extended))) characters[index] = convertCaseCharacter(character, operator[0] === '^', unicode);
  }
  work(value.length);
  return joinValues(characters);
}

/** Remove the shortest/longest matching edge, charging scans and copies before allocation. */
export function removePattern(value: Value, pattern: Value, operator: "#" | "##" | "%" | "%%", work: (amount: number) => void, unicode = false, extended = false): Value {
  work(value.length);
  unicode = unicode && validCharacters(value) && validCharacters(pattern);
  const characters = valueCharacters(value, unicode);
  const prefix = operator === "#" || operator === "##";
  const longest = operator.length === 2;
  for (let count = longest ? characters.length : 0; count >= 0 && count <= characters.length; count += longest ? -1 : 1) {
    work(count + 1);
    const candidate = joinValues(prefix ? characters.slice(0, count) : characters.slice(characters.length - count));
    if (matchPattern(candidate, pattern, work, unicode, extended)) {
      work(characters.length - count);
      return joinValues(prefix ? characters.slice(count) : characters.slice(0, characters.length - count));
    }
  }
  return value;
}

function characterPoint(character: Value): number {
  if (typeof character === 'string') return character.codePointAt(0)!;
  if (character.length === 1) return character[0]!;
  let point = character[0]! & ((1 << (7 - character.length)) - 1);
  for (const byte of character.slice(1)) point = point * 64 + (byte & 63);
  return point;
}

function foldedPoint(point: number, unicode: boolean): number {
  return point > 0x10ffff ? point : convertCaseCharacter(String.fromCodePoint(point), false, unicode).codePointAt(0)!;
}

function matchesCharacter(left: Value, right: Value, unicode: boolean, insensitive: boolean): boolean {
  return insensitive ? foldedPoint(characterPoint(left), unicode) === foldedPoint(characterPoint(right), unicode) : equalValues(left, right);
}

function matchesClass(token: Extract<Token, { kind: 'class' }>, character: Value, work: (amount: number) => void, unicode = false, insensitive = false): boolean {
  const original = characterPoint(character), point = insensitive ? foldedPoint(original, unicode) : original;
  return token.negate !== (token.ranges.some(([from, to, sensitive]) => {
    work(1);
    return insensitive && !sensitive ? point >= foldedPoint(from, unicode) && point <= foldedPoint(to, unicode) : original >= from && original <= to;
  }) || token.names.some(name => { work(1); return typeof character === 'string' && (name === 'word' ? character === '_' || unicodeClasses.alnum!(character) : unicodeClasses[name]!(character)); }));
}

function parsePattern(pattern: Value, work: (amount: number) => void, unicode = false, extended = false): Token[] {
  work(pattern.length);
  const characters = valueCharacters(pattern, unicode);
  let tokens: Token[] = [];
  const groups: { parent: Token[]; token: Extract<Token, { kind: 'extended' }>; parentheses: number }[] = [];
  for (let index = 0; index < characters.length;) {
    work(1);
    const character = characters[index++]!;
    if (character === "\\" && index < characters.length) {
      tokens.push({ kind: "literal", value: characters[index++]! });
    } else if (extended && (character === '?' || character === '*' || character === '+' || character === '@' || character === '!') && characters[index] === '(') {
      const token: Extract<Token, { kind: 'extended' }> = { kind: 'extended', operator: character, alternatives: [] };
      const group = { parent: tokens, token, parentheses: 0 };
      groups.push(group); tokens = []; group.token.alternatives.push(tokens); index++;
    } else if (groups.length && character === '|' && groups.at(-1)!.parentheses === 0) {
      tokens = []; groups.at(-1)!.token.alternatives.push(tokens);
    } else if (groups.length && character === ')' && groups.at(-1)!.parentheses === 0) {
      const group = groups.pop()!; tokens = group.parent; tokens.push(group.token);
    } else if (character === "*" || character === "?") tokens.push({ kind: character === "*" ? "star" : "any" });
    else if (character === "[") {
      let cursor = index;
      const negate = characters[cursor] === "!" || characters[cursor] === "^";
      if (negate) cursor++;
      const ranges: (readonly [number, number, boolean?])[] = [];
      const names: string[] = [];
      let closed = false;
      while (cursor < characters.length) {
        work(1);
        if (characters[cursor] === "]" && (ranges.length || names.length)) { cursor++; closed = true; break; }
        if (characters[cursor] === "[" && characters[cursor + 1] === ":") {
          let end = cursor + 2;
          while (end < characters.length && !(characters[end] === ":" && characters[end + 1] === "]")) { work(1); end++; }
          if (end === characters.length) break;
          const name = characters.slice(cursor + 2, end).map(character => typeof character === 'string' ? character : '\ufffd').join('');
          if (!Object.hasOwn(classes, name)) throw new SyntaxError(`Unsupported pattern character class: ${name}`);
          if (unicode && (name === 'word' || Object.hasOwn(unicodeClasses, name))) names.push(name);
          else ranges.push(...classes[name]!.map(([from, to]) => [from, to, true] as const));
          cursor = end + 2;
          continue;
        }
        if (characters[cursor] === "[" && (characters[cursor + 1] === "." || characters[cursor + 1] === "=")) throw new SyntaxError("Unsupported pattern collation element");
        if (characters[cursor] === "\\" && cursor + 1 < characters.length) cursor++;
        const firstCharacter = characters[cursor++]!;
        const first = characterPoint(firstCharacter);
        if (characters[cursor] === "-" && cursor + 1 < characters.length && characters[cursor + 1] !== "]") {
          cursor++;
          if (characters[cursor] === "\\" && cursor + 1 < characters.length) cursor++;
          const last = characters[cursor++]!;
          ranges.push([first, characterPoint(last)]);
        } else ranges.push([first, first]);
      }
      if (closed) { tokens.push({ kind: "class", negate, ranges, names }); index = cursor; }
      else tokens.push({ kind: "literal", value: "[" });
    } else {
      if (groups.length && character === '(') groups.at(-1)!.parentheses++;
      else if (groups.length && character === ')') groups.at(-1)!.parentheses--;
      tokens.push({ kind: "literal", value: character });
    }
  }
  return groups.length ? [{ kind: 'never' }] : tokens;
}

/** Cache endpoint sets on an explicit stack; repetitions never revisit an empty edge. */
function matchExtended(input: Value[], tokens: Token[], work: (amount: number) => void, unicode: boolean, insensitive: boolean, start = 0, period = false): Set<number> {
  type Group = Extract<Token, { kind: 'extended' }>;
  type Frame = { kind: 'sequence'; tokens: Token[]; start: number; index: number; positions: number[]; cursor: number; next: Set<number> }
    | { kind: 'group'; token: Group; start: number; positions: number[]; cursor: number; alternative: number; ends: Set<number>; visited: Set<number> };
  const memo = new Map<Token[] | Group, Map<number, Set<number>>>();
  const frames: Frame[] = [];
  function push(pattern: Token[] | Group, start: number): void {
    work(1);
    frames.push(Array.isArray(pattern)
      ? { kind: 'sequence', tokens: pattern, start, index: 0, positions: [start], cursor: 0, next: new Set() }
      : { kind: 'group', token: pattern, start, positions: [start], cursor: 0, alternative: 0, ends: new Set(), visited: new Set([start]) });
  }
  function finish(pattern: Token[] | Group, start: number, ends: Set<number>): void {
    work(1);
    let entries = memo.get(pattern);
    if (!entries) { entries = new Map(); memo.set(pattern, entries); }
    entries.set(start, ends); frames.pop();
  }
  push(tokens, start);
  while (frames.length) {
    work(1);
    const frame = frames.at(-1)!;
    if (frame.kind === 'sequence') {
      if (frame.index === frame.tokens.length || frame.positions.length === 0) {
        work(frame.positions.length); finish(frame.tokens, frame.start, new Set(frame.positions)); continue;
      }
      if (frame.cursor === frame.positions.length) {
        work(frame.next.size); frame.positions = [...frame.next]; frame.next.clear(); frame.cursor = 0; frame.index++; continue;
      }
      const token = frame.tokens[frame.index]!, position = frame.positions[frame.cursor]!;
      if (token.kind === 'extended') {
        const ends = memo.get(token)?.get(position);
        if (!ends) { push(token, position); continue; }
        for (const end of ends) { work(1); frame.next.add(end); }
      } else if (token.kind === 'star' && !(period && position === 0 && input[0] === '.')) {
        for (let end = position; end <= input.length; end++) { work(1); frame.next.add(end); }
      } else if (position < input.length && !(period && position === 0 && input[0] === '.' && token.kind !== 'literal') && (token.kind === 'any' || token.kind === 'literal' && matchesCharacter(token.value, input[position]!, unicode, insensitive) ||
        token.kind === 'class' && matchesClass(token, input[position]!, work, unicode, insensitive))) frame.next.add(position + 1);
      frame.cursor++;
    } else {
      if (period && frame.start === 0 && input[0] === '.' && frame.token.operator === '!') { finish(frame.token, frame.start, new Set()); continue; }
      if (frame.cursor === frame.positions.length) {
        if (frame.token.operator === '?' || frame.token.operator === '*') frame.ends.add(frame.start);
        if (frame.token.operator === '!') {
          const excluded = frame.ends; frame.ends = new Set();
          for (let end = frame.start; end <= input.length; end++) { work(1); if (!excluded.has(end)) frame.ends.add(end); }
        }
        finish(frame.token, frame.start, frame.ends); continue;
      }
      if (frame.alternative === frame.token.alternatives.length) { frame.cursor++; frame.alternative = 0; continue; }
      const alternative = frame.token.alternatives[frame.alternative]!, position = frame.positions[frame.cursor]!;
      const ends = memo.get(alternative)?.get(position);
      if (!ends) { push(alternative, position); continue; }
      for (const end of ends) {
        work(1); frame.ends.add(end);
        if ((frame.token.operator === '+' || frame.token.operator === '*') && !frame.visited.has(end)) {
          frame.visited.add(end); frame.positions.push(end);
        }
      }
      frame.alternative++;
    }
  }
  return memo.get(tokens)!.get(start)!;
}

export function hasPattern(pattern: Value, work: (amount: number) => void, extended = false): boolean {
  return parsePattern(pattern, work, false, extended).some(token => token.kind !== 'literal');
}

/** Anchored shell matching. Work is charged before allocation and during scans. */
export function matchPattern(value: Value, pattern: Value, work: (amount: number) => void, unicode = false, extended = false, insensitive = false, period = false): boolean {
  work(value.length);
  unicode = unicode && validCharacters(value) && validCharacters(pattern);
  const input = valueCharacters(value, unicode);
  const tokens = parsePattern(pattern, work, unicode, extended);
  if (tokens.some(token => token.kind === 'extended')) return matchExtended(input, tokens, work, unicode, insensitive, 0, period).has(input.length);
  if (period && input[0] === '.' && !(tokens[0]?.kind === 'literal' && tokens[0].value === '.')) return false;
  let position = 0;
  let index = 0;
  let star = -1;
  let retry = 0;
  while (position < input.length) {
    work(1);
    const token = tokens[index];
    if (token?.kind === "star") { star = index++; retry = position; continue; }
    const character = input[position]!;
    const matched = token?.kind === "any" || token?.kind === "literal" && matchesCharacter(token.value, character, unicode, insensitive) ||
      token?.kind === "class" && matchesClass(token, character, work, unicode, insensitive);
    if (matched) { index++; position++; }
    else if (star !== -1) { index = star + 1; position = ++retry; }
    else return false;
  }
  while (tokens[index]?.kind === "star") { work(1); index++; }
  return index === tokens.length;
}
