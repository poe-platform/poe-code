import { expect, it } from "vitest";
import { createStoredZipArchive } from "@poe-code/office-package/zip-sync";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { readOdf } from "./odf.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };

it.each([
  ["no calculation settings", "", false, 100, 0.001],
  ["no iteration element", "<table:calculation-settings/>", false, 100, 0.001],
  ["no iteration attributes", "<table:calculation-settings><table:iteration/></table:calculation-settings>", false, 100, 0.001],
  ...["enable", "disable"].map(status => [status,
    `<table:calculation-settings><table:iteration table:status="${status}" table:steps="17" table:maximum-difference="0.002"/></table:calculation-settings>`,
    status === "enable", 17, 0.002])
])("imports iteration settings with %s", async (_name, settings, enabled, maximum, tolerance) => {
  const bytes = createStoredZipArchive({ "content.xml": new TextEncoder().encode(
    '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0">' +
    `<office:body><office:spreadsheet>${settings}<table:table table:name="Sheet1"/></office:spreadsheet></office:body></office:document-content>`
  ) });
  const book = await readOdf(bytes, context);
  expect(book.iteration).toEqual({ enabled, maximum, tolerance });
});
