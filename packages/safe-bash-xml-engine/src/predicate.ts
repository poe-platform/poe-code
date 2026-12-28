import { nameStart, namePart } from "./xpath-names.js";
import type { PagedStorage } from "@poe-code/safe-fs/storage";
import { TextValue } from "./text-value.js";
import { XmlBudget, XmlQueryError } from "./limits.js";
import type { Query } from "./query.js";
import { stringValue, type Node } from "./evaluate.js";

export interface NodeSelection {
  readonly size: number;
  nodes(): AsyncIterable<Node> | Iterable<Node>;
}
export type Value = string | number | boolean | NodeSelection | TextValue;
type Selector = (query: Query, absolute: boolean) => Promise<Node[] | NodeSelection>;
type Operator = "+" | "-" | "*" | "div" | "mod" | "or" | "and" | "=" | "!=" | "<" | "<=" | ">" | ">=";
type FunctionName = keyof typeof arity;
export type Instruction =
  | { kind: "path"; source: string; query?: Query }
  | { kind: "negate" }
  | { kind: "literal"; value: string | number }
  | { kind: "branch"; value: boolean; target: number }
  | { kind: "operator"; name: Operator }
  | { kind: "function"; name: FunctionName; count: number };
const precedence: Record<Operator, number> = { "*": 6, div: 6, mod: 6, "+": 5, "-": 5, or: 1, and: 2, "=": 3, "!=": 3, "<": 4, "<=": 4, ">": 4, ">=": 4 };
const arity = {
  id: [1], lang: [1], contains: [2], "starts-with": [2], "normalize-space": [0, 1], not: [1],
  position: [0], last: [0], concat: [2, Infinity], substring: [2, 3],
  "substring-before": [2], "substring-after": [2], translate: [3],
  "string-length": [0, 1], string: [0, 1], count: [1], boolean: [1],
  true: [0], false: [0], number: [0, 1], sum: [1], floor: [1],
  ceiling: [1], round: [1], name: [0, 1], "local-name": [0, 1], "namespace-uri": [0, 1]
} satisfies Record<string, number[]>;

const whitespace = (c: string): boolean => c === " " || c === "\t" || c === "\n" || c === "\r";
const digit = (c: string): boolean => c >= "0" && c <= "9";

/** Locate grouped node-set filters without recursively scanning nested groups. */
export function filterGroups(source: string): Map<number, number> {
  const groups = new Map<number, number>(), stack: number[] = [];
  let quote = "";
  for (let at = 0; at < source.length; at++) {
    const c = source[at]!;
    if (quote) { if (c === quote) quote = ""; }
    else if (c === "'" || c === '"') quote = c;
    else if (c === "(") stack.push(at);
    else if (c === ")") {
      const start = stack.pop();
      let next = at + 1;
      while (whitespace(source[next] ?? "")) next++;
      if (start !== undefined && ["[", "/", "|"].includes(source[next] ?? "")) groups.set(start, at);
    }
  }
  return groups;
}

/** Shunting-yard compilation keeps adversarial expression nesting off the JS stack. */
export function parsePredicate(source: string, budget: XmlBudget): readonly Instruction[] {
  const output: Instruction[] = [];
  const groups = filterGroups(source);
  const stack: ({ kind: "negate" } | { kind: "operator"; name: Operator; branch?: Extract<Instruction, { kind: "branch" }> } | { kind: "group"; name?: FunctionName; commas: number })[] = [];
  let at = 0, expecting = true, depth = 0;
  const fail = (): never => { throw new XmlQueryError(`unsupported XPath predicate at offset ${at}`, 10); };
  const space = (): void => { while (whitespace(source[at] ?? "")) at++; };
  const name = (): string => {
    const start = at;
    if (!nameStart(source.codePointAt(at))) fail();
    while (namePart(source.codePointAt(at))) at += source.codePointAt(at)! > 0xffff ? 2 : 1;
    return source.slice(start, at);
  };
  const emit = (): void => {
    const instruction = stack.pop()!;
    if (instruction.kind === "group") return fail();
    if (instruction.kind === "operator") {
      output.push({ kind: "operator", name: instruction.name });
      if (instruction.branch) instruction.branch.target = output.length;
    } else output.push(instruction);
  };
  const flush = (): void => {
    while (stack.at(-1)?.kind === "operator" || stack.at(-1)?.kind === "negate") emit();
  };
  while (true) {
    space();
    if (at === source.length) break;
    const c = source[at]!;
    if (c === ")") {
      if (expecting && stack.at(-1)?.kind !== "group") fail();
      flush();
      const group = stack.pop();
      if (!group || group.kind !== "group") return fail();
      if (expecting && (group.commas > 0 || group.name === undefined)) fail();
      const count = expecting ? 0 : group.commas + 1;
      if (group.name !== undefined) {
        if (!(group.name === "concat" ? count >= 2 : arity[group.name].includes(count))) fail();
        output.push({ kind: "function", name: group.name, count });
      }
      depth--; at++; expecting = false; continue;
    }
    if (c === ",") {
      if (expecting) fail();
      flush();
      const group = stack.at(-1);
      if (!group || group.kind !== "group" || group.name === undefined) return fail();
      group.commas++; at++; expecting = true; continue;
    }
    if (!expecting) {
      let operator: string;
      if (c === "+" || c === "-" || c === "*") { operator = c; at++; }
      else if (c === "=" || c === "!" || c === "<" || c === ">") {
        operator = c; at++;
        if (source[at] === "=") { operator += "="; at++; }
      } else operator = name();
      if (!Object.hasOwn(precedence, operator)) fail();
      const selected = operator as Operator;
      while (stack.at(-1)?.kind === "operator" || stack.at(-1)?.kind === "negate") {
        if (stack.at(-1)?.kind === "negate") { emit(); continue; }
        const top = stack.at(-1)! as { kind: "operator"; name: Operator };
        if (precedence[top.name] < precedence[selected]) break;
        emit();
      }
      if (selected === "and" || selected === "or") {
        // Parse the complete right operand, but jump over its program when unused.
        const branch = { kind: "branch" as const, value: selected === "or", target: 0 };
        output.push(branch);
        stack.push({ kind: "operator", name: selected, branch });
      } else stack.push({ kind: "operator", name: selected });
      expecting = true; continue;
    }
    if (c === "-") { stack.push({ kind: "negate" }); at++; continue; }
    let probe = at;
    while (namePart(source.codePointAt(probe))) probe += source.codePointAt(probe)! > 0xffff ? 2 : 1;
    while (whitespace(source[probe] ?? "")) probe++;
    const pathStart = groups.has(at) || c === "*" || c === "/" || c === "@" || c === "." && !digit(source[at + 1] ?? "") ||
      nameStart(source.codePointAt(at)) && (source[probe] !== "(" || ["text", "node", "comment", "processing-instruction"].includes(source.slice(at, probe).trim()));
    if (pathStart) {
      const start = at;
      let brackets = 0, parentheses = 0, quote = "";
      while (at < source.length) {
        const ch = source[at]!;
        if (quote) { if (ch === quote) quote = ""; }
        else if (ch === "'" || ch === '"') quote = ch;
        else if (ch === "[") brackets++;
        else if (ch === "]") brackets--;
        else if (!brackets && ch === "(") parentheses++;
        else if (!brackets && ch === ")") { if (!parentheses) break; parentheses--; }
        else if (!brackets && !parentheses && (ch === "+" || ch === "," || ch === "=" || ch === "!" || ch === "<" || ch === ">" )) break;
        if (!quote && !brackets && !parentheses && ch === "*") {
          let previous = at - 1;
          while (previous >= start && whitespace(source[previous]!)) previous--;
          // A star starts a name test only at the start of a path step.
          if (previous >= start && !"/@:|".includes(source[previous]!)) break;
        }
        if (!quote && !brackets && !parentheses && whitespace(ch)) {
          let next = at;
          while (whitespace(source[next] ?? "")) next++;
          let previous = at - 1;
          while (previous >= start && whitespace(source[previous]!)) previous--;
          if (!"/|:[(".includes(source[next] ?? " ") && !"/|:".includes(source[previous] ?? " ")) break;
        }
        at++;
      }
      output.push({ kind: "path", source: source.slice(start, at) });
      expecting = false;
      continue;
    }
    if (c === "(") { stack.push({ kind: "group", commas: 0 }); depth++; at++; }
    else if (c === "'" || c === '"') {
      const start = ++at;
      while (at < source.length && source[at] !== c) at++;
      if (at === source.length) fail();
      output.push({ kind: "literal", value: source.slice(start, at++) }); expecting = false;
    } else if (digit(c) || c === "." && digit(source[at + 1] ?? "")) {
      const start = at;
      let digits = 0;
      while (digit(source[at] ?? "")) { at++; digits++; }
      if (source[at] === ".") { at++; while (digit(source[at] ?? "")) { at++; digits++; } }
      if (!digits) fail();
      output.push({ kind: "literal", value: Number(source.slice(start, at)) }); expecting = false;
    } else {
      const selected = name(); space();
      if (source[at++] !== "(" || !Object.hasOwn(arity, selected)) fail();
      stack.push({ kind: "group", name: selected as FunctionName, commas: 0 });
      depth++;
    }
    if (depth > budget.limits.maxDepth)
      throw new XmlQueryError("maxDepth limit exceeded", 5);
  }
  if (expecting) fail();
  flush();
  if (stack.length) fail();
  return output;
}
const isSelection = (value: Value): value is NodeSelection => typeof value === "object" && !(value instanceof TextValue);
const boolean = (value: Value): boolean => isSelection(value) || value instanceof TextValue ? value.size > 0 : typeof value === "number" ? value !== 0 && !Number.isNaN(value) : Boolean(value);

export async function expressionText(value: Value, budget: XmlBudget, storage?: PagedStorage): Promise<TextValue> {
  if (value instanceof TextValue) return value;
  if (!isSelection(value)) {
    let text = String(value);
    // XPath 1.0 requires decimal notation. Preserve JavaScript's shortest
    // significant digits, expanding only its large/small number exponents.
    if (typeof value === "number" && text.includes("e")) {
      const [mantissa, exponent] = Math.abs(value).toString().split("e") as [string, string];
      const digits = mantissa.replace(".", "");
      const point = 1 + Number(exponent);
      text = point <= 0 ? "0." + "0".repeat(-point) + digits : digits.padEnd(point, "0");
      if (value < 0) text = "-" + text;
    }
    return TextValue.create([text], budget, storage);
  }
  for await (const node of value.nodes()) return TextValue.create(stringValue(node, budget), budget, storage);
  return TextValue.create([], budget, storage);
}

const number = async (value: Value, budget: XmlBudget, storage?: PagedStorage): Promise<number> => {
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  return (await expressionText(value, budget, storage)).number();
};
async function* comparisonValues(value: Value, budget: XmlBudget, storage?: PagedStorage): AsyncGenerator<string | number | boolean | TextValue> {
  if (!isSelection(value)) { yield value; return; }
  for await (const node of value.nodes()) yield await TextValue.create(stringValue(node, budget), budget, storage);
}
async function compare(left: Value, right: Value, operator: Operator, budget: XmlBudget, storage?: PagedStorage): Promise<boolean> {
  if (operator === "or") return boolean(left) || boolean(right);
  if (operator === "and") return boolean(left) && boolean(right);
  // XPath compares a node set with a Boolean by existence, including relations.
  if (isSelection(left) && typeof right === "boolean") left = boolean(left);
  if (isSelection(right) && typeof left === "boolean") right = boolean(right);
  const equality = operator === "=" || operator === "!=";
  if (equality && (typeof left === "boolean" || typeof right === "boolean"))
    return operator === "=" ? boolean(left) === boolean(right) : boolean(left) !== boolean(right);
  const numeric = !equality || typeof left === "number" || typeof right === "number";
  for await (const a of comparisonValues(left, budget, storage)) for await (const b of comparisonValues(right, budget, storage)) {
    if (!numeric) {
      const x = await expressionText(a, budget, storage), y = await expressionText(b, budget, storage);
      const same = await x.equals(y);
      if (operator === "=" ? same : !same) return true;
    } else {
      const x = await number(a, budget, storage), y = await number(b, budget, storage);
      if (operator === "=" ? x === y : operator === "!=" ? x !== y : operator === "<" ? x < y : operator === "<=" ? x <= y : operator === ">" ? x > y : x >= y) return true;
    }
  }
  return false;
}
async function* language(node: Node, budget: XmlBudget): AsyncGenerator<string> {
  if (node.stored) {
    const { document } = node.stored;
    for (let reference = node.stored.reference; reference !== document.document; reference = await document.parent(reference)) {
      const checkpoint = budget.tick(); if (checkpoint) await checkpoint;
      const metadata = await document.metadata(reference);
      if (metadata.kind !== "element") continue;
      for await (const attribute of document.attributes(reference)) {
        if (await document.nameEquals(attribute, "lang", true) &&
          await document.namespaceEquals(attribute, "http://www.w3.org/XML/1998/namespace")) {
          yield* document.attributeText(attribute);
          return;
        }
      }
    }
  } else {
    for (let current: Node | undefined = node; current; current = current.parent) {
      const checkpoint = budget.tick(); if (checkpoint) await checkpoint;
      if (current.kind !== "element") continue;
      for (const attribute of current.attributes) {
        const checkpoint = budget.tick(); if (checkpoint) await checkpoint;
        if (attribute.value.localName === "lang" && attribute.value.namespace === "http://www.w3.org/XML/1998/namespace") {
          yield attribute.value.value;
          return;
        }
      }
    }
  }
}

/** Compare complete XML whitespace-delimited IDs without buffering attribute values. */
export async function matchesId(node: Node, tokens: TextValue, budget: XmlBudget): Promise<boolean> {
  if (node.kind !== "element") return false;
  const document = node.stored?.document;
  const attributes = document ? document.attributes(node.stored!.reference) : node.value.attributes;
  for await (const attribute of attributes) {
    const checkpoint = budget.tick(); if (checkpoint) await checkpoint;
    const isId = document
      ? await document.nameEquals(attribute, "id", true) && await document.namespaceEquals(attribute, "http://www.w3.org/XML/1998/namespace")
      : attribute.localName === "id" && attribute.namespace === "http://www.w3.org/XML/1998/namespace";
    if (!isId) continue;
    const value = await TextValue.create(document ? document.attributeText(attribute) : [attribute.value], budget, document?.storage);
    const normalized = await value.normalize();
    if (!normalized.size) return false;
    const needle = await TextValue.create((async function* () {
      yield " "; yield* normalized.chunks(); yield " ";
    })(), budget, document?.storage);
    return await tokens.find(needle) >= 0;
  }
  return false;
}

export async function evaluateExpression(program: readonly Instruction[], node: Node, position: number, last: number, budget: XmlBudget, select?: Selector): Promise<Value> {
  const storage = node.stored?.document.storage;
  const text = (value: Value): Promise<TextValue> => expressionText(value, budget, storage);
  const numeric = (value: Value): Promise<number> => number(value, budget, storage);
  const values: Value[] = [];
  for (let at = 0; at < program.length; at++) {
    const instruction = program[at]!;
    const p = budget.tick(); if (p) await p;
    if (instruction.kind === "literal") values.push(instruction.value);
    else if (instruction.kind === "branch") {
      const left = boolean(values.at(-1)!);
      if (left === instruction.value) {
        values[values.length - 1] = left;
        at = instruction.target - 1;
      }
    } else if (instruction.kind === "path") {
      if (!select) throw new XmlQueryError("absolute paths are unavailable in this context", 10);
      const selected = await select(instruction.query!, instruction.source.startsWith("/"));
      values.push(Array.isArray(selected) ? { size: selected.length, nodes: () => selected } : selected);
    } else if (instruction.kind === "negate") {
      values.push(-await numeric(values.pop()!));
    } else if (instruction.kind === "operator") {
      const right = values.pop()!, left = values.pop()!;
      if (instruction.name === "+" || instruction.name === "-" || instruction.name === "*" || instruction.name === "div" || instruction.name === "mod") {
        const a = await numeric(left), b = await numeric(right);
        values.push(instruction.name === "+" ? a + b : instruction.name === "-" ? a - b :
          instruction.name === "*" ? a * b : instruction.name === "div" ? a / b : a % b);
      } else values.push(await compare(left, right, instruction.name, budget, storage));
    } else {
      const args = values.splice(values.length - instruction.count);
      const first = args[0] ?? { size: 1, nodes: () => [node] };
      const nodes = (): NodeSelection => {
        if (!isSelection(first)) throw new XmlQueryError("XPath function requires a node-set", 10);
        return first;
      };
      let result: Value;
      switch (instruction.name) {
        case "id": {
          if (!select) throw new XmlQueryError("document ID lookup is unavailable in this context", 10);
          const tokens = await TextValue.create((async function* () {
            yield " ";
            for await (const value of comparisonValues(first, budget, storage)) {
              yield* (await (await text(value)).normalize()).chunks();
              yield " ";
            }
          })(), budget, storage);
          const selected = await select({ paths: [], idTokens: tokens }, true);
          result = Array.isArray(selected) ? { size: selected.length, nodes: () => selected } : selected;
          break;
        }
        case "lang": {
          const requested = await text(first);
          const actual = language(node, budget);
          let found = false;
          const folded = await TextValue.create((async function* () {
            for await (const part of actual) { found = true; yield part.toLowerCase(); }
          })(), budget, storage);
          const expected = await TextValue.create((async function* () {
            for await (const part of requested.chunks()) yield part.toLowerCase();
          })(), budget, storage);
          result = found && await (await folded.slice(0, expected.size)).equals(expected) &&
            (folded.size === expected.size || await folded.point(expected.size) === 45);
          break;
        }
        case "position": result = position; break;
        case "last": result = last; break;
        case "not": result = !boolean(first); break;
        case "boolean": result = boolean(first); break;
        case "true": result = true; break;
        case "false": result = false; break;
        case "string": result = await text(first); break;
        case "number": result = await numeric(first); break;
        case "count": result = nodes().size; break;
        case "sum": {
          let total = 0;
          for await (const item of comparisonValues(nodes(), budget, storage)) total += await numeric(item);
          result = total; break;
        }
        case "floor": result = Math.floor(await numeric(first)); break;
        case "ceiling": result = Math.ceil(await numeric(first)); break;
        case "round": result = Math.round(await numeric(first)); break;
        case "contains": result = await (await text(first)).find(await text(args[1]!)) >= 0; break;
        case "starts-with": {
          const a = await text(first), b = await text(args[1]!);
          result = await (await a.slice(0, b.size)).equals(b); break;
        }
        case "normalize-space": result = await (await text(first)).normalize(); break;
        case "concat": {
          const parts: TextValue[] = [];
          let bytes = 0;
          for (const arg of args) {
            const part = await text(arg); bytes += part.byteLength;
            if (bytes > budget.limits.maxOutputBytes) throw new XmlQueryError("maxOutputBytes limit exceeded", 5);
            parts.push(part);
          }
          result = await TextValue.create((async function* () { for (const part of parts) yield* part.chunks(); })(), budget, storage);
          break;
        }
        case "string-length": result = (await text(first)).size; break;
        case "substring": {
          const a = await text(first), start = Math.round(await numeric(args[1]!));
          const end = args.length === 3 ? start + Math.round(await numeric(args[2]!)) : Infinity;
          result = await a.slice(start - 1, end - 1); break;
        }
        case "substring-before": case "substring-after": {
          const a = await text(first), b = await text(args[1]!), at = await a.find(b);
          result = await a.slice(instruction.name === "substring-after" && at >= 0 ? at + b.size : 0,
            at < 0 ? 0 : instruction.name === "substring-before" ? at : a.size);
          break;
        }
        case "translate": result = await (await text(first)).translate(await text(args[1]!), await text(args[2]!)); break;
        case "name": case "local-name": case "namespace-uri": {
          let selected: Node | undefined;
          for await (const item of nodes().nodes()) { selected = item; break; }
          result = selected?.kind === "element" || selected?.kind === "attribute" || selected?.kind === "namespace"
            ? instruction.name === "name" ? selected.value.name : instruction.name === "local-name" ? selected.value.localName : selected.value.namespace
            : selected?.kind === "processing-instruction" && instruction.name !== "namespace-uri" ? selected.value.kind === "processing-instruction" ? selected.value.target : "" : "";
          if (instruction.name === "namespace-uri" && selected?.stored && (selected.kind === "element" || selected.kind === "attribute" || selected.kind === "namespace"))
            result = await TextValue.create(selected.stored.document.namespaceText(selected.value), budget, storage);
          else if (instruction.name !== "namespace-uri" && selected?.stored && (selected.kind === "element" || selected.kind === "attribute" || selected.kind === "namespace"))
            result = await TextValue.create(selected.stored.document.nameText(selected.value, instruction.name === "local-name"), budget, storage);
          else if (instruction.name !== "namespace-uri" && selected?.stored && selected.kind === "processing-instruction" && selected.value.kind === "processing-instruction")
            result = await TextValue.create(selected.stored.document.targetText(selected.value), budget, storage);
          break;
        }
      }
      if (result instanceof TextValue) {
        if (result.byteLength > budget.limits.maxOutputBytes) throw new XmlQueryError("maxOutputBytes limit exceeded", 5);
      } else if (typeof result === "string") {
        if (new TextEncoder().encode(result).byteLength > budget.limits.maxOutputBytes) throw new XmlQueryError("maxOutputBytes limit exceeded", 5);
        const p = budget.tick(result.length); if (p) await p;
      }
      values.push(result);
    }
  }
  return values[0]!;
}
export async function testPredicate(program: readonly Instruction[], node: Node, position: number, last: number, budget: XmlBudget, select?: Selector): Promise<boolean> {
  const result = await evaluateExpression(program, node, position, last, budget, select);
  return typeof result === "number" ? result === position : boolean(result);
}
