import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createXlsxStreamWriter, createXlsxWriter, readXlsx } from "./xlsx.js";

it(`reads currency-validation but refuses lossy buffered and streaming XLSX exports`, async () => {
  const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" } };
  const book = await readXlsx(new Uint8Array(await readFile(new URL(`./fixtures/currency-validation.xlsx`, import.meta.url))), context);
  expect(book.sheets[0]?.cells.length).toBeGreaterThan(0);
  const extension = metadataNode(book.sheets[0]?.unsupportedRecords?.find(record => record.kind === "extLst")?.data);
  const rule = extension?.children[0]?.children[0]?.children[0];
  expect(rule?.attributes).toMatchObject({ type: "list", showErrorMessage: "1", errorStyle: "stop", error: "Choose an approved currency" });
  expect(rule?.children[0]?.children[0]?.text).toBe("Approved!$A$1:$A$2");
  expect(rule?.children[1]?.text).toBe("B1");
  for (const edition of ["2006", "2008"] as const) {
    await expect(createXlsxWriter(edition)(book, [], context)).rejects.toMatchObject({ code: "unsupported-feature" });
    const stream = createXlsxStreamWriter(edition)(book, [], context);
    await expect((async () => {
      for await (const chunk of stream) expect.fail(`Emitted ${chunk.length} bytes before rejecting validation loss`);
    })()).rejects.toMatchObject({ code: "unsupported-feature" });
  }
});
