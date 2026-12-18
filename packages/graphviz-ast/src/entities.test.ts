import { expect, test, vi } from "vitest";
import { decodeEntities, labelLines } from "./metrics.js";

test("decodes named and numeric HTML entities without decoding replacements again", () => {
  expect(labelLines("<&amp; &lt; &gt; &quot; &apos; &nbsp; &#65; &#x1f98b; &amp;lt;>", "", true))
    .toEqual(["& < > \" '   A 🦋 &lt;"]);
});

test.each([
  ["&missing; &; &#0; &#1114112;", "&missing; &; &#0; &#1114112;"],
  ["&missing&amp; &&lt; &tail", "&missing& &< &tail"],
  ["&#x41&unknown; &#x42tail;", "A B"]
])("preserves existing malformed entity handling: %s", (input, expected) => {
  expect(decodeEntities(input)).toBe(expected);
});

for (const length of [8, 16, 32]) {
  test.each([
    "&".repeat(length),
    `${"&unknown".repeat(length)};`,
    `${"&#xZZ".repeat(length)};`,
    `${"&".repeat(length)}amp;`
  ])("does not rescan or slice overlapping entity suffixes: %s", (input) => {
    const indexOf = String.prototype.indexOf;
    const slice = String.prototype.slice;
    let scanned = 0;
    let sliced = 0;
    const search = vi.spyOn(String.prototype, "indexOf").mockImplementation(function (
      this: string, value: string, start = 0
    ) {
      const end = indexOf.call(this, value, start);
      if (this === input) scanned += (end < 0 ? input.length : end + value.length) - start;
      return end;
    });
    const copy = vi.spyOn(String.prototype, "slice").mockImplementation(function (
      this: string, start = 0, end = this.length
    ) {
      if (this === input) sliced += end - start;
      return slice.call(this, start, end);
    });
    let result: string;
    try {
      result = decodeEntities(input);
    } finally {
      search.mockRestore();
      copy.mockRestore();
    }
    expect(result).toBe(input.endsWith("amp;") ? "&".repeat(length) : input);
    expect(scanned).toBeLessThanOrEqual(input.length * 2);
    expect(sliced).toBeLessThanOrEqual(input.length * 2);
  });
}
