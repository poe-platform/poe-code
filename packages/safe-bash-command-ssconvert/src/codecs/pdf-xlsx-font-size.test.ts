import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { PDFArray, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { createEngine } from "../engine.js";
import { pdfText } from "./pdf-text.test-support.js";

it.each([{ options: [], scale: 1 }, { options: ["fit-width=1 fit-height=1"], scale: undefined },
  { options: ["scale=50"], scale: 0.5 }])("preserves XLSX font points through the PDF consumer (%j)", async ({ options, scale }) => {
  const bytes = await readFile(new URL("../../../safe-bash-command-soffice/src/fixtures/FormatKM.xlsx", import.meta.url));
  const engine = createEngine();
  const chunks: Uint8Array[] = [];
  try {
    const result = await engine.convert({ input: { kind: "stream", filename: "input.xlsx", source: [bytes] },
      destination: { kind: "stream", sink: { async write(bytes) { chunks.push(bytes); } } },
      exportType: "Gnumeric_pdf:pdf_assistant", exportOptions: options }, { signal: new AbortController().signal });
    expect(result.exitCode).toBe(0);
    const { pdf, runs } = await pdfText(Buffer.concat(chunks));
    expect(runs.length).toBeGreaterThan(0);
    expect([...new Set(runs.map(run => run.size))]).toEqual([11]);
    const streams = pdf.getPage(0).node.Contents() as PDFArray;
    const content = streams.asArray().map(ref => {
      const stream = pdf.context.lookup(ref);
      if (!(stream instanceof PDFRawStream)) throw new Error("Expected PDF content stream");
      return new TextDecoder().decode(decodePDFRawStream(stream).decode());
    }).join("\n");
    const matrix = content.split("\n").find(line => line.endsWith(" cm"))!.split(" ").map(Number);
    expect(matrix[0]).toBe(matrix[3]);
    if (scale !== undefined) expect(matrix[0]).toBe(scale);
    else {
      expect(matrix[0]).toBeGreaterThan(0);
      expect(matrix[0]).toBeLessThan(1);
      expect(new Set(runs.map(run => run.page)).size).toBe(1);
    }
  } finally { await engine.dispose(); }
});
