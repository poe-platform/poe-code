import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { SpanMap, type OfficeXml } from "./retained-office-xml.js";
import { retainXmlText } from "./retained-xml-text.js";

/** Retain direct cell backgrounds by source token, without keeping a table in memory. */
export async function retainOdtCellFills(content: OfficeXml, styles: OfficeXml | undefined, storage: PagedStorage, signal: AbortSignal) {
  const named = new SpanMap(storage, signal), fills = new IntegerTable(storage);
  for (const owner of [styles, content]) if (owner) {
    for await (const style of owner.elements(0, owner.count, ["style"], true)) {
      const family = await owner.attribute(style, "family"), name = await owner.attribute(style, "name");
      if (!family || family.length > 32 || !name) continue;
      let value = "";
      for await (const bytes of owner.xml.value(family, true)) value += new TextDecoder().decode(bytes);
      if (value !== "table-cell") continue;
      for await (const properties of owner.elements(style.open + 1, style.end, ["table-cell-properties"], true)) {
        const background = await owner.attribute(properties, "background-color");
        if (!background) continue;
        const key = await retainXmlText(storage, owner.xml.value(name, true), signal, false);
        // An empty span explicitly clears an earlier definition of the same style.
        let color = "";
        if (background.length <= 64) for await (const bytes of owner.xml.value(background, true)) color += new TextDecoder().decode(bytes);
        if (color === "transparent") {
          await named.set(key, {position: 0, size: 0});
          continue;
        }
        if (color.length !== 7 || color[0] !== "#" || !Array.from(color.slice(1)).every(char => "0123456789abcdefABCDEF".includes(char)))
          throw new Error("Invalid ODT cell fill color");
        await named.set(key, {position: parseInt(color.slice(1), 16), size: 1});
      }
    }
  }
  for await (const cell of content.elements(0, content.count, ["table-cell"], true)) {
    const name = await content.attribute(cell, "style-name");
    if (!name) continue;
    const fill = await named.get(await retainXmlText(storage, content.xml.value(name, true), signal, false));
    if (fill?.size) await fills.set(BigInt(cell.name.start), BigInt(fill.position) + 1n);
  }
  return fills;
}
