import assert from "node:assert/strict";
import { test } from "node:test";
import { compileJsonSchema, projectJsonSchemaProperties } from "../dist/index.js";

test("pointer targets preserve nested annotations and property candidate ownership", () => {
  const uri = "https://example.test/source.json";
  const target = {
    type: "object",
    properties: { count: { type: "integer" } },
    "allOf/0": { untouched: [true, { value: 1 }] },
    custom: { nested: { $id: "https://ignored.invalid/", value: [1, 2] } }
  };
  const registry = {
    [uri]: {
      definitions: {
        scoped: {
          $id: "nested/schema.json",
          custom: [{ properties: { "a/b~c": target } }]
        }
      }
    }
  };
  const properties = projectJsonSchemaProperties({
    $ref: `${uri}#/definitions/scoped/custom/0`
  }, { registry });
  assert.equal(properties.length, 1);
  assert.equal(properties[0].name, "a/b~c");
  assert.deepEqual(properties[0].schemas, [target]);
  target.properties.count.type = "string";
  properties[0].schemas[0].properties.count.type = "boolean";
  assert.equal(properties[0].validate({ count: 1 }).ok, true);
  assert.equal(properties[0].validate({ count: "a" }).ok, false);
});

test("newly reached targets resolve references in documents already visited", () => {
  const first = "https://example.test/first";
  const second = "https://example.test/second";
  const validator = compileJsonSchema({ $ref: `${first}#/start` }, {
    registry: {
      [first]: { start: { $ref: `${second}#/next` }, end: { $ref: "#/integer" }, integer: { type: "integer" } },
      [second]: { next: { $ref: `${first}#/end` } }
    }
  });
  assert.equal(validator.validate(1).ok, true);
  assert.equal(validator.validate("a").ok, false);
});

test("on-demand target patterns keep host SyntaxError diagnostics", () => {
  const pattern = "[";
  assert.throws(() => compileJsonSchema({ $ref: "#/custom", custom: { pattern } }),
    (error) => error instanceof SyntaxError && error.message.includes("Unterminated character class"));
});

test("unknown-container traversal retains the schema nesting ceiling", () => {
  let custom = true;
  for (let index = 0; index < 130; index++) custom = { custom };
  assert.throws(() => compileJsonSchema({ ...custom, $ref: `#${"/custom".repeat(130)}` }),
    { message: "Schema resource limit exceeded" });
});
