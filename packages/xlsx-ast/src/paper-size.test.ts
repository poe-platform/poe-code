import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { gnode } from "./xlsx-metadata.js";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
for (const paper of ["iso_a3", "iso_a4", "na_letter"]) {
  for (const orientation of ["portrait", "landscape"]) {
    for (const sourceMode of [false, true]) it(`imports ${paper} ${orientation}, sourceMode=${sourceMode}`, async () => {
      const input = { sheets: [{ id: "s", name: "Data", cells: [], unsupportedRecords: [{
        source: "Gnumeric_XmlIO:sax", kind: "PrintInformation", disposition: "retained" as const,
        data: gnode("PrintInformation", {}, [gnode("paper", {}, [], paper), gnode("orientation", {}, [], orientation),
          gnode("Scale", { type: "percentage", percentage: 100 })])
      }] }] };
      const bytes = await createXlsxWriter("2008")(input, [], context);
      const result = sourceMode ? await readXlsx(bytes, context, true) : await readXlsx(bytes, context);
      const workbook = "metadata" in result ? result.metadata : result;
      const print = metadataNode(workbook.sheets[0]!.unsupportedRecords!.find(record => record.kind === "PrintInformation")!.data)!;
      expect(print.children.find(node => node.name === "paper")?.text).toBe(paper);
      expect(print.children.find(node => node.name === "orientation")?.text).toBe(orientation);
      expect(print.children.find(node => node.name === "Scale")?.attributes).toEqual({ type: "percentage", percentage: "100" });
    });
  }
}
