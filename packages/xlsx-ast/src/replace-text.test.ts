import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { replaceXlsxText } from "./replace-text.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 4, operations: 1000000 } };
const replacement = { search: "Mira Vale", replacement: "Reviewer 7" };
const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const encoder = new TextEncoder(), decoder = new TextDecoder();
function shape(node: XmlElement): unknown {
  return { name: node.localName, namespace: node.namespace, text: node.text,
    attributes: Object.fromEntries(node.attributes.filter(a => a.namespace !== "http://www.w3.org/2000/xmlns/")
      .map(a => [a.namespace + ":" + a.localName, a.value])), children: node.children.map(shape) };
}
for (const side of ["east", "west"]) it(`replaces all intended text in the ${side} workbook and preserves every other part`, async () => {
  const original = await readFile(new URL(`./fixtures/replace-text/${side}.xlsx`, import.meta.url));
  const expected = readZipArchiveEntries(await readFile(new URL(`./fixtures/replace-text/${side}-expected.xlsx`, import.meta.url)));
  const before = readZipArchiveEntries(original);
  const result = readZipArchiveEntries(await replaceXlsxText(original, replacement, context));
  expect([...result.keys()]).toEqual([...before.keys()]);
  for (const [name, bytes] of result) {
    if (name === "docProps/core.xml" || name.startsWith("xl/worksheets/sheet") || name.startsWith("xl/comments/"))
      expect(shape(parseXml(decoder.decode(bytes))), name).toEqual(shape(parseXml(decoder.decode(expected.get(name)!))));
    else expect(bytes, name).toEqual(before.get(name));
  }
});

it("edits rich strings, all print variants and formula literals without changing controls, references or unknown data", async () => {
  const headers = ["oddHeader", "oddFooter", "evenHeader", "evenFooter", "firstHeader", "firstFooter"];
  const parts = new Map<string, Uint8Array>([
    ["[Content_Types].xml", encoder.encode('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>')],
    ["xl/worksheets/sheet1.xml", encoder.encode(`<worksheet xmlns="${ns}" xmlns:u="urn:unknown"><sheetData><row hidden="1"><c t="str"><f>IF('Mira Vale'!A1=1,"Mira Vale said ""yes""","Mira Valley")</f><v>Mira Vale</v></c><c><f>SUM(A1:A2)</f><v>42</v></c></row></sheetData><headerFooter>${headers.map(h => `<${h}>&amp;C&amp;"Mira Vale,Bold"&amp;12Mira Vale confidential &amp;P/&amp;N &amp;KFF0000Mira Valley</${h}>`).join("")}</headerFooter><u:t>Mira Vale</u:t></worksheet>`)],
    ["xl/sharedStrings.xml", encoder.encode(`<sst xmlns="${ns}"><si><r><rPr><b/></rPr><t>Mira </t></r><r><rPr><i/></rPr><t>Vale approved; Mira Valley; Mira Vale</t></r></si><si><t>_x004D_ira Vale</t></si></sst>`)],
    ["custom/unknown.xml", encoder.encode('<unknown>Mira Vale</unknown>')]
  ]);
  const result = readZipArchiveEntries(await replaceXlsxText(createStoredZipArchive(Object.fromEntries(parts)), replacement, context));
  const sheet = decoder.decode(result.get("xl/worksheets/sheet1.xml")!);
  for (const h of headers) expect(sheet).toContain(`<${h}>&amp;C&amp;"Mira Vale,Bold"&amp;12Reviewer 7 confidential &amp;P/&amp;N &amp;KFF0000Mira Valley</${h}>`);
  expect(sheet).toContain(`IF('Mira Vale'!A1=1,"Reviewer 7 said ""yes""","Mira Valley")`);
  expect(sheet).toContain("<f>SUM(A1:A2)</f><v>42</v>");
  expect(sheet).toContain("<u:t>Mira Vale</u:t>");
  expect(decoder.decode(result.get("xl/sharedStrings.xml")!)).toContain('<rPr><b></b></rPr><t>Reviewer 7</t></r><r><rPr><i></i></rPr><t xml:space="preserve"> approved; Mira Valley; Reviewer 7</t>');
  expect(result.get("custom/unknown.xml")).toEqual(parts.get("custom/unknown.xml"));
});

it("rejects empty search, cancellation and resource exhaustion", async () => {
  const bytes = await readFile(new URL("./fixtures/replace-text/east.xlsx", import.meta.url));
  await expect(replaceXlsxText(bytes, { ...replacement, search: "" }, context)).rejects.toThrow("nonempty");
  await expect(replaceXlsxText(bytes, replacement, { ...context, signal: AbortSignal.abort(new Error("cancel")) })).rejects.toThrow("cancel");
  for (const limits of [{ inputBytes: 1 }, { outputBytes: 1 }, { workbookWork: 1 }, { inflatedBytes: 1 }, { zipEntries: 1 }])
    await expect(replaceXlsxText(bytes, replacement, { ...context, limits: { ...context.limits, ...limits } })).rejects.toThrow();
});
