import { expect, it } from "vitest";
import type { ImportedValue, UnsupportedRecord, Workbook } from "@poe-code/spreadsheet-ast";
import { Volume } from "memfs";
import { createEngine, runCommand } from "../index.js";
import { mergeWorkbookSheets } from "./merge.js";
import { createXlsxWriter, readXlsx } from "../codecs/xlsx.js";
import { metadataNode } from "../codecs/xlsx-write-support.js";
import type { CapabilityContext } from "../contracts.js";
const namespace = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const node = (name: string, attributes: Record<string, string> = {}, children: ImportedValue[] = [], text = ""): ImportedValue => ({ name, namespace, attributes, children, text });
const record = (kind: string, data: ImportedValue): UnsupportedRecord => ({ source: "xlsx", kind, disposition: "retained", data });
const context: CapabilityContext = { signal: new AbortController().signal, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 10000 } };
function workbook(name: string, font?: string, id = "0"): Workbook {
  return { sheets: [{ id: name, name, cells: [{ row: 0, column: 0, value: { kind: "number", value: 5 } }],
    ...(font ? { unsupportedRecords: [record("conditionalFormatting", node("conditionalFormatting", { sqref: "A1:A3" }, [
      node("cfRule", { type: "cellIs", dxfId: id, priority: "1", operator: "greaterThan" }, [node("formula", {}, [], "3")])]))] } : {}) }],
    ...(font ? { unsupportedRecords: [record("dxfs", node("dxfs", { count: "1" }, [node("dxf", {}, [node("font", {}, [node(font)])])]))] } : {}) };
}
it.each([["Plain", "Bold"], ["Bold", "Plain"], ["Bold", "Italic", "Plain", "Bold"]])("merges conditional styles in order %j", async (...names) => {
  const books = await Promise.all(names.map(name => createXlsxWriter("2008")(workbook(name, name === "Plain" ? undefined : name === "Bold" ? "b" : "i"), [], context).then(bytes => readXlsx(bytes, context))));
  const before = JSON.stringify(books);
  const merged = books.reduce((target, incoming) => mergeWorkbookSheets(target, incoming, context.limits), { sheets: [] } as Workbook);
  const result = await readXlsx(await createXlsxWriter("2008")(merged, [], context), context);
  expect(result.sheets).toHaveLength(names.length);
  const styles = metadataNode(result.unsupportedRecords?.find(r => r.kind === "dxfs")?.data)!;
  for (const [index, name] of names.entries()) {
    const rule = metadataNode(result.sheets[index]!.unsupportedRecords?.find(r => r.kind === "conditionalFormatting")?.data)?.children[0];
    if (name === "Plain") expect(rule).toBeUndefined();
    else {
      expect(rule?.children[0]?.text).toBe("3");
      expect(styles.children[Number(rule?.attributes.dxfId)]?.children[0]?.children[0]?.name).toBe(name === "Bold" ? "b" : "i");
    }
  }
  expect(JSON.stringify(books)).toBe(before);
});
it.each(["1", "-1", "bad", "", "0.5"])("rejects invalid incoming style index %j before it can alias another workbook", id => {
  expect(() => mergeWorkbookSheets(workbook("Bold", "b"), workbook("Italic", "i", id), context.limits)).toThrow("differential style reference");
});

it("publishes merged XLSX files through --merge-to in either input order", async () => {
  const volume = new Volume();
  volume.writeFileSync("/plain.xlsx", await createXlsxWriter("2008")(workbook("Plain"), [], context));
  volume.writeFileSync("/rules.xlsx", await createXlsxWriter("2008")(workbook("Rules", "b"), [], context));
  const engine = createEngine({ codecs: [], limits: context.limits, environment: context.environment, filesystem: {
    async read(uri) { return [new Uint8Array(volume.readFileSync(uri) as Uint8Array)]; },
    async write(uri, bytes) { volume.writeFileSync(uri, bytes); }
  } });
  const operation = { signal: context.signal, stdout: { async write() {} }, stderr: { async write() {} } };
  for (const inputs of [["plain", "rules"], ["rules", "plain"]]) {
    expect(await runCommand(["--merge-to=/merged.xlsx", ...inputs.map(name => `/${name}.xlsx`)], engine, operation)).toMatchObject({ exitCode: 0 });
    const result = await readXlsx(new Uint8Array(volume.readFileSync("/merged.xlsx") as Uint8Array), context);
    expect(result.sheets.map(sheet => sheet.name)).toEqual(inputs.map(name => name === "plain" ? "Plain" : "Rules"));
    expect(metadataNode(result.unsupportedRecords?.find(record => record.kind === "dxfs")?.data)?.children[0]?.children[0]?.children[0]?.name).toBe("b");
  }
  expect(await runCommand(["/rules.xlsx", "/single.xlsx"], engine, operation)).toMatchObject({ exitCode: 0 });
});
