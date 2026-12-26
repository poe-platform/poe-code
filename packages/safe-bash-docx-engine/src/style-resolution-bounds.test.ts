import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { Document, DocumentBudget, WD_STYLE_TYPE, openDocumentStyleModel } from "./index.js";
import { textContext, textFixture } from "../tests/fixtures/text.js";
import { readPackage } from "../tests/assertions.js";

const input = new Uint8Array(readFileSync(new URL("../tests/fixtures/style-resolution.docx", import.meta.url)));
const parts = readPackage(input), decode = new TextDecoder();
const originalStyles = decode.decode(parts.get("word/styles.xml"));
const body = decode.decode(parts.get("word/document.xml")).match(/<w:body>([\s\S]*)<\/w:body>/)![1]!;

// The same twelve-paragraph DOCX with only unused character styles added.
it.each([0, 32, 96])("bounds live style resolution with %i unused styles", async unused => {
  const stylesXml = originalStyles.replace("</w:styles>", Array.from({ length: unused }, (_, index) =>
    `<w:style w:type="character" w:styleId="Unused${index}"><w:name w:val="Unused ${index}"/></w:style>`).join("") + "</w:styles>");
  const bytes = await textFixture(body, { styles: { kind: "styles", xml: stylesXml } });
  const original = bytes.slice(), budget = new DocumentBudget();
  const document = await Document(bytes, { ...textContext, budget });
  const styles = document.styles;
  expect(styles.length).toBe(81 + unused);
  const paragraphs = document.paragraphs;
  expect(paragraphs).toHaveLength(12);
  const resolve = () => paragraphs.map(paragraph => ({
    text: paragraph.text, id: paragraph.style?.style_id, name: paragraph.style?.name,
    runs: paragraph.runs.map(run => ({ text: run.text, id: run.style?.style_id, name: run.style?.name }))
  }));
  const filter = Array.prototype.filter;
  let candidates = 0;
  const observer = vi.spyOn(Array.prototype, "filter").mockImplementation(function (this: unknown[], predicate, thisArg) {
    if (this.some(node => node && typeof node === "object" && "localName" in node && node.localName === "style")) candidates += this.length;
    return filter.call(this, predicate, thisArg);
  });
  try {
    const before = budget.usage.work, first = resolve();
    expect(candidates).toBeLessThan((81 + unused + 2) * 20);
    expect(budget.usage.work - before).toBeGreaterThanOrEqual(candidates);
    candidates = 0;
    expect(resolve()).toEqual(first);
    expect(candidates).toBe(0);
    const warm = budget.usage.work;
    for (let index = 0; index < 12; index++) {
      expect(styles.default(WD_STYLE_TYPE.PARAGRAPH)?.style_id).toBe("Normal");
      expect(styles.get_by_id("Normal", WD_STYLE_TYPE.PARAGRAPH)?.name).toBe("Normal");
      expect(styles.get_by_id("Missing", WD_STYLE_TYPE.CHARACTER)?.style_id).toBe("DefaultParagraphFont");
    }
    expect(budget.usage.work - warm).toBeLessThan(500);
    expect(first.map(paragraph => paragraph.text)).toEqual(Array.from({ length: 12 }, (_, index) => `Row${String(index).padStart(4, "0")} with bold and café.`));
  } finally { observer.mockRestore(); }
  expect(bytes).toEqual(original);
});

it("charges cached style reads and still refuses exhausted work and cancellation", async () => {
  for (const boundary of ["work", "cancelled"] as const) {
    const controller = new AbortController(), budget = new DocumentBudget({ work: 1_000_000 }, controller.signal);
    const { styles } = await openDocumentStyleModel(undefined, { ...textContext, budget, signal: controller.signal });
    const style = styles.get_by_id("Normal", WD_STYLE_TYPE.PARAGRAPH)!;
    expect(styles.default(WD_STYLE_TYPE.PARAGRAPH)?.name).toBe("Normal");
    if (boundary === "work") budget.charge("work", budget.limits.work - budget.usage.work);
    else controller.abort();
    for (const read of [() => style.style_id, () => styles.default(WD_STYLE_TYPE.PARAGRAPH), () => styles.get_by_id("Normal", WD_STYLE_TYPE.PARAGRAPH)])
      expect(read).toThrowError(expect.objectContaining({ code: boundary === "work" ? "limit-exceeded" : "cancelled" }));
  }
});
