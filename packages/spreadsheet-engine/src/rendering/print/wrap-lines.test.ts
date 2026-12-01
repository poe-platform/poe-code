import {expect, it} from "vitest";
import {wrapPrintLine} from "./wrap-lines.js";

it.each([
  ["alpha beta gamma", 6, ["alpha", "beta", "gamma"]],
  ["abcdefgh", 3, ["ab", "cd", "ef", "gh"]],
  ["alpha-beta", 6, ["alpha-", "beta"]],
  ["a  b", 2, ["a", "b"]],
  ["a\u0301bc", 1, ["a\u0301", "b", "c"]],
  ["", 1, [""]]
] as const)("wraps %s without splitting graphemes", (value, width, expected) => {
  expect(wrapPrintLine(value, width, text => Array.from(new Intl.Segmenter("und", {granularity: "grapheme"}).segment(text)).length, () => {}).map(line => line.text)).toEqual(expected);
});
it("charges wrapping work and propagates cancellation", () => {
  const reason = new Error("stop");
  expect(() => wrapPrintLine("a long string", 2, text => text.length, () => {throw reason;})).toThrow(reason);
});

it("does not insert word hyphens in punctuation", () => {
  expect(wrapPrintLine("...,,,,...", 4, text => text.length, () => {}).every(line => !line.hyphen)).toBe(true);
});
it("draws discretionary hyphens only at selected line breaks", () => {
  const measure = (text: string) => text.split("­").join("").length;
  expect(wrapPrintLine("extra­ordinary", 8, measure, () => {})).toEqual([
    {text: "extra­", hyphen: true}, {text: "ordinary", hyphen: false}
  ]);
});

it("does not insert hyphens after Common-script digits", () => {
  expect(wrapPrintLine("123456789", 4, text => text.length, () => {})).toEqual([
    {text: "1234", hyphen: false}, {text: "5678", hyphen: false}, {text: "9", hyphen: false}
  ]);
});

it("measures repeated words with their source offsets for rich-text sizes", () => {
  const value = "word word word";
  expect(wrapPrintLine(value, 9, (text, offset) => [...text].reduce((width, _, index) => width + (offset + index >= 5 && offset + index < 9 ? 2 : 1), 0), () => {}).map(line => line.text))
    .toEqual(["word", "word", "word"]);
});


it("ignores trailing NBSPs only for Calc wrapping", () => {
  const measure = (text: string) => text.length;
  const value = "Numerator" + "\u00a0".repeat(5) + " ";
  expect(wrapPrintLine(value, 10, measure, () => {}, true)).toEqual([{text: "Numerator", hyphen: false}]);
  expect(wrapPrintLine(value, 10, measure, () => {}).length).toBeGreaterThan(1);
});

it("keeps interior NBSPs nonbreaking and visible words wrapping in Calc", () => {
  const measure = (text: string) => text.length;
  for (const value of ["a b\u00a0c", "abcdefgh", "\u00a0 abc", "a\u00a0b c"]) {
    expect(wrapPrintLine(value + "\u00a0 ", 3, measure, () => {}, true))
      .toEqual(wrapPrintLine(value, 3, measure, () => {}));
  }
  expect(wrapPrintLine("a b\u00a0c", 3, measure, () => {}, true).map(line => line.text)).toEqual(["a", "b\u00a0c"]);
  expect(wrapPrintLine("\u00a0 ", 1, measure, () => {}, true)).toEqual([{text: "", hyphen: false}]);
});
