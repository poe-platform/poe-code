import type { Budget } from "../budget.js";
import type { CharacterClassItem, CharacterSet, RegexFlags, RegexNode, RegexPattern } from "./parse.js";

export type RegexMatch = {
  index: number;
  text: string;
  captures: (string | undefined)[];
  indices?: ([number, number] | undefined)[];
  groups?: Record<string, string | undefined>;
  indicesGroups?: Record<string, [number, number] | undefined>;
};

type Capture = { start: number; end: number } | undefined;
type MatchState = { position: number; captures: Capture[] };
type MatchContext = { input: string; flags: RegexFlags; groups?: Record<string, number[]>; direction: 1 | -1; budget?: Budget };

export function matchRegex(pattern: RegexPattern, input: string, lastIndex = 0, budget?: Budget): RegexMatch | null {
  const startIndex = pattern.flags.global || pattern.flags.sticky ? normalizeLastIndex(lastIndex) : 0;
  return matchRegexFrom(pattern, input, startIndex, budget);
}

export function matchRegexFrom(
  pattern: RegexPattern,
  input: string,
  startIndex: number,
  budget?: Budget
): RegexMatch | null {
  if (startIndex > input.length) {
    return null;
  }

  const unicode = pattern.flags.unicode || pattern.flags.unicodeSets;
  if (unicode && startIndex > 0 && startIndex < input.length &&
      input.charCodeAt(startIndex) >= 0xdc00 && input.charCodeAt(startIndex) <= 0xdfff &&
      input.charCodeAt(startIndex - 1) >= 0xd800 && input.charCodeAt(startIndex - 1) <= 0xdbff) startIndex--;
  for (let attempt = startIndex; attempt <= input.length; attempt = advanceStringIndex(input, attempt, unicode)) {
    const context: MatchContext = { input, flags: pattern.flags, groups: pattern.groups, direction: 1, budget };
    charge(context);
    const initialState: MatchState = {
      position: attempt,
      captures: new Array<Capture>(pattern.captureCount)
    };
    const result = matchNode(pattern.body, initialState, context).next();
    if (!result.done) {
      return toRegexMatch(input, attempt, result.value, pattern.flags.hasIndices, pattern.groups);
    }
    if (pattern.flags.sticky) break;
  }

  return null;
}

function* matchNode(
  node: RegexNode,
  state: MatchState,
  context: MatchContext,
  sequenceIndex = 0
): Generator<MatchState> {
  charge(context);
  const unicode = context.flags.unicode || context.flags.unicodeSets;
  const character = readCharacter(context.input, state.position, context.direction, unicode);

  switch (node.type) {
    case "empty":
      yield state;
      return;
    case "literal":
      if (charactersEqual(character, node.value, context.flags.ignoreCase, unicode)) {
        yield { ...state, position: state.position + context.direction * character!.length };
      }
      return;
    case "backreference":
    case "namedBackreference": {
      let capture: Capture;
      if (node.type === "backreference") capture = state.captures[node.index - 1];
      else {
        for (const index of context.groups?.[node.name] ?? []) {
          charge(context);
          if (state.captures[index - 1] !== undefined) { capture = state.captures[index - 1]; break; }
        }
      }
      if (capture === undefined) {
        yield state;
        return;
      }
      let position = state.position;
      let reference = context.direction === 1 ? capture.start : capture.end;
      const end = context.direction === 1 ? capture.end : capture.start;
      while (reference !== end) {
        charge(context);
        const expected = readCharacter(context.input, reference, context.direction, unicode)!;
        const actual = readCharacter(context.input, position, context.direction, unicode);
        if (!charactersEqual(actual, expected, context.flags.ignoreCase, unicode)) return;
        reference += context.direction * expected.length;
        position += context.direction * actual!.length;
      }
      yield { ...state, position };
      return;
    }
    case "dot":
      if (
        character !== undefined &&
        (context.flags.dotAll || !isLineTerminator(character))
      ) {
        yield { ...state, position: state.position + context.direction * character.length };
      }
      return;
    case "anchor":
      if (matchesAnchor(node.kind, state.position, context)) {
        yield state;
      }
      return;
    case "wordBoundary": {
      const previousWord = state.position > 0 && matchesCharacterClassItem(context.input[state.position - 1], { type: "kind", kind: "word", negated: false }, context.flags.ignoreCase, unicode);
      const nextWord =
        state.position < context.input.length && matchesCharacterClassItem(context.input[state.position], { type: "kind", kind: "word", negated: false }, context.flags.ignoreCase, unicode);
      if ((previousWord !== nextWord) !== node.negated) {
        yield state;
      }
      return;
    }
    case "characterClass": {
      if (context.flags.unicodeSets) {
        const lengths = [...matchUnicodeSet(node, state.position, context)].sort((a, b) => b - a);
        for (const length of lengths) {
          charge(context);
          yield { ...state, position: state.position + context.direction * length };
        }
        return;
      }
      if (
        character !== undefined &&
        matchesCharacterClass(character, node.items, node.negated, context)
      ) {
        yield { ...state, position: state.position + context.direction * character.length };
      }
      return;
    }
    case "sequence": {
      if (sequenceIndex === node.elements.length) {
        yield state;
        return;
      }
      const element = node.elements[context.direction === 1 ? sequenceIndex : node.elements.length - 1 - sequenceIndex];
      for (const result of matchNode(element, state, context)) {
        if (sequenceIndex + 1 === node.elements.length) yield result;
        else yield* matchNode(node, result, context, sequenceIndex + 1);
      }
      return;
    }
    case "alternation":
      for (const alternative of node.alternatives) {
        yield* matchNode(alternative, cloneState(state), context);
      }
      return;
    case "lookahead":
    case "lookbehind": {
      const result = matchNode(node.body, cloneState(state), {
        ...context, direction: node.type === "lookbehind" ? -1 : 1
      }).next();
      if (node.negated) {
        if (result.done) yield state;
      } else if (!result.done) {
        yield { position: state.position, captures: result.value.captures };
      }
      return;
    }
    case "group":
      for (const result of matchNode(node.body, cloneState(state), node.modifiers === undefined ? context : {
        ...context, flags: { ...context.flags, ...node.modifiers }
      })) {
        if (!node.capturing || node.index === undefined) {
          yield result;
          continue;
        }
        const captures = result.captures.slice();
        captures[node.index - 1] = { start: Math.min(state.position, result.position), end: Math.max(state.position, result.position) };
        yield { position: result.position, captures };
      }
      return;
    case "quantifier":
      yield* matchQuantifier(node, state, context);
  }
}

function* matchQuantifier(
  node: Extract<RegexNode, { type: "quantifier" }>,
  state: MatchState,
  context: MatchContext
): Generator<MatchState> {
  // Repetition depth follows input length, so store backtracking continuations
  // explicitly instead of consuming one host call frame per repetition.
  const pending: {
    state: MatchState; count: number; entered: boolean; iterator?: Generator<MatchState>
  }[] = [{ state, count: 0, entered: false }];
  while (pending.length) {
    const frame = pending[pending.length - 1];
    if (!frame.entered) {
      charge(context);
      frame.entered = true;
      if (!node.greedy && frame.count >= node.min) yield frame.state;
      if (node.max === undefined || frame.count < node.max) {
        frame.iterator = matchNode(node.body, clearCaptures(node.body, frame.state), context);
      }
    }
    const next = frame.iterator?.next();
    if (next && !next.done) {
      const result = next.value;
      if (result.position === frame.state.position) {
        if (frame.count >= node.min) continue;
        if (frame.count + 1 >= node.min) { yield result; continue; }
      }
      pending.push({ state: result, count: frame.count + 1, entered: false });
    } else {
      pending.pop();
      if (node.greedy && frame.count >= node.min) yield frame.state;
    }
  }
}

function matchesAnchor(kind: "start" | "end", position: number, context: MatchContext): boolean {
  if (kind === "start") {
    return (
      position === 0 ||
      (context.flags.multiline && position > 0 && isLineTerminator(context.input[position - 1]))
    );
  }

  return (
    position === context.input.length ||
    (context.flags.multiline &&
      position < context.input.length &&
      isLineTerminator(context.input[position]))
  );
}

function matchesCharacterClass(
  character: string,
  items: CharacterClassItem[],
  negated: boolean,
  context: MatchContext
): boolean {
  const matched = items.some((item) => {
    if (context.flags.unicode) charge(context);
    return matchesCharacterClassItem(character, item, context.flags.ignoreCase, context.flags.unicode);
  });
  return negated ? !matched : matched;
}

function matchesCharacterClassItem(
  character: string,
  item: CharacterClassItem,
  ignoreCase: boolean,
  unicode: boolean,
  unicodeSets = false
): boolean {
  if (item.type === "strings" || item.type === "set") return false;
  if (unicode) {
    if (unicodeSets && ignoreCase && item.type === "property") {
      // Fold the positive property before taking its complement. Some hosts'
      // v-mode property classifiers do not yet fold the input into the set.
      const matched = new RegExp(`^\\p{${item.value}}$`, "iu").test(character);
      return item.negated ? !matched : matched;
    }
    // Generated atoms only: the host classifies one code point, never executes a guest pattern.
    const hex = (value: string) => `\\u{${value.codePointAt(0)!.toString(16)}}`;
    let atom: string;
    if (item.type === "character") atom = hex(item.value);
    else if (item.type === "range") atom = `[${hex(item.from)}-${hex(item.to)}]`;
    else if (item.type === "property") atom = `\\${item.negated ? "P" : "p"}{${item.value}}`;
    else {
      const kind = item.kind === "digit" ? "d" : item.kind === "word" ? "w" : "s";
      atom = `\\${item.negated ? kind.toUpperCase() : kind}`;
    }
    return new RegExp(`^(?:${atom})$`, (ignoreCase ? "i" : "") + (unicodeSets ? "v" : "u")).test(character);
  }
  if (item.type === "property") return false;
  if (item.type === "character") {
    return charactersEqual(character, item.value, ignoreCase);
  }
  if (item.type === "range") {
    const candidate = character.charCodeAt(0);
    const from = item.from.charCodeAt(0);
    const to = item.to.charCodeAt(0);
    if (candidate >= from && candidate <= to) {
      return true;
    }
    if (!ignoreCase) {
      return false;
    }

    // Folding endpoints does not preserve range membership. Classify one UTF-16
    // code unit using generated hex endpoints, never a guest pattern.
    return new RegExp(`^[\\u${from.toString(16).padStart(4, "0")}-\\u${to.toString(16).padStart(4, "0")}]$`, "i")
      .test(character);
  }

  const matched =
    item.kind === "digit"
      ? isDigit(character)
      : item.kind === "word"
        ? isWordCharacter(character)
        : isSpaceCharacter(character);
  return item.negated ? !matched : matched;
}

function matchUnicodeSet(set: CharacterSet, position: number, context: MatchContext): Set<number> {
  charge(context);
  let lengths = new Set<number>();
  for (let index = 0; index < set.items.length; index++) {
    const next = matchUnicodeSetItem(set.items[index], position, context);
    if (index === 0) lengths = next;
    else if (set.operation === undefined) {
      for (const length of next) { charge(context); lengths.add(length); }
    } else {
      for (const length of lengths) {
        charge(context);
        if (set.operation === "intersection" ? !next.has(length) : next.has(length)) lengths.delete(length);
      }
    }
  }
  if (set.negated) {
    const character = readCharacter(context.input, position, context.direction, true);
    return new Set(character !== undefined && !lengths.has(character.length) ? [character.length] : []);
  }
  return lengths;
}

function matchUnicodeSetItem(item: CharacterClassItem, position: number, context: MatchContext): Set<number> {
  charge(context);
  if (item.type === "set") return matchUnicodeSet(item.value, position, context);
  const lengths = new Set<number>();
  if (item.type === "strings") {
    for (const value of item.values) {
      charge(context);
      let reference = context.direction === 1 ? 0 : value.length;
      let cursor = position;
      const end = context.direction === 1 ? value.length : 0;
      while (reference !== end) {
        charge(context);
        const expected = readCharacter(value, reference, context.direction, true)!;
        const actual = readCharacter(context.input, cursor, context.direction, true);
        if (!charactersEqual(actual, expected, context.flags.ignoreCase, true)) break;
        reference += context.direction * expected.length;
        cursor += context.direction * actual!.length;
      }
      if (reference === end) lengths.add(Math.abs(cursor - position));
    }
    return lengths;
  }
  if (item.type === "property" && item.strings) {
    // A validated property atom denotes a finite Unicode string set. The host
    // finds its longest member only; guest alternation/backtracking stays here.
    const atom = `\\p{${item.value}}`;
    const flags = (context.flags.ignoreCase ? "i" : "") + "v";
    const matcher = new RegExp(context.direction === 1 ? atom : `(?<=(${atom}))`, flags + "y");
    matcher.lastIndex = position;
    const match = matcher.exec(context.input);
    if (match === null) return lengths;
    const longest = context.direction === 1 ? match[0] : match[1];
    const member = new RegExp(`^(?:${atom})$`, flags);
    let consumed = 0;
    while (consumed < longest.length) {
      charge(context);
      const cursor = context.direction === 1 ? consumed : longest.length - consumed;
      consumed += readCharacter(longest, cursor, context.direction, true)!.length;
      const candidate = context.direction === 1 ? longest.slice(0, consumed) : longest.slice(longest.length - consumed);
      if (member.test(candidate)) lengths.add(consumed);
    }
    return lengths;
  }
  const character = readCharacter(context.input, position, context.direction, true);
  if (character !== undefined && matchesCharacterClassItem(character, item, context.flags.ignoreCase, true, true))
    lengths.add(character.length);
  return lengths;
}

function toRegexMatch(input: string, start: number, state: MatchState, hasIndices: boolean, groups?: Record<string, number[]>): RegexMatch {
  const match: RegexMatch = {
    index: start,
    text: input.slice(start, state.position),
    captures: state.captures.map((capture) =>
      capture === undefined ? undefined : input.slice(capture.start, capture.end)
    )
  };
  if (hasIndices) {
    match.indices = [[start, state.position], ...state.captures.map((capture): [number, number] | undefined =>
      capture === undefined ? undefined : [capture.start, capture.end])];
  }
  if (groups !== undefined) {
    match.groups = Object.create(null) as Record<string, string | undefined>;
    if (hasIndices) match.indicesGroups = Object.create(null) as Record<string, [number, number] | undefined>;
    for (const [name, indices] of Object.entries(groups)) {
      const index = indices.find(index => state.captures[index - 1] !== undefined);
      match.groups[name] = index === undefined ? undefined : match.captures[index - 1];
      if (match.indicesGroups !== undefined) match.indicesGroups[name] = index === undefined ? undefined : match.indices![index];
    }
  }
  return match;
}

function cloneState(state: MatchState): MatchState {
  return { position: state.position, captures: state.captures.slice() };
}

function clearCaptures(node: RegexNode, state: MatchState): MatchState {
  const captures = state.captures.slice();
  clearNodeCaptures(node, captures);
  return { position: state.position, captures };
}

function clearNodeCaptures(node: RegexNode, captures: Capture[]): void {
  if (node.type === "group") {
    if (node.capturing && node.index !== undefined) {
      captures[node.index - 1] = undefined;
    }
    clearNodeCaptures(node.body, captures);
    return;
  }
  if (node.type === "sequence") {
    for (const element of node.elements) {
      clearNodeCaptures(element, captures);
    }
    return;
  }
  if (node.type === "alternation") {
    for (const alternative of node.alternatives) {
      clearNodeCaptures(alternative, captures);
    }
    return;
  }
  if (node.type === "quantifier" || node.type === "lookahead" || node.type === "lookbehind") {
    clearNodeCaptures(node.body, captures);
  }
}

function charge(context: MatchContext): void {
  context.budget?.visitNode();
}

export function normalizeLastIndex(lastIndex: number): number {
  if (Number.isNaN(lastIndex) || lastIndex <= 0) {
    return 0;
  }
  return Math.min(Math.floor(lastIndex), Number.MAX_SAFE_INTEGER);
}

function charactersEqual(left: string | undefined, right: string, ignoreCase: boolean, unicode = false): boolean {
  if (unicode && ignoreCase && left !== undefined)
    return new RegExp(`^\\u{${right.codePointAt(0)!.toString(16)}}$`, "iu").test(left);
  return left !== undefined && foldCharacter(left, ignoreCase) === foldCharacter(right, ignoreCase);
}

export function advanceStringIndex(input: string, index: number, unicode: boolean): number {
  return index + (unicode && (input.codePointAt(index) ?? 0) > 0xffff ? 2 : 1);
}

function readCharacter(input: string, position: number, direction: 1 | -1, unicode: boolean): string | undefined {
  let index = direction === 1 ? position : position - 1;
  if (index < 0 || index >= input.length) return undefined;
  if (unicode && direction === -1 && index > 0 &&
      input.charCodeAt(index) >= 0xdc00 && input.charCodeAt(index) <= 0xdfff &&
      input.charCodeAt(index - 1) >= 0xd800 && input.charCodeAt(index - 1) <= 0xdbff) index--;
  return unicode ? String.fromCodePoint(input.codePointAt(index)!) : input[index];
}

function foldCharacter(character: string, ignoreCase: boolean): string {
  if (!ignoreCase) {
    return character;
  }

  const folded = character.toUpperCase();
  if (folded.length !== 1) {
    return character;
  }
  if (character.charCodeAt(0) >= 0x80 && folded.charCodeAt(0) < 0x80) {
    return character;
  }
  return folded;
}

function isDigit(character: string): boolean {
  return character >= "0" && character <= "9";
}

function isWordCharacter(character: string): boolean {
  return (
    isDigit(character) ||
    (character >= "A" && character <= "Z") ||
    (character >= "a" && character <= "z") ||
    character === "_"
  );
}

function isSpaceCharacter(character: string): boolean {
  return (
    character === " " ||
    character === "\f" ||
    character === "\n" ||
    character === "\r" ||
    character === "\t" ||
    character === "\v" ||
    character === "\u00a0" ||
    character === "\u1680" ||
    (character >= "\u2000" && character <= "\u200a") ||
    character === "\u2028" ||
    character === "\u2029" ||
    character === "\u202f" ||
    character === "\u205f" ||
    character === "\u3000" ||
    character === "\ufeff"
  );
}

function isLineTerminator(character: string): boolean {
  return (
    character === "\n" || character === "\r" || character === "\u2028" || character === "\u2029"
  );
}
