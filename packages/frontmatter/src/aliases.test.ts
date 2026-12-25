import { describe, expect, it, vi } from "vitest";
import { Document } from "yaml";
import { parseFrontmatterDocument } from "./index.js";

describe.each(["\n", "\r\n", "\r"])("alias diagnostics with %j line endings", (eol) => {
  it.each([
    { name: "missing", lines: ["a: *missing"] },
    { name: "later", lines: ["a: *later", "b: &later 1"] }
  ])("returns a source diagnostic for unresolved alias $name", ({ name, lines }) => {
    const body = ["# Body", "", "Content"].join(eol);
    const source = ["---", "title: Example", ...lines, "---", body].join(eol);
    const result = parseFrontmatterDocument(source);
    const start = source.indexOf(`*${name}`);

    expect(result).toMatchObject({
      frontmatter: {},
      body,
      errors: [
        {
          message: `Unresolved alias (the anchor must be set before the alias): ${name}`,
          pos: [start, start + name.length + 1]
        }
      ]
    });
    expect(result.lineCounter.linePos(start)).toEqual({ line: 3, col: 4 });
  });

  it("materializes aliases whose anchors precede them", () => {
    const result = parseFrontmatterDocument(
      ["---", "a: &value 1", "b: *value", "---", "Body"].join(eol)
    );

    expect(result).toMatchObject({ frontmatter: { a: 1, b: 1 }, body: "Body", errors: [] });
  });
});

it("returns a diagnostic when YAML materialization exceeds the alias limit", () => {
  const source = [
    "---",
    "a: &value [1]",
    `b: [${Array(101).fill("*value").join(", ")}]`,
    "---",
    "Body"
  ].join("\n");

  expect(parseFrontmatterDocument(source)).toMatchObject({
    frontmatter: {},
    body: "Body",
    errors: [{ message: "Excessive alias count indicates a resource exhaustion attack" }]
  });
});

it.each([new TypeError("programmer error"), new ReferenceError("programmer error")])(
  "does not hide unrelated materialization exceptions: %s",
  (error) => {
    const spy = vi.spyOn(Document.prototype, "toJSON").mockImplementation(() => {
      throw error;
    });
    try {
      expect(() => parseFrontmatterDocument("---\na: 1\n---\nBody")).toThrow(error);
    } finally {
      spy.mockRestore();
    }
  }
);
