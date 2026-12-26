import { valueCharacters, validCharacters, characterLength, valueBytes, valueFromBytes, equalValues, joinValues, type Value } from './value.js';
import { unicodeClasses } from 'safe-bash-regex-engine/text/regex';
import { convertCaseCharacter } from 'safe-bash-byte-codec-engine/case';

type Token = { kind: "literal"; value: Value } | { kind: "star" | "any" | 'never' }
  | { kind: 'extended'; operator: '?' | '*' | '+' | '@' | '!'; alternatives: Token[][] }
  | { kind: 'bracket'; characters: Value[]; start: number; end: number; extended: boolean }
  | { kind: "class"; negate: boolean; names: readonly string[]; ranges: readonly (readonly [number, number, boolean?])[] };

const classes: Record<string, readonly (readonly [number, number])[]> = {
  alnum: [[48, 57], [65, 90], [97, 122]], alpha: [[65, 90], [97, 122]],
  ascii: [[0, 127]], blank: [[9, 9], [32, 32]], cntrl: [[0, 31], [127, 127]],
  digit: [[48, 57]], graph: [[33, 126]], lower: [[97, 122]], print: [[32, 126]],
  punct: [[33, 47], [58, 64], [91, 96], [123, 126]], space: [[9, 13], [32, 32]],
  upper: [[65, 90]], word: [[48, 57], [65, 90], [95, 95], [97, 122]],
  xdigit: [[48, 57], [65, 70], [97, 102]],
};

const collatingSymbols: Record<string, number> = {
  NUL: 0, SOH: 1, STX: 2, ETX: 3, EOT: 4, ENQ: 5, ACK: 6, alert: 7, BS: 8, backspace: 8,
  HT: 9, tab: 9, LF: 10, newline: 10, VT: 11, 'vertical-tab': 11, FF: 12, 'form-feed': 12, CR: 13, 'carriage-return': 13,
  SO: 14, SI: 15, DLE: 16, DC1: 17, DC2: 18, DC3: 19, DC4: 20, NAK: 21, SYN: 22, ETB: 23, CAN: 24, EM: 25,
  SUB: 26, ESC: 27, FS: 28, GS: 29, RS: 30, US: 31,
  space: 32, 'exclamation-mark': 33, 'quotation-mark': 34, 'number-sign': 35, 'dollar-sign': 36, 'percent-sign': 37,
  ampersand: 38, apostrophe: 39, 'left-parenthesis': 40, 'right-parenthesis': 41, asterisk: 42, 'plus-sign': 43,
  comma: 44, hyphen: 45, 'hyphen-minus': 45, period: 46, 'full-stop': 46, slash: 47, solidus: 47,
  zero: 48, one: 49, two: 50, three: 51, four: 52, five: 53, six: 54, seven: 55, eight: 56, nine: 57,
  colon: 58, semicolon: 59, 'less-than-sign': 60, 'equals-sign': 61, 'greater-than-sign': 62, 'question-mark': 63,
  'commercial-at': 64, 'left-square-bracket': 91, backslash: 92, 'reverse-solidus': 92, 'right-square-bracket': 93,
  circumflex: 94, 'circumflex-accent': 94, underscore: 95, 'grave-accent': 96, 'left-brace': 123, 'left-curly-bracket': 123,
  'vertical-line': 124, 'right-brace': 125, 'right-curly-bracket': 125, tilde: 126, DEL: 127,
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
  let width = replacementWidth(pattern, work, unicode);
  let cursor = 0;
  while (cursor <= characters.length) {
    // Each global replacement searches the remaining suffix afresh. Once its
    // last malformed byte is consumed, Bash switches back to multibyte matching.
    if (multibyte && !unicode && cursor >= unicodeStart) {
      work(characters.length);
      characters = [...characters.slice(0, cursor), ...valueCharacters(joinValues(characters.slice(cursor)))];
      tokens = parsePattern(pattern, work, true, extended); unicode = true;
      width = replacementWidth(pattern, work, unicode);
    }
    if (width !== null && width > characters.length - cursor) break;
    let selected: { start: number; end: number } | undefined;
    if (tokens.some(token => token.kind === 'extended' || token.kind === 'bracket')) {
      work(tokens.length + pattern.length + characters.length + 2);
      // Bash's multibyte replacement search admits a match anywhere first;
      // its byte search also anchors this admission for /# and /%.
      const wide = unicode && (valueBytes(pattern).some(byte => byte > 127) || characters.some((character, index) => index >= cursor &&
        (typeof character === 'string' ? character.codePointAt(0)! > 127 : character.length > 1)));
      const admission = [...tokens];
      if ((wide || operator !== '/#') && admission[0]?.kind !== 'star') admission.unshift({ kind: 'star' });
      if ((wide || operator !== '/%') && admission.at(-1)?.kind !== 'star') admission.push({ kind: 'star' });
      if (!matchExtended(characters, admission, work, unicode, insensitive, cursor, false, true).has(characters.length)) break;
      for (let start = cursor; start <= characters.length; start++) {
        if (start === characters.length && operator !== '/%' && !(characters.length === 0 && (tokens[0]?.kind === 'star' || tokens[0]?.kind === 'extended' && tokens[0].operator === '*'))) break;
        work(1);
        const ends = matchExtended(characters, tokens, work, unicode, insensitive, start);
        let longest = -1;
        for (const end of ends) { work(1); if (end > longest && (width === null || end - start === width) && (operator !== '/%' || end === characters.length)) longest = end; }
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
        if (start >= 0 && (width === null || position - start === width) && (operator !== '/%' || position === characters.length) && (!selected || start <= selected.start)) selected = { start, end: position };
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

/** Replacement searches retain lexical width even when bracket matching selects another suffix. */
function replacementWidth(pattern: Value, work: (amount: number) => void, unicode: boolean): number | null {
  work(pattern.length);
  const characters = valueCharacters(pattern, unicode);
  if (!characters.some((character, index) => character === '[' && (characters[index + 1] === '=' || characters[index + 1] === ':'))) return null;
  let width = 0;
  for (let cursor = 0; cursor < characters.length;) {
    work(1);
    const character = characters[cursor++]!;
    if (character === '*' || (character === '?' || character === '+' || character === '!' || character === '@') && characters[cursor] === '(') return null;
    if (character === '\\') { if (cursor < characters.length) cursor++; width++; continue; }
    if (character !== '[') { width++; continue; }
    let first = true, closed = false, literalWidth = 1;
    const markers = new Set<Value>();
    while (cursor < characters.length) {
      work(1);
      const current = characters[cursor++]!;
      if (current === ']' && !first) { closed = true; break; }
      first = false; literalWidth++;
      if (current === '\\') { if (cursor < characters.length) cursor++; }
      else if (current === '[' && (characters[cursor] === ':' || characters[cursor] === '.' || characters[cursor] === '=')) {
        const marker = characters[cursor++]!; markers.add(marker);
        if (marker !== ':' && characters[cursor] === ']') { cursor++; literalWidth++; }
      } else if (markers.has(current) && characters[cursor] === ']') { cursor++; markers.delete(current); }
    }
    width += closed ? 1 : literalWidth;
  }
  return width;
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
    // Invalid symbols select adjacent nonmatching endpoints before folding.
    // Folding a neighbor can still admit characters such as sharp s in Bash.
    if (from < 0) from = unicode ? point + 1 : (point + 1) & 255;
    if (to < 0) to = unicode ? point + (to === -1 ? 1 : -1) : (point + (to === -1 ? 1 : -1)) & 255;
    return insensitive && !sensitive ? point >= foldedPoint(from, unicode) && point <= foldedPoint(to, unicode) : original >= from && original <= to;
  }) || token.names.some(name => { work(1); return typeof character === 'string' && (name === 'word' ? character === '_' || unicodeClasses.alnum!(character) : unicodeClasses[name]!(character)); }));
}

/** A range endpoint can be an escaped character or a POSIX collating symbol. */
function bracketCharacter(characters: Value[], cursor: number, work: (amount: number) => void): { point: number; cursor: number } {
  if (characters[cursor] === '[' && characters[cursor + 1] === '.') {
    let end = cursor + 2;
    while (end < characters.length && !(characters[end] === '.' && characters[end + 1] === ']')) { work(1); end++; }
    if (end < characters.length) {
      const name = joinValues(characters.slice(cursor + 2, end));
      const point = end === cursor + 3 ? characterPoint(characters[cursor + 2]!) :
        typeof name === 'string' && Object.hasOwn(collatingSymbols, name) ? collatingSymbols[name]! : -1;
      return { point, cursor: end + 2 };
    }
    return { point: -1, cursor: characters.length };
  }
  if (characters[cursor] === '\\' && cursor + 1 < characters.length) cursor++;
  return { point: characterPoint(characters[cursor]!), cursor: cursor + 1 };
}

function characterClassName(characters: Value[], start: number, end: number, work: (amount: number) => void): Value {
  work(end - start);
  const name: Value[] = [];
  for (let cursor = start; cursor < end; cursor++) {
    if (characters[cursor] === '\\' && ++cursor === end) break;
    name.push(characters[cursor]!);
  }
  return joinValues(name);
}

function parsePattern(pattern: Value, work: (amount: number) => void, unicode = false, extended = false): Token[] {
  work(pattern.length);
  const characters = valueCharacters(pattern, unicode);
  let tokens: Token[] = [];
  const groups: { parent: Token[]; token: Extract<Token, { kind: 'extended' }>; parentheses: number }[] = [];
  // An equivalence probe or quoted class can change the closing bracket according to the input
  // character. Retain the rest of this alternative for that selected endpoint.
  function finishSequence(tokens: Token[], end: number): void {
    work(tokens.length);
    const index = tokens.findIndex(token => token.kind === 'bracket');
    const token = tokens[index];
    if (token?.kind === 'bracket') { token.end = end; tokens.length = index + 1; }
  }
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
      finishSequence(tokens, index - 1);
      tokens = []; groups.at(-1)!.token.alternatives.push(tokens);
    } else if (groups.length && character === ')' && groups.at(-1)!.parentheses === 0) {
      finishSequence(tokens, index - 1);
      const group = groups.pop()!; tokens = group.parent; tokens.push(group.token);
    } else if (character === "*" || character === "?") tokens.push({ kind: character === "*" ? "star" : "any" });
    else if (character === "[") {
      let cursor = index;
      const negate = characters[cursor] === "!" || characters[cursor] === "^";
      if (negate) cursor++;
      const contentStart = cursor;
      const ranges: (readonly [number, number, boolean?])[] = [];
      const names: string[] = [];
      let closed = false, dynamic = false;
      while (cursor < characters.length) {
        work(1);
        if (characters[cursor] === "]" && cursor > contentStart) { cursor++; closed = true; break; }
        if (characters[cursor] === "[" && characters[cursor + 1] === ":") {
          let end = cursor + 2;
          while (end < characters.length && !(characters[end] === ":" && characters[end + 1] === "]")) { work(1); end++; }
          if (end === characters.length) { cursor++; continue; }
          for (let position = cursor + 2; position < end; position++) { work(1); if (characters[position] === '\\') dynamic = true; }
          const name = characterClassName(characters, cursor + 2, end, work);
          if (typeof name === 'string' && Object.hasOwn(classes, name)) {
            if (unicode && (name === 'word' || Object.hasOwn(unicodeClasses, name))) names.push(name);
            else ranges.push(...classes[name]!.map(([from, to]) => [from, to, true] as const));
          }
          cursor = end + 2;
          continue;
        }
        if (characters[cursor] === '[' && characters[cursor + 1] === '=' && characters[cursor + 3] === '=' && characters[cursor + 4] === ']') {
          dynamic = true;
          const point = characterPoint(characters[cursor + 2]!);
          ranges.push([point, point]); cursor += 5; continue;
        }
        const first = bracketCharacter(characters, cursor, work); cursor = first.cursor;
        if (characters[cursor] === "-" && cursor + 1 < characters.length && characters[cursor + 1] !== "]") {
          cursor++;
          const last = bracketCharacter(characters, cursor, work); cursor = last.cursor;
          ranges.push([first.point, last.point < 0 ? -2 : last.point]);
        } else ranges.push([first.point, first.point]);
      }
      if (dynamic) { tokens.push({ kind: 'bracket', characters, start: index - 1, end: characters.length, extended }); if (closed) index = cursor; }
      else if (closed) { tokens.push({ kind: "class", negate, ranges, names }); index = cursor; }
      else tokens.push({ kind: "literal", value: "[" });
    } else {
      if (groups.length && character === '(') groups.at(-1)!.parentheses++;
      else if (groups.length && character === ')') groups.at(-1)!.parentheses--;
      tokens.push({ kind: "literal", value: character });
    }
  }
  finishSequence(tokens, characters.length);
  return groups.length ? [{ kind: 'never' }] : tokens;
}

/** Return the selected suffix after a bracket, including Bash's failed-equivalence scan. */
function bracketSuffix(characters: Value[], character: Value, work: (amount: number) => void, unicode: boolean, insensitive: boolean): number | null {
  const fallback = (): number | null => equalValues(character, '[') ? 1 : null;
  const negate = characters[1] === '!' || characters[1] === '^';
  let cursor = negate ? 2 : 1, first = true, literalClose = false;
  while (cursor < characters.length) {
    work(1);
    if (characters[cursor] === ']' && !first && !literalClose) return negate ? cursor + 1 : null;
    first = false; literalClose = false;
    let matched = false;
    if (characters[cursor] === '[' && characters[cursor + 1] === '=' && characters[cursor + 3] === '=' && characters[cursor + 4] === ']') {
      matched = matchesCharacter(character, characters[cursor + 2]!, unicode, insensitive); cursor += 5;
      if (!matched) { literalClose = true; continue; }
    } else if (characters[cursor] === '[' && characters[cursor + 1] === ':') {
      let end = cursor + 2;
      while (end < characters.length && !(characters[end] === ':' && characters[end + 1] === ']')) { work(1); end++; }
      if (end === characters.length) { cursor++; continue; }
      const name = characterClassName(characters, cursor + 2, end, work);
      if (typeof name === 'string' && Object.hasOwn(classes, name)) {
        matched = matchesClass({ kind: 'class', negate: false,
          names: unicode && (name === 'word' || Object.hasOwn(unicodeClasses, name)) ? [name] : [],
          ranges: unicode && (name === 'word' || Object.hasOwn(unicodeClasses, name)) ? [] : classes[name]!.map(([from, to]) => [from, to, true]),
        }, character, work, unicode, insensitive);
      }
      cursor = end + 2;
    } else {
      const from = bracketCharacter(characters, cursor, work); cursor = from.cursor;
      let to = from.point;
      if (characters[cursor] === '-' && cursor + 1 < characters.length && characters[cursor + 1] !== ']') {
        const endpoint = bracketCharacter(characters, cursor + 1, work); cursor = endpoint.cursor; to = endpoint.point < 0 ? -2 : endpoint.point;
      }
      matched = matchesClass({ kind: 'class', negate: false, names: [], ranges: [[from.point, to]] }, character, work, unicode, insensitive);
    }
    if (!matched) continue;
    // A successful item skips the remaining set before applying negation.
    let depth = 1, marker: Value | null = null, previous: Value | undefined;
    while (cursor < characters.length) {
      work(1);
      const current = characters[cursor++]!;
      if (current === '[' && (characters[cursor] === '.' || characters[cursor] === '=' || characters[cursor] === ':')) {
        marker = characters[cursor++]!; depth++; previous = characters[cursor]; continue;
      }
      if (current === ']') {
        if (depth > 1 && marker !== null && previous === marker) { depth--; marker = null; }
        else if (marker !== '.') return negate ? null : cursor;
      } else if (current === '\\') cursor++;
      previous = current;
    }
    return fallback();
  }
  return fallback();
}

/** Resolve bounded range queries on an explicit stack; repeated groups must advance. */
function matchExtended(input: Value[], tokens: Token[], work: (amount: number) => void, unicode: boolean, insensitive: boolean, start = 0, period = false, whole = false): Set<number> {
  type Frame = { tokens: Token[]; index: number; start: number; end: number; candidate: number; alternative: number; scan: number; position: number; searching: boolean };
  const memo = new Map<Token[], Map<string, boolean>>(), frames: Frame[] = [];
  const continuations = new Map<Token, { characters: Value[]; suffixes: Map<Token[], Map<number, Token[]>> }>();
  const key = (index: number, start: number, end: number): string => `${index}:${start}:${end}`;
  function ask(tokens: Token[], index: number, start: number, end: number): boolean | undefined {
    work(1);
    const result = memo.get(tokens)?.get(key(index, start, end));
    if (result === undefined) frames.push({ tokens, index, start, end, candidate: start, alternative: 0, scan: index + 1, position: start, searching: false });
    return result;
  }
  function finish(frame: Frame, result: boolean): void {
    work(1);
    let entries = memo.get(frame.tokens);
    if (!entries) { entries = new Map(); memo.set(frame.tokens, entries); }
    entries.set(key(frame.index, frame.start, frame.end), result); frames.pop();
  }
  const ends = new Set<number>();
  for (let end = whole ? input.length : start; end <= input.length; end++) {
    ask(tokens, 0, start, end);
    while (frames.length) {
      work(1);
      const frame = frames.at(-1)!;
      const token = frame.tokens[frame.index];
      if (!token) { finish(frame, frame.start === frame.end); continue; }
      if (token.kind === 'never') { finish(frame, false); continue; }
      if (period && frame.start === 0 && input[0] === '.' && (token.kind === 'star' || token.kind === 'any' || token.kind === 'class' || token.kind === 'bracket' || token.kind === 'extended' && token.operator === '!')) {
        finish(frame, false); continue;
      }
      if (token.kind === 'bracket') {
        if (frame.start === frame.end) { finish(frame, false); continue; }
        let compiled = continuations.get(token);
        if (!compiled) {
          work(token.end - token.start);
          compiled = { characters: token.characters.slice(token.start, token.end), suffixes: new Map() }; continuations.set(token, compiled);
        }
        const offset = bracketSuffix(compiled.characters, input[frame.start]!, work, unicode, insensitive);
        if (offset === null) { finish(frame, false); continue; }
        let suffixes = compiled.suffixes.get(frame.tokens);
        if (!suffixes) { suffixes = new Map(); compiled.suffixes.set(frame.tokens, suffixes); }
        let suffix = suffixes.get(offset);
        if (!suffix) {
          work(compiled.characters.length - offset + frame.tokens.length - frame.index - 1);
          suffix = parsePattern(joinValues(compiled.characters.slice(offset)), work, unicode, token.extended);
          suffix.push(...frame.tokens.slice(frame.index + 1)); suffixes.set(offset, suffix);
        }
        const matched = ask(suffix, 0, frame.start + 1, frame.end);
        if (matched !== undefined) finish(frame, matched);
        continue;
      }
      if (token.kind === 'star') {
        const next = frame.tokens[frame.scan];
        if (!frame.searching) {
          if (!next) { finish(frame, true); continue; }
          if (next.kind === 'star') { frame.scan++; continue; }
          if (next.kind === 'any') {
            if (frame.position === frame.end) { finish(frame, false); continue; }
            frame.position++; frame.candidate = frame.position; frame.scan++; continue;
          }
          if (next.kind === 'extended' && (next.operator === '?' || next.operator === '*')) {
            const position = next.operator === '?' ? frame.position : frame.candidate;
            if (next.operator === '?' || position < frame.end) {
              const matched = ask(frame.tokens, frame.scan, position, frame.end);
              if (matched === undefined) continue;
              if (matched) { finish(frame, true); continue; }
              if (next.operator === '*') { frame.candidate++; continue; }
            }
            frame.scan++; frame.candidate = frame.position; continue;
          }
          // Bash admits a negated group immediately when a preceding ordinary
          // star starts at the input endpoint, including any following suffix.
          if (frame.position === frame.end && next.kind === 'extended' && next.operator === '!') { finish(frame, true); continue; }
          frame.searching = true; frame.candidate = frame.position;
        }
        // An ordinary star's general search does not retry at the endpoint.
        if (frame.candidate === frame.end) { finish(frame, false); continue; }
        const matched = ask(frame.tokens, frame.scan, frame.candidate, frame.end);
        if (matched === undefined) continue;
        if (matched) finish(frame, true);
        else frame.candidate++;
        continue;
      }
      if (token.kind === 'extended') {
        if (token.operator === '?' || token.operator === '*') {
          const empty = ask(frame.tokens, frame.index + 1, frame.start, frame.end);
          if (empty === undefined) continue;
          if (empty) { finish(frame, true); continue; }
        }
        if (frame.candidate > frame.end) { finish(frame, false); continue; }
        if (frame.alternative < token.alternatives.length) {
          const matched = ask(token.alternatives[frame.alternative]!, 0, frame.start, frame.candidate);
          if (matched === undefined) continue;
          if (token.operator === '!') {
            if (matched) { frame.candidate++; frame.alternative = 0; }
            else frame.alternative++;
            continue;
          }
          if (matched) {
            const tail = ask(frame.tokens, frame.index + 1, frame.candidate, frame.end);
            if (tail === undefined) continue;
            if (tail) { finish(frame, true); continue; }
            if ((token.operator === '+' || token.operator === '*') && frame.candidate > frame.start) {
              const repeated = ask(frame.tokens, frame.index, frame.candidate, frame.end);
              if (repeated === undefined) continue;
              if (repeated) { finish(frame, true); continue; }
            }
          }
          frame.alternative++; continue;
        }
        if (token.operator === '!') {
          const tail = ask(frame.tokens, frame.index + 1, frame.candidate, frame.end);
          if (tail === undefined) continue;
          if (tail) { finish(frame, true); continue; }
        }
        frame.candidate++; frame.alternative = 0; continue;
      }
      const character = input[frame.start];
      if (frame.start === frame.end || !(token.kind === 'any' || token.kind === 'literal' && matchesCharacter(token.value, character!, unicode, insensitive) ||
        token.kind === 'class' && matchesClass(token, character!, work, unicode, insensitive))) { finish(frame, false); continue; }
      const tail = ask(frame.tokens, frame.index + 1, frame.start + 1, frame.end);
      if (tail !== undefined) finish(frame, tail);
    }
    if (memo.get(tokens)!.get(key(0, start, end))) ends.add(end);
  }
  return ends;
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
  if (tokens.some(token => token.kind === 'extended' || token.kind === 'bracket')) return matchExtended(input, tokens, work, unicode, insensitive, 0, period, true).has(input.length);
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
