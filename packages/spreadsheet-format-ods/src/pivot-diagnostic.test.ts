import { expect, it } from "vitest";
import { createStoredZipArchive } from "@poe-code/office-package/zip-sync";
import { defaultSsconvertLimits, type Diagnostic } from "@poe-code/spreadsheet-engine";
import { readOdf } from "./odf.js";

it.each([false, true])("reports live pivot loss with an alternate namespace prefix (pivot=%s)", async pivot => {
  const bytes = createStoredZipArchive({ "content.xml": new TextEncoder().encode(`<office:document-content
    xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
    xmlns:t="urn:oasis:names:tc:opendocument:xmlns:table:1.0">
    <office:body><office:spreadsheet><t:table t:name="Data"><t:table-row>
    <t:table-cell office:value-type="float" office:value="12"/>
    </t:table-row></t:table><t:data-pilot-tables>${pivot ? '<t:data-pilot-table t:name="Pivot"/>' : ''}</t:data-pilot-tables>
    </office:spreadsheet></office:body></office:document-content>`) });
  const diagnostics: Diagnostic[] = [];
  const book = await readOdf(bytes, { signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }, own() {},
    async diagnostic(diagnostic) { diagnostics.push(diagnostic); } });
  expect(diagnostics.filter(d => d.code === "odf-pivot-loss")).toHaveLength(pivot ? 1 : 0);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 12 });
});
