import { expect, it } from "vitest";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const position = { sheet: "Checks", row: 0, column: 1 };

it.each(["NC.4", "Rate.Commission", "_rate.part", "A1.part", "_xlpm.rate.part"])("preserves Excel name %s through internal calculation syntax", name => {
  const parsed = parseExpression(`=${name}`, { grammar: excelGrammar, position });
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) return;
  expect(parsed.document.root).toMatchObject({ kind: "name", name });
  const internal = serializeExpression(parsed.document, gnumericGrammar, false, true);
  const names: string[] = [];
  const restored = parseExpression(internal, { position, onName: name => names.push(name) });
  expect(restored.ok).toBe(true);
  if (!restored.ok) return;
  expect(restored.document.root).toMatchObject({ kind: "name", name });
  expect(names).toEqual([name]);
  expect(serializeExpression(restored.document, excelGrammar, false, true)).toBe(`=${name}`);
});

it.each(["NC.4", "Rate.Commission", ".Name", "Name$", "R1C1"])("keeps native name restrictions for %s", name => {
  expect(parseExpression(`=${name}`, { grammar: gnumericGrammar, position }).ok).toBe(false);
});

it.each([".Name", "Name$", "R1C1"])("keeps Excel name restrictions for %s", name => {
  expect(parseExpression(`=${name}`, { grammar: excelGrammar, position }).ok).toBe(false);
});

it.each(['=@name:""', '=@name:NC.4', '=@name:"NC.4'])("rejects malformed internal name %s", source => {
  expect(parseExpression(source, { position }).ok).toBe(false);
});

it("keeps internal name syntax out of Excel formulas", () => {
  expect(parseExpression('=@name:"NC.4"', { grammar: excelGrammar, position }).ok).toBe(false);
});

it("retains the existing internal spelling of ordinary Excel lambda parameters", () => {
  const parsed = parseExpression("=_xlpm.value", { grammar: excelGrammar, position });
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) return;
  expect(serializeExpression(parsed.document, gnumericGrammar, false, true)).toBe("=_xlpm.value");
});
