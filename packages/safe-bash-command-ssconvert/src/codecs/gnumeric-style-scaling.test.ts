import {metadataNode} from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import {expect, it} from "vitest";
import {parseXmlSteps} from "@poe-code/safe-fs/xml";
import {resolveGnumericStyleRegions} from "./gnumeric-style-regions.js";
import {readGnumeric} from "./gnumeric.js";
import type {CapabilityContext} from "../contracts.js";

function regions(count: number) {
  const parser = parseXmlSteps('<StyleRegion><Style Format="0.00"><Font Bold="1">Sans</Font></Style></StyleRegion>');
  let step = parser.next(); while (!step.done) step = parser.next();
  const region = step.value;
  return Array.from({length: count}, (_, i) => ({region, style: region.children[0],
    bounds: {startRow: Math.floor(i / 16), endRow: Math.floor(i / 16), startColumn: i % 16, endColumn: i % 16}}));
}

it("resolves 11,216 disjoint styles within a near-linear work budget", async () => {
  let work = 0;
  const result = await resolveGnumericStyleRegions(regions(11216), () => {
    if (++work > 11216 * 100) throw new Error("quadratic style work");
  });
  expect(result).toHaveLength(11216);
  expect(result.every(region => region.children[0]!.attributes[0]!.value === "0.00")).toBe(true);
});

it("observes timer cancellation during region resolution", async () => {
  const controller = new AbortController(), reason = new Error("cancel styles");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await expect((async () => resolveGnumericStyleRegions(regions(2048), () => {
      timer ??= setTimeout(() => controller.abort(reason), 0);
      controller.signal.throwIfAborted();
    }))()).rejects.toBe(reason);
  } finally { clearTimeout(timer); }
});

it.each([4, 10])("imports disjoint styles without scanning all regions per cell in v%i", async version => {
  const count = 1024;
  const styles = regions(count).map(({bounds: b}) => `<gnm:StyleRegion startRow="${b.startRow}" endRow="${b.endRow}" startCol="${b.startColumn}" endCol="${b.endColumn}"><gnm:Style Format="0.00" Shade="1" Back="FFFF:0:0"><gnm:Font Bold="1">Sans</gnm:Font><gnm:StyleBorder><gnm:Top Style="1" Color="0:0:FFFF"/></gnm:StyleBorder></gnm:Style></gnm:StyleRegion>`).join("");
  const cells = regions(count).map(({bounds: b}) => `<gnm:Cell Row="${b.startRow}" Col="${b.startColumn}" ValueType="40">1</gnm:Cell>`).join("");
  const namespace = version === 4 ? "http://www.gnome.org/gnumeric/v4" : "http://www.gnumeric.org/v10.dtd";
  const input = new TextEncoder().encode(`<gnm:Workbook xmlns:gnm="${namespace}"><gnm:SheetNameIndex><gnm:SheetName>S</gnm:SheetName></gnm:SheetNameIndex><gnm:Sheets><gnm:Sheet><gnm:Name>S</gnm:Name><gnm:Styles>${styles}</gnm:Styles><gnm:Cells>${cells}</gnm:Cells></gnm:Sheet></gnm:Sheets></gnm:Workbook>`);
  const context: CapabilityContext = {signal: new AbortController().signal, own() {},
    environment: {env: {}, locale: "C", timezone: "UTC"},
    limits: {inputBytes: input.length, outputBytes: input.length, workbookWork: count * 150, cells: count, sheets: 1, operations: 100}};
  const book = await readGnumeric(input, context);
  expect(book.sheets[0]!.cells).toHaveLength(count);
  expect(book.sheets[0]!.cells.every(cell => cell.format === "0.00" && cell.style?.gnumeric)).toBe(true);
  for (const cell of [book.sheets[0]!.cells[0]!, book.sheets[0]!.cells.at(-1)!]) {
    expect(metadataNode(cell.style!.gnumeric)).toMatchObject({
      attributes: {Format: "0.00", Shade: "1", Back: "FFFF:0:0"},
      children: [{name: "Font", attributes: {Bold: "1"}, text: "Sans"},
        {name: "StyleBorder", children: [{name: "Top", attributes: {Style: "1", Color: "0:0:FFFF"}}]}]
    });
  }
});

it("observes cancellation while merging overlapping regions after indexing", async () => {
  const controller = new AbortController(), reason = new Error("cancel overlays");
  const patches = regions(512).map(patch => ({...patch, bounds: {startRow: 0, endRow: 100, startColumn: 0, endColumn: 100}}));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await expect(resolveGnumericStyleRegions(patches, () => controller.signal.throwIfAborted(), (_previous, patch) => {
      timer ??= setTimeout(() => controller.abort(reason), 0);
      return patch;
    })).rejects.toBe(reason);
  } finally { clearTimeout(timer); }
});

it("keeps replacement and partial-overlay precedence when rectangles split earlier regions", async () => {
  const patches = regions(40).map((patch, i) => ({...patch, replace: i % 3 === 0,
    bounds: {startRow: i * 7 % 8, endRow: 8, startColumn: i * 3 % 8, endColumn: 8},
    style: {...patch.style!, children: [], content: [], attributes: [{name: i % 2 ? "Format" : "Back",
      localName: i % 2 ? "Format" : "Back", namespace: "", value: String(i)}]}}));
  const resolved = await resolveGnumericStyleRegions(patches, () => {});
  for (let row = 0; row < 10; row++) for (let column = 0; column < 10; column++) {
    let expected: Record<string, string> | undefined;
    for (const patch of patches) {
      const b = patch.bounds;
      if (row < b.startRow || row > b.endRow || column < b.startColumn || column > b.endColumn) continue;
      expected = {...(patch.replace ? {} : expected), ...Object.fromEntries(patch.style.attributes.map(a => [a.name, a.value]))};
    }
    const matching = resolved.filter(region => {
      const a = Object.fromEntries(region.attributes.map(a => [a.name, Number(a.value)]));
      return row >= a.startRow! && row <= a.endRow! && column >= a.startCol! && column <= a.endCol!;
    });
    expect(matching).toHaveLength(expected ? 1 : 0);
    if (expected) expect(Object.fromEntries(matching[0]!.children[0]!.attributes.map(a => [a.name, a.value]))).toEqual(expected);
  }
});
