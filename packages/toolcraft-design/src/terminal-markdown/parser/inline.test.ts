import { describe, expect, it } from "vitest";
import { parseInline } from "./inline.js";

describe("Markdown character references", () => {
  it.each([
    ["A &amp; B", "A & B"],
    ["&copy; &NotEqualTilde;", "© ≂̸"],
    ["&#65; &#x1F30D; &#X000041;", "A 🌍 A"],
    ["&#0; &#xD800; &#1114112;", "� � �"],
    ["&amp;amp; &ast;word&ast;", "&amp; *word*"],
    ["&bsol;\nnext", "\\\nnext"],
    ["&#32;&#32;\nnext", "  \nnext"],
    ["\\&amp; &unknown; &copy &#65 &#x;", "&amp; &unknown; &copy &#65 &#x;"],
    ["&#00000065; &#x00000041;", "&#00000065; &#x00000041;"]
  ])("decodes text without reinterpreting syntax: %s", (source, value) => {
    expect(parseInline(source)).toEqual([{ type: "text", value }]);
  });

  it("decodes nested text while leaving code literal", () => {
    expect(parseInline("*&copy;* [`&amp;` &amp;](url)")).toEqual([
      { type: "emphasis", children: [{ type: "text", value: "©" }] },
      { type: "text", value: " " },
      { type: "link", url: "url", children: [
        { type: "inlineCode", value: "&amp;" },
        { type: "text", value: " &" }
      ] }
    ]);
  });

  it("keeps source byte ranges after decoding Unicode references", () => {
    const source = "é &#x1F30D; *&copy;*";
    const nodes = parseInline(source, { offset: 7 });
    expect(nodes[0]).toMatchObject({ type: "text", value: "é 🌍 " });
    expect(nodes[0].range).toEqual({ start: 7, end: 7 + new TextEncoder().encode("é &#x1F30D; ").length });
    expect(nodes[1].range?.end).toBe(7 + new TextEncoder().encode(source).length);
  });

  it("decodes image descriptions while preserving references inside code", () => {
    expect(parseInline("![&copy; *&#65;* `&amp;` \\&amp;](image.png)")).toEqual([
      { type: "image", url: "image.png", alt: "© A &amp; &amp;" }
    ]);
  });
});
