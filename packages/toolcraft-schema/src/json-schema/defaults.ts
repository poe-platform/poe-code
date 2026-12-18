import type { CompiledGraph } from "./compiler.js";
import { evaluateSchema, referenceTargets } from "./evaluate.js";
import type { SchemaNode } from "./types.js";
import { deepEqual, isObject } from "./utils.js";

/** Defaults are annotations: only an unambiguous successful alternative may add them. */
export function applySchemaDefaults(graph: CompiledGraph, input: unknown, consumeEvaluation: () => void): unknown {
  function visit(node: SchemaNode, value: unknown, scope: readonly SchemaNode[], ancestors: readonly SchemaNode[], active: ReadonlyMap<SchemaNode, ReadonlySet<unknown>>): unknown {
    consumeEvaluation();
    if (!isObject(node.schema)) return value;
    // A recursive default must not manufacture an unbounded object tree.
    if (ancestors.length >= 256) throw new Error("JSON Schema default nesting limit exceeded");
    if (active.get(node)?.has(value)) return value;
    const pairs = new Map(active);
    pairs.set(node, new Set([...(active.get(node) ?? []), value]));
    const schema = node.schema;
    const dynamicScope = scope.at(-1)?.resourceUri === node.resourceRoot.resourceUri ? scope : [...scope, node.resourceRoot];
    const next = [...ancestors, node];
    const ignoresSiblings = node.dialect === "draft7" && typeof schema.$ref === "string";
    if (!ignoresSiblings && value === undefined && Object.hasOwn(schema, "default")) {
      if (ancestors.includes(node)) return value;
      value = structuredClone(schema.default);
    }
    for (const target of referenceTargets(graph, node, schema, dynamicScope)) {
      value = visit(target, value, dynamicScope, next, pairs);
    }
    if (ignoresSiblings) return value;
    const child = (key: string, current: unknown): unknown => {
      const target = node.children.get(key);
      return target ? visit(target, current, dynamicScope, next, pairs) : current;
    };
    if (isObject(value) && isObject(schema.properties)) {
      for (const name of Object.keys(schema.properties)) {
        const populated = child(`properties/${name}`, Object.hasOwn(value, name) ? value[name] : undefined);
        if (populated !== undefined) Object.defineProperty(value, name, { value: populated, enumerable: true, writable: true, configurable: true });
      }
    }
    if (Array.isArray(value)) {
      const tuple = Array.isArray(schema.prefixItems) ? "prefixItems" : Array.isArray(schema.items) ? "items" : undefined;
      const count = tuple ? (schema[tuple] as unknown[]).length : 0;
      value = value.map((item, index) => child(tuple && index < count ? `${tuple}/${index}`
        : tuple === "items" ? "additionalItems" : "items", item));
    }
    if (Array.isArray(schema.allOf)) {
      schema.allOf.forEach((_, index) => { value = child(`allOf/${index}`, value); });
    }
    for (const keyword of ["oneOf", "anyOf"]) {
      const branches = schema[keyword];
      if (!Array.isArray(branches)) continue;
      const successful: unknown[] = [];
      branches.forEach((_, index) => {
        const target = node.children.get(`${keyword}/${index}`)!;
        const candidate = visit(target, structuredClone(value), dynamicScope, next, pairs);
        if (evaluateSchema({ ...graph, root: target }, candidate, consumeEvaluation).valid) successful.push(candidate);
      });
      if (successful.length === 1 || (keyword === "anyOf" && successful.length > 0 && successful.every(candidate => deepEqual(candidate, successful[0])))) {
        value = successful[0];
      }
    }
    const condition = node.children.get("if");
    if (condition) value = child(evaluateSchema({ ...graph, root: condition }, value, consumeEvaluation).valid ? "then" : "else", value);
    if (isObject(value)) {
      for (const keyword of ["dependentSchemas", "dependencies"]) {
        const dependencies = schema[keyword];
        if (!isObject(dependencies)) continue;
        for (const name of Object.keys(dependencies)) {
          if (isObject(value) && Object.hasOwn(value, name)) value = child(`${keyword}/${name}`, value);
        }
      }
    }
    return value;
  }
  return visit(graph.root, structuredClone(input), [], [], new Map());
}
