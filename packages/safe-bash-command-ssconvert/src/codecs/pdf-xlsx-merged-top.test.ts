import {readFile} from "node:fs/promises";
import {expect, it, vi} from "vitest";
import {PDFPage} from "pdf-lib";
import {suppliedDefaultFont} from "safe-bash-pdf-engine";
import type {CapabilityContext} from "../contracts.js";
import {defaultSsconvertLimits} from "../engine.js";
import {readXlsx} from "./xlsx.js";
import {writePdf} from "./pdf.js";

const context: CapabilityContext = {signal: new AbortController().signal, own() {},
  environment: {env: {}, locale: "C", timezone: "UTC"}, limits: defaultSsconvertLimits,
  fonts: {async resolve() {return suppliedDefaultFont().bytes;}}};

it("extends C355's merged top across D355 without moving its internal right edge", async () => {
  const bytes = await readFile(new URL("../fixtures/xlsx-blank-borders/GeneralFormatTests.xlsx", import.meta.url));
  const original = Buffer.from(bytes);
  const book = await readXlsx(bytes, context), sheet = book.sheets[1]!;
  const anchor = sheet.cells.find(cell => cell.row === 354 && cell.column === 2)!;
  const selected = {...book, names: [{name: "Print_Area", sheet: sheet.id, expression: "Tests!$C$355:$D$355"}],
    sheets: [{...sheet, unsupportedRecords: [], cells: [anchor]}]};
  const snapshot = structuredClone(selected);
  const lines = vi.spyOn(PDFPage.prototype, "drawLine");
  try {
    await writePdf(selected, [], context, {skipEmptyPages: true});
    const unmerged = lines.mock.calls.map(([line]) => line!);
    const top = unmerged.find(line => line.start.y === line.end.y)!;
    expect(unmerged.filter(line => line.start.x === line.end.x)).toHaveLength(2);
    lines.mockClear();
    await writePdf({...selected, sheets: [{...selected.sheets[0]!,
      merges: [{startRow: 354, endRow: 354, startColumn: 2, endColumn: 3}]}]}, [], context, {skipEmptyPages: true});
    const merged = lines.mock.calls.map(([line]) => line!);
    const horizontal = merged.filter(line => line.start.y === line.end.y);
    expect(Math.max(...horizontal.map(line => line.end.x)) - top.start.x).toBeGreaterThan((top.end.x - top.start.x) * 1.5);
    const vertical = merged.filter(line => line.start.x === line.end.x);
    expect(vertical).toHaveLength(1);
    expect(vertical[0]!.start.x).toBe(unmerged.find(line => line.start.x === line.end.x)!.start.x);
    lines.mockClear();
    await writePdf({...selected, sheets: [{...selected.sheets[0]!, cells: [{...anchor, column: 3}]}]}, [], context);
    const farEdge = lines.mock.calls.map(([line]) => line!).find(line => line.start.y === line.end.y)!.end.x;
    expect(Math.max(...horizontal.map(line => line.end.x))).toBe(farEdge);
    expect(selected).toEqual(snapshot);
    expect(bytes).toEqual(original);
  } finally {lines.mockRestore();}
});

it.each(["covered-style", "covered-no-anchor-top", "unmerged-covered", "hidden-covered", "hidden-anchor", "clipped", "gnumeric"])("preserves merged border visibility and existing edges (%s)", async mode => {
  const {readGnumeric} = await import("./gnumeric.js");
  const book = await readGnumeric(new TextEncoder().encode(`<g:Workbook xmlns:g="http://www.gnumeric.org/v10.dtd"><g:Sheets><g:Sheet><g:Name>One</g:Name>
    <g:Styles><g:StyleRegion startRow="0" endRow="0" startCol="0" endCol="0"><g:Style><g:StyleBorder>
    ${mode === "covered-no-anchor-top" ? "" : '<g:Top Style="1" Color="0:0:0"/>'}<g:Left Style="1" Color="0:0:0"/><g:Right Style="1" Color="0:0:0"/>
    </g:StyleBorder></g:Style></g:StyleRegion>
    ${["covered-style", "covered-no-anchor-top", "unmerged-covered"].includes(mode) ? '<g:StyleRegion startRow="0" endRow="0" startCol="1" endCol="1"><g:Style><g:StyleBorder><g:Top Style="5" Color="FFFF:0:0"/><g:Right Style="5" Color="FFFF:0:0"/></g:StyleBorder></g:Style></g:StyleRegion>' : ''}
    </g:Styles><g:Cells><g:Cell Row="0" Col="0" ValueType="60">anchor</g:Cell></g:Cells></g:Sheet></g:Sheets></g:Workbook>`), context);
  const sheet = book.sheets[0]!;
  const lines = vi.spyOn(PDFPage.prototype, "drawLine");
  try {
    await writePdf({...book, names: [{name: "Print_Area", sheet: sheet.id, expression: mode === "clipped" ? "$B$1" : "$A$1:$B$1"}],
      sheets: [{...sheet, view: {xlsx: mode !== "gnumeric"},
        merges: mode === "unmerged-covered" ? [] : [{startRow: 0, endRow: 0, startColumn: 0, endColumn: 1}],
        ...(mode.startsWith("hidden-") ? {columns: [{index: mode === "hidden-anchor" ? 0 : 1, hidden: true}]} : {})}]}, [], context);
    const strokes = lines.mock.calls.map(([line]) => line!);
    const horizontal = strokes.filter(line => line.start.y === line.end.y);
    const vertical = strokes.filter(line => line.start.x === line.end.x);
    if (mode === "hidden-anchor") expect(strokes).toHaveLength(0);
    else if (["covered-style", "covered-no-anchor-top", "unmerged-covered"].includes(mode)) {
      expect(horizontal.some(line => line.thickness === 2.5 && line.color && "red" in line.color && line.color.red === 1)).toBe(mode === "unmerged-covered");
      expect(horizontal).toHaveLength(mode === "covered-no-anchor-top" ? 0 : 2);
      expect(vertical).toHaveLength(mode === "unmerged-covered" ? 3 : 2);
      expect(vertical.some(line => line.thickness === 2.5)).toBe(true);
    } else {
      expect(horizontal).toHaveLength(1);
      expect(vertical).toHaveLength(mode === "clipped" ? 0 : 1);
    }
  } finally {lines.mockRestore();}
});
