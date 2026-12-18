import { nameStart, namePart } from "./xpath-names.js";
import type { TextValue } from "./text-value.js";
import { XmlBudget, XmlQueryError, XmlQueryLimitError } from "./limits.js";

import { filterGroups, parsePredicate, type Instruction } from "./predicate.js";

export type Predicate = readonly Instruction[];
export type Axis = "child" | "parent" | "self" | "attribute" | "namespace" | "ancestor" | "ancestor-or-self" | "descendant" | "descendant-or-self" | "preceding-sibling" | "following-sibling" | "preceding" | "following";
export interface QueryStep {
  readonly axis?: Axis;
  readonly descendant: boolean;
  readonly kind: "element" | "attribute" | "namespace" | "node" | "text" | "comment" | "processing-instruction" | "self" | "parent";
  readonly name: string;
  readonly target?: string;
  /** Initial node-set for a parenthesized FilterExpr. */
  readonly input?: Extract<Instruction, { kind: "path" }>;
  readonly predicates: readonly Predicate[];
}
export interface Query {
  readonly idTokens?: TextValue;
  readonly expression?: readonly Instruction[];
  readonly paths: readonly (readonly QueryStep[])[];
}

export async function parseQuery(source: string, budget: XmlBudget): Promise<Query> {
  const query = await parseSyntax(source, budget);
  const pending = [{ query, depth: 0 }];
  while (pending.length) {
    const current = pending.pop()!;
    const programs = current.query.expression ? [current.query.expression] :
      current.query.paths.flatMap(path => path.flatMap(step => step.input ? [[step.input], ...step.predicates] : step.predicates));
    for (const program of programs) for (const instruction of program) {
      if (instruction.kind !== "path") continue;
      if (current.depth >= budget.limits.maxDepth) throw new XmlQueryLimitError("maxDepth");
      instruction.query = await parseSyntax(instruction.source, budget);
      pending.push({ query: instruction.query, depth: current.depth + 1 });
    }
  }
  return query;
}

async function parseSyntax(source: string, budget: XmlBudget): Promise<Query> {
  if (
    source.length > budget.limits.maxSourceBytes ||
    new TextEncoder().encode(source).byteLength > budget.limits.maxSourceBytes
  )
    throw new XmlQueryLimitError("maxSourceBytes");
  // Admit every character before token operations; the grammar itself has no recursion.
  for (let offset = 0; offset < source.length; offset += 256)
    await budget.tick(Math.min(256, source.length - offset));
  let at = 0;
  const fail = (): never => {
    throw new XmlQueryError(`unsupported XPath syntax at offset ${at}`, 10);
  };
  const space = (): void => {
    while (source[at] === " " || source[at] === "\t" || source[at] === "\r" || source[at] === "\n")
      at++;
  };
  const expect = (value: string): void => {
    space();
    if (!source.startsWith(value, at)) fail();
    at += value.length;
  };
  const name = (): string => {
    space();
    const start = at;
    if (!nameStart(source.codePointAt(at))) fail();
    while (namePart(source.codePointAt(at))) at += source.codePointAt(at)! > 0xffff ? 2 : 1;
    if (source[at] === ":") {
      at++;
      if (source[at] === "*") at++;
      else {
        if (!nameStart(source.codePointAt(at))) fail();
        while (namePart(source.codePointAt(at))) at += source.codePointAt(at)! > 0xffff ? 2 : 1;
      }
      if (source[at] === ":") fail();
    }
    return source.slice(start, at);
  };
  const readPredicates = (): Predicate[] => {
    const predicates: Predicate[] = [];
    space();
    while (source[at] === "[") {
      at++;
      space();
      const start = at;
      let quote = "", depth = 0;
      while (at < source.length) {
        const character = source[at]!;
        if (quote) { if (character === quote) quote = ""; }
        else if (character === "'" || character === '"') quote = character;
        else if (character === "[") depth++;
        else if (character === "]") { if (depth === 0) break; depth--; }
        at++;
      }
      if (at === source.length) fail();
      predicates.push(parsePredicate(source.slice(start, at), budget));
      expect("]");
      space();
    }
    return predicates;
  };
  space();
  const start = at;
  const first = source[at] ?? "";
  const groups = filterGroups(source);

  if (first === "-" || first === "(" && !groups.has(at) || first === "\"" || first === "'" ||
      first >= "0" && first <= "9" || first === "." && source[at + 1]! >= "0" && source[at + 1]! <= "9")
    return { paths: [], expression: parsePredicate(source, budget) };
  if (nameStart(source.codePointAt(at))) {
    while (namePart(source.codePointAt(at))) at += source.codePointAt(at)! > 0xffff ? 2 : 1;
    const selected = source.slice(start, at);
    space();
    if (source[at] === "(" && !["text", "node", "comment", "processing-instruction"].includes(selected))
      return { paths: [], expression: parsePredicate(source, budget) };
  }
  at = start;
  const paths: QueryStep[][] = [];
  let morePaths: boolean;
  do {
    const steps: QueryStep[] = [];
    paths.push(steps);
    space();
    do {
      const groupEnd = groups.get(at);
      if (groupEnd !== undefined && steps.length === 0) {
        const input: Extract<Instruction, { kind: "path" }> = { kind: "path", source: source.slice(at + 1, groupEnd).trim() };
        at = groupEnd + 1;
        steps.push({ descendant: false, kind: "node", name: "", input, predicates: readPredicates() });
        continue;
      }
      let descendant = false;
      if (source[at] === "/") {
        at++;
        descendant = source[at] === "/";
        if (descendant) at++;
        space();
        if (!descendant && steps.length === 0 && (at === source.length || source[at] === "|")) break;
      }
      space();
      let kind: QueryStep["kind"] = "element";
      if (source[at] === "@") {
        kind = "attribute";
        at++;
      }
      let axis: Axis | undefined = kind === "attribute" ? "attribute" : undefined;
      if (kind === "element") {
        const start = at;
        while (namePart(source.codePointAt(at))) at += source.codePointAt(at)! > 0xffff ? 2 : 1;
        const candidate = source.slice(start, at);
        space();
        if (source.startsWith("::", at)) {
          if (!["child", "parent", "self", "attribute", "namespace", "ancestor", "ancestor-or-self",
            "descendant", "descendant-or-self", "preceding-sibling", "following-sibling", "preceding", "following"].includes(candidate)) fail();
          axis = candidate as Axis;
          if (axis === "attribute" || axis === "namespace") kind = axis;
          at += 2;
          space();
        } else at = start;
      }
      let selected: string;
      let target: string | undefined;
      if (source[at] === ".") {
        if (kind !== "element" || axis) fail();
        at++;
        selected = ".";
        kind = source[at] === "." ? "parent" : "self";
        if (kind === "parent") at++;
      } else if (source[at] === "*") {
        selected = "*";
        at++;
      } else {
        selected = name();
        space();
        if (source[at] === "(") {
          if (!["text", "node", "comment", "processing-instruction"].includes(selected)) fail();
          expect("(");
          space();
          if (selected === "processing-instruction" && (source[at] === "'" || source[at] === '"')) {
            const quote = source[at++]!;
            const start = at;
            while (at < source.length && source[at] !== quote) at++;
            if (at === source.length) fail();
            target = source.slice(start, at++);
          }
          expect(")");
          kind = selected as QueryStep["kind"];
        }
      }
      const predicates = readPredicates();
      steps.push({ descendant, kind, name: selected, predicates, ...(axis ? { axis } : {}), ...(target !== undefined ? { target } : {}) });
      { const _p = budget.tick(); if (_p) await _p; }
    } while (source[at] === "/");
    space();
    morePaths = source[at] === "|";
    if (morePaths) at++;
  } while (morePaths);
  space();
  if (["+", "-", "*", "=", "!", "<", ">"].includes(source[at] ?? "") ||
      ["div", "mod", "and", "or"].some(operator => source.startsWith(operator, at)) ||
      groups.has(start) && at < source.length)
    return { paths: [], expression: parsePredicate(source, budget) };
  if (at !== source.length) fail();
  return { paths };
}

export function isNodeSetQuery(query: Query): boolean {
  const last = query.expression?.at(-1);
  return !query.expression || last?.kind === "function" && last.name === "id";
}
