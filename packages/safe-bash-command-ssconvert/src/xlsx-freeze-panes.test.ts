import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createZipCodec, type ZipLimits } from "@poe-code/office-package";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import { odsFormat } from "./formats/ods.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
const zipLimits: ZipLimits = { maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000,
  maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096 };

async function fixture(pane: string, origin: string): Promise<Uint8Array> {
  const ss = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const pkg = "http://schemas.openxmlformats.org/package/2006/relationships";
  const parts = {
    "_rels/.rels": `<Relationships xmlns="${pkg}"><Relationship Id="w" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${ss}" xmlns:r="${rel}"><sheets><sheet name="Data" sheetId="1" r:id="s"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${pkg}"><Relationship Id="s" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ss}"><sheetViews><sheetView workbookViewId="0" topLeftCell="${origin}" zoomScale="75" showGridLines="0">${pane}</sheetView></sheetViews>` +
      '<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>name</t></is></c><c r="B1"><f>1+2</f><v>3</v></c></row></sheetData></worksheet>'
  };
  const zip = createZipCodec(), entries = [];
  for (const [name, text] of Object.entries(parts)) entries.push(await zip.makeZipEntry(name, new TextEncoder().encode(text),
    { modified: new Date("2000-01-01Z"), mode: 0o644, directory: false, symlink: false, compression: "store" }, zipLimits, context.signal));
  return zip.writeZipArchive({ entries, comment: new Uint8Array() }, zipLimits, context.signal);
}

for (const mode of ["convert", "recalc", "merge"] as const) it.each([
  { name: "row", pane: 'ySplit="1" topLeftCell="A2" state="frozen"', origin: "A1", x: 0, y: 1, cell: "A2", active: "bottomLeft" },
  { name: "column", pane: 'xSplit="1" topLeftCell="B1" state="frozen"', origin: "A1", x: 1, y: 0, cell: "B1", active: "topRight" },
  { name: "both", pane: 'xSplit="1" ySplit="1" topLeftCell="B2" state="frozen"', origin: "A1", x: 1, y: 1, cell: "B2", active: "bottomRight" },
  { name: "scrolled", pane: 'xSplit="1" ySplit="2" topLeftCell="F9" state="frozen"', origin: "C3", x: 1, y: 2, cell: "F9", active: "bottomRight" },
  { name: "none", pane: "", origin: "D7", x: 0, y: 0, cell: "D7", active: "" }
])(`${mode} preserves $name frozen panes`, async ({ pane, origin, x, y, cell, active }) => {
  const fs = createMemoryFuseFileSystem(), input = await fixture(pane ? `<pane ${pane}/>` : "", origin);
  await writeFuseFile(fs, "/input.xlsx", input);
  await writeFuseFile(fs, "/second.xlsx", await fixture('<pane ySplit="3" topLeftCell="A4" state="frozen"/>', "A1"));
  const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
  try {
    const args = mode === "merge" ? ["--merge-to=output.xlsx", "input.xlsx", "second.xlsx"]
      : [...(mode === "recalc" ? ["--recalc"] : []), "input.xlsx", "output.xlsx"];
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs, ...createCommandArguments(args), signal: context.signal,
      stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } }, registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const book = await readXlsx(await readFuseFile(fs, "/output.xlsx"), context);
    const view = metadataNode(book.sheets[0]!.view!.xlsx)!.children[0]!;
    const saved = view.children.find(node => node.name === "pane");
    expect(view.attributes.topLeftCell ?? "A1").toBe(origin);
    if (active) {
      expect(saved?.attributes).toMatchObject({ xSplit: String(x), ySplit: String(y), topLeftCell: cell, activePane: active, state: "frozen" });
      expect(view.children.find(node => node.name === "selection")?.attributes.pane).toBe(active);
    } else expect(saved).toBeUndefined();
    expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual([{ kind: "string", value: "name" }, { kind: "number", value: 3 }]);
    if (mode === "merge") {
      expect(book.sheets).toHaveLength(2);
      const second = metadataNode(book.sheets[1]!.view!.xlsx)!.children[0]!.children.find(node => node.name === "pane");
      expect(second?.attributes).toMatchObject({ ySplit: "3", topLeftCell: "A4", state: "frozen" });
    }
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});

it.each([["row", 0, 2, "A3"], ["column", 1, 0, "B1"], ["both", 1, 2, "B3"]] as const)(
  "preserves %s panes, zoom and gridlines through the published ODS codec", async (_, x, y, topLeft) => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xlsx", await fixture(
      `<pane xSplit="${x}" ySplit="${y}" topLeftCell="${topLeft}" state="frozen"/>`, "A1"));
    const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
    try {
      for (const args of [["--recalc", "input.xlsx", "output.ods"], ["output.ods", "output.xlsx"]]) {
        const result = await createSsconvertCommand({ formats: [xlsxFormat, odsFormat] }).execute({
          command: "ssconvert", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: context.signal,
          stdin: toByteSource(""), stdout: { async write() {} },
          stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } }, registerCleanup(cleanup) { cleanups.push(cleanup); }
        });
        expect(result.exitCode, errors.join("")).toBe(0);
      }
      const book = await readXlsx(await readFuseFile(fs, "/output.xlsx"), context);
      const view = metadataNode(book.sheets[0]!.view!.xlsx)!.children[0]!;
      expect(view.attributes).toMatchObject({ zoomScale: "75", showGridLines: "0" });
      expect(view.children.find(node => node.name === "pane")?.attributes)
        .toMatchObject({ xSplit: String(x), ySplit: String(y), topLeftCell: topLeft, state: "frozen" });
      expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual([{ kind: "string", value: "name" }, { kind: "number", value: 3 }]);
      expect(book.sheets[0]!.cells[1]!.formula).toBe("=1+2");
    } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
  }
);
