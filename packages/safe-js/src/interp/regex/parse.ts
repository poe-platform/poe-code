import { RegexCompileGuard, type RegexCompileProgress, type CompileScope } from "./compile-guard.js";
import {isFatalSandboxError, resumableBudgetErrors} from "../budget.js";

const groupNameStart = /^[$_\p{ID_Start}]$/u;
const groupNamePart = /^[$\u200c\u200d\p{ID_Continue}]$/u;

export type RegexFlags = {
  hasIndices: boolean;
  global: boolean;
  sticky: boolean;
  unicode: boolean;
  unicodeSets: boolean;
  ignoreCase: boolean;
  multiline: boolean;
  dotAll: boolean;
};

export type CharacterKind = "digit" | "word" | "space";
type RegexModifiers = Partial<Pick<RegexFlags, "ignoreCase" | "multiline" | "dotAll">>;

export type CharacterClassItem =
  | { type: "character"; value: string }
  | { type: "range"; from: string; to: string }
  | { type: "kind"; kind: CharacterKind; negated: boolean }
  | { type: "property"; value: string; negated: boolean; strings?: boolean }
  | { type: "strings"; values: string[] }
  | { type: "set"; value: CharacterSet };

export type CharacterSet = {
  negated: boolean;
  items: CharacterClassItem[];
  operation?: "intersection" | "subtraction";
  strings?: boolean;
};

export type RegexNode =
  | { type: "empty" }
  | { type: "literal"; value: string }
  | { type: "backreference"; index: number }
  | { type: "namedBackreference"; name: string }
  | { type: "dot" }
  | { type: "anchor"; kind: "start" | "end" }
  | { type: "wordBoundary"; negated: boolean }
  | ({ type: "characterClass" } & CharacterSet)
  | { type: "sequence"; elements: RegexNode[] }
  | { type: "alternation"; alternatives: RegexNode[] }
  | { type: "group"; capturing: boolean; index?: number; name?: string; modifiers?: RegexModifiers; body: RegexNode }
  | { type: "lookahead"; negated: boolean; body: RegexNode }
  | { type: "lookbehind"; negated: boolean; body: RegexNode }
  | { type: "quantifier"; body: RegexNode; min: number | bigint; max?: number | bigint; greedy: boolean };

export type RegexPattern = {
  source: string;
  flags: RegexFlags;
  captureCount: number;
  body: RegexNode;
  groups?: Record<string, number[]>;
};

type Quantifier = { min: number | bigint; max?: number | bigint };
type ParseValue = RegexModifiers | RegexNode | CharacterClassItem | CharacterSet | Quantifier | string | number | bigint | string[] | undefined;
type ParseFrame = { step: number } & (
  | { kind: "pattern"; flagIndex: number; body?: RegexNode }
  | { kind: "alternation"; alternatives: RegexNode[] }
  | { kind: "sequence"; elements: RegexNode[] }
  | { kind: "quantified"; start: number; body?: RegexNode; quantifier?: Quantifier }
  | { kind: "atom" }
  | { kind: "group"; start: number; capturing: boolean; lookbehind: boolean; negated?: boolean; name?: string; modifiers?: RegexModifiers; index?: number }
  | { kind: "modifiers"; start: number; enabled: boolean; modifiers: RegexModifiers }
  | { kind: "class"; start: number; negated: boolean; items: CharacterClassItem[]; left?: CharacterClassItem; rangePosition?: number }
  | { kind: "classItem"; start: number; escapeStart?: number }
  | { kind: "set"; start: number; negated: boolean; items: CharacterClassItem[]; item?: CharacterClassItem; operation?: CharacterSet["operation"]; index: number; stringIndex: number; itemStrings: boolean; strings: boolean }
  | { kind: "setItem"; start: number; values: string[]; value: string }
  | { kind: "setCharacter"; start: number }
  | { kind: "escape"; start: number; inClass: boolean; escaped: string; end: number; index: number; begin: number; value: string }
  | { kind: "hex"; length: number; name: string; start: number; identity?: string }
  | { kind: "captures"; index: number; count: number; escaped: boolean; characterClass: boolean }
  | { kind: "name"; start: number; value: string; character: string; begin: number; index: number }
  | { kind: "validate"; node: RegexNode; children: RegexNode[]; index: number; names: string[]; seen: Record<string, boolean>; childNames: string[]; nameIndex: number }
  | { kind: "quantifier"; start: number; min?: number | bigint; max?: number | bigint }
  | { kind: "decimal"; start: number }
);

// The same grammar frames run normally and after restoration. No parser call
// stack or partially charged scan is needed from the previous execution.
export type RegexParseState = {
  position: number;
  captureCount: number;
  totalCaptureCount?: number;
  hasNamedCaptures: boolean;
  namedGroups: Record<string, number[]>;
  flags: RegexFlags;
  frames: ParseFrame[];
  value?: ParseValue;
  progress: RegexCompileProgress;
};

export function createRegexParseState(): RegexParseState {
  return {
    position: 0, captureCount: 0, hasNamedCaptures: false, namedGroups: Object.create(null),
    flags: {hasIndices: false, global: false, sticky: false, unicode: false, unicodeSets: false,
      ignoreCase: false, multiline: false, dotAll: false},
    frames: [{kind: "pattern", step: 0, flagIndex: 0}], progress: {allocations: 0, depth: 0, work: 0}
  };
}

export function parseRegex(
  source: string,
  flags = "",
  compilation?: CompileScope,
  valueUnits = 0,
  state?: RegexParseState,
  admittedSource = compilation?.admittedSource ?? false
): RegexPattern {
  const resumable = state !== undefined;
  state ??= createRegexParseState();
  const guard = new RegexCompileGuard(compilation, state.progress, undefined, admittedSource);
  try {
    guard.checkLength(source.length);
    guard.checkLength(flags.length, true);
    guard.allocate(0);
    const parser = new RegexParser(source, flags, guard, state, valueUnits);
    while (state.frames.length > 0) {
      guard.drain();
      const frame = state.frames[state.frames.length - 1];
      // Retention can fail too; keep the completed root until its charge succeeds.
      if (frame.kind === "pattern" && frame.step === 4) {state.value = frame.body; break;}
      parser.advance(frame);
    }
    guard.drain();
    const pattern: RegexPattern = {source, flags: state.flags, captureCount: state.captureCount, body: state.value as RegexNode};
    if (Object.keys(state.namedGroups).length > 0) pattern.groups = state.namedGroups;
    guard.retain(pattern, valueUnits);
    state.frames.length = 0;
    return pattern;
  } catch (error) {
    if (resumable && isFatalSandboxError(error) &&
        (error.budget === "dataSize" || error.budget === "arrayLength" || error.budget === "stringLength")) resumableBudgetErrors.add(error);
    throw error;
  } finally {
    guard.close();
  }
}

class RegexParser {
  constructor(
    private readonly source: string,
    private readonly flagText: string,
    private readonly guard: RegexCompileGuard,
    private readonly state: RegexParseState,
    private readonly valueUnits: number
  ) {}

  private get position(): number { return this.state.position; }
  private set position(next: number) {
    this.guard.work(Math.max(0, next - this.state.position));
    this.state.position = next;
  }
  private get unicode(): boolean { return this.state.flags.unicode || this.state.flags.unicodeSets; }
  private get unicodeSets(): boolean { return this.state.flags.unicodeSets; }
  private finish(value?: ParseValue): void { this.state.value = value; this.state.frames.pop(); }
  private push(frame: ParseFrame): void { this.state.frames.push(frame); }
  private alternation(): void { this.push({kind: "alternation", step: 0, alternatives: []}); }
  private sequence(): void { this.push({kind: "sequence", step: 0, elements: []}); }
  private quantifier(): void { this.push({kind: "quantifier", step: 0, start: this.position}); }
  private escape(inClass: boolean, start: number): void {
    this.push({kind: "escape", step: 0, start, inClass, escaped: "", end: 0, index: 0, begin: 0, value: ""});
  }
  private name(start: number): void { this.push({kind: "name", step: 0, start, value: "", character: "", begin: 0, index: 0}); }
  private hex(length: number, name: string, start: number, identity?: string): void {
    this.push({kind: "hex", step: 0, length, name, start, ...(identity === undefined ? {} : {identity})});
  }
  private set(start: number): void {
    this.push({kind: "set", step: 0, start, negated: false, items: [], index: 0, stringIndex: 0, itemStrings: false, strings: false});
  }
  private validate(node: RegexNode): void {
    this.push({kind: "validate", step: 0, node, children: [], index: 0, names: [], seen: Object.create(null), childNames: [], nameIndex: 0});
  }

  advance(frame: ParseFrame): void {
    switch (frame.kind) {
      case "pattern": {
        if (frame.step === 0) {
          this.guard.allocate(15 + this.valueUnits); frame.step = 1; return;
        }
        if (frame.step === 1) {
          if (frame.flagIndex < this.flagText.length) {
            this.guard.work(1);
            const flag = this.flagText[frame.flagIndex];
            const name = flagNames[flag];
            if (name === undefined) throw new SyntaxError(`Unsupported regex flag '${flag}' at position ${frame.flagIndex}`);
            if (this.state.flags[name]) throw new SyntaxError(`Duplicate regex flag '${flag}' at position ${frame.flagIndex}`);
            this.state.flags[name] = true; frame.flagIndex++; return;
          }
          if (this.state.flags.unicode && this.unicodeSets) throw new SyntaxError("Unicode flags u and v cannot be combined");
          frame.step = 2; this.alternation(); return;
        }
        if (frame.step === 2) {
          frame.body = this.state.value as RegexNode;
          if (!this.atEnd()) {
            if (this.peek() === ")") this.fail("Unmatched closing parenthesis");
            this.fail(`Unexpected character '${this.peek()}'`);
          }
          frame.step = 3;
          if (this.unicode || Object.keys(this.state.namedGroups).length > 0) this.validate(frame.body);
          return;
        }
        this.guard.allocate(5 + this.source.length); frame.step = 4; return;
      }
      case "alternation": {
        if (frame.step === 0) {
          this.guard.array(1, 2); frame.step = 1; this.sequence(); return;
        }
        if (this.peek() === "|") {
          this.guard.array(frame.alternatives.length + 2);
          frame.alternatives.push(this.state.value as RegexNode);
          this.position++; this.sequence(); return;
        }
        if (frame.alternatives.length > 0) this.guard.allocate(3);
        frame.alternatives.push(this.state.value as RegexNode);
        if (frame.alternatives.length === 1) this.finish(frame.alternatives[0]);
        else this.finish({type: "alternation", alternatives: frame.alternatives});
        return;
      }
      case "sequence": {
        if (frame.step === 0) { this.guard.allocate(1); frame.step = 1; }
        else if (frame.step === 2) { frame.elements.push(this.state.value as RegexNode); frame.step = 1; }
        if (!this.atEnd() && this.peek() !== ")" && this.peek() !== "|") {
          this.guard.array(frame.elements.length + 1); frame.step = 2;
          this.push({kind: "quantified", step: 0, start: this.position}); return;
        }
        if (frame.elements.length === 0) { this.guard.allocate(2); this.finish({type: "empty"}); }
        else if (frame.elements.length === 1) this.finish(frame.elements[0]);
        else { this.guard.allocate(3); this.finish({type: "sequence", elements: frame.elements}); }
        return;
      }
      case "quantified": {
        if (frame.step === 0) {
          const current = this.peek();
          if (current === "*" || current === "+" || current === "?" || (current === "{" && this.unicode))
            this.fail("Nothing to repeat", frame.start);
          frame.step = 2;
          if (current === "{") { frame.step = 1; this.quantifier(); return; }
        }
        if (frame.step === 1) {
          this.position = frame.start;
          if (this.state.value !== undefined) this.fail("Nothing to repeat", frame.start);
          frame.step = 2;
        }
        if (frame.step === 2) { frame.step = 3; this.push({kind: "atom", step: 0}); return; }
        if (frame.step === 3) { frame.body = this.state.value as RegexNode; frame.step = 4; this.quantifier(); return; }
        const body = frame.body!, quantifier = this.state.value as Quantifier | undefined;
        if (quantifier === undefined) { this.finish(body); return; }
        if (body.type === "anchor" || body.type === "wordBoundary" || body.type === "lookbehind" ||
          (this.unicode && body.type === "lookahead")) this.fail("Invalid quantifier target", frame.start);
        const greedy = this.peek() !== "?";
        this.guard.allocate(Object.hasOwn(quantifier, "max") ? 6 : 5);
        if (!greedy) this.position++;
        this.finish({type: "quantifier", body, ...quantifier, greedy}); return;
      }
      case "atom": {
        if (frame.step === 1) { this.finish(this.state.value); return; }
        const character = this.unicode && !this.atEnd() ? String.fromCodePoint(this.source.codePointAt(this.position)!) : this.peek();
        switch (character) {
          case ".": this.guard.allocate(2); this.position++; this.finish({type: "dot"}); return;
          case "^": case "$": this.guard.allocate(3); this.position++; this.finish({type: "anchor", kind: character === "^" ? "start" : "end"}); return;
          case "(": this.position++; frame.step = 1; this.push({kind: "group", step: 0, start: this.position - 1, capturing: true, lookbehind: false}); return;
          case "[": this.position++; frame.step = 1; this.push({kind: "class", step: 0, start: this.position - 1, negated: false, items: []}); return;
          case "\\": this.position++; frame.step = 1; this.escape(false, this.position - 1); return;
          default:
            if (this.unicode && (character === "]" || character === "}")) this.fail("Invalid Unicode pattern character", this.position + character.length);
            this.guard.allocate(3 + character.length); this.position += character.length; this.finish({type: "literal", value: character}); return;
        }
      }
      case "group": {
        if (frame.step === 0) {
          if (this.peek() === "?") {
            this.guard.allocate(Math.min(3, this.source.length - this.position));
            this.guard.work(Math.min(3, this.source.length - this.position));
            const extension = this.source.slice(this.position, this.position + 3);
            if (extension.startsWith("?:")) { frame.capturing = false; this.position += 2; }
            else if (extension.startsWith("?=") || extension.startsWith("?!")) {
              frame.capturing = false; frame.negated = extension.startsWith("?!"); this.position += 2;
            } else if (extension.startsWith("?<=") || extension.startsWith("?<!")) {
              frame.capturing = false; frame.negated = extension.startsWith("?<!"); frame.lookbehind = true; this.position += 3;
            } else if (extension.startsWith("?<")) {
              this.position += 2; frame.step = 1; this.name(frame.start); return;
            } else if ("ims-".includes(extension[1] ?? "") && extension.length > 1) {
              frame.capturing = false; this.position++; frame.step = 2;
              this.push({kind: "modifiers", step: 0, start: frame.start, enabled: true, modifiers: {}}); return;
            } else this.fail("Unsupported group construct", frame.start);
          }
          frame.step = 3;
          return;
        }
        if (frame.step === 1) { frame.name = this.state.value as string; frame.step = 3; }
        if (frame.step === 2) { frame.modifiers = this.state.value as RegexModifiers; frame.step = 3; }
        if (frame.step === 3) {
          const units = (frame.capturing ? 1 : 0) + (frame.name === undefined ? 0 : frame.name.length + 3);
          if (frame.name === undefined) this.guard.allocate(units);
          else this.guard.array((this.state.namedGroups[frame.name]?.length ?? 0) + 1, units);
          if (frame.capturing) frame.index = ++this.state.captureCount;
          if (frame.name !== undefined) {
            const indices = this.state.namedGroups[frame.name] ??= [];
            indices.push(frame.index!);
          }
          this.guard.enterGroup(); frame.step = 4; this.alternation(); return;
        }
        const body = this.state.value as RegexNode;
        if (this.peek() !== ")") this.fail("Unterminated group", frame.start);
        this.guard.allocate(frame.negated !== undefined ? 4 : 5);
        this.guard.leaveGroup();
        this.position++;
        if (frame.negated !== undefined) {
          this.finish({type: frame.lookbehind ? "lookbehind" : "lookahead", negated: frame.negated, body});
        } else {
          this.finish({type: "group", capturing: frame.capturing, index: frame.index, body,
            ...(frame.name === undefined ? {} : {name: frame.name}), ...(frame.modifiers === undefined ? {} : {modifiers: frame.modifiers})});
        }
        return;
      }
      case "modifiers": {
        if (frame.step === 0) { this.guard.allocate(2); frame.step = 1; }
        if (!this.atEnd() && this.peek() !== ":") {
          const flag = this.peek();
          if (flag === "-" && frame.enabled) { this.position++; frame.enabled = false; return; }
          const name = flag === "i" ? "ignoreCase" : flag === "m" ? "multiline" : flag === "s" ? "dotAll" : undefined;
          if (name === undefined || Object.hasOwn(frame.modifiers, name)) this.fail("Invalid regex modifiers", frame.start);
          this.guard.allocate(1); this.position++; frame.modifiers[name] = frame.enabled; return;
        }
        if (this.take() !== ":" || Object.keys(frame.modifiers).length === 0) this.fail("Invalid regex modifiers", frame.start);
        this.finish(frame.modifiers as ParseValue); return;
      }
      case "class": {
        if (frame.step === 5) { this.finish({type: "characterClass", ...this.state.value as CharacterSet}); return; }
        if (frame.step === 0) {
          if (this.unicodeSets) { frame.step = 5; this.set(frame.start); return; }
          this.guard.allocate(1);
          frame.negated = this.peek() === "^";
          if (frame.negated) this.position++;
          frame.step = 1;
        }
        if (frame.step === 1) {
          if (this.atEnd()) this.fail("Unterminated character class", frame.start);
          if (this.peek() === "]") {
            this.guard.allocate(4); this.position++; this.finish({type: "characterClass", negated: frame.negated, items: frame.items}); return;
          }
          this.guard.array(frame.items.length + 1); frame.step = 2;
          this.push({kind: "classItem", step: 0, start: frame.start}); return;
        }
        if (frame.step === 2) {
          frame.left = this.state.value as CharacterClassItem;
          if (this.peek() === "-" && this.source[this.position + 1] !== "]") {
            frame.rangePosition = this.position; this.position++; frame.step = 3;
            this.push({kind: "classItem", step: 0, start: frame.start}); return;
          }
          frame.items.push(frame.left); frame.step = 1; return;
        }
        const left = frame.left!, right = this.state.value as CharacterClassItem;
        if (left.type !== "character" || right.type !== "character") {
          if (this.unicode) this.fail("Character class ranges require literal endpoints", frame.rangePosition);
          this.guard.array(frame.items.length + 3, 5);
          frame.items.push(left, {type: "character", value: "-"}, right);
        } else {
          if (left.value.codePointAt(0)! > right.value.codePointAt(0)!) this.fail("Character class range is out of order", frame.rangePosition);
          this.guard.allocate(4 + left.value.length + right.value.length);
          frame.items.push({type: "range", from: left.value, to: right.value});
        }
        frame.step = 1; return;
      }
      case "classItem": {
        if (frame.step === 0) {
          if (this.atEnd()) this.fail("Unterminated character class", frame.start);
          if (this.peek() === "\\") {
            frame.escapeStart = this.position; this.position++; frame.step = 1; this.escape(true, frame.escapeStart); return;
          }
          this.guard.allocate(4); this.finish({type: "character", value: this.takeCharacter()}); return;
        }
        const escaped = this.state.value as RegexNode;
        if (escaped.type === "literal") { this.guard.allocate(3 + escaped.value.length); this.finish({type: "character", value: escaped.value}); return; }
        if (escaped.type === "characterClass" && escaped.items.length === 1) { this.finish(escaped.items[0]); return; }
        return this.fail("Unsupported character class escape", frame.escapeStart);
      }
      case "set": {
        if (frame.step === 0) {
          this.guard.allocate(5);
          this.guard.enterGroup(); frame.negated = this.peek() === "^";
          if (frame.negated) this.position++;
          frame.step = 1;
        }
        if (frame.step === 1) {
          if (!this.atEnd() && this.peek() !== "]") {
            this.guard.array(frame.items.length + 1); frame.step = 2;
            this.push({kind: "setItem", step: 0, start: frame.start, values: [], value: ""}); return;
          }
          if (this.take() !== "]") this.fail("Unterminated character set", frame.start);
          frame.step = 5; frame.strings = frame.operation === "intersection"; return;
        }
        if (frame.step === 2) {
          frame.item = this.state.value as CharacterClassItem;
          if (this.peek() === "-" && this.source[this.position + 1] !== "-") {
            this.position++; frame.step = 3;
            this.push({kind: "setItem", step: 0, start: frame.start, values: [], value: ""}); return;
          }
          frame.step = 4;
        }
        if (frame.step === 3) {
          const item = frame.item!, right = this.state.value as CharacterClassItem;
          if (item.type !== "character" || right.type !== "character") this.fail("Invalid set range", frame.start);
          if (item.value.codePointAt(0)! > right.value.codePointAt(0)!) this.fail("Set range is out of order", frame.start);
          this.guard.allocate(4 + item.value.length + right.value.length);
          frame.item = {type: "range", from: item.value, to: right.value}; frame.step = 4;
        }
        if (frame.step === 4) {
          const item = frame.item!;
          if (frame.operation !== undefined && item.type === "range") this.fail("Set operations require nested ranges", frame.start);
          const operator = this.source.slice(this.position, this.position + 2);
          if (operator === "&&" || operator === "--") {
            const next = operator === "&&" ? "intersection" : "subtraction";
            if ((frame.operation === undefined && (frame.items.length !== 0 || item.type === "range")) ||
              (frame.operation !== undefined && frame.operation !== next)) this.fail("Mixed set operations", frame.start);
            if (frame.operation === undefined) this.guard.allocate(1 + next.length);
            frame.operation = next; this.position += 2;
            if (this.peek() === "]" || this.atEnd()) this.fail("Missing set operand", frame.start);
          } else if (frame.operation !== undefined && this.peek() !== "]") this.fail("Missing set operator", frame.start);
          frame.items.push(item); frame.step = 1; return;
        }
        if (frame.index < frame.items.length && (frame.operation !== "subtraction" || frame.index === 0)) {
          const item = frame.items[frame.index];
          if (item.type === "strings" && !frame.itemStrings && frame.stringIndex < item.values.length) {
            this.guard.work(1);
            const value = item.values[frame.stringIndex++];
            frame.itemStrings = value.length !== ((value.codePointAt(0) ?? 0) > 0xffff ? 2 : 1);
            return;
          }
          const strings = item.type === "set" ? item.value.strings === true : item.type === "property" ? item.strings === true
            : item.type === "strings" && frame.itemStrings;
          this.guard.work(1);
          frame.strings = frame.operation === "intersection" ? frame.strings && strings : frame.strings || strings;
          frame.index++; frame.stringIndex = 0; frame.itemStrings = false; return;
        }
        if (frame.negated && frame.strings) this.fail("Cannot complement a set containing strings", frame.start);
        if (frame.strings) this.guard.allocate(1);
        this.guard.leaveGroup();
        this.finish({negated: frame.negated, items: frame.items, ...(frame.operation === undefined ? {} : {operation: frame.operation}),
          ...(frame.strings ? {strings: true} : {})}); return;
      }
      case "setItem": {
        if (frame.step === 0) {
          if (this.peek() === "[") { this.guard.allocate(3); this.position++; frame.step = 1; this.set(frame.start); return; }
          if (this.source.startsWith("\\q{", this.position)) { this.guard.allocate(4); this.position += 3; frame.step = 4; return; }
          if (this.peek() === "\\") { frame.step = 2; this.push({kind: "classItem", step: 0, start: frame.start}); return; }
          frame.step = 3; this.push({kind: "setCharacter", step: 0, start: frame.start}); return;
        }
        if (frame.step === 1) { this.finish({type: "set", value: this.state.value as CharacterSet}); return; }
        if (frame.step === 2) { this.finish(this.state.value); return; }
        if (frame.step === 3) {
          const value = this.state.value as string;
          this.guard.allocate(3 + value.length); this.finish({type: "character", value}); return;
        }
        if (frame.step === 5) {
          const item = this.state.value as string;
          this.guard.allocate(item.length); frame.value += item; frame.step = 4; return;
        }
        if (this.atEnd()) this.fail("Unterminated class string", frame.start);
        if (this.peek() === "|" || this.peek() === "}") {
          this.guard.array(frame.values.length + 1, 2);
          frame.values.push(frame.value); frame.value = "";
          if (this.take() === "}") this.finish({type: "strings", values: frame.values});
          return;
        }
        frame.step = 5; this.push({kind: "setCharacter", step: 0, start: frame.start}); return;
      }
      case "setCharacter": {
        if (frame.step === 1) {
          const node = this.state.value as RegexNode;
          if (node.type !== "literal") this.fail("Class strings require literal characters", frame.start);
          this.finish(node.value); return;
        }
        if (this.peek() === "\\") { this.position++; frame.step = 1; this.escape(true, frame.start); return; }
        const character = this.takeCharacter();
        if (!character || "()[]{}/-|".includes(character) || ("!#$%&*+,.:;<=>?@^`~".includes(character) && this.peek() === character))
          this.fail("Invalid character in Unicode set", frame.start);
        this.finish(character); return;
      }
      case "escape": {
        if (frame.step === 0) {
          if (this.atEnd()) this.fail("Trailing escape", frame.start);
          frame.escaped = this.take(); frame.step = 1;
          if (frame.escaped === "k" && this.state.totalCaptureCount === undefined) {
            this.push({kind: "captures", step: 0, index: 0, count: 0, escaped: false, characterClass: false}); return;
          }
        }
        const escaped = frame.escaped;
        if (frame.step === 1) {
          if (escaped === "k" && (this.unicode || this.state.hasNamedCaptures)) {
            if (frame.inClass || this.take() !== "<") this.fail("Invalid named backreference", frame.start);
            frame.step = 2; this.name(frame.start); return;
          }
          if (isDecimalDigit(escaped)) {
            if (!frame.inClass && escaped !== "0") {
              frame.end = this.position; frame.index = Number(escaped); frame.step = 3; return;
            }
            frame.step = 5;
          } else frame.step = 6;
        }
        if (frame.step === 2) {
          const name = this.state.value as string;
          this.guard.allocate(3 + name.length); this.finish({type: "namedBackreference", name}); return;
        }
        if (frame.step === 3) {
          if (isDecimalDigit(this.source[frame.end] ?? "")) {
            this.guard.work(1); frame.index = frame.index * 10 + Number(this.source[frame.end++]); return;
          }
          frame.step = 4;
          if (this.state.totalCaptureCount === undefined) {
            this.push({kind: "captures", step: 0, index: 0, count: 0, escaped: false, characterClass: false}); return;
          }
        }
        if (frame.step === 4) {
          if (frame.index <= this.state.totalCaptureCount!) {
            this.guard.allocate(3); this.position = frame.end; this.finish({type: "backreference", index: frame.index}); return;
          }
          frame.step = 5;
        }
        if (frame.step === 5) {
          if (this.unicode && (escaped !== "0" || isDecimalDigit(this.peek()))) this.fail("Invalid decimal escape", frame.start);
          this.guard.allocate(4);
          if (escaped === "8" || escaped === "9") { this.finish({type: "literal", value: escaped}); return; }
          let code = Number(escaped);
          const maximum = escaped <= "3" ? 3 : 2;
          for (let digits = 1; digits < maximum && this.peek() >= "0" && this.peek() <= "7"; digits++) code = code * 8 + Number(this.take());
          this.finish({type: "literal", value: String.fromCharCode(code)}); return;
        }
        if (frame.step === 6) {
          if (this.unicode && (escaped === "p" || escaped === "P")) {
            if (this.take() !== "{") this.fail("Invalid Unicode property escape", frame.start);
            frame.begin = this.position; frame.step = 7; return;
          }
          if (escaped === "x") {
            this.guard.allocate(4); frame.step = 9;
            this.hex(2, "hexadecimal", frame.start, this.unicode ? undefined : "x"); return;
          }
          if (escaped === "u") {
            this.guard.allocate(4);
            if (this.unicode && this.peek() === "{") { this.position++; frame.begin = this.position; frame.step = 10; return; }
            frame.step = 12; this.hex(4, "Unicode", frame.start, this.unicode ? undefined : "u"); return;
          }
          const kind = characterKinds[escaped];
          if (kind !== undefined) {
            this.guard.array(1, 25 + 9 + 1);
            this.finish({type: "characterClass", negated: false, items: [{type: "kind", ...kind}]}); return;
          }
          if (!frame.inClass && (escaped === "b" || escaped === "B")) {
            this.guard.allocate(25 + 3); this.finish({type: "wordBoundary", negated: escaped === "B"}); return;
          }
          if (escaped === "c") {
            const letter = this.peek(); this.guard.allocate(25 + 8 + 4);
            if ((letter >= "a" && letter <= "z") || (letter >= "A" && letter <= "Z") ||
              (!this.unicode && frame.inClass && (isDecimalDigit(letter) || letter === "_"))) {
              this.position++; this.finish({type: "literal", value: String.fromCharCode(letter.charCodeAt(0) % 32)}); return;
            }
            if (this.unicode) this.fail("Invalid control escape", frame.start);
            this.position--; this.finish({type: "literal", value: "\\"}); return;
          }
          if (this.unicode && controls[escaped] === undefined && !"^$\\.*+?()[]{}|/".includes(escaped) &&
            !(frame.inClass && (escaped === "-" || (this.unicodeSets && "!#$%&+,.:;<=>?@`~".includes(escaped)))))
            this.fail("Invalid identity escape", frame.start);
          this.guard.allocate(25 + 8 + 4); this.finish({type: "literal", value: controls[escaped] ?? escaped}); return;
        }
        if (frame.step === 7) {
          if (!this.atEnd() && this.peek() !== "}") {
            const character = this.take();
            if (!isDecimalDigit(character) && !(character >= "a" && character <= "z") &&
              !(character >= "A" && character <= "Z") && character !== "_" && character !== "=")
              this.fail("Invalid Unicode property escape", frame.start);
            return;
          }
          this.guard.allocate(this.position - frame.begin + 9); frame.step = 8; return;
        }
        if (frame.step === 8) {
          this.guard.array(1);
          const value = this.source.slice(frame.begin, this.position);
          if (this.take() !== "}") this.fail("Unterminated Unicode property escape", frame.start);
          try { new RegExp(`\\${escaped}{${value}}`, this.unicodeSets ? "v" : "u"); }
          catch { this.fail("Unknown Unicode property", frame.start); }
          let strings = false;
          if (this.unicodeSets) { try { new RegExp(`\\p{${value}}`, "u"); } catch { strings = true; } }
          this.finish({type: "characterClass", negated: false, items: [{type: "property", value, negated: escaped === "P", ...(strings ? {strings: true} : {})}]}); return;
        }
        if (frame.step === 9) { this.finish({type: "literal", value: this.state.value as string}); return; }
        if (frame.step === 10) {
          if (!this.atEnd() && this.peek() !== "}") { this.position++; return; }
          this.guard.allocate(this.position - frame.begin); frame.step = 11; return;
        }
        if (frame.step === 11) {
          const digits = this.source.slice(frame.begin, this.position), point = Number.parseInt(digits, 16);
          if (this.take() !== "}" || digits.length === 0 || !allHexDigits(digits) || point > 0x10ffff) this.fail("Invalid Unicode escape", frame.start);
          this.finish({type: "literal", value: String.fromCodePoint(point)}); return;
        }
        const value = this.state.value as string;
        if (this.unicode && value.charCodeAt(0) >= 0xd800 && value.charCodeAt(0) <= 0xdbff && this.source.startsWith("\\u", this.position)) {
          const digits = this.source.slice(this.position + 2, this.position + 6), point = Number.parseInt(digits, 16);
          this.guard.allocate(digits.length); this.guard.work(digits.length);
          if (digits.length === 4 && allHexDigits(digits) && point >= 0xdc00 && point <= 0xdfff) {
            this.position += 6; this.finish({type: "literal", value: value + String.fromCharCode(point)}); return;
          }
        }
        this.finish({type: "literal", value}); return;
      }
      case "hex": {
        if (frame.step === 0) {
          const length = Math.min(frame.length, this.source.length - this.position);
          this.guard.allocate(length); this.guard.work(length); frame.step = 1; return;
        }
        const end = this.position + frame.length, digits = this.source.slice(this.position, end);
        if (digits.length !== frame.length || !allHexDigits(digits)) {
          if (frame.identity !== undefined) { this.finish(frame.identity); return; }
          this.fail(`Invalid ${frame.name} escape`, frame.start);
        }
        this.position = end; this.finish(String.fromCharCode(Number.parseInt(digits, 16))); return;
      }
      case "captures": {
        if (frame.index < this.source.length) {
          this.guard.work(1);
          const character = this.source[frame.index];
          if (frame.escaped) frame.escaped = false;
          else if (character === "\\") frame.escaped = true;
          else if (character === "[") frame.characterClass = true;
          else if (character === "]") frame.characterClass = false;
          else if (!frame.characterClass && character === "(") {
            const named = this.source[frame.index + 1] === "?" && this.source[frame.index + 2] === "<" &&
              this.source[frame.index + 3] !== "=" && this.source[frame.index + 3] !== "!";
            if (named) this.state.hasNamedCaptures = true;
            if (named || this.source[frame.index + 1] !== "?") frame.count++;
          }
          frame.index++; return;
        }
        this.state.totalCaptureCount = frame.count; this.finish(frame.count); return;
      }
      case "name": {
        if (frame.step === 0) {
          if (this.atEnd() || this.peek() === ">") {
            if (this.take() !== ">" || frame.value.length === 0) this.fail("Invalid group name", frame.start);
            frame.step = 5; return;
          }
          frame.character = this.take();
          if (frame.character === "\\") {
            if (this.take() !== "u") this.fail("Invalid group name escape", frame.start);
            if (this.peek() === "{") { this.position++; frame.begin = this.position; frame.step = 1; return; }
            frame.step = 3; this.hex(4, "Unicode", frame.start); return;
          }
          frame.step = 4;
        }
        if (frame.step === 1) {
          if (!this.atEnd() && this.peek() !== "}") { this.position++; return; }
          this.guard.allocate(this.position - frame.begin); frame.step = 2; return;
        }
        if (frame.step === 2) {
          const digits = this.source.slice(frame.begin, this.position), point = Number.parseInt(digits, 16);
          if (this.take() !== "}" || digits.length === 0 || !allHexDigits(digits) || point > 0x10ffff)
            this.fail("Invalid group name escape", frame.start);
          frame.character = String.fromCodePoint(point); frame.step = 4;
        }
        if (frame.step === 3) { frame.character = this.state.value as string; frame.step = 4; }
        if (frame.step === 4) {
          this.guard.allocate(frame.character.length); frame.value += frame.character; frame.step = 0; return;
        }
        if (frame.index < frame.value.length) {
          const character = String.fromCodePoint(frame.value.codePointAt(frame.index)!);
          this.guard.work(1);
          if (!(frame.index === 0 ? groupNameStart : groupNamePart).test(character)) this.fail("Invalid group name", frame.start);
          frame.index += character.length; return;
        }
        this.finish(frame.value); return;
      }
      case "validate": {
        if (frame.step === 0) {
          this.guard.allocate(1); this.guard.work(1);
          const node = frame.node;
          if (node.type === "namedBackreference" && !Object.hasOwn(this.state.namedGroups, node.name)) this.fail("Unknown named backreference");
          if (node.type === "group" && node.name !== undefined) { frame.names.push(node.name); frame.seen[node.name] = true; }
          frame.children = node.type === "sequence" ? node.elements : node.type === "alternation" ? node.alternatives
            : node.type === "group" || node.type === "quantifier" || node.type === "lookahead" || node.type === "lookbehind" ? [node.body] : [];
          frame.step = 1;
        }
        if (frame.step === 1) {
          if (frame.index === frame.children.length) { this.finish(frame.names); return; }
          frame.step = 2; this.validate(frame.children[frame.index++]); return;
        }
        if (frame.step === 2) { frame.childNames = this.state.value as string[]; frame.nameIndex = 0; frame.step = 3; }
        if (frame.nameIndex < frame.childNames.length) {
          const name = frame.childNames[frame.nameIndex];
          if (frame.seen[name] && frame.node.type !== "alternation") this.fail("Duplicate capture group name");
          this.guard.allocate(1);
          this.guard.work(1); frame.nameIndex++;
          if (!frame.seen[name]) { frame.seen[name] = true; frame.names.push(name); }
          return;
        }
        frame.step = 1; return;
      }
      case "quantifier": {
        if (frame.step === 0) {
          const character = this.peek();
          if (character === "*" || character === "+" || character === "?") {
            this.guard.allocate(character === "?" ? 3 : 2); this.position++;
            this.finish(character === "?" ? {min: 0, max: 1} : {min: character === "*" ? 0 : 1}); return;
          }
          if (character !== "{") { this.finish(); return; }
          this.position++; frame.step = 1; this.push({kind: "decimal", step: 0, start: this.position}); return;
        }
        if (frame.step === 1) {
          frame.min = this.state.value as number | bigint | undefined;
          if (frame.min === undefined) { this.position = frame.start; this.finish(); return; }
          if (this.peek() === "}") {
            this.guard.allocate(3); this.position++;
            this.finish({min: frame.min, max: frame.min}); return;
          }
          if (this.peek() !== ",") {
            if (!this.unicode) { this.position = frame.start; this.finish(); return; }
            this.fail("Invalid quantifier", frame.start);
          }
          this.position++; frame.step = 2; this.push({kind: "decimal", step: 0, start: this.position}); return;
        }
        const min = frame.min!, max = this.state.value as number | bigint | undefined;
        if (this.peek() !== "}") {
          if (!this.unicode) { this.position = frame.start; this.finish(); return; }
          this.fail("Unterminated quantifier", frame.start);
        }
        if (max !== undefined && min > max) this.fail("Quantifier range is out of order", frame.start);
        this.guard.allocate(3); this.position++; this.finish({min, max}); return;
      }
      case "decimal": {
        if (frame.step === 0) {
          if (isDecimalDigit(this.peek())) { this.position++; return; }
          if (frame.start === this.position) { this.finish(); return; }
          this.guard.allocate(this.position - frame.start); this.guard.work(this.position - frame.start); frame.step = 1; return;
        }
        const decimal = this.source.slice(frame.start, this.position), value = Number(decimal);
        this.finish(Number.isSafeInteger(value) ? value : BigInt(decimal)); return;
      }
    }
  }

  private peek(): string { return this.source[this.position] ?? ""; }
  private take(): string { const character = this.peek(); this.position++; return character; }
  private takeCharacter(): string {
    if (!this.unicode || this.atEnd()) return this.take();
    const character = String.fromCodePoint(this.source.codePointAt(this.position)!);
    this.position += character.length; return character;
  }
  private atEnd(): boolean { return this.position >= this.source.length; }
  private fail(message: string, position = this.position): never { throw new SyntaxError(`${message} at position ${position}`); }
}

const flagNames: Record<string, keyof RegexFlags | undefined> = {
  d: "hasIndices", g: "global", i: "ignoreCase", m: "multiline", s: "dotAll", y: "sticky", u: "unicode", v: "unicodeSets"
};
const characterKinds: Partial<Record<string, {kind: CharacterKind; negated: boolean}>> = {
  d: {kind: "digit", negated: false}, D: {kind: "digit", negated: true},
  w: {kind: "word", negated: false}, W: {kind: "word", negated: true},
  s: {kind: "space", negated: false}, S: {kind: "space", negated: true}
};
const controls: Partial<Record<string, string>> = {b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", "0": "\0"};
function isDecimalDigit(character: string): boolean { return character >= "0" && character <= "9"; }
function allHexDigits(value: string): boolean {
  for (const character of value) {
    if (!isDecimalDigit(character) && !(character >= "A" && character <= "F") && !(character >= "a" && character <= "f")) return false;
  }
  return true;
}
