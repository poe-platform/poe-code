import {createZipCodec} from "@poe-code/office-package";
import {readFile} from "node:fs/promises";
import {PDFPage, rgb} from "pdf-lib";
import {expect, it, vi} from "vitest";
import {suppliedDefaultFont} from "safe-bash-pdf-engine";
import type {CapabilityContext} from "../contracts.js";
import {defaultSsconvertLimits} from "../engine.js";
import {readXlsx} from "./xlsx.js";
import {writePdf} from "./pdf.js";
import {pdfText} from "./pdf-text.test-support.js";

const context: CapabilityContext = {signal: new AbortController().signal, own() {},
  environment: {env: {}, locale: "C", timezone: "UTC"}, limits: defaultSsconvertLimits,
  fonts: {async resolve() {return suppliedDefaultFont().bytes;}}};

async function input(control: boolean) {
  const bytes = await readFile(new URL("../fixtures/xlsx-border-widths/50846-border_colours.xlsx", import.meta.url));
  if (!control) return bytes;
  const zip = createZipCodec(), limits = {maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000,
    maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096};
  const archive = await zip.readZipArchive(bytes, limits, context.signal);
  const entries = await Promise.all(archive.entries.map(async entry => {
    if (entry.name !== "xl/styles.xml") return entry;
    const chunks: Uint8Array[] = [];
    for await (const chunk of zip.decodeZipEntry(entry, limits, context.signal)) chunks.push(chunk);
    const xml = Buffer.concat(chunks).toString("utf8");
    const controlXml = xml.replace('bottom style="thin"', 'bottom style="medium"').replace('bottom style="thin"', 'bottom style="thick"');
    return zip.makeZipEntry(entry.name, new TextEncoder().encode(controlXml),
      {modified: new Date("2000-01-01Z"), mode: 0o644, directory: false, symlink: false, compression: "store"}, limits, context.signal);
  }));
  return zip.writeZipArchive({...archive, entries}, limits, context.signal);
}

it.each([
  [false, false, [0.75, 0.75]], [true, false, [1.75, 2.5]],
  [false, true, [0.75, 0.75]], [true, true, [1.75, 2.5]]
] as const)("prints Calc solid widths (control=%s, diagonal=%s)", async (control, diagonal, widths) => {
  const book = await readXlsx(await input(control), context);
  if (diagonal) for (const cell of book.sheets[0]!.cells) {
    const style = cell.style?.gnumeric as {children: {name: string; children: {name: string}[]}[]} | undefined;
    for (const child of style?.children ?? []) if (child.name === "StyleBorder") {
      for (const border of child.children) if (border.name === "Bottom") border.name = "Diagonal";
    }
  }
  const lines = vi.spyOn(PDFPage.prototype, "drawLine");
  try {
    const {pdf, runs} = await pdfText(await writePdf(book, [], context, {sheets: [book.sheets[0]!.id]}));
    expect(pdf.getPageCount()).toBe(1);
    expect(runs.map(run => run.text)).toEqual(["theme border", "standart border"]);
    expect(lines.mock.calls.map(([line]) => line!.thickness)).toEqual(widths);
    expect(lines.mock.calls.map(([line]) => line!.color)).toEqual([rgb(150 / 255, 54 / 255, 52 / 255), rgb(1, 0, 0)]);
    lines.mockClear();
    // The same imported style identifiers retain Gnumeric's point widths.
    await writePdf({...book, sheets: book.sheets.map(sheet => ({...sheet, view: {}}))}, [], context);
    expect(lines.mock.calls.map(([line]) => line!.thickness)).toEqual(control ? [2, 3] : [1, 1]);
  } finally {lines.mockRestore();}
});
