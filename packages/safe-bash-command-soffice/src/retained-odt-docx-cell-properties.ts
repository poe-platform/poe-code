import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { RetainedXml } from "@poe-code/office-xml";
import { odfBorders } from "./odp-cell-borders.js";
import { odtLength } from "./odt-length.js";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";

/** Retain direct cell borders, padding and vertical alignment; Writer ignores named common parents on export. */
export async function retainOdtDocxCellProperties(xml: RetainedXml, storage: PagedStorage, signal: AbortSignal) {
  const content = new OfficeXml(xml, storage, signal);
  await content.retain();
  const styles = new SpanMap(storage, signal), borderStyles = new SpanMap(storage, signal);
  const positions = new IntegerTable(storage), sizes = new IntegerTable(storage);
  const borderPositions = new IntegerTable(storage), borderSizes = new IntegerTable(storage);
  const attribute = async (element: OfficeElement, name: string, maximum = 64) => {
    const range = await content.attribute(element, name);
    if (!range) return undefined;
    if (range.length > maximum) throw new Error("Invalid ODT cell property attribute");
    let value = "";
    for await (const bytes of xml.value(range, true)) value += new TextDecoder().decode(bytes);
    return value;
  };
  const key = async (name: string) => {
    const bytes = new TextEncoder().encode(name);
    return {position: await storage.append(bytes), size: bytes.length};
  };
  for await (const automatic of content.elements(0, content.count, ["automatic-styles"])) {
    for await (const style of content.elements(automatic.open + 1, automatic.end, ["style"], true)) {
      if (await attribute(style, "family") !== "table-cell") continue;
      const name = await attribute(style, "name", 4096);
      if (name === undefined) continue;
      const padding = new Map<string, number>(), attributes = new Map<string, string>();
      let alignment: string | undefined;
      for await (const properties of content.elements(style.open + 1, style.end, ["table-cell-properties"], true)) {
        for (const name of ["border", "border-top", "border-left", "border-bottom", "border-right"]) {
          const value = await attribute(properties, name);
          if (value !== undefined) attributes.set(name, value);
        }
        alignment = await attribute(properties, "vertical-align");
        const shorthand = await attribute(properties, "padding");
        for (const side of ["top", "left", "bottom", "right"]) {
          const value = await attribute(properties, `padding-${side}`) ?? shorthand;
          const twips = value === undefined ? 0 : Math.round(odtLength(value) * 20);
          if (!Number.isSafeInteger(twips) || twips < 0) throw new Error("Invalid ODT cell padding");
          padding.set(side, twips);
        }
      }
      const borders = odfBorders(attributes, "table");
      let markup = "";
      for (const side of ["top", "left", "bottom", "right"] as const) {
        const border = borders[side];
        if (border) markup += `<w:${side} w:val="single" w:sz="${Math.round(border.width * 8)}" w:space="0" w:color="${border.color.toUpperCase()}"/>`;
      }
      if (markup) {
        const bytes = new TextEncoder().encode(`<w:tcBorders>${markup}</w:tcBorders>`);
        await borderStyles.set(await key(name), {position: await storage.append(bytes), size: bytes.length});
      }
      const margins = [...padding].map(([side, twips]) => `<w:${side} w:w="${twips}" w:type="dxa"/>`).join("");
      const vertical = alignment === "middle" ? '<w:vAlign w:val="center"/>' : alignment === "bottom" ? '<w:vAlign w:val="bottom"/>' : "";
      const bytes = new TextEncoder().encode((margins ? `<w:tcMar>${margins}</w:tcMar>` : "") + vertical);
      await styles.set(await key(name), {position: await storage.append(bytes), size: bytes.length});
    }
  }
  for await (const cell of content.elements(0, content.count, ["table-cell"], true)) {
    const name = await attribute(cell, "style-name", 4096);
    if (name === undefined) continue;
    const style = await key(name), borders = await borderStyles.get(style);
    if (borders?.size) {
      await borderPositions.set(BigInt(cell.name.start), BigInt(borders.position));
      await borderSizes.set(BigInt(cell.name.start), BigInt(borders.size));
    }
    const properties = await styles.get(style);
    if (!properties?.size) continue;
    await positions.set(BigInt(cell.name.start), BigInt(properties.position));
    await sizes.set(BigInt(cell.name.start), BigInt(properties.size));
  }
  return {positions, sizes, borderPositions, borderSizes};
}
