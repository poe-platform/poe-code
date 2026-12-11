import { expect, it } from "vitest";
import { DocumentBudget, extractDocumentText, openDocumentLocations } from "./index.js";
import { paragraph, textContext, textFixture, w } from "../tests/fixtures/text.js";

const mappings = [["Symbol", "F0B1", "±"], ["Symbol", "F061", "α"], ["Wingdings", "F0FC", "✔"]] as const;
const symbol = (font: string, char: string) => `<w:sym w:font="${font}" w:char="${char}"/>`;
const content = (xml: string) => `<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Before</w:t>${xml}<w:t>After</w:t></w:r></w:p>`;

it.each(mappings)("retains %s/%s in body and header text", async (font, char, unicode) => {
  for (const strict of [false, true]) {
    const body = content(symbol(font, char));
    const bytes = await textFixture(body + '<w:sectPr><w:headerReference w:type="default" r:id="header"/></w:sectPr>', {
      header: { kind: "header", xml: `<w:hdr xmlns:w="${w}">${body}</w:hdr>` }
    }, strict);
    const before = bytes.slice();
    for (const scope of [undefined, "all-stories"] as const) {
      const result = await extractDocumentText(bytes, textContext, scope ? { scope } : {});
      const text = `Before${unicode}After`;
      expect(result.text).toBe(scope ? `${text}\n\n${text}` : text);
      expect(result.warnings).toEqual([]);
      expect(result.segments.filter(segment => segment.text === unicode)).toHaveLength(scope ? 2 : 1);
      expect(result.segments.find(segment => segment.text === unicode)).toMatchObject({
        kind: "text", formatting: { bold: true }, location: { kind: "run" }
      });
    }
    expect(bytes).toEqual(before);
  }
});

it("preserves consecutive symbols and ordinary Unicode text in order", async () => {
  const bytes = await textFixture(content(mappings.map(([font, char]) => symbol(font, char)).join("")) + paragraph("±α✔"));
  for (const scope of ["body", "all-stories"] as const)
    expect((await extractDocumentText(bytes, textContext, { scope })).text).toBe("Before±α✔After\n±α✔");
});

it.each([["Symbol", "00b1", "±"], ["Symbol", "0061", "α"], ["Wingdings", "f0fc", "✔"], ["Wingdings", "00fc", "✔"]])("reads hexadecimal spelling %s/%s", async (font, char, unicode) => {
  expect((await extractDocumentText(await textFixture(content(symbol(font, char))), textContext)).text).toBe(`Before${unicode}After`);
});

it.each([
  ['w:font="Unknown" w:char="F0B1"'],
  ['w:font="Symbol" w:char="F000"'],
  ['w:font="Wingdings" w:char="FFFF"'],
  ['w:font="Symbol" w:char="F1B1"'],
  ['w:font="Symbol" w:char="F0B1junk"'],
  ['w:font="Symbol"'],
  ['w:char="F0B1"']
])("rejects unsupported symbols explicitly: %s", async attributes => {
  const bytes = await textFixture(content(`<w:sym ${attributes}/>`));
  const before = bytes.slice();
  for (const scope of ["body", "all-stories"] as const)
    await expect(extractDocumentText(bytes, textContext, { scope })).rejects.toMatchObject({
      code: "unsupported-profile", message: expect.stringContaining("symbol")
    });
  expect(bytes).toEqual(before);
});

it("rejects an unsupported symbol in a selected header without affecting body-only extraction", async () => {
  const bytes = await textFixture(paragraph("Body") + '<w:sectPr><w:headerReference w:type="default" r:id="header"/></w:sectPr>', {
    header: { kind: "header", xml: `<w:hdr xmlns:w="${w}">${content(symbol("Unknown", "F0B1"))}</w:hdr>` }
  });
  expect((await extractDocumentText(bytes, textContext)).text).toBe("Body");
  await expect(extractDocumentText(bytes, textContext, { scope: "all-stories" })).rejects.toMatchObject({ code: "unsupported-profile" });
});

it("ignores unsupported symbols outside the selected text and field results", async () => {
  const unknown = symbol("Unknown", "F0B1");
  const bytes = await textFixture(content(unknown) + `<w:p><w:r><w:fldChar w:fldCharType="begin"/>${unknown}<w:fldChar w:fldCharType="separate"/>${symbol("Symbol", "F0B1")}<w:fldChar w:fldCharType="end"/></w:r></w:p>`);
  expect((await extractDocumentText(bytes, textContext, { paragraph: 2 })).text).toBe("±");
});

it("preserves symbol revision views, limits and cancellation", async () => {
  const bytes = await textFixture(`<w:p><w:del w:id="1"><w:r>${symbol("Symbol", "F061")}</w:r></w:del><w:ins w:id="2"><w:r>${symbol("Wingdings", "F0FC")}</w:r></w:ins></w:p>`);
  for (const [view, text] of [["final", "✔"], ["original", "α"], ["all", "α✔"]] as const)
    expect((await extractDocumentText(bytes, textContext, { view })).text).toBe(text);
  const document = await openDocumentLocations(bytes, textContext);
  expect(() => document.text({ limit: [{ name: "matches", value: 0 }] })).toThrowError(expect.objectContaining({ code: "limit-exceeded" }));
  await expect(extractDocumentText(bytes, { ...textContext, budget: new DocumentBudget({ serializedOutput: 1 }) })).rejects.toMatchObject({ code: "limit-exceeded" });
  const controller = new AbortController();
  controller.abort();
  await expect(extractDocumentText(bytes, { ...textContext, signal: controller.signal })).rejects.toMatchObject({ code: "cancelled" });
});
