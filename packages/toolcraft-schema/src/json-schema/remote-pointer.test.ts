import { describe, expect, it, vi } from "vitest";
import { compileJsonSchema } from "./index.js";

const remoteUri = "http://localhost:1234/subSchemas.json";

describe.each([
  "http://json-schema.org/draft-07/schema#",
  "https://json-schema.org/draft/2020-12/schema"
])("JSON Pointer targets under arbitrary keys (%s)", ($schema) => {
  // Recorded JSON-Schema-Test-Suite results at revision
  // 64793fe67e1139a975f0ee09f2c942927c889f8a, tests/draft7/refRemote.json
  // groups "fragment within remote ref" and "ref within remote ref".
  it.each(["integer", "refToInteger"])("resolves the recorded /%s target", (key) => {
    const validator = compileJsonSchema({ $schema, $ref: `${remoteUri}#/${key}` }, {
      registry: {
        [remoteUri]: {
          integer: { type: "integer" },
          refToInteger: { $ref: "#/integer" }
        }
      }
    });
    expect(validator.validate(1).ok).toBe(true);
    expect(validator.validate("a").ok).toBe(false);
  });

  it("compiles only referenced targets and their schema children", () => {
    const validator = compileJsonSchema({
      $schema,
      $ref: "#/custom/entry",
      custom: {
        unused: { type: "not a schema", $ref: "https://missing.invalid/schema" },
        entry: { properties: { value: { $ref: "#/custom/integer" } } },
        integer: { type: "integer" }
      }
    });
    expect(validator.validate({ value: 1 }).ok).toBe(true);
    expect(validator.validate({ value: "a" })).toMatchObject({
      ok: false, issues: [{ path: ["value"], keyword: "type" }]
    });
  });

  it("preserves the nearest schema resource scope through unknown containers", () => {
    const validator = compileJsonSchema({
      $schema, $ref: `${remoteUri}#/definitions/scoped/custom/entry`
    }, {
      registry: {
        [remoteUri]: {
          $id: "https://example.test/base/document.json",
          definitions: {
            scoped: {
              $id: "nested/schema.json",
              custom: {
                $id: "https://ignored.invalid/",
                entry: { $ref: "integer.json" }
              }
            }
          }
        },
        "https://example.test/base/nested/integer.json": { type: "integer" }
      }
    });
    expect(validator.validate(1).ok).toBe(true);
    expect(validator.validate("a").ok).toBe(false);
  });

  it("honors an on-demand target's ID and recursive local references", () => {
    const validator = compileJsonSchema({ $schema, $ref: `${remoteUri}#/tree` }, {
      registry: {
        [remoteUri]: {
          tree: {
            $id: "tree.json",
            type: "object",
            properties: {
              value: { type: "integer" },
              child: { $ref: "#" }
            }
          }
        }
      }
    });
    expect(validator.validate({ child: { value: 1 } }).ok).toBe(true);
    expect(validator.validate({ child: { value: "a" } }).ok).toBe(false);
  });

  it.each([["0", true], ["1", false]])("resolves boolean array target %s", (index, valid) => {
    const validator = compileJsonSchema({ $schema, $ref: `${remoteUri}#/custom/${index}` }, {
      registry: { [remoteUri]: { custom: [true, false] } }
    });
    expect(validator.validate("anything").ok).toBe(valid);
  });

  it("decodes URI fragments before JSON Pointer escapes", () => {
    const validator = compileJsonSchema({
      $schema, $ref: `${remoteUri}#%2Fcustom%2Fa~1b~0c%20%25%2F`
    }, {
      registry: { [remoteUri]: { custom: { "a/b~c %": { "": { type: "integer" } } } } }
    });
    expect(validator.validate(1).ok).toBe(true);
    expect(validator.validate("a").ok).toBe(false);
  });

  it.each(["/missing", "/value", "/custom/01", "/custom/-", "/__proto__"])(
    "rejects absent or non-schema targets at %s", (pointer) => {
      expect(() => compileJsonSchema({ $schema, $ref: `${remoteUri}#${pointer}` }, {
        registry: { [remoteUri]: { value: 1, custom: [true, true] } }
      })).toThrow("Unresolvable $ref");
    }
  );

  it("checks nested references at compile time without fetching", () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected fetch"));
    try {
      expect(() => compileJsonSchema({ $schema, $ref: `${remoteUri}#/entry` }, {
        registry: { [remoteUri]: { entry: { $ref: "https://missing.invalid/schema" } } }
      })).toThrow("Unresolvable $ref: https://missing.invalid/schema");
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });
});

it("charges on-demand targets against the shared evaluation budget", () => {
  const schema = { $ref: `${remoteUri}#/entry` };
  const registry = {
    [remoteUri]: {
      entry: { allOf: [{ $ref: "#/integer" }, { $ref: "#/integer" }] },
      integer: { type: "integer" }
    }
  };
  const validator = compileJsonSchema(schema, { registry, maxEvaluations: 6 });
  expect(validator.validate(1).ok).toBe(true);
  expect(validator.validate("a").ok).toBe(false);
  const bounded = compileJsonSchema(schema, { registry, maxEvaluations: 5 });
  expect(() => bounded.validate(1)).toThrow("JSON Schema evaluation limit exceeded");
  expect(() => bounded.validate(1)).toThrow("JSON Schema evaluation limit exceeded");
});
