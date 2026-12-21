import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { RetainedXml } from "@poe-code/office-xml";
import { odtLength } from "./odt-length.js";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";

/** Retain direct cell padding; Writer ignores named common parents on export. */
export async function retainOdtDocxCellMargins(xml: RetainedXml, storage: PagedStorage, signal: AbortSignal) {
  const content = new OfficeXml(xml, storage, signal);
  await content.retain();
  const styles = new SpanMap(storage, signal), positions = new IntegerTable(storage), sizes = new IntegerTable(storage);
  const attribute = async (element: OfficeElement, name: string, maximum = 64) => {
    const range = await content.attribute(element, name);
    if (!range) return undefined;
    if (range.length > maximum) throw new Error("Invalid ODT cell padding attribute");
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
      const padding = new Map<string, number>();
      for await (const properties of content.elements(style.open + 1, style.end, ["table-cell-properties"], true)) {
        const shorthand = await attribute(properties, "padding");
        for (const side of ["top", "left", "bottom", "right"]) {
          const value = await attribute(properties, `padding-${side}`) ?? shorthand;
          const twips = value === undefined ? 0 : Math.round(odtLength(value) * 20);
          if (!Number.isSafeInteger(twips) || twips < 0) throw new Error("Invalid ODT cell padding");
          padding.set(side, twips);
        }
      }
      const bytes = new TextEncoder().encode([...padding].map(([side, twips]) => `<w:${side} w:w="${twips}" w:type="dxa"/>`).join(""));
      await styles.set(await key(name), {position: await storage.append(bytes), size: bytes.length});
    }
  }
  for await (const cell of content.elements(0, content.count, ["table-cell"], true)) {
    const name = await attribute(cell, "style-name", 4096);
    const margins = name === undefined ? undefined : await styles.get(await key(name));
    if (!margins?.size) continue;
    await positions.set(BigInt(cell.name.start), BigInt(margins.position));
    await sizes.set(BigInt(cell.name.start), BigInt(margins.size));
  }
  return {positions, sizes};
}
