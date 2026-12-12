import type { pptxTextStyles } from "./pptx-text-styles.js";
import type { OfficeElement, OfficeXml } from "./retained-office-xml.js";

async function attribute(index: OfficeXml, element: OfficeElement, name: string) {
  const range = await index.attribute(element, name);
  if (!range) return undefined;
  if (range.length > 128) throw new Error("Invalid PPTX table style property");
  let value = "";
  for await (const bytes of index.xml.value(range, true)) value += new TextDecoder().decode(bytes);
  return value;
}

/** Undefined inherits; explicit noFill suppresses the table style. Skip border paints. */
export async function pptxTableCellFill(index: OfficeXml, properties: OfficeElement,
  colors: Awaited<ReturnType<typeof pptxTextStyles>>) {
  for await (const fill of index.elements(properties.open + 1, properties.end,
    ["solidFill", "noFill", "lnL", "lnR", "lnT", "lnB", "lnTlToBr", "lnBlToTr", "tcBdr"], true)) {
    const name = await index.name(fill.name);
    if (name === "noFill") return -1;
    if (name !== "solidFill") continue;
    for await (const paint of index.elements(fill.open + 1, fill.end, ["srgbClr", "sysClr", "schemeClr"], true))
      return colors.paintColor(index, paint);
  }
  return undefined;
}

/** Color/width/pattern triples for left, right, top, bottom. NaN inherits; -1 is explicit noFill. */
export async function pptxTableCellBorders(index: OfficeXml, properties: OfficeElement,
  colors: Awaited<ReturnType<typeof pptxTextStyles>>, borders: number[]) {
  const edges = ["lnL", "lnR", "lnT", "lnB"];
  for await (const line of index.elements(properties.open + 1, properties.end, edges, true)) {
    const edge = edges.indexOf(await index.name(line.name)) * 3;
    const paint = await pptxTableCellFill(index, line, colors);
    if (paint !== undefined) borders[edge] = paint;
    for await (const dash of index.elements(line.open + 1, line.end, ["prstDash"], true)) {
      const preset = await attribute(index, dash, "val");
      borders[edge + 2] = preset === "solid" ? 0 : ["dot", "sysDot"].includes(preset ?? "") ? 2
        : ["dashDot", "lgDashDot", "sysDashDot"].includes(preset ?? "") ? 3
        : ["lgDashDotDot", "sysDashDotDot"].includes(preset ?? "") ? 4 : 1;
    }
    const value = await attribute(index, line, "w");
    if (value !== undefined) {
      const emu = Number(value);
      if (!Number.isInteger(emu) || emu < 0 || emu > 20116800) throw new Error("Invalid PPTX cell border width");
      // Impress imports EMU -> rounded mm100 -> half-width integer, then treats
      // that integer as twips (TableCell::applyLineAttributes / SvxBoxItem).
      borders[edge + 1] = Math.trunc(Math.round(emu / 360) / 2) / 20;
    }
  }
}

/** Only the fixed set of table regions is materialized; XML and cell runs stay backed. */
export async function pptxTableStyle(index: OfficeXml, table: OfficeElement, styles: OfficeXml | undefined,
  colors: Awaited<ReturnType<typeof pptxTextStyles>>) {
  const flags = new Set<string>(), weights = new Map<string, number>(), fills = new Map<string, number>();
  let id: string | undefined, owner = styles, style: OfficeElement | undefined, rows = 0, columns = 0;
  for await (const row of index.elements(table.open + 1, table.end, ["tr"])) {
    rows++;
    let count = 0;
    for await (const ignoredCell of index.elements(row.open + 1, row.end, ["tc"])) count++;
    columns = Math.max(columns, count);
  }
  for await (const properties of index.elements(table.open + 1, table.end, ["tblPr"])) {
    for (const flag of ["firstRow", "lastRow", "firstCol", "lastCol", "bandRow", "bandCol"])
      if (["1", "true"].includes(await attribute(index, properties, flag) ?? "")) flags.add(flag);
    for await (const selected of index.elements(properties.open + 1, properties.end, ["tableStyleId"])) {
      if (selected.body.length > 128) throw new Error("Invalid PPTX table style ID");
      id = "";
      for await (const bytes of index.xml.read(selected.body)) id += new TextDecoder().decode(bytes);
      id = id.trim();
      break;
    }
    for await (const inline of index.elements(properties.open + 1, properties.end, ["tblStyle"])) {
      owner = index; style = inline; break;
    }
    break;
  }
  if (styles && !style) {
    if (!id) for await (const list of styles.elements(0, styles.count, ["tblStyleLst"], true)) {
      id = await attribute(styles, list, "def"); break;
    }
    for await (const candidate of styles.elements(0, styles.count, ["tblStyle"])) {
      if (await attribute(styles, candidate, "styleId") === id) { style = candidate; break; }
    }
  }
  if (owner && style) for await (const region of owner.elements(style.open + 1, style.end,
    ["wholeTbl", "firstRow", "lastRow", "firstCol", "lastCol", "band1H", "band2H", "band1V", "band2V", "nwCell", "neCell", "swCell", "seCell"])) {
    const name = await owner.name(region.name);
    for await (const text of owner.elements(region.open + 1, region.end, ["tcTxStyle"], true)) {
      const value = await attribute(owner, text, "b");
      // DrawingML table styles use on/off/def; def inherits, unlike explicit off.
      if (value === "on" || value === "off") weights.set(name, Number(value === "on"));
      break;
    }
    for await (const cellStyle of owner.elements(region.open + 1, region.end, ["tcStyle"])) {
      const fill = await pptxTableCellFill(owner, cellStyle, colors);
      if (fill !== undefined) fills.set(name, fill);
      break;
    }
  }
  // LibreOffice's predefined Light Style 1 has bold first-row/edge-column text.
  // Other predefined families (including the default Medium Style 2) are regular.
  if (!style && [
    "{9D7B26C5-4107-4FEC-AEDC-1716B250A1EF}", "{3B4B98B0-60AC-42C2-AFA5-B58CD77FA1E5}",
    "{0E3FDE45-AF77-4B5C-9715-49D594BDF05E}", "{C083E6E3-FA7D-4D7B-A595-EF9225AFEA82}",
    "{D27102A9-8310-4765-A935-A1911B00CA55}", "{5FD0F851-EC5A-4D38-B0AD-8093EC10F338}",
    "{68D230F3-CF80-4859-8CE7-A43EE81993B5}"
  ].includes(id?.toUpperCase() ?? ""))
    for (const region of ["firstRow", "firstCol", "lastCol"]) weights.set(region, 1);
  return (row: number, column: number) => {
    let bold = weights.get("wholeTbl") ?? 0, fill = fills.get("wholeTbl") ?? -1;
    const apply = (name: string) => { bold = weights.get(name) ?? bold; fill = fills.get(name) ?? fill; };
    const firstRow = row === 0 && flags.has("firstRow"), lastRow = row === rows - 1 && flags.has("lastRow");
    const firstCol = column === 0 && flags.has("firstCol"), lastCol = column === columns - 1 && flags.has("lastCol");
    if (firstRow) apply("firstRow");
    if (lastRow) apply("lastRow");
    if (firstCol) apply("firstCol");
    if (lastCol) apply("lastCol");
    if (flags.has("bandRow") && !firstRow && !lastRow && !(firstCol && (fills.get("firstCol") ?? -1) >= 0) && !(lastCol && (fills.get("lastCol") ?? -1) >= 0))
      apply((row + Number(flags.has("firstRow"))) % 2 ? "band2H" : "band1H");
    if (row === 0 && column === 0) apply("nwCell");
    if (row === rows - 1 && column === 0) apply("swCell");
    if (row === 0 && column === columns - 1) apply("neCell");
    if (row === rows - 1 && column === columns - 1) apply("seCell");
    if (flags.has("bandCol") && !firstRow && !lastRow && !firstCol && !lastCol)
      apply((column + Number(flags.has("firstCol"))) % 2 ? "band2V" : "band1V");
    return {bold, fill};
  };
}
