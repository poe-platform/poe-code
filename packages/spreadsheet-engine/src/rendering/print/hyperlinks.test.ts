import { expect, it } from "vitest";
import type { ImportedValue } from "@poe-code/spreadsheet-ast";
import { cellPrintStyle } from "./cell-style.js";

const node = (name: string, attributes: Record<string, string> = {}, children: ImportedValue[] = [], text = "") => ({
  name, namespace: "http://www.gnumeric.org/v10.dtd", text, children,
  attributes: Object.entries(attributes).map(([name, value]) => ({ name, namespace: "", value }))
});
const font = node("Font", { Bold: "1", Underline: "1", Unit: "12" }, [], "Calibri");
const border = node("StyleBorder", {}, [node("Bottom", { Style: "1", Color: "0:0:FFFF" })]);

for (const [type, target] of [
  ["GnmHLinkCurWB", "Offering!$B$2"], ["GnmHLinkURL", "https://example.invalid/private"],
  ["GnmHLinkEMail", "mailto:person@example.invalid"], ["GnmHLinkExternal", "file:///private/book.xlsx"]
]) for (const children of [[], [font], [border], [font, border]]) {
  it(`projects ${type} metadata without changing ${children.map(child => child.name).join("/") || "default"} painting`, () => {
    const plain = { gnumeric: node("Style", { Fore: "0:0:FFFF" }, children) };
    const linked = { gnumeric: node("Style", { Fore: "0:0:FFFF" }, [node("HyperLink", { type: type!, target: target!, tip: "Open target" }), ...children]) };
    const original = structuredClone(linked);
    const {uri, ...paint} = cellPrintStyle(linked, () => {});
    expect(paint).toEqual(cellPrintStyle(plain, () => {}));
    expect(uri).toBe(type === "GnmHLinkURL" || type === "GnmHLinkEMail" ? target : undefined);
    expect(linked).toEqual(original);
  });
}

it("still rejects unsupported paint effects and malformed hyperlink children", () => {
  const link = node("HyperLink", { type: "GnmHLinkCurWB", target: "Offering!$B$2" });
  for (const children of [[link, node("UnknownEffect")], [link, link], [{ ...link, namespace: "urn:foreign" }], [{ ...link, children: [font] }]]) {
    expect(() => cellPrintStyle({ gnumeric: node("Style", {}, children) }, () => {})).toThrow("PDF styled or merged cells");
  }
});
