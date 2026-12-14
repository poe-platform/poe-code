import { expect, it, vi } from "vitest";
import { parseContentOperators } from "./operator-parser.js";

it.each([
  { name: "tokens", text: "1 2 m 3 4 l S ".repeat(100), count: 300, maximum: 2800,
    expected: [["m", [1, 2]], ["l", [3, 4]], ["S", []]] },
  { name: "inline bytes", text: "BI /W 1 /H 1 /BPC 8 /CS /G /F /ASCIIHexDecode ID " + "00".repeat(128) + "> EI Q",
    count: 2, maximum: 650, expected: [["BI", []], ["Q", []]] }
])("parses $name without forwarding generator resumes", ({ text, count, maximum, expected }) => {
  const bytes = new TextEncoder().encode(text);
  const prototype = Object.getPrototypeOf(Object.getPrototypeOf((function* () {})())) as Generator;
  const next = vi.spyOn(prototype, "next");
  let operators;
  let resumes;
  try {
    operators = [...parseContentOperators(bytes)];
    resumes = next.mock.calls.length;
  } finally { next.mockRestore(); }
  expect(operators).toHaveLength(count);
  expect(operators.slice(0, expected.length).map(value => [value.operator, value.operands.map(node => node.kind === "number" ? node.value : null)]))
    .toEqual(expected);
  const image = operators[0]?.inlineImage;
  if (image) expect(new TextDecoder().decode(bytes.subarray(image.start, image.end))).toBe("00".repeat(128) + ">");
  expect(resumes).toBeLessThan(maximum);
});
