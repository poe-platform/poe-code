import assert from "node:assert/strict";
import { test } from "node:test";
import { compileJsonSchema, projectJsonSchemaProperties } from "../dist/index.js";

test("budget exhaustion is a RangeError and leaves the validator reusable", () => {
  const validator = compileJsonSchema({ items: true }, { maxEvaluations: 1 });
  assert.throws(() => validator.validate([1]), {
    name: "RangeError", message: "JSON Schema evaluation limit exceeded"
  });
  assert.equal(validator.validate([]).ok, true);
  const [property] = projectJsonSchemaProperties({ anyOf: [
    { properties: { value: true } }, { properties: { value: false } }
  ] }, { maxEvaluations: 1 });
  assert.throws(() => property.validate(1), { name: "RangeError" });
});

test("a format callback's own limit error retains its identity", () => {
  const failure = new Error("JSON Schema evaluation limit exceeded");
  const validator = compileJsonSchema({ format: "custom" }, {
    formats: { custom() { throw failure; } }, maxEvaluations: 1
  });
  assert.throws(() => validator.validate("value"), error => error === failure);
});
