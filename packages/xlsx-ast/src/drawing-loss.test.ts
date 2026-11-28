import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { createXlsxStreamWriter, createXlsxWriter, readXlsx } from "./xlsx.js";

for (const fixture of ["payment-hold-drawing", "cash-flow-drawing"]) {
  it(`reads ${fixture} but refuses lossy buffered and streaming XLSX exports`, async () => {
    const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
      environment: { env: {}, locale: "C", timezone: "UTC" } };
    const book = await readXlsx(new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.xlsx`, import.meta.url))), context);
    expect(book.sheets[0]?.cells.length).toBeGreaterThan(0);
    for (const edition of ["2006", "2008"] as const) {
      await expect(createXlsxWriter(edition)(book, [], context)).rejects.toMatchObject({ code: "unsupported-feature" });
      const stream = createXlsxStreamWriter(edition)(book, [], context);
      await expect((async () => {
        for await (const chunk of stream) expect.fail(`Emitted ${chunk.length} bytes before rejecting drawing loss`);
      })()).rejects.toMatchObject({ code: "unsupported-feature" });
    }
  });
}
