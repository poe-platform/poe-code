import { expect, it } from "vitest";
import { parseXml } from "@poe-code/safe-fs/xml";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { odfSheetMetadata } from "./odf-metadata.js";

it.each([
  ["horizontal", 1, 0], ["vertical", 0, 1], ["both", 1, 1], ["none", 0, 0]
])("imports %s table centering through print flags", async (centering, horizontal, vertical) => {
  const root = parseXml(`<office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
    xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0">
    <office:automatic-styles><style:style style:name="ta" style:master-page-name="master"/>
      <style:page-layout style:name="page"><style:page-layout-properties style:table-centering="${centering}"/></style:page-layout>
    </office:automatic-styles>
    <office:master-styles><style:master-page style:name="master" style:page-layout-name="page"/></office:master-styles>
    <table:table table:style-name="ta"/>
  </office:document>`);
  const records = await odfSheetMetadata(root.children.at(-1)!, () => {}, [root]);
  const print = metadataNode(records.find(record => record.kind === "PrintInformation")?.data);
  expect(print?.children.find(node => node.name === "hcenter")?.attributes.value).toBe(String(horizontal));
  expect(print?.children.find(node => node.name === "vcenter")?.attributes.value).toBe(String(vertical));
});
