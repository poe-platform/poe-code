import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createVfsOutput } from "@poe-code/spreadsheet-engine/io/publication";
import { odsFormat } from "./index.js";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { readZipArchiveEntries, createStoredZipArchive } from "@poe-code/office-package/zip-sync";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createEngine, defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { readXlsx } from "@poe-code/xlsx-ast";
import { createOdfWriter, readOdf } from "./odf.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function descendants(node: XmlElement): XmlElement[] { return [node, ...node.children.flatMap(descendants)]; }
async function input(rule?: string) {
  const original = new Uint8Array(await readFile(new URL("./fixtures/validation/whole.xlsx", import.meta.url)));
  if (!rule) return original;
  const entries = readZipArchiveEntries(original);
  entries.set("xl/worksheets/sheet1.xml", new TextEncoder().encode(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><v>5</v></c></row></sheetData><dataValidations count="1">${rule}</dataValidations></worksheet>`));
  return createStoredZipArchive(Object.fromEntries(entries));
}

it.each(["strict", "extended"] as const)("projects direct XLSX whole-number validation into %s ODS", async profile => {
  const bytes = await input(), original = bytes.slice(), book = await readXlsx(bytes, context), before = structuredClone(book);
  const output = await createOdfWriter(profile)(book, [], context);
  const nodes = descendants(parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("content.xml"))));
  const validation = nodes.find(n => n.name === "table:content-validation");
  expect(validation).toBeDefined();
  expect(attr(validation!, "table:condition")).toBe("of:cell-content-is-whole-number() and cell-content()>1");
  expect(attr(validation!, "table:allow-empty-cell")).toBe("true");
  expect(attr(validation!, "table:base-cell-address")).toBe("'Generated'.A1");
  const error = validation!.children.find(n => n.name === "table:error-message")!;
  expect(attr(error, "table:display")).toBe("true");
  expect(attr(error, "table:message-type")).toBe("stop");
  const cells = nodes.filter(n => n.name === "table:table-cell" && attr(n, "table:content-validation-name") === attr(validation!, "table:name"));
  expect(cells).toHaveLength(1);
  expect(attr(cells[0]!, "office:value")).toBe("5");
  expect((await readOdf(output, context)).sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 5 });
  expect(bytes).toEqual(original); expect(book).toEqual(before);
});

it("preserves formula bounds and sparse blank targets", async () => {
  const bytes = await input('<dataValidation type="whole" operator="greaterThan" sqref="A1 C3:C4" allowBlank="0" showErrorMessage="1" errorStyle="warning" errorTitle="Limit" error="Minimum"><formula1>SUM($B$1,1)</formula1></dataValidation>');
  const output = await createOdfWriter("strict")(await readXlsx(bytes, context), [], context);
  const nodes = descendants(parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("content.xml"))));
  const validations = nodes.filter(n => n.name === "table:content-validation");
  expect(validations).toHaveLength(2);
  for (const rule of validations) {
    expect(attr(rule, "table:condition")).toBe("of:cell-content-is-whole-number() and cell-content()>SUM([.$B$1];1)");
    expect(attr(rule, "table:allow-empty-cell")).toBe("false");
    const error = rule.children.find(n => n.name === "table:error-message")!;
    expect(attr(error, "table:message-type")).toBe("warning");
    expect(attr(error, "table:title")).toBe("Limit");
    expect(error.children[0]!.text).toBe("Minimum");
  }
  expect(validations.map(rule => attr(rule, "table:base-cell-address"))).toEqual(["'Generated'.A1", "'Generated'.C3"]);
});

it.each([
  ['type="custom"', "1", "type 'custom'"],
  ['type="whole" operator="greaterThan"', "B1", "relative formula reference"]
])("rejects unsupported direct XLSX rules %s", async (attributes, formula, detail) => {
  const bytes = await input(`<dataValidation ${attributes} sqref="A1"><formula1>${formula}</formula1></dataValidation>`);
  const original = bytes.slice(), book = await readXlsx(bytes, context), before = structuredClone(book);
  await expect(createOdfWriter("strict")(book, [], context)).rejects.toThrow(detail);
  expect(bytes).toEqual(original); expect(book).toEqual(before);
});

it("retains disabled error and prompt messages without enabling them", async () => {
  const bytes = await input('<dataValidation type="whole" operator="greaterThan" sqref="A1" showErrorMessage="0" errorStyle="information" errorTitle="Limit" error="Minimum" showInputMessage="0" promptTitle="Hint" prompt="Integer"><formula1>1</formula1></dataValidation>');
  const output = await createOdfWriter("strict")(await readXlsx(bytes, context), [], context);
  const nodes = descendants(parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("content.xml"))));
  const error = nodes.find(n => n.name === "table:error-message"), help = nodes.find(n => n.name === "table:help-message");
  expect(error).toBeDefined(); expect(help).toBeDefined();
  expect(attr(error!, "table:display")).toBe("false");
  expect(attr(error!, "table:message-type")).toBe("information");
  expect(attr(error!, "table:title")).toBe("Limit");
  expect(attr(help!, "table:display")).toBe("false");
  expect(attr(help!, "table:title")).toBe("Hint");
});

it.each([false, true])("converts directly without losing input or prior output (unsupported=%s)", async unsupported => {
  const fs = createMemoryFuseFileSystem();
  const bytes = await input(unsupported ? '<dataValidation type="custom" sqref="A1"><formula1>1</formula1></dataValidation>' : undefined);
  const prior = new TextEncoder().encode("existing output");
  await writeFuseFile(fs, "/input.xlsx", bytes); await writeFuseFile(fs, "/output.ods", prior);
  const engine = createEngine({ formats: [odsFormat],
    codecs: [{ id: "xlsx", description: "XLSX", extensions: ["xlsx"], read: readXlsx }],
    workingFiles: { fs, directory: "/", cacheBytes: 16384 },
    filesystem: { async read(uri) { return [await readFuseFile(fs, uri)]; },
      async write() { throw new Error("expected transactional output"); }, openOutput: createVfsOutput(fs) } });
  try {
    const conversion = engine.convert({ input: { kind: "resource", uri: "/input.xlsx" },
      destination: { kind: "resource", uri: "/output.ods" }, importType: "xlsx", recalc: true }, { signal: context.signal });
    if (unsupported) {
      await expect(conversion).rejects.toThrow("type 'custom'");
      expect(await readFuseFile(fs, "/output.ods")).toEqual(prior);
    } else {
      expect((await conversion).exitCode).toBe(0);
      const xml = new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/output.ods")).get("content.xml"));
      expect(xml).toContain('table:condition="of:cell-content-is-whole-number() and cell-content()&gt;1"');
    }
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(bytes);
  } finally { await engine.dispose(); await fs.destroy(); }
});

it("overlays validation without masking an existing blank-range style", async () => {
  const bytes = await input('<dataValidation type="whole" operator="greaterThan" sqref="C3:C4"><formula1>1</formula1></dataValidation>');
  const book = await readXlsx(bytes, context), sheet = book.sheets[0]!;
  const styled = { ...book, sheets: [{ ...sheet, unsupportedRecords: [...sheet.unsupportedRecords ?? [], {
    source: "Gnumeric_XmlIO:sax", kind: "Styles", disposition: "retained" as const, data: { name: "Styles", children: [{
      name: "StyleRegion", attributes: { startRow: "2", endRow: "3", startCol: "2", endCol: "2" },
      children: [{ name: "Style", attributes: { Format: "0.00" }, children: [{ name: "Font", attributes: { Bold: "1" } }] }]
    }] }
  }] }] };
  const output = await createOdfWriter("strict")(styled, [], context), entries = readZipArchiveEntries(output);
  const nodes = descendants(parseXml(new TextDecoder().decode(entries.get("content.xml"))));
  const cell = nodes.find(n => n.name === "table:table-cell" && attr(n, "table:content-validation-name"))!;
  const name = attr(cell, "table:style-name"); expect(name).toBeDefined();
  const styles = descendants(parseXml(new TextDecoder().decode(entries.get("styles.xml"))));
  const style = styles.find(n => n.name === "style:style" && attr(n, "style:name") === name)!;
  expect(attr(style.children.find(n => n.name === "style:text-properties")!, "fo:font-weight")).toBe("bold");
});
