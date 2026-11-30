import { expect, it } from "vitest";
import { createFormattingCapability } from "../formatting.js";
import type { CapabilityContext } from "../contracts.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 1000, sheets: 10, operations: 100, workbookWork: 100000 }, own() {}
};
it.each([
  [12, '"+"*.0;"-"* 0;"zero"*.', '+.......12'],
  [-12, '"+"*.0;"-"* 0;"zero"*.', '-       12'],
  [0, '"+"*.0;"-"* 0;"zero"*.', 'zero......'],
  [-12, '[<0]"-"*.0;0', '-.......12'],
  [12, '"*"0', '*12'],
  [12, '\\*0', '*12'],
  [12, '"."0', '.12'],
  [12, '*"0', '""""""""12'],
  [12, '*\\0', '\\\\\\\\\\\\\\\\12'],
] as const)("fills selected numeric section %s %s", async (value, pattern, expected) => {
  expect(await createFormattingCapability().format({kind: "number", value}, pattern, context,
    {fillLayout: {width: 10, measure: text => text.length}})).toBe(expected);
});
it("keeps unlimited-width output unchanged and does not fill overflowing cells", async () => {
  const format = createFormattingCapability();
  expect(await format.format({kind: "number", value: -1234}, '0;"-"*.0', context)).toBe('-1234');
  expect(await format.format({kind: "number", value: -1234}, '0;"-"*.0', context,
    {fillLayout: {width: 3, measure: text => text.length}})).toBe('-1234');
});

it("bounds fill allocation and ignores zero-width glyphs", async () => {
  const format = createFormattingCapability();
  await expect(format.format({kind: "number", value: 1}, '*.0', context,
    {fillLayout: {width: 1e12, measure: text => text.length}})).rejects.toThrow("fill limit exceeded");
  expect(await format.format({kind: "number", value: 1}, '*.0', context,
    {fillLayout: {width: 10, measure: text => text === "." ? 0 : text.length}})).toBe("1");
});
