import { validateBigIntData } from "./bigint.js";

// Compiled patterns use the same object/array heap records as continuation data.
export function validateRegexPattern(value: unknown, source: string, flags: string, heap: Record<string, unknown>): Map<object, "node" | "set" | "item"> {
  const fail = (): never => { throw new TypeError("Invalid compiled RegExp pattern."); };
  const record = (value: unknown): Record<string, unknown> => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return fail();
    return value as Record<string, unknown>;
  };
  const reference = (value: unknown, kind: string) => {
    const ref = record(value);
    if (ref.kind !== "ref" || !Number.isSafeInteger(ref.id)) return fail();
    const node = record(heap[String(ref.id)]);
    if (node.kind !== kind) return fail();
    return node;
  };
  const object = (value: unknown) => record(reference(value, "object").entries);
  const list = (value: unknown): unknown[] => {
    if (Array.isArray(value)) return value;
    const ref = record(value);
    if (ref.kind !== "ref" || !Number.isSafeInteger(ref.id)) return fail();
    const node = record(heap[String(ref.id)]);
    if (node.kind === "guest-array") {
      const properties = record(record(node.state).properties).properties;
      if (!Array.isArray(properties)) return fail();
      const entries = new Map<string, unknown>();
      for (const entry of properties) {
        if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "string" || entries.has(entry[0])) return fail();
        const descriptor = record(entry[1]);
        if (descriptor.kind !== "data") return fail();
        entries.set(entry[0], descriptor.value);
      }
      const length = entries.get("length");
      if (!Number.isSafeInteger(length) || (length as number) < 0 || entries.size !== (length as number) + 1) return fail();
      return Array.from({length: length as number}, (_, index) => {
        if (!entries.has(String(index))) return fail();
        return entries.get(String(index));
      });
    }
    if (node.kind !== "array") return fail();
    const items = node.items;
    if (!Array.isArray(items)) return fail();
    return items;
  };
  const absent = (value: unknown) => value === undefined || (value !== null && typeof value === "object" && record(value).kind === "undefined");
  const fields = (value: Record<string, unknown>, required: string[], optional: string[] = []) => {
    if (required.some(key => !Object.hasOwn(value, key)) || Object.keys(value).some(key => !required.includes(key) && !optional.includes(key))) fail();
  };
  const integer = (value: unknown, minimum = 0) => {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) fail();
  };
  const bool = (value: unknown) => { if (typeof value !== "boolean") fail(); };
  const text = (value: unknown) => { if (typeof value !== "string") fail(); };
  const bound = (value: unknown): number | bigint => {
    if (typeof value === "number") { integer(value); return value; }
    const saved = record(value);
    fields(saved, ["kind", "value"]);
    if (saved.kind !== "bigint") return fail();
    validateBigIntData(saved.value);
    const result = BigInt(saved.value);
    if (result < 0n) return fail();
    return result;
  };
  const unicode = flags.includes("u") || flags.includes("v");
  const character = (value: unknown): string => {
    if (typeof value !== "string" || !(value.length === 1 || unicode && value.length === 2 && value.codePointAt(0)! > 0xffff)) return fail();
    return value;
  };
  const pattern = object(value);
  fields(pattern, ["source", "flags", "captureCount", "body"], ["groups"]);
  if (pattern.source !== source) fail();
  integer(pattern.captureCount);
  const flagNames: Record<string, string> = {d: "hasIndices", g: "global", i: "ignoreCase", m: "multiline", s: "dotAll", u: "unicode", v: "unicodeSets", y: "sticky"};
  if (new Set(flags).size !== flags.length || [...flags].some(flag => !Object.hasOwn(flagNames, flag)) || (flags.includes("u") && flags.includes("v"))) fail();
  const savedFlags = object(pattern.flags);
  fields(savedFlags, Object.values(flagNames));
  for (const [flag, name] of Object.entries(flagNames)) if (savedFlags[name] !== flags.includes(flag)) fail();

  const captures = new Map<number, string | undefined>();
  const namedReferences: string[] = [];
  type Entry = {value: unknown; kind: "node" | "set" | "item"};
  const pending: Entry[] = [{value: pattern.body, kind: "node"}];
  const seen = new Map<object, Entry["kind"]>();
  while (pending.length > 0) {
    const entry = pending.pop()!, node = object(entry.value);
    if (seen.has(node)) fail();
    seen.set(node, entry.kind);
    const child = (value: unknown, kind: Entry["kind"] = "node") => pending.push({value, kind});
    if (entry.kind === "set" || (entry.kind === "node" && node.type === "characterClass")) {
      fields(node, [...(entry.kind === "node" ? ["type"] : []), "negated", "items"], ["operation", "strings"]);
      bool(node.negated);
      if (node.operation !== undefined && node.operation !== "intersection" && node.operation !== "subtraction") fail();
      if (node.strings !== undefined) bool(node.strings);
      for (const item of list(node.items)) child(item, "item");
      continue;
    }
    if (entry.kind === "item") {
      switch (node.type) {
        case "character": fields(node, ["type", "value"]); character(node.value); break;
        case "range":
          fields(node, ["type", "from", "to"]);
          if (character(node.from).codePointAt(0)! > character(node.to).codePointAt(0)!) fail();
          break;
        case "kind":
          fields(node, ["type", "kind", "negated"]); bool(node.negated);
          if (!["digit", "word", "space"].includes(String(node.kind))) fail();
          break;
        case "property":
          fields(node, ["type", "value", "negated"], ["strings"]); text(node.value); bool(node.negated);
          if (node.strings !== undefined) bool(node.strings);
          if (!unicode || (node.value as string).length === 0) fail();
          for (const character of node.value as string) {
            if (!(character >= "0" && character <= "9") && !(character >= "a" && character <= "z") &&
                !(character >= "A" && character <= "Z") && character !== "_" && character !== "=") fail();
          }
          try { new RegExp(`\\${node.negated ? "P" : "p"}{${node.value}}`, flags.includes("v") ? "v" : "u"); }
          catch { fail(); }
          { let strings = false;
            try { new RegExp(`\\p{${node.value}}`, "u"); } catch { strings = true; }
            if ((node.strings === true) !== strings) fail();
          }
          break;
        case "strings": fields(node, ["type", "values"]); for (const value of list(node.values)) text(value); break;
        case "set": fields(node, ["type", "value"]); child(node.value, "set"); break;
        default: fail();
      }
      continue;
    }
    switch (node.type) {
      case "empty": case "dot": fields(node, ["type"]); break;
      case "literal": fields(node, ["type", "value"]); character(node.value); break;
      case "anchor": fields(node, ["type", "kind"]); if (node.kind !== "start" && node.kind !== "end") fail(); break;
      case "wordBoundary": fields(node, ["type", "negated"]); bool(node.negated); break;
      case "backreference":
        fields(node, ["type", "index"]); integer(node.index, 1);
        if ((node.index as number) > (pattern.captureCount as number)) fail();
        break;
      case "namedBackreference": fields(node, ["type", "name"]); text(node.name); namedReferences.push(node.name as string); break;
      case "sequence": case "alternation": {
        const key = node.type === "sequence" ? "elements" : "alternatives";
        fields(node, ["type", key]); for (const value of list(node[key])) child(value); break;
      }
      case "group":
        fields(node, ["type", "capturing", "body"], ["index", "name", "modifiers"]); bool(node.capturing); child(node.body);
        if (node.capturing) {
          integer(node.index, 1);
          if ((node.index as number) > (pattern.captureCount as number) || captures.has(node.index as number)) fail();
          if (!absent(node.name)) text(node.name);
          captures.set(node.index as number, absent(node.name) ? undefined : node.name as string);
        } else if (!absent(node.index) || !absent(node.name)) fail();
        if (!absent(node.modifiers)) {
          const modifiers = object(node.modifiers); fields(modifiers, [], ["ignoreCase", "multiline", "dotAll"]);
          for (const value of Object.values(modifiers)) bool(value);
        }
        break;
      case "lookahead": case "lookbehind": fields(node, ["type", "negated", "body"]); bool(node.negated); child(node.body); break;
      case "quantifier":
        fields(node, ["type", "body", "min", "greedy"], ["max"]); bool(node.greedy); child(node.body);
        if (!absent(node.max) && bound(node.max) < bound(node.min)) fail();
        bound(node.min); break;
      default: fail();
    }
  }
  if (captures.size !== pattern.captureCount) fail();
  const groups = absent(pattern.groups) ? {} : object(pattern.groups);
  const namedCaptures = new Map<string, number[]>();
  for (const [index, name] of captures) if (name !== undefined) {
    const indices = namedCaptures.get(name) ?? []; indices.push(index); namedCaptures.set(name, indices);
  }
  if (Object.keys(groups).length !== namedCaptures.size || namedReferences.some(name => !namedCaptures.has(name))) fail();
  for (const [name, indices] of namedCaptures) {
    const saved = list(groups[name]); indices.sort((a, b) => a - b);
    if (saved.length !== indices.length || saved.some((value, index) => value !== indices[index])) fail();
  }
  return seen;
}
