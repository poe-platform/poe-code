import { expect, it } from "vitest";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createXlsxWriter, readXlsx } from "./xlsx.js";
import { gnode } from "./xlsx-metadata.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 4, operations: 10000 } };
it("preserves projected priority and stopIfTrue while retaining native Gnumeric defaults", async () => {
  const conditions = [
    { name: "Condition", attributes: { Operator: "8", Priority: "7", StopIfTrue: "0" }, children: [gnode("Expression0", {}, [], "$B2>10"), gnode("Style", { Fore: "0000:0000:FFFF" }, [gnode("Font", { Bold: 1 })])] },
    { name: "Condition", attributes: { Operator: "5", Priority: "3", StopIfTrue: "1" }, children: [gnode("Expression0", {}, [], "0"), gnode("Style", { Shade: 1, PatternColor: "FFFF:0000:0000" })] },
    gnode("Condition", { Operator: 2 }, [gnode("Expression0", {}, [], "5"), gnode("Style")])
  ];
  const book = { sheets: [{ id: "s", name: "Thresholds", cells: [], unsupportedRecords: [{ source: "Gnumeric_XmlIO:sax", kind: "Styles", disposition: "retained" as const,
    data: gnode("Styles", {}, [gnode("StyleRegion", { startRow: 1, endRow: 3, startCol: 0, endCol: 0 }, [gnode("Style", {}, conditions)])]) }] }] };
  const reopened = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
  const cf = metadataNode(reopened.sheets[0]!.unsupportedRecords?.find(r => r.kind === "conditionalFormatting")?.data)!;
  expect(cf.attributes.sqref).toBe("A2:A4");
  expect(cf.children.map(n => [n.attributes.priority, n.attributes.stopIfTrue])).toEqual([["7", "0"], ["3", "1"], ["8", "1"]]);
  expect(cf.children[0]!.children[0]!.text).toBe("$B2>10");
});
