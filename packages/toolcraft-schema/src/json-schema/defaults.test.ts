import { expect, it } from "vitest";
import { compileJsonSchema } from "./index.js";

it("fills referenced nested defaults without mutating input", () => {
  const schema = { type: "object", properties: { config: { $ref: "#/$defs/config" } }, $defs: {
    config: { type: "object", properties: { count: { type: "integer", default: 3 } }, required: ["count"] }
  } };
  const input = { config: {} };
  expect(compileJsonSchema(schema).validate(input).ok).toBe(false);
  expect(compileJsonSchema(schema, { applyDefaults: true }).validate(input)).toEqual({ ok: true, value: { config: { count: 3 } } });
  expect(input).toEqual({ config: {} });
});

it.each(["oneOf", "anyOf"])("keeps %s alternatives isolated and does not guess ambiguous defaults", keyword => {
  const schema = { [keyword]: [
    { properties: { kind: { const: "a" }, count: { default: 1 } }, required: ["kind", "count"], additionalProperties: false },
    { properties: { kind: { const: "b" }, label: { default: "B" } }, required: ["kind", "label"], additionalProperties: false }
  ] };
  const validator = compileJsonSchema(schema, { applyDefaults: true });
  expect(validator.validate({ kind: "a" })).toEqual({ ok: true, value: { kind: "a", count: 1 } });
  expect(validator.validate({ kind: "b" })).toEqual({ ok: true, value: { kind: "b", label: "B" } });
  expect(validator.validate({ kind: "c" }).ok).toBe(false);
  const ambiguous = compileJsonSchema({ [keyword]: [
    { properties: { value: { default: 1 } } }, { properties: { value: { default: 2 } } }
  ] }, { applyDefaults: true });
  const result = ambiguous.validate({});
  if (keyword === "oneOf") expect(result.ok).toBe(false);
  else expect(result).toEqual({ ok: true, value: {} });
});

it("applies allOf, selected conditions, dependencies and array item defaults", () => {
  const schema = { type: "object", properties: { enabled: { type: "boolean" }, rows: { type: "array", items: {
    type: "object", properties: { count: { default: 0 } }, required: ["count"]
  } } }, allOf: [{ properties: { common: { default: "yes" } } }],
  if: { properties: { enabled: { const: true } }, required: ["enabled"] },
  then: { properties: { active: { default: true } } }, else: { properties: { inactive: { default: true } } },
  dependentSchemas: { enabled: { properties: { dependent: { default: 1 } } } } };
  expect(compileJsonSchema(schema, { applyDefaults: true }).validate({ enabled: true, rows: [{}, { count: 2 }] }))
    .toEqual({ ok: true, value: { enabled: true, rows: [{ count: 0 }, { count: 2 }], common: "yes", active: true, dependent: 1 } });
});

it("fills defaults in recursive data without expanding an endless default tree", () => {
  const schema = { type: "object", default: {}, properties: { count: { default: 1 }, child: { $ref: "#" } } };
  expect(compileJsonSchema(schema, { applyDefaults: true }).validate({ child: {} }))
    .toEqual({ ok: true, value: { count: 1, child: { count: 1 } } });
});

it("preserves own prototype-like keys and isolates mutable defaults", () => {
  const schema = JSON.parse('{"properties":{"__proto__":{"default":{"items":[]}}}}');
  const validator = compileJsonSchema(schema, { applyDefaults: true });
  const first = validator.validate({});
  expect(first.ok).toBe(true);
  if (!first.ok) return;
  const value = first.value as Record<string, { items: number[] }>;
  expect(Object.hasOwn(value, "__proto__")).toBe(true);
  value.__proto__!.items.push(1);
  expect(validator.validate({})).toEqual({ ok: true, value: JSON.parse('{"__proto__":{"items":[]}}') });
});

it("ignores draft-7 reference sibling defaults", () => {
  const schema = { $schema: "http://json-schema.org/draft-07/schema#", properties: {
    count: { $ref: "#/$defs/count", default: 99 }
  }, $defs: { count: { type: "integer", default: 1 } } };
  expect(compileJsonSchema(schema, { applyDefaults: true }).validate({})).toEqual({ ok: true, value: { count: 1 } });
});
