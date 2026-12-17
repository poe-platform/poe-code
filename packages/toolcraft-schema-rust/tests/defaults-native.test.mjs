import assert from "node:assert/strict";
import { test } from "node:test";
import { compileJsonSchema } from "../dist/index.js";

test("defaults populate root values and tuple items without changing existing values", () => {
  assert.deepEqual(compileJsonSchema({ default: 3 }, { applyDefaults: true }).validate(undefined), {
    ok: true, value: 3
  });
  const item = { properties: { count: { default: 1 } } };
  for (const schema of [
    { prefixItems: [item], items: item },
    { $schema: "http://json-schema.org/draft-07/schema#", items: [item], additionalItems: item }
  ]) {
    assert.deepEqual(compileJsonSchema(schema, { applyDefaults: true }).validate([{}, {}, { count: null }]), {
      ok: true, value: [{ count: 1 }, { count: 1 }, { count: null }]
    });
  }
});

test("defaults resolve registered, dynamic and recursive references and stop reference cycles", () => {
  const resource = { properties: { count: { default: 1 } } };
  for (const reference of ["$ref", "$dynamicRef", "$recursiveRef"]) {
    const schema = { [reference]: "https://test.test/defaults" };
    assert.deepEqual(compileJsonSchema(schema, {
      applyDefaults: true, registry: { "https://test.test/defaults": resource }
    }).validate({}), { ok: true, value: { count: 1 } });
  }
  assert.deepEqual(compileJsonSchema({ $ref: "#", ...resource }, { applyDefaults: true }).validate({}), {
    ok: true, value: { count: 1 }
  });
});

test("default branch selection uses registered formats and preserves callback errors", () => {
  const schema = { anyOf: [
    { properties: { name: { format: "allowed" }, count: { default: 1 } } },
    { properties: { count: { default: 2 } } }
  ] };
  assert.deepEqual(compileJsonSchema(schema, {
    applyDefaults: true, formats: { allowed: () => false }
  }).validate({ name: "x" }), { ok: true, value: { name: "x", count: 2 } });
  const error = {};
  assert.throws(() => compileJsonSchema(schema, {
    applyDefaults: true, formats: { allowed: () => { throw error; } }
  }).validate({ name: "x" }), value => value === error);
});
