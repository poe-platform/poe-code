import { beforeAll, expect, it } from "vitest";
import { schemaCheck, verifySchemaProfile } from "./schema-consumer.js";
import { w } from "./fixtures/text.js";

beforeAll(verifySchemaProfile);

const properties = "<w:tblPr/>";
const grid = "<w:tblGrid><w:gridCol/></w:tblGrid>";
const row = "<w:tr><w:tc><w:p/></w:tc></w:tr>";

it.each([
  [properties + grid + row, "valid"],
  [properties + grid, "valid"],
  ['<w:bookmarkStart w:id="1" w:name="Table"/><w:bookmarkEnd w:id="1"/>' + properties + grid + row, "valid"],
  [row + properties + grid, "invalid"],
  [grid + properties + row, "invalid"],
  [properties + properties + grid + row, "invalid"],
  [properties + grid + grid + row, "invalid"],
  // core-v1 deliberately tolerates absent tblPr with a compatibility warning;
  // the independent schema does not. Neither grid nor properties is optional.
  [grid + row, "invalid"],
  [properties + row, "invalid"]
])("checks CT_Tbl schema cardinality and order: %s", (content, status) => {
  const xml = new TextEncoder().encode(`<w:document xmlns:w="${w}"><w:body><w:tbl>${content}</w:tbl></w:body></w:document>`);
  expect(schemaCheck(xml, "transitional-profile.xsd").status).toBe(status);
});
