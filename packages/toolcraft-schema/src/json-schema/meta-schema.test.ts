import { describe, expect, it } from "vitest";
import { compileJsonSchema } from "./index.js";

const metaSchema = "https://json-schema.org/draft/2020-12/schema";
const validator = compileJsonSchema({ $schema: metaSchema, $ref: metaSchema });

describe("2020-12 meta-schema anchors", () => {
  it.each(["foo", "A_1", "_", "a-b.c_9"])("accepts %j", ($anchor) => {
    expect(validator.validate({ $anchor }).ok).toBe(true);
  });

  it.each(["", "1foo", "-foo", ".foo", "foo bar", "fóo", "foo\nbar", null, 1, [], {}])(
    "rejects %j", ($anchor) => {
      expect(validator.validate({ $anchor }).ok).toBe(false);
    }
  );

  const nestedSchemas = [
    ...["$defs", "definitions", "properties", "patternProperties", "dependentSchemas", "dependencies"]
      .map((keyword) => [keyword, (schema: unknown) => ({ [keyword]: { child: schema } })] as const),
    ...["allOf", "anyOf", "oneOf", "prefixItems"]
      .map((keyword) => [keyword, (schema: unknown) => ({ [keyword]: [schema] })] as const),
    ...["additionalProperties", "contentSchema", "contains", "else", "if", "items", "not", "propertyNames", "then",
      "unevaluatedItems", "unevaluatedProperties"]
      .map((keyword) => [keyword, (schema: unknown) => ({ [keyword]: schema })] as const)
  ];

  it.each(nestedSchemas)("checks anchors nested under %s", (_keyword, wrap) => {
    expect(validator.validate(wrap({ $anchor: "#foo" })).ok).toBe(false);
    expect(validator.validate(wrap({ $anchor: "A_1" })).ok).toBe(true);
    expect(validator.validate(wrap(false)).ok).toBe(true);
  });

  it("checks deeply nested schemas even when they change resource identifiers", () => {
    expect(validator.validate({
      $defs: { child: { $id: "https://example.com/child", properties: {
        value: { items: { $anchor: "#foo" } }
      } } }
    }).ok).toBe(false);
  });

  it("leaves instance data and unknown keywords untouched", () => {
    const data = { $anchor: "#foo" };
    expect(validator.validate({
      const: data, enum: [data], default: data, examples: [data], unknown: data,
      additionalItems: data, dependencies: { child: ["$anchor"] }
    }).ok).toBe(true);
  });

  it("keeps anchor validation specific to the 2020-12 meta-schema", () => {
    const draft7 = "http://json-schema.org/draft-07/schema#";
    expect(compileJsonSchema({ $schema: draft7, $ref: draft7 })
      .validate({ $anchor: "#foo" }).ok).toBe(true);
    expect(validator.validate(true).ok).toBe(true);
    expect(validator.validate(false).ok).toBe(true);
  });
});
