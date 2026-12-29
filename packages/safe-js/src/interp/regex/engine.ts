import type { Budget } from "../budget.js";
import { measureSandboxData, reconcileCompiledValues } from "../values.js";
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
type MatchContext = { input: string; flags: RegexFlags; groups?: Record<string, number[]>; direction: 1 | -1; budget?: Budget; progress: RegexMatchProgress };

type MatchFrame = {
  node: RegexNode; state: MatchState; flags: RegexFlags; groups?: Record<string, number[]>; direction: 1 | -1;
  phase: number; index: number; done: boolean;
  child?: MatchFrame; continuation?: MatchFrame;
  pending?: Array<{state: MatchState; count: number | bigint; phase: number; child?: MatchFrame}>;
  position?: number; reference?: number; end?: number; capture?: Capture;
  lengths?: number[]; unicodeSet?: UnicodeSetProgress;
};
export type RegexMatchProgress = {
  phase: "start" | "match" | "done"; attempt: number; active: MatchFrame[];
  pattern?: RegexPattern; outcome?: {done: boolean; value?: MatchState}; match?: RegexMatch | null;
};

export function createRegexMatchProgress(): RegexMatchProgress {
  return {phase: "start", attempt: 0, active: []};
}

export function matchRegex(pattern: RegexPattern, input: string, lastIndex = 0, budget?: Budget, progress?: RegexMatchProgress): RegexMatch | null {
  const startIndex = pattern.flags.global || pattern.flags.sticky ? normalizeLastIndex(lastIndex) : 0;
  return matchRegexFrom(pattern, input, startIndex, budget, progress);
}

export function matchRegexFrom(
  pattern: RegexPattern, input: string, startIndex: number, budget?: Budget,
  progress = createRegexMatchProgress()
): RegexMatch | null {
  if (progress.phase === "done") return progress.match!;
  pattern = progress.pattern ??= pattern;
  const unicode = pattern.flags.unicode || pattern.flags.unicodeSets;
  if (progress.phase === "start") {
    if (unicode && startIndex > 0 && startIndex < input.length &&
      input.charCodeAt(startIndex) >= 0xdc00 && input.charCodeAt(startIndex) <= 0xdfff &&
      input.charCodeAt(startIndex - 1) >= 0xd800 && input.charCodeAt(startIndex - 1) <= 0xdbff) startIndex--;
    progress.attempt = startIndex; progress.phase = "match";
  }
  const machine = new RegexMatcher(input, budget, progress);
  if (budget?.limits.dataSize !== undefined) reconcileCompiledValues(budget, [input, progress]);
  while (progress.attempt <= input.length) {
    if (progress.active.length === 0 && progress.outcome === undefined) {
      budget?.visitNode();
      progress.active.push(machine.allocated({node: pattern.body, state: {position: progress.attempt, captures: new Array<Capture>(pattern.captureCount)},
        flags: pattern.flags, groups: pattern.groups, direction: 1, phase: 0, index: 0, done: false}));
    }
    while (progress.active.length > 0) {
      const frame = progress.active[progress.active.length - 1];
      machine.advance(frame);
      machine.checkData(frame);
    }
    if (progress.outcome?.done === false) {
      const match = toRegexMatch(input, progress.attempt, progress.outcome.value!, pattern.flags.hasIndices, pattern.groups);
      if (budget?.limits.dataSize !== undefined) reconcileCompiledValues(budget, [match]);
      progress.match = match;
      progress.phase = "done"; return progress.match;
    }
    if (pattern.flags.sticky) break;
    progress.attempt = advanceStringIndex(input, progress.attempt, unicode);
    delete progress.outcome;
  }
  if (budget?.limits.dataSize !== undefined) reconcileCompiledValues(budget, []);
  progress.phase = "done"; progress.match = null; return null;
}

class RegexMatcher {
  private readonly allocations: unknown[] = [];
  private growth = 0;
  constructor(private readonly input: string, private readonly budget: Budget | undefined, private readonly progress: RegexMatchProgress) {}

  allocated<T>(value: T): T {
    if (this.budget?.limits.dataSize !== undefined) this.allocations.push(value);
    return value;
  }

  checkData(frame: MatchFrame): void {
    const budget = this.budget, limit = budget?.limits.dataSize;
    if (budget === undefined || limit === undefined) return;
    // New subgraphs bound growth without walking older backtracking branches.
    // Include mutable frame fields and array slots; shared descendants may be
    // counted again here. Reconcile the actual graph before enforcing the limit.
    this.growth += measureSandboxData([...this.allocations, {...frame, node: undefined, state: undefined,
      flags: undefined, groups: undefined, child: undefined, continuation: undefined, pending: undefined, unicodeSet: undefined},
      {outcome: undefined}, [undefined, undefined]]);
    this.allocations.length = 0;
    if (budget.currentDataSize + this.growth > limit) {
      reconcileCompiledValues(budget, [this.input, this.progress]);
      this.growth = 0;
    }
  }

  private child(parent: MatchFrame, node: RegexNode, state = parent.state, index = 0,
    flags = parent.flags, direction = parent.direction): MatchFrame {
    return this.allocated({node, state, flags, groups: parent.groups, direction, phase: 0, index, done: false});
  }
  private next(frame: MatchFrame): void {
    if (frame.done) this.progress.outcome = this.allocated({done: true});
    else this.progress.active.push(frame);
  }
  private finish(frame: MatchFrame, value?: MatchState): void {
    if (value === undefined) frame.done = true;
    this.progress.active.pop();
    this.progress.outcome = this.allocated(value === undefined ? {done: true} : {done: false, value});
  }

  advance(frame: MatchFrame): void {
    if (frame.phase === 99) { this.finish(frame); return; }
    if (frame.phase === 0) { this.budget?.visitNode(); frame.phase = 1; }
    const node = frame.node, state = frame.state, flags = frame.flags;
    const context: MatchContext = {input: this.input, flags, direction: frame.direction, budget: this.budget, progress: this.progress};
    const unicode = flags.unicode || flags.unicodeSets;
    const character = readCharacter(this.input, state.position, frame.direction, unicode);
    const emit = (value: MatchState) => { frame.phase = 99; this.finish(frame, value); };
    switch (node.type) {
      case "empty": emit(state); return;
      case "literal":
        if (charactersEqual(character, node.value, flags.ignoreCase, unicode)) emit({...state, position: state.position + frame.direction * character!.length});
        else this.finish(frame);
        return;
      case "dot":
        if (character !== undefined && (flags.dotAll || !isLineTerminator(character))) emit({...state, position: state.position + frame.direction * character.length});
        else this.finish(frame);
        return;
      case "anchor":
        if (matchesAnchor(node.kind, state.position, context)) emit(state); else this.finish(frame);
        return;
      case "wordBoundary": {
        const previous = state.position > 0 && matchesCharacterClassItem(this.input[state.position - 1], {type: "kind", kind: "word", negated: false}, flags.ignoreCase, unicode);
        const next = state.position < this.input.length && matchesCharacterClassItem(this.input[state.position], {type: "kind", kind: "word", negated: false}, flags.ignoreCase, unicode);
        if ((previous !== next) !== node.negated) emit(state); else this.finish(frame);
        return;
      }
      case "backreference": case "namedBackreference": {
        if (frame.phase === 1) {
          if (node.type === "backreference") { frame.capture = state.captures[node.index - 1]; frame.phase = 2; }
          else {
            // The pattern's named-group table is installed on the matching frame.
            const indices = frame.groups?.[node.name] ?? [];
            if (frame.index < indices.length) {
              this.budget?.visitNode(); frame.capture = state.captures[indices[frame.index++] - 1];
              if (frame.capture === undefined) return;
            }
            frame.phase = 2;
          }
        }
        if (frame.phase === 2) {
          if (frame.capture === undefined) { emit(state); return; }
          frame.position = state.position;
          frame.reference = frame.direction === 1 ? frame.capture.start : frame.capture.end;
          frame.end = frame.direction === 1 ? frame.capture.end : frame.capture.start; frame.phase = 3;
        }
        if (frame.reference !== frame.end) {
          this.budget?.visitNode();
          const expected = readCharacter(this.input, frame.reference!, frame.direction, unicode)!;
          const actual = readCharacter(this.input, frame.position!, frame.direction, unicode);
          if (!charactersEqual(actual, expected, flags.ignoreCase, unicode)) { this.finish(frame); return; }
          frame.reference! += frame.direction * expected.length; frame.position! += frame.direction * actual!.length; return;
        }
        emit({...state, position: frame.position!}); return;
      }
      case "characterClass": {
        if (flags.unicodeSets) {
          if (frame.phase === 1) {
            frame.lengths = matchUnicodeSet(node, state.position, context, frame.unicodeSet ??= {frames: [setMatchFrame(node)]}).sort((a, b) => b - a);
            delete frame.unicodeSet; frame.phase = 2;
          }
          if (frame.index === frame.lengths!.length) { this.finish(frame); return; }
          this.budget?.visitNode();
          this.finish(frame, {...state, position: state.position + frame.direction * frame.lengths![frame.index++]}); return;
        }
        if (character === undefined) { this.finish(frame); return; }
        if (frame.index < node.items.length) {
          this.budget?.visitNode();
          const matched = matchesCharacterClassItem(character, node.items[frame.index++], flags.ignoreCase, flags.unicode);
          if (!matched) return;
          if (node.negated) this.finish(frame); else emit({...state, position: state.position + frame.direction * character.length});
          return;
        }
        if (node.negated) emit({...state, position: state.position + frame.direction * character.length}); else this.finish(frame);
        return;
      }
      case "sequence": {
        if (frame.phase === 1) {
          if (frame.index === node.elements.length) { emit(state); return; }
          const element = node.elements[frame.direction === 1 ? frame.index : node.elements.length - 1 - frame.index];
          frame.child = this.child(frame, element); frame.phase = 2;
        }
        if (frame.phase === 2) { frame.phase = 3; this.next(frame.child!); return; }
        if (frame.phase === 3) {
          const outcome = this.progress.outcome!;
          if (outcome.done) { this.finish(frame); return; }
          if (frame.index + 1 === node.elements.length) { frame.phase = 2; this.finish(frame, outcome.value!); return; }
          frame.continuation = this.child(frame, node, outcome.value!, frame.index + 1); frame.phase = 4;
        }
        if (frame.phase === 4) { frame.phase = 5; this.next(frame.continuation!); return; }
        const outcome = this.progress.outcome!;
        if (outcome.done) frame.phase = 2;
        else { frame.phase = 4; this.finish(frame, outcome.value!); }
        return;
      }
      case "alternation": {
        if (frame.phase === 1) {
          if (frame.index === node.alternatives.length) { this.finish(frame); return; }
          frame.child = this.child(frame, node.alternatives[frame.index], cloneState(state)); frame.phase = 2;
        }
        if (frame.phase === 2) { frame.phase = 3; this.next(frame.child!); return; }
        const outcome = this.progress.outcome!;
        if (outcome.done) { frame.index++; frame.phase = 1; }
        else { frame.phase = 2; this.finish(frame, outcome.value!); }
        return;
      }
      case "group": {
        if (frame.phase === 1) {
          frame.child = this.child(frame, node.body, cloneState(state), 0, node.modifiers === undefined ? flags : {...flags, ...node.modifiers});
          frame.phase = 2;
        }
        if (frame.phase === 2) { frame.phase = 3; this.next(frame.child!); return; }
        const outcome = this.progress.outcome!;
        if (outcome.done) { this.finish(frame); return; }
        const result = outcome.value!; frame.phase = 2;
        if (!node.capturing || node.index === undefined) { this.finish(frame, result); return; }
        const captures = result.captures.slice();
        captures[node.index - 1] = {start: Math.min(state.position, result.position), end: Math.max(state.position, result.position)};
        this.finish(frame, {position: result.position, captures}); return;
      }
      case "lookahead": case "lookbehind": {
        if (frame.phase === 1) {
          frame.child = this.child(frame, node.body, cloneState(state), 0, flags, node.type === "lookbehind" ? -1 : 1);
          frame.phase = 2; this.next(frame.child); return;
        }
        const outcome = this.progress.outcome!;
        if (node.negated) { if (outcome.done) emit(state); else this.finish(frame); }
        else if (outcome.done) this.finish(frame);
        else emit({position: state.position, captures: outcome.value!.captures});
        return;
      }
      case "quantifier": {
        frame.pending ??= this.allocated([{state, count: typeof node.min === "bigint" || typeof node.max === "bigint" ? 0n : 0, phase: 0}]);
        const current = frame.pending[frame.pending.length - 1];
        if (current === undefined) { this.finish(frame); return; }
        if (current.phase === 0) { this.budget?.visitNode(); current.phase = 1; }
        if (current.phase === 1) {
          current.phase = 2;
          if (!node.greedy && current.count >= node.min) { this.finish(frame, current.state); return; }
        }
        if (current.phase === 2) {
          if (node.max === undefined || current.count < node.max) {
            current.child = this.child(frame, node.body, clearCaptures(node.body, current.state)); current.phase = 3;
          } else current.phase = 5;
        }
        if (current.phase === 3) { current.phase = 4; this.next(current.child!); return; }
        if (current.phase === 4) {
          const outcome = this.progress.outcome!;
          if (outcome.done) current.phase = 5;
          else {
            current.phase = 3; const result = outcome.value!;
            const count = typeof current.count === "bigint" || current.count === Number.MAX_SAFE_INTEGER
              ? BigInt(current.count) + 1n : current.count + 1;
            if (result.position === current.state.position) {
              if (current.count >= node.min) return;
              if (count >= node.min) { this.finish(frame, result); return; }
            }
            frame.pending.push(this.allocated({state: result, count, phase: 0})); return;
          }
        }
        frame.pending.pop();
        if (node.greedy && current.count >= node.min) this.finish(frame, current.state);
        return;
      }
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

type MatchLengths = {values: number[]; members: Record<string, true>};
type SetMatchFrame = {
  kind: "set"; set: CharacterSet; phase: number; index: number; mergeIndex: number;
  lengths: MatchLengths; next?: MatchLengths; kept?: MatchLengths;
} | {
  kind: "item"; item: CharacterClassItem; phase: number; index: number; reference: number;
  cursor: number; end: number; consumed: number; longest?: string; lengths: MatchLengths;
};
type UnicodeSetProgress = {frames: SetMatchFrame[]; value?: MatchLengths};

function newMatchLengths(): MatchLengths { return {values: [], members: Object.create(null)}; }
function addMatchLength(lengths: MatchLengths, value: number): void {
  if (lengths.members[value]) return;
  lengths.members[value] = true; lengths.values.push(value);
}
function setMatchFrame(set: CharacterSet): SetMatchFrame {
  return {kind: "set", set, phase: 0, index: 0, mergeIndex: 0, lengths: newMatchLengths()};
}

function matchUnicodeSet(set: CharacterSet, position: number, context: MatchContext,
  progress: UnicodeSetProgress = {frames: [setMatchFrame(set)]}): number[] {
  const finish = (value: MatchLengths) => { progress.frames.pop(); progress.value = value; };
  while (progress.frames.length > 0) {
    const frame = progress.frames[progress.frames.length - 1];
    if (frame.phase === 0) { charge(context); frame.phase = 1; }
    if (frame.kind === "set") {
      if (frame.phase === 1) {
        if (frame.index === frame.set.items.length) {
          if (frame.set.negated) {
            const character = readCharacter(context.input, position, context.direction, true), lengths = newMatchLengths();
            if (character !== undefined && !frame.lengths.members[character.length]) addMatchLength(lengths, character.length);
            finish(lengths);
          } else finish(frame.lengths);
          continue;
        }
        frame.phase = 2;
        progress.frames.push({kind: "item", item: frame.set.items[frame.index], phase: 0, index: 0,
          reference: 0, cursor: position, end: 0, consumed: 0, lengths: newMatchLengths()});
        continue;
      }
      if (frame.phase === 2) {
        frame.next = progress.value!;
        if (frame.index === 0) { frame.lengths = frame.next; frame.index++; frame.phase = 1; continue; }
        frame.mergeIndex = 0;
        if (frame.set.operation !== undefined) frame.kept = newMatchLengths();
        frame.phase = 3;
      }
      const values = frame.set.operation === undefined ? frame.next!.values : frame.lengths.values;
      if (frame.mergeIndex < values.length) {
        charge(context);
        const length = values[frame.mergeIndex++];
        if (frame.set.operation === undefined) addMatchLength(frame.lengths, length);
        else if (frame.set.operation === "intersection" ? frame.next!.members[length] : !frame.next!.members[length]) addMatchLength(frame.kept!, length);
        continue;
      }
      if (frame.kept !== undefined) { frame.lengths = frame.kept; delete frame.kept; }
      delete frame.next; frame.index++; frame.phase = 1; continue;
    }
    const item = frame.item;
    if (frame.phase === 1) {
      if (item.type === "set") { frame.phase = 2; progress.frames.push(setMatchFrame(item.value)); continue; }
      if (item.type === "strings") { frame.phase = 3; continue; }
      if (item.type === "property" && item.strings) {
        const atom = `\\p{${item.value}}`, flags = (context.flags.ignoreCase ? "i" : "") + "v";
        const matcher = new RegExp(context.direction === 1 ? atom : `(?<=(${atom}))`, flags + "y");
        matcher.lastIndex = position;
        const match = matcher.exec(context.input);
        if (match === null) { finish(frame.lengths); continue; }
        frame.longest = context.direction === 1 ? match[0] : match[1]; frame.phase = 5; continue;
      }
      const character = readCharacter(context.input, position, context.direction, true);
      if (character !== undefined && matchesCharacterClassItem(character, item, context.flags.ignoreCase, true, true)) addMatchLength(frame.lengths, character.length);
      finish(frame.lengths); continue;
    }
    if (frame.phase === 2) { finish(progress.value!); continue; }
    if (item.type === "strings") {
      if (frame.phase === 3) {
        if (frame.index === item.values.length) { finish(frame.lengths); continue; }
        charge(context);
        frame.reference = context.direction === 1 ? 0 : item.values[frame.index].length;
        frame.cursor = position; frame.end = context.direction === 1 ? item.values[frame.index].length : 0; frame.phase = 4;
      }
      if (frame.reference !== frame.end) {
        charge(context);
        const expected = readCharacter(item.values[frame.index], frame.reference, context.direction, true)!;
        const actual = readCharacter(context.input, frame.cursor, context.direction, true);
        if (!charactersEqual(actual, expected, context.flags.ignoreCase, true)) { frame.index++; frame.phase = 3; continue; }
        frame.reference += context.direction * expected.length; frame.cursor += context.direction * actual!.length; continue;
      }
      addMatchLength(frame.lengths, Math.abs(frame.cursor - position)); frame.index++; frame.phase = 3; continue;
    }
    if (item.type !== "property") throw new TypeError("Invalid Unicode set continuation.");
    if (frame.consumed < frame.longest!.length) {
      charge(context);
      const longest = frame.longest!, cursor = context.direction === 1 ? frame.consumed : longest.length - frame.consumed;
      frame.consumed += readCharacter(longest, cursor, context.direction, true)!.length;
      const candidate = context.direction === 1 ? longest.slice(0, frame.consumed) : longest.slice(longest.length - frame.consumed);
      if (new RegExp(`^(?:\\p{${item.value}})$`, (context.flags.ignoreCase ? "i" : "") + "v").test(candidate)) addMatchLength(frame.lengths, frame.consumed);
      continue;
    }
    finish(frame.lengths);
  }
  return progress.value!.values;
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
  if (context.budget?.limits.dataSize !== undefined) reconcileCompiledValues(context.budget, [context.input, context.progress]);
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
