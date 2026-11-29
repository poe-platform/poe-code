import { expect, it } from "vitest";
import { resolveGlyphNameOptional } from "./standard14.js";

it.each([
  ["Lslash", "Ł"], ["lslash", "ł"], ["dotlessi", "ı"],
  ["Scedilla", "Ş"], ["Gbreve", "Ğ"],
  ["alpha", "α"], ["beta", "β"], ["pi", "π"], ["gamma", "γ"], ["Alpha", "Α"],
  ["summation", "∑"], ["infinity", "∞"], ["lessequal", "≤"], ["arrowright", "→"],
  ["afii10017", "А"], ["approxequal", "≈"], ["checkmark", "✓"],
  ["nbspace", "\u00a0"], ["sfthyphen", "\u00ad"],
  ["Lslash.swash", "Ł"], ["alpha_beta", "αβ"], ["Lslash_dotlessi.swash", "Łı"],
  ["Euro", "€"], ["emdash", "—"], ["Omega", "Ω"], ["Delta", "∆"], ["mu", "µ"],
  ["_", "_"], ["fi", "fi"], ["fi.swash", "ﬁ"], ["uni20AC", "€"], ["u1F600", "😀"],
])("resolves Adobe glyph name %s", (name, expected) => {
  expect(resolveGlyphNameOptional(name)).toBe(expected);
});

it("leaves unknown glyph names unresolved", () => {
  expect(resolveGlyphNameOptional("unknownGlyph")).toBeUndefined();
});
