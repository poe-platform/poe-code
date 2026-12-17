import { expect, it } from "vitest";
import { compileJsonSchema } from "./index.js";

it("validates large arrays without retaining per-item results", () => {
  const value = Array(200_000).fill(1);
  const result = compileJsonSchema({ items: { type: "integer" } }).validate(value);
  expect(result.ok).toBe(true);
  if (result.ok) expect(result.value).toBe(value);
});

it.each([false, true])("preserves every large-array error in order (nested: %s)", (nested) => {
  const items = { type: "integer" };
  const schema = nested ? { items: { items } } : { items };
  const invalid = Array(150_000).fill("invalid");
  const result = compileJsonSchema(schema).validate(nested ? [invalid] : invalid);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.issues).toHaveLength(invalid.length);
  expect(result.issues.every((issue, index) =>
    issue.path.join("/") === (nested ? `0/${index}` : String(index)) &&
    issue.keyword === "type"
  )).toBe(true);
});
