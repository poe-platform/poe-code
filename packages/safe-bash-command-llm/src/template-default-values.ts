import { floatText } from "./embed-output.js";
import { pythonReprParts } from "./python-repr.js";

// Keep YAML scalar types and mapping order without changing the public template values.
const defaults = new WeakMap<object, (name: string) => Iterable<string>>();

export function yamlDefaultParts(value: object | undefined, name: string): Iterable<string> | undefined {
  return value && defaults.get(value)?.(name);
}

export async function parseTemplateYaml(text: string): Promise<unknown> {
  const { parseDocument, isAlias, isMap, isScalar, isSeq } = await import("yaml");
  const document = parseDocument(text);
  if (document.errors.length) throw document.errors[0];
  // Preserve the parser's alias expansion limit and ordinary JS template contract.
  const value = document.toJS();
  const resolve = (node: unknown): unknown => isAlias(node) ? node.resolve(document) : node;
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
        for (let index = 0; index < node.items.length; index++) {
          if (index) yield ", ";
          const pair = node.items[index]!;
          yield* parts(pair.key);
          yield ": ";
          yield* parts(pair.value);
        }
        yield "}";
      } else yield* pythonReprParts(null);
    }
    defaults.set(value.defaults, name => parts(mapping.get(name, true)));
  }
  return value;
}
