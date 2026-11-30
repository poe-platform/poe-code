import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { createXlsxStreamWriter, createXlsxWriter } from "./xlsx.js";

for (const edition of ["2006", "2008"] as const) for (const nested of [false, "shapes", "table-cell", "table"] as const) {
  it(`rejects ODF chart frames before emitting XLSX ${edition} bytes (nested: ${nested})`, async () => {
    const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
      environment: { env: {}, locale: "C", timezone: "UTC" } };
    const frame = { name: "frame", namespace: "urn:oasis:names:tc:opendocument:xmlns:drawing:1.0", children: [] };
    const node = nested ? { name: nested, namespace: "urn:oasis:names:tc:opendocument:xmlns:table:1.0", children: [frame] } : frame;
    const book = { sheets: [{ id: "Sheet1", name: "Sheet1", cells: [], unsupportedRecords: [{
      source: "Gnumeric_OpenCalc:openoffice", kind: node.name, disposition: "retained" as const, data: { xml: node }
    }] }] };
    const error = { code: "unsupported-feature", message: expect.stringContaining("ODF drawing") };
    await expect(createXlsxWriter(edition)(book, [], context)).rejects.toMatchObject(error);
    const source = { metadata: book, async *cells() {} };
    for (const stream of [createXlsxStreamWriter(edition)(book, [], context), createXlsxStreamWriter(edition)(source, [], context)]) {
      let written = 0;
      await expect((async () => {
        for await (const bytes of stream) written += bytes.length;
      })()).rejects.toMatchObject(error);
      expect(written).toBe(0);
    }
  });
}
