import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createEngine } from "@poe-code/spreadsheet-engine";
import { xlsxFormat } from "./index.js";

for (const exportType of ["Gnumeric_Excel:xlsx", "Gnumeric_Excel:xlsx2"])
for (const updateExpressions of [[], ["D10=42"]])
it.each(["embedded-files", "xml-mapped-order"])(`rejects a lossy %s ${exportType} round trip without writing output (edits=${updateExpressions})`, async fixture => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.xlsx`, import.meta.url))), original = input.slice();
  const engine = createEngine({ formats: [xlsxFormat] }), chunks: Uint8Array[] = [];
  try {
    await expect(engine.convert({ input: { kind: "stream", filename: "input.xlsx", source: [input] },
      destination: { kind: "stream", sink: { async write(bytes) { chunks.push(bytes); } } },
      exportType, updateExpressions
    }, { signal: new AbortController().signal })).rejects.toMatchObject({ code: "unsupported-feature" });
    expect(chunks).toEqual([]);
    expect(input).toEqual(original);
  } finally { await engine.dispose(); }
});
