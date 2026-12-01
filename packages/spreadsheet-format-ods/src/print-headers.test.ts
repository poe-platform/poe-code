import { expect, it } from "vitest";
import { parseXml } from "@poe-code/safe-fs/xml";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { odfSheetMetadata } from "./odf-metadata.js";

const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';

async function headers(content: string, styles = "") {
  const root = parseXml(`<office:document-styles ${ns}><office:styles>${styles}<style:style style:name="sheet" style:family="table" style:master-page-name="Default"/></office:styles><office:master-styles><style:master-page style:name="Default">${content}</style:master-page></office:master-styles></office:document-styles>`);
  const sheet = parseXml(`<table:table ${ns} table:style-name="sheet"/>`);
  const records = await odfSheetMetadata(sheet, () => {}, [root]);
  return metadataNode(records.find(record => record.kind === "PrintInformation")?.data)?.children;
}

it("imports centered dynamic sheet and page fields, ignoring hidden alternates", async () => {
  expect(await headers(`<style:header><text:p><text:sheet-name>stale</text:sheet-name></text:p></style:header>
    <style:header-left style:display="false"><text:p>hidden header</text:p></style:header-left>
    <style:footer><text:p>Page <text:page-number>99</text:page-number></text:p></style:footer>
    <style:footer-left style:display="false"><text:p>hidden footer</text:p></style:footer-left>`))
    .toMatchObject([{ name: "Header", attributes: { Left: "", Middle: "&[TAB]", Right: "" } },
      { name: "Footer", attributes: { Left: "", Middle: "Page &[PAGE]", Right: "" } }]);
});

it("preserves regions, nested fields, mixed text and paragraph boundaries", async () => {
  expect(await headers(`<style:header><style:region-left><text:p>A &amp; B</text:p><text:p>second</text:p></style:region-left>
    <style:region-center><text:p><text:span>Sheet: <text:sheet-name>cached</text:sheet-name>!</text:span></text:p></style:region-center>
    <style:region-right><text:p><text:span><text:page-number/> of <text:page-count/></text:span></text:p></style:region-right></style:header>`))
    .toMatchObject([{ name: "Header", attributes: { Left: "A & B\nsecond", Middle: "Sheet: &[TAB]!", Right: "&[PAGE] of &[PAGES]" } },
      { name: "Footer", attributes: { Left: "", Middle: "", Right: "" } }]);
});

it.each(["false", "0"])("does not invent content for disabled (%s), empty or missing headers", async display => {
  for (const content of ["", "<style:header/><style:footer/>", `<style:header style:display="${display}"><text:p>hidden</text:p></style:header><style:footer style:display="${display}"><text:p>hidden</text:p></style:footer>`]) {
    expect(await headers(content)).toMatchObject([
      { name: "Header", attributes: { Left: "", Middle: "", Right: "" } },
      { name: "Footer", attributes: { Left: "", Middle: "", Right: "" } }
    ]);
  }
});

it("preserves explicit header whitespace without copying XML indentation", async () => {
  expect((await headers(`<style:header>
    <text:p>A<text:s text:c="3"/>B<text:tab/>C<text:line-break/>D</text:p>
  </style:header>`))?.[0]).toMatchObject({ name: "Header", attributes: { Middle: "A   B\tC\nD" } });
});

it("keeps adjacent identical fields separate from literal field-like text", async () => {
  const header = (await headers(`<style:header><text:p><text:span text:style-name="font"><text:page-number/><text:page-number/> &amp;[PAGE]</text:span></text:p></style:header>`, '<style:style style:name="font" style:family="text"><style:text-properties style:font-name="Arial"/></style:style>'))?.[0];
  expect(header?.attributes.Middle).toBe("&[PAGE]&[PAGE] &[PAGE]");
  expect(header?.children.map(run => ({ field: run.attributes.Field, text: run.text }))).toEqual([
    { field: "PAGE", text: "" }, { field: "PAGE", text: "" }, { field: undefined, text: " &[PAGE]" }
  ]);
});
