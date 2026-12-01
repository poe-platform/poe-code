import { expect, it } from "vitest";
import { createStoredZipArchive } from "@poe-code/office-package/zip-sync";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { readOdf } from "./odf.js";

const encode = (value: string) => new TextEncoder().encode(value);
for (const stored of ["buffered", "stored", "source"]) for (const kind of ["cache", "hidden", "linked"] as const)
it(`classifies ${kind} tables with stored XML ${stored}`, async () => {
  const backing = new Uint8Array(1024 * 1024); let end = 8;
  const context: CapabilityContext = { signal: new AbortController().signal, limits: defaultSsconvertLimits,
    own() {}, environment: { env: {}, locale: "C", timezone: "UTC" },
    ...(stored !== "buffered" ? { createWorkingStorage() { return {
      allocate(length: number) { const position = end; end += length; return position; },
      async read(position: number, length: number) { return backing.slice(position, position + length); },
      async write(position: number, bytes: Uint8Array) { backing.set(bytes, position); }, async close() {}
    }; } } : {}) };
  const name = kind === "cache" ? "'file:///external.ods'#List2" : "Hidden";
  const bytes = createStoredZipArchive({ "mimetype": encode("application/vnd.oasis.opendocument.spreadsheet"), "content.xml": encode(`
<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:xlink="http://www.w3.org/1999/xlink">
<office:automatic-styles><style:style style:name="hidden" style:family="table"><style:table-properties table:display="false"/></style:style></office:automatic-styles>
<office:body><office:spreadsheet><table:table table:name="Sheet1"><table:table-row><table:table-cell office:value-type="float" office:value="1"/></table:table-row></table:table>
<table:table table:name="${name}" table:style-name="hidden">${kind === "hidden" ? "" : '<table:table-source xlink:href="../external.ods" table:table-name="List2" table:mode="copy-results-only"/>'}<table:table-row><table:table-cell office:value-type="string"><text:p>cached data</text:p></table:table-cell></table:table-row></table:table>
</office:spreadsheet></office:body></office:document-content>`) });
  const result = stored === "source" ? await readOdf(bytes, context, true) : await readOdf(bytes, context);
  expect(result).toBeDefined();
  const book = result && "metadata" in result ? result.metadata : result!;
  expect(book.sheets.map(sheet => sheet.name)).toEqual(kind === "cache" ? ["Sheet1"] : ["Sheet1", "Hidden"]);
  if (kind === "cache") {
    const cache = book.unsupportedRecords?.find(record => record.kind === "table");
    expect(JSON.stringify(cache)).toContain("cached data");
    expect(JSON.stringify(cache)).toContain("../external.ods");
  } else expect(book.sheets[1]?.visibility).toBe("hidden");
});
