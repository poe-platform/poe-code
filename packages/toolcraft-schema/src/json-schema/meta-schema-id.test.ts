import { describe, expect, it } from "vitest";
import { compileJsonSchema } from "./index.js";

describe("built-in meta-schema $id validation", () => {
  const draft2020 = "https://json-schema.org/draft/2020-12/schema";
  const validator = compileJsonSchema({ $schema: draft2020, $ref: draft2020 });

  // Recorded JSON-Schema-Test-Suite result, revision
  // 64793fe67e1139a975f0ee09f2c942927c889f8a, tests/draft2020-12/id.json/0/1.
  it("rejects the recorded identifier name without a ref", () => {
    expect(validator.validate({ $defs: { A: { $id: "#foo" } } }).ok).toBe(false);
  });

  it.each([
    ["#foo", false],
    ["#/a/b", false],
    ["schema.json#foo", false],
    ["https://example.com/schema#foo", false],
    ["https://example.com/schema#/a/b", false],
    ["urn:example:schema#foo", false],
    ["urn:example:schema#/a/b", false],
    ["", true],
    ["#", true],
    ["schema.json", true],
    ["https://example.com/schema", true],
    ["https://example.com/schema#", true],
    ["urn:example:schema", true],
    ["urn:example:schema#", true],
    ["https://example.com/schema%23foo", true]
  ])("validates %j with fragment rule result %s", ($id, valid) => {
    expect(validator.validate({ $id }).ok).toBe(valid);
    expect(validator.validate({ $defs: { A: { $id } } }).ok).toBe(valid);

    const draft7 = "http://json-schema.org/draft-07/schema#";
    const legacyValidator = compileJsonSchema({ $schema: draft7, $ref: draft7 });
    expect(legacyValidator.validate({ $id }).ok).toBe(true);
    expect(legacyValidator.validate({ definitions: { A: { $id } } }).ok).toBe(true);
  });

  it("rejects a fragment after a nested base URI change", () => {
    expect(validator.validate({
      $id: "https://example.com/root",
      $defs: {
        A: { $id: "nested.json", $defs: { B: { $id: "#foo" } } }
      }
    })).toMatchObject({
      ok: false,
      issues: [{ path: ["$defs", "A", "$defs", "B", "$id"], keyword: "pattern" }]
    });
  });

  it.each([[null], [42], [false], [[]], [{}]])("rejects a non-string identifier: %j", ($id) => {
    expect(validator.validate({ $id }).ok).toBe(false);
  });

  it("accepts schemas without IDs and leaves literal data alone", () => {
    for (const schema of [true, false, {}, { $defs: { A: {} } }, {
      const: { $id: "#foo" },
      enum: [{ $id: "#bar" }],
      default: { $id: "#baz" }
    }]) {
      expect(validator.validate(schema).ok).toBe(true);
    }
  });
});
