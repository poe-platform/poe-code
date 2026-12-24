import { unicodeClasses } from 'safe-bash-regex-engine/text/regex';
import { convertCaseCharacter } from 'safe-bash-byte-codec-engine/case';

type Token = { kind: "literal"; value: string } | { kind: "star" | "any" }
  | { kind: "class"; negate: boolean; names: readonly string[]; ranges: readonly (readonly [number, number])[] };

const classes: Record<string, readonly (readonly [number, number])[]> = {
  alnum: [[48, 57], [65, 90], [97, 122]], alpha: [[65, 90], [97, 122]],
  ascii: [[0, 127]], blank: [[9, 9], [32, 32]], cntrl: [[0, 31], [127, 127]],
  digit: [[48, 57]], graph: [[33, 126]], lower: [[97, 122]], print: [[32, 126]],
  punct: [[33, 47], [58, 64], [91, 96], [123, 126]], space: [[9, 13], [32, 32]],
  upper: [[65, 90]], word: [[48, 57], [65, 90], [95, 95], [97, 122]],
  xdigit: [[48, 57], [65, 70], [97, 102]],
};

/** Replace leftmost-longest matches; pattern work also bounds search and output allocation. */
export function replacePattern(value: string, pattern: string, replacement: string, operator: '/' | '//' | '/#' | '/%', work: (amount: number) => void, unicode = false): string {
  work(value.length);
  if (pattern === '' && (operator === '/' || operator === '//')) return value;
  const characters = [...value], result: string[] = [], tokens = parsePattern(pattern, work, unicode);
  let cursor = 0;
  while (cursor <= characters.length) {
    work((tokens.length + 1) * 2);
    let active: number[] = new Array(tokens.length + 1).fill(-1), next: number[] = new Array(tokens.length + 1).fill(-1);
    let selected: { start: number; end: number } | undefined;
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
        const matches = token.kind === 'star' || token.kind === 'any' || token.kind === 'literal' && token.value === character ||
          token.kind === 'class' && matchesClass(token, character, work);
        if (!matches) continue;
        const target = token.kind === 'star' ? index : index + 1;
        if (next[target] === -1 || active[index]! < next[target]!) next[target] = active[index]!;
      }
      [active, next] = [next, active];
    }
    if (!selected) break;
    work(selected.end - cursor);
    const match = characters.slice(selected.start, selected.end).join('');
    result.push(characters.slice(cursor, selected.start).join(''));
    work(replacement.length);
    for (let index = 0; index < replacement.length; index++) {
      const character = replacement[index]!;
      if (character === '&') { work(match.length); result.push(match); }
      else if (character === '\\' && (replacement[index + 1] === '&' || replacement[index + 1] === '\\')) result.push(replacement[++index]!);
      else result.push(character);
    }
    cursor = selected.end;
    if (operator !== '//' || cursor === characters.length) break;
    if (selected.start === selected.end) { work(1); result.push(characters[cursor++]!); }
  }
  work(characters.length - cursor);
  result.push(characters.slice(cursor).join(''));
  return result.join('');
}

/** Shell case operators use single-character mappings and test only the first character for ^ and ,. */
export function modifyCase(value: string, pattern: string, operator: '^' | '^^' | ',' | ',,', unicode: boolean, work: (amount: number) => void): string {
  work(value.length);
  const characters = [...value];
  const count = operator.length === 1 ? Math.min(1, characters.length) : characters.length;
  for (let index = 0; index < count; index++) {
    work(1);
    if (matchPattern(characters[index]!, pattern, work, unicode)) characters[index] = convertCaseCharacter(characters[index]!, operator[0] === '^', unicode);
  }
  work(value.length);
  return characters.join('');
}

/** Remove the shortest/longest matching edge, charging scans and copies before allocation. */
export function removePattern(value: string, pattern: string, operator: "#" | "##" | "%" | "%%", work: (amount: number) => void, unicode = false): string {
  work(value.length);
  const characters = [...value];
  const prefix = operator === "#" || operator === "##";
  const longest = operator.length === 2;
  for (let count = longest ? characters.length : 0; count >= 0 && count <= characters.length; count += longest ? -1 : 1) {
    work(count + 1);
    const candidate = (prefix ? characters.slice(0, count) : characters.slice(characters.length - count)).join("");
    if (matchPattern(candidate, pattern, work, unicode)) {
      work(characters.length - count);
      return (prefix ? characters.slice(count) : characters.slice(0, characters.length - count)).join("");
    }
  }
  return value;
}

function matchesClass(token: Extract<Token, { kind: 'class' }>, character: string, work: (amount: number) => void): boolean {
  const point = character.codePointAt(0)!;
  return token.negate !== (token.ranges.some(([from, to]) => { work(1); return point >= from && point <= to; }) ||
    token.names.some(name => { work(1); return name === 'word' ? character === '_' || unicodeClasses.alnum!(character) : unicodeClasses[name]!(character); }));
}

function parsePattern(pattern: string, work: (amount: number) => void, unicode = false): Token[] {
  work(pattern.length);
  const characters = [...pattern];
  const tokens: Token[] = [];
  for (let index = 0; index < characters.length;) {
    work(1);
    const character = characters[index++]!;
    if (character === "\\" && index < characters.length) {
      tokens.push({ kind: "literal", value: characters[index++]! });
    } else if (character === "*" || character === "?") tokens.push({ kind: character === "*" ? "star" : "any" });
    else if (character === "[") {
      let cursor = index;
      const negate = characters[cursor] === "!" || characters[cursor] === "^";
      if (negate) cursor++;
      const ranges: (readonly [number, number])[] = [];
      const names: string[] = [];
      let closed = false;
      while (cursor < characters.length) {
        work(1);
        if (characters[cursor] === "]" && (ranges.length || names.length)) { cursor++; closed = true; break; }
        if (characters[cursor] === "[" && characters[cursor + 1] === ":") {
          let end = cursor + 2;
          while (end < characters.length && !(characters[end] === ":" && characters[end + 1] === "]")) { work(1); end++; }
          if (end === characters.length) break;
          const name = characters.slice(cursor + 2, end).join("");
          if (!Object.hasOwn(classes, name)) throw new SyntaxError(`Unsupported pattern character class: ${name}`);
          if (unicode && (name === 'word' || Object.hasOwn(unicodeClasses, name))) names.push(name);
          else ranges.push(...classes[name]!);
          cursor = end + 2;
          continue;
        }
        if (characters[cursor] === "[" && (characters[cursor + 1] === "." || characters[cursor + 1] === "=")) throw new SyntaxError("Unsupported pattern collation element");
        if (characters[cursor] === "\\" && cursor + 1 < characters.length) cursor++;
        const first = characters[cursor++]!.codePointAt(0)!;
        if (characters[cursor] === "-" && cursor + 1 < characters.length && characters[cursor + 1] !== "]") {
          cursor++;
          if (characters[cursor] === "\\" && cursor + 1 < characters.length) cursor++;
          ranges.push([first, characters[cursor++]!.codePointAt(0)!]);
        } else ranges.push([first, first]);
      }
      if (closed) { tokens.push({ kind: "class", negate, ranges, names }); index = cursor; }
      else tokens.push({ kind: "literal", value: "[" });
    } else tokens.push({ kind: "literal", value: character });
  }
  return tokens;
}

export function hasPattern(pattern: string, work: (amount: number) => void): boolean {
  return parsePattern(pattern, work).some(token => token.kind !== 'literal');
}

/** Anchored shell matching. Work is charged before allocation and during scans. */
export function matchPattern(value: string, pattern: string, work: (amount: number) => void, unicode = false): boolean {
  work(value.length);
  const input = [...value];
  const tokens = parsePattern(pattern, work, unicode);
  let position = 0;
  let index = 0;
  let star = -1;
  let retry = 0;
  while (position < input.length) {
    work(1);
    const token = tokens[index];
    if (token?.kind === "star") { star = index++; retry = position; continue; }
    const character = input[position]!;
    const matched = token?.kind === "any" || token?.kind === "literal" && token.value === character ||
      token?.kind === "class" && matchesClass(token, character, work);
    if (matched) { index++; position++; }
    else if (star !== -1) { index = star + 1; position = ++retry; }
    else return false;
  }
  while (tokens[index]?.kind === "star") { work(1); index++; }
  return index === tokens.length;
}
