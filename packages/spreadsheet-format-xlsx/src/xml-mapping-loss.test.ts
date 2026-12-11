import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createEngine } from "@poe-code/spreadsheet-engine";
import { xlsxFormat } from "./index.js";

for (const exportType of ["Gnumeric_Excel:xlsx", "Gnumeric_Excel:xlsx2"]) {
  it.each([{ updateExpressions: [] }, { updateExpressions: ["C10=42"] }])(`rejects XML mapping loss before ${exportType} writes output, with edits %j`, async ({ updateExpressions }) => {
    const bytes = new Uint8Array(await readFile(new URL("./fixtures/custom-xml-mappings.xlsx", import.meta.url)));
    const original = bytes.slice(), output: Uint8Array[] = [];
    const engine = createEngine({ formats: [xlsxFormat] });
    try {
      await expect(engine.convert({
        input: { kind: "stream", filename: "input.xlsx", source: [bytes] },
        destination: { kind: "stream", sink: { async write(chunk) { output.push(chunk); } } },
        exportType, updateExpressions
      }, { signal: new AbortController().signal })).rejects.toMatchObject({
        code: "unsupported-feature", message: expect.stringContaining("XML mappings")
      });
      expect(output).toEqual([]);
      expect(bytes).toEqual(original);
    } finally { await engine.dispose(); }
  });
}
