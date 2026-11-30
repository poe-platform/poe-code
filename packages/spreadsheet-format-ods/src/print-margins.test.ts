import { expect, it } from "vitest";
import { parseXml } from "@poe-code/safe-fs/xml";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { odfSheetMetadata } from "./odf-metadata.js";

async function margins(page = '', header = 'fo:min-height="0.75cm" fo:margin-bottom="0.25cm"', footer = 'fo:min-height="0.75cm" fo:margin-top="0.25cm"', display = 'true') {
  const root = parseXml(`<office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
    xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"
    xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"
    xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0">
    <office:automatic-styles><style:style style:name="ta" style:master-page-name="Default"/>
      <style:page-layout style:name="page"><style:page-layout-properties ${page}/>
        <style:header-style><style:header-footer-properties ${header}/></style:header-style>
        <style:footer-style><style:header-footer-properties ${footer}/></style:footer-style>
      </style:page-layout></office:automatic-styles>
    <office:master-styles><style:master-page style:name="Default" style:page-layout-name="page">
      <style:header style:display="${display}"><text:p><text:sheet-name/></text:p></style:header>
      <style:footer style:display="${display}"><text:p>Page <text:page-number/></text:p></style:footer>
    </style:master-page></office:master-styles><table:table table:style-name="ta"/>
  </office:document>`);
  const records = await odfSheetMetadata(root.children.at(-1)!, () => {}, [root]);
  const print = metadataNode(records.find(record => record.kind === "PrintInformation")?.data);
  return Object.fromEntries((print?.children.find(node => node.name === "Margins")?.children ?? []).map(node => [node.name, Number(node.attributes.Points)]));
}

it("reserves visible ODS decorations inside asymmetric body margins", async () => {
  const result = await margins('fo:margin-left="1cm" fo:margin-right="3cm" fo:margin-top="2cm" fo:margin-bottom="2.5cm"');
  for (const [side, cm] of Object.entries({ left: 1, right: 3, top: 2.75, bottom: 3.25, header: 2, footer: 2.5 }))
    expect(result[side]).toBeCloseTo(cm * 72 / 2.54);
});

it("uses Calc page margins when the page layout omits them", async () => {
  const result = await margins();
  for (const [side, cm] of Object.entries({ left: 2, right: 2, top: 2.75, bottom: 2.75, header: 2, footer: 2 }))
    expect(result[side]).toBeCloseTo(cm * 72 / 2.54);
});

it.each(["false", "0"])("does not reserve hidden decoration heights (%s)", async display => {
  expect(await margins('fo:margin="20pt" fo:margin-left="5pt"', undefined, undefined, display))
    .toEqual({ left: 5, right: 20, top: 20, bottom: 20, header: 20, footer: 20 });
});

it("includes the gap in minimum height and adds it to fixed height", async () => {
  expect(await margins('fo:margin="20pt"', 'fo:min-height="60pt" fo:margin-bottom="7pt"', 'svg:height="30pt" fo:margin-top="8pt"'))
    .toEqual({ left: 20, right: 20, top: 80, bottom: 58, header: 20, footer: 20 });
});

it("reserves the text and gap when the minimum is smaller", async () => {
  expect((await margins('fo:margin="20pt"', 'fo:min-height="0pt" fo:margin-bottom="30pt"')).top).toBe(60);
});

it("keeps dynamic spacing outside the minimum height", async () => {
  expect((await margins('fo:margin="20pt"', 'fo:min-height="60pt" fo:margin-bottom="7pt" style:dynamic-spacing="true"')).top).toBe(87);
});
