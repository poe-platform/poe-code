import { expect, it } from "vitest";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { readOdf } from "@poe-code/spreadsheet-format-ods/odf";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
const names = ["Green", "Red", "Blue", "Yellow", "Default"];
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';

for (const control of ["blank", "populated", "hidden"]) it(`preserves referenced ODS tab colors and XLSX round trips (${control})`, async () => {
  const colors = ["00b050", "ff0000", control === "hidden" ? "7030a0" : "0070c0", "ffff00"];
  const styles = colors.map((color, i) => `<style:style style:name="s${i}" style:family="table"><style:table-properties table:tab-color="#${color}" table:display="${control !== "hidden" || i !== 1}"/></style:style>`).reverse().join("");
  const tables = names.map((name, i) => `<table:table table:name="${name}"${i < colors.length ? ` table:style-name="s${i}"` : ""}>${control === "blank" ? "" : `<table:table-row><table:table-cell office:value-type="string"><text:p>${name}</text:p></table:table-cell><table:table-cell office:value-type="float" office:value="${i + 1}"/></table:table-row>`}</table:table>`).join("");
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content ${ns}><office:automatic-styles>${styles}</office:automatic-styles><office:body><office:spreadsheet>${tables}</office:spreadsheet></office:body></office:document-content>`)
  });
  let book = await readOdf(input, context);
  for (const route of ["ods", "xlsx"]) {
    const output = await createXlsxWriter("2008")(book, [], context);
    const parts = readZipArchiveEntries(output);
    for (let i = 0; i < names.length; i++) {
      const xml = new TextDecoder().decode(parts.get(`xl/worksheets/sheet${i + 1}.xml`)!);
      if (i < colors.length) expect(xml, route).toContain(`<tabColor rgb="FF${colors[i]!.toUpperCase()}"/>`);
      else expect(xml, route).not.toContain("tabColor");
    }
    book = await readXlsx(output, context);
    expect(book.sheets.map(sheet => sheet.name)).toEqual(names);
    expect(book.sheets.map(sheet => sheet.visibility ?? "visible")).toEqual(names.map((_, i) => control === "hidden" && i === 1 ? "hidden" : "visible"));
    if (control !== "blank") for (let i = 0; i < names.length; i++) {
      expect(book.sheets[i]!.cells.map(cell => cell.value)).toEqual([{ kind: "string", value: names[i] }, { kind: "number", value: i + 1 }]);
    }
  }
});
