import {expect, it, vi} from "vitest";
import {PDFDict, PDFName} from "pdf-lib";
import {createEngine} from "../engine.js";
import {pdfText} from "./pdf-text.test-support.js";

const families = [
  ["Sans", "DejaVuSans", "Oblique"],
  ["Serif", "DejaVuSerif", "Italic"],
  ["Monospace", "DejaVuSansMono", "Oblique"]
] as const;
const faces = [...families.flatMap(([family, name, italicName]) => [
  {family, bold: false, italic: false, name},
  {family, bold: true, italic: false, name: `${name}-Bold`},
  {family, bold: false, italic: true, name: `${name}-${italicName}`},
  {family, bold: true, italic: true, name: `${name}-Bold${italicName}`}
]),
  {family: " tImEs NeW rOmAn ", bold: false, italic: false, name: "DejaVuSerif"},
  {family: "Courier New", bold: true, italic: true, name: "DejaVuSansMono-BoldOblique"},
  {family: "DejaVu Sans", bold: false, italic: true, name: "DejaVuSans-Oblique"},
  {family: "Unavailable Custom Font", bold: true, italic: false, name: "DejaVuSans-Bold"}
];
const input = new TextEncoder().encode(`<g:Workbook xmlns:g="http://www.gnumeric.org/v10.dtd"><g:Sheets><g:Sheet><g:Name>Fonts</g:Name><g:Cols DefaultSizePts="200"/><g:Rows DefaultSizePts="24"/><g:PrintInformation><g:Header Left="" Middle="" Right=""/><g:Footer Left="" Middle="" Right=""/></g:PrintInformation><g:Styles>${faces.map((face, row) => `<g:StyleRegion startRow="${row}" endRow="${row}" startCol="0" endCol="0"><g:Style><g:Font Unit="12" Bold="${Number(face.bold)}" Italic="${Number(face.italic)}">${face.family}</g:Font></g:Style></g:StyleRegion>`).join("")}</g:Styles><g:Cells>${faces.map((_, row) => `<g:Cell Row="${row}" Col="0" ValueType="60">Wide iii ${row}</g:Cell>`).join("")}</g:Cells></g:Sheet></g:Sheets></g:Workbook>`);

it("embeds the requested default family and real bold/italic faces through conversion", async () => {
  const chunks: Uint8Array[] = [];
  const result = await createEngine().convert({
    input: {kind: "stream", source: [input], filename: "fonts.gnumeric"},
    destination: {kind: "stream", sink: {async write(bytes) {chunks.push(bytes);}}},
    exportType: "Gnumeric_pdf:pdf_assistant"
  }, {signal: new AbortController().signal});
  expect(result.exitCode).toBe(0);
  expect(chunks).toHaveLength(1);
  const {pdf, runs} = await pdfText(chunks[0]!);
  expect(runs.map(run => run.text)).toEqual(faces.map((_, row) => `Wide iii ${row}`));
  const resources = pdf.getPage(0).node.Resources()!.lookup(PDFName.of("Font"), PDFDict);
  const names = resources.entries().map(([, ref]) => pdf.context.lookup(ref, PDFDict)
    .lookup(PDFName.of("BaseFont"), PDFName).decodeText());
  for (const face of faces) expect(names.some(name => name.startsWith(`${face.name}-`)), face.name).toBe(true);
  const widths = runs.map(run => run.glyphs[8]!.x - run.glyphs[0]!.x);
  expect(widths[0]).not.toBe(widths[4]);
  expect(widths[0]).not.toBe(widths[8]);
  expect(widths[0]).not.toBe(widths[1]);
});

it("keeps output empty when the default font exceeds the input budget", async () => {
  const write = vi.fn();
  await expect(createEngine({limits: {inputBytes: 10000}}).convert({
    input: {kind: "stream", source: [input], filename: "fonts.gnumeric"},
    destination: {kind: "stream", sink: {write}}, exportType: "Gnumeric_pdf:pdf_assistant"
  }, {signal: new AbortController().signal})).rejects.toThrow("ssconvert PDF font bytes limit exceeded");
  expect(write).not.toHaveBeenCalled();
});
