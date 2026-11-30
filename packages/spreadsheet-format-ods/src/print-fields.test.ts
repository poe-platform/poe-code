import { expect, it } from "vitest";
import { parseXml } from "@poe-code/safe-fs/xml";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { odfSheetMetadata } from "./odf-metadata.js";

it.each([false, true])("imports dynamic print fields and ignores hidden alternates (hidden=%s)", async hidden => {
  const root = parseXml(`<office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
    xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"
    xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0">
    <office:automatic-styles><style:style style:name="ta" style:master-page-name="Default"/></office:automatic-styles>
    <office:master-styles><style:master-page style:name="Default">
      <style:header style:display="${!hidden}"><text:p><text:sheet-name>Cached</text:sheet-name></text:p></style:header>
      <style:footer><text:p>Page <text:span><text:page-number>99</text:page-number></text:span></text:p></style:footer>
      <style:header-left style:display="false"><text:p>Hidden</text:p></style:header-left>
      <style:footer-left style:display="false"><text:p>Hidden</text:p></style:footer-left>
    </style:master-page></office:master-styles>
    <table:table table:style-name="ta"/>
  </office:document>`);
  const records = await odfSheetMetadata(root.children.at(-1)!, () => {}, [root]);
  const print = metadataNode(records.find(record => record.kind === "PrintInformation")?.data ?? null);
  expect(print?.children.filter(child => ["Header", "Footer"].includes(child.name)).map(child => [child.name, child.attributes])).toEqual([
    ["Header", { Left: "", Middle: hidden ? "" : "&[TAB]", Right: "" }],
    ["Footer", { Left: "", Middle: "Page &[PAGE]", Right: "" }]
  ]);
});
