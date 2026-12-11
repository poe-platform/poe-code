import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import type { RetainedSofficeContext, SofficeSnapshot } from "./retained-input.js";
import { docxShading } from "./docx-shading.js";

export async function retainDocxTableShading(xml: OfficeXml, styles: OfficeXml, storage: PagedStorage, context: RetainedSofficeContext): Promise<IntegerTable> {
  const fills = new IntegerTable(storage), names = new SpanMap(storage, context.signal);
  const key = async (owner: OfficeXml, element: OfficeElement, name: string): Promise<SofficeSnapshot | undefined> => {
    const range = await owner.attribute(element, name);
    if (!range) return undefined;
    const position = storage.allocate(0); let size = 0;
    for await (const bytes of owner.xml.value(range, true)) { context.signal.throwIfAborted(); await storage.append(bytes); size += bytes.length; }
    return {position, size};
  };
  const value = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    if (!range) return undefined;
    if (range.length > 64) throw new Error("Unsupported DOCX table shading: oversized attribute");
    let text = "";
    for await (const bytes of owner.xml.value(range, true)) text += new TextDecoder().decode(bytes);
    return text;
  };
  let count = 0, fallback: OfficeElement | undefined;
  for await (const style of styles.elements(0, styles.count, ["style"])) {
    if (await value(styles, style, "type") !== "table") continue;
    const id = await key(styles, style, "styleId");
    if (!id) continue;
    await names.set(id, {position: style.first, size: style.end + 1 - style.first}); count++;
    if (["1", "true", "on"].includes(await value(styles, style, "default") ?? "")) fallback = style;
  }
  if (!count) return fills;
  const lookup = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    for await (const selector of owner.elements(element.open + 1, element.end, [name], true)) {
      const id = await key(owner, selector, "val"), span = id && await names.get(id);
      if (span) for await (const found of styles.elements(span.position, span.position + span.size, ["style"])) return found;
      break;
    }
    return undefined;
  };
  for await (const table of xml.elements(0, xml.count, ["tbl"])) {
    let style = await lookup(xml, table, "tblStyle") ?? fallback;
    let resolved = false;
    for (let visited = 0; style && !resolved; visited++) {
      context.signal.throwIfAborted();
      if (visited >= count) throw new Error("Invalid DOCX style inheritance cycle");
      for await (const properties of styles.elements(style.open + 1, style.end, ["tcPr", "tblStylePr"])) {
        if (await styles.name(properties.name) !== "tcPr") continue;
        for await (const shading of styles.elements(properties.open + 1, properties.end, ["shd"], true)) {
          let themed = false;
          for (const name of ["themeFill", "themeFillTint", "themeFillShade", "themeColor", "themeTint", "themeShade"])
            if (await styles.attribute(shading, name)) themed = true;
          const fill = docxShading(await value(styles, shading, "val"), await value(styles, shading, "fill"), await value(styles, shading, "color"), themed, "cell");
          if (fill) await fills.set(BigInt(table.first), BigInt(Number.parseInt(fill, 16) + 1));
          resolved = true; break;
        }
        if (resolved) break;
      }
      if (!resolved) style = await lookup(styles, style, "basedOn");
    }
  }
  return fills;
}
