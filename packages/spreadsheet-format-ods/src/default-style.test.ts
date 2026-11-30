import { expect, it } from "vitest";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createZipCodec } from "@poe-code/office-package";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { createXlsxWriter } from "@poe-code/spreadsheet-format-xlsx/xlsx";
import { readOdfStyles } from "./odf.js";

function styles() {
  return readOdfStyles([parseXml(`<office:document
    xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
    xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"
    xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"
    xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0">
    <office:styles>
      <number:number-style style:name="base"><number:number number:decimal-places="2"/></number:number-style>
      <number:number-style style:name="override"><number:number number:decimal-places="3"/></number:number-style>
      <style:default-style style:family="table-cell" style:data-style-name="base">
        <style:text-properties style:font-name="Liberation Sans"/>
        <style:table-cell-properties fo:wrap-option="wrap"/>
      </style:default-style>
      <style:style style:name="Default" style:family="table-cell">
        <style:text-properties style:font-name-asian="Asian Font" style:font-name-complex="Complex Font"/>
      </style:style>
      <style:style style:name="ce1" style:family="table-cell" style:parent-style-name="Default">
        <style:text-properties fo:font-weight="bold"/>
      </style:style>
      <style:style style:name="Override" style:family="table-cell" style:parent-style-name="ce1" style:data-style-name="override">
        <style:text-properties style:font-name="Other Font" fo:font-weight="normal"/>
        <style:table-cell-properties fo:wrap-option="no-wrap"/>
      </style:style>
      <style:style style:name="Child" style:family="table-cell" style:parent-style-name="Override"/>
      <style:style style:name="Default" style:family="table"/>
      <style:style style:name="CycleA" style:family="table-cell" style:parent-style-name="CycleB"/>
      <style:style style:name="CycleB" style:family="table-cell" style:parent-style-name="CycleA"/>
    </office:styles></office:document>`)], () => {});
}

it("inherits the cell family default through named styles and preserves source script fonts", () => {
  const resolved = styles();
  for (const name of ["Default", "ce1"]) {
    expect(resolved.resolve(name)).toMatchObject({ format: "0.00", style: { gnumeric: {
      attributes: expect.arrayContaining([{ name: "WrapText", namespace: "", value: "1" }]),
      children: expect.arrayContaining([expect.objectContaining({ name: "Font", text: "Liberation Sans" })])
    } } });
  }
  expect(resolved.resolve("ce1")?.style.gnumeric).toMatchObject({ children: expect.arrayContaining([
    expect.objectContaining({ name: "Font", attributes: expect.arrayContaining([{ name: "Bold", namespace: "", value: "1" }]) })
  ]) });
  expect(JSON.stringify(resolved.resolve("Default")?.style.odf)).toContain("Asian Font");
  expect(JSON.stringify(resolved.resolve("Default")?.style.odf)).toContain("Complex Font");
});

it("keeps explicit parent overrides ahead of family defaults and rejects cycles", () => {
  const resolved = styles();
  expect(resolved.resolve("Child")).toMatchObject({ format: "0.000", style: { gnumeric: {
    attributes: expect.arrayContaining([{ name: "WrapText", namespace: "", value: "0" }]),
    children: expect.arrayContaining([expect.objectContaining({ name: "Font", text: "Other Font",
      attributes: expect.arrayContaining([{ name: "Bold", namespace: "", value: "0" }]) })])
  } } });
  expect(resolved.resolve("Default", "table")?.format).toBeUndefined();
  expect(() => resolved.resolve("CycleA")).toThrow("cyclic style inheritance");
});

it("exports the effective family and bold override to XLSX", async () => {
  const resolved = styles();
  const context: CapabilityContext = { signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
  const bytes = await createXlsxWriter("2008")({ sheets: [{ id: "s", name: "Sheet1",
    cells: ["Default", "ce1"].map((name, row) => ({ row, column: 0,
      value: { kind: "string" as const, value: name }, ...resolved.resolve(name) }))
  }] }, [], context);
  const limits = { maxArchiveBytes: 100000, maxEntryBytes: 100000, maxTotalBytes: 100000,
    maxMembers: 20, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 100000, chunkSize: 4096 };
  const zip = createZipCodec(), archive = await zip.readZipArchive(bytes, limits, context.signal);
  let xml = "";
  for await (const chunk of zip.decodeZipEntry(archive.entries.find(entry => entry.name === "xl/styles.xml")!, limits, context.signal)) {
    xml += new TextDecoder().decode(chunk);
  }
  const fonts = parseXml(xml).children.find(node => node.localName === "fonts")!.children;
  const inherited = fonts.filter(font => font.children.some(node => node.localName === "name" &&
    node.attributes.some(attribute => attribute.localName === "val" && attribute.value === "Liberation Sans")));
  expect(inherited).toHaveLength(2);
  expect(inherited.map(font => font.children.find(node => node.localName === "b")?.attributes
    .find(attribute => attribute.localName === "val")?.value).sort()).toEqual(["0", "1"]);
});
