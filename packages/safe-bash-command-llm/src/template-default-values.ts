import { floatText } from "./embed-output.js";
import { pythonReprParts } from "./python-repr.js";
import type { Pair, YAMLMap } from "yaml";

// Keep YAML scalar types and mapping order without changing the public template values.
const defaults = new WeakMap<object, (name: string) => Iterable<string>>();

export function yamlDefaultParts(value: object | undefined, name: string): Iterable<string> | undefined {
  return value && defaults.get(value)?.(name);
}

export async function parseTemplateYaml(text: string): Promise<unknown> {
  const { parseDocument, isAlias, isMap, isScalar, isSeq } = await import("yaml");
  const document = parseDocument(text, { merge: true });
  if (document.errors.length) throw document.errors[0];
  // Preserve the parser's alias expansion limit and ordinary JS template contract.
  const value = document.toJS();
  const resolve = (node: unknown): unknown => isAlias(node) ? node.resolve(document) : node;
  const mappings = new WeakMap<YAMLMap, Map<unknown, Pair>>();
  const isMerge = (pair: Pair): boolean => isScalar(pair.key) && typeof pair.key.value === "symbol";
  function entries(node: YAMLMap): Map<unknown, Pair> {
    const cached = mappings.get(node);
    if (cached) return cached;
    const result = new Map<unknown, Pair>();
    mappings.set(node, result);
    // PyYAML inserts inherited keys first, reversing merge sequences so the
    // earlier source wins without moving a key's original insertion position.
    for (const pair of node.items) if (isMerge(pair)) {
      const source = resolve(pair.value);
      const sources = isSeq(source) ? [...source.items].reverse() : [source];
      for (const item of sources) {
        const mapping = resolve(item);
        if (isMap(mapping)) for (const [key, pair] of entries(mapping)) result.set(key, pair);
      }
    }
    for (const pair of node.items) if (!isMerge(pair)) {
      const key = resolve(pair.key);
      result.set(isScalar(key) ? key.value : key, pair);
    }
    return result;
  }
  const mapping = resolve(document.get("defaults", true));
  if (value?.defaults && typeof value.defaults === "object" && isMap(mapping)) {
    function* parts(node: unknown): Generator<string> {
      node = resolve(node);
      if (isScalar(node)) {
        const floating = node.tag === "tag:yaml.org,2002:float" || node.format === "EXP" || node.source?.includes(".");
        if (typeof node.value === "number" && floating) yield floatText(node.value);
        else yield* pythonReprParts(node.value);
      } else if (isSeq(node)) {
        yield "[";
        for (let index = 0; index < node.items.length; index++) {
          if (index) yield ", ";
          yield* parts(node.items[index]);
        }
        yield "]";
      } else if (isMap(node)) {
        yield "{";
        let first = true;
        for (const pair of entries(node).values()) {
          if (!first) yield ", ";
          first = false;
          yield* parts(pair.key);
          yield ": ";
          yield* parts(pair.value);
        }
        yield "}";
      } else yield* pythonReprParts(null);
    }
    defaults.set(value.defaults, name => parts(entries(mapping).get(name)?.value));
  }
  return value;
}
