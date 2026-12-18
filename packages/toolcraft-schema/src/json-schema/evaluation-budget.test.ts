import { expect, it, vi } from "vitest";
import { compileJsonSchema } from "./index.js";
import { projectJsonSchemaProperties } from "./properties.js";

function sharedReferences(depth: number) {
  const $defs: Record<string, unknown> = { leaf: { type: "string", format: "counted" } };
  let previous = "leaf";
  for (let index = 0; index < depth; index++) {
    const name = `level${index}`;
    $defs[name] = { allOf: [{ $ref: `#/$defs/${previous}` }, { $ref: `#/$defs/${previous}` }] };
    previous = name;
  }
  return { $defs, $ref: `#/$defs/${previous}` };
}

it.each([true, false])("bounds repeated allOf visits with a caller budget (format result: %s)", valid => {
  const visits: number[] = [];
  for (const depth of [1, 2, 3, 4]) {
    const counted = vi.fn(() => valid);
    expect(compileJsonSchema(sharedReferences(depth), { formats: { counted } }).validate("value").ok).toBe(valid);
    expect(counted).toHaveBeenCalledTimes(2 ** depth);
    counted.mockClear();
    const validator = compileJsonSchema(sharedReferences(depth), {
      maxEvaluations: 14, formats: { counted }
    });
    if (depth <= 2) {
      const result = validator.validate("value");
      expect(result.ok).toBe(valid);
      if (!result.ok) expect(result.issues).toHaveLength(2 ** depth);
    } else {
      expect(() => validator.validate("value")).toThrow("JSON Schema evaluation limit exceeded");
    }
    visits.push(counted.mock.calls.length);
  }
  expect(visits).toEqual([2, 4, 3, 2]);
});

it("preserves stateful format calls and ordered diagnostic paths below the limit", () => {
  const counted = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false)
    .mockReturnValueOnce(false).mockReturnValueOnce(true);
  const { $defs, $ref } = sharedReferences(1);
  const validator = compileJsonSchema({ $defs, properties: { a: { $ref }, b: { $ref } } }, {
    maxEvaluations: 20, formats: { counted }
  });
  const result = validator.validate({ a: "same", b: "same" });
  expect(counted).toHaveBeenCalledTimes(4);
  expect(result).toMatchObject({ ok: false, issues: [
    { path: ["a"], message: "must match format counted" },
    { path: ["b"], message: "must match format counted" }
  ] });
});

it("starts fresh after success, invalid data, budget exhaustion and callback exceptions", () => {
  const failure = new Error("callback cancelled");
  const counted = vi.fn((value: string) => {
    if (value === "throw") throw failure;
    return value !== "bad";
  });
  const validator = compileJsonSchema({ items: { format: "counted" } }, {
    maxEvaluations: 3, formats: { counted }
  });
  expect(validator.validate(["ok", "ok"]).ok).toBe(true);
  expect(validator.validate(["bad"]).ok).toBe(false);
  expect(() => validator.validate(["ok", "ok", "ok"])).toThrow("evaluation limit exceeded");
  expect(() => validator.validate(["throw"])).toThrow(failure);
  expect(validator.validate(["ok", "ok"]).ok).toBe(true);
});

it("shares the budget with default traversal and branch selection", () => {
  const validator = compileJsonSchema({ anyOf: [{ default: "value" }, { type: "string" }] }, {
    applyDefaults: true, maxEvaluations: 5
  });
  expect(() => validator.validate(undefined)).toThrow("evaluation limit exceeded");
  const repeated = compileJsonSchema(sharedReferences(4), { applyDefaults: true, maxEvaluations: 14 });
  expect(() => repeated.validate("value")).toThrow("evaluation limit exceeded");
});

it("shares a property validator's budget across candidate declarations", () => {
  const [property] = projectJsonSchemaProperties({ anyOf: [
    { properties: { value: { type: "string" } } },
    { properties: { value: { type: "number" } } }
  ] }, { maxEvaluations: 1 });
  expect(() => property!.validate("value")).toThrow("evaluation limit exceeded");
});

it.each([0, -1, 1.5, Infinity, NaN])("rejects invalid evaluation budgets %s", maxEvaluations => {
  expect(() => compileJsonSchema(true, { maxEvaluations })).toThrow("maxEvaluations");
});
