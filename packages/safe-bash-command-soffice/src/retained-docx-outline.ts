import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import type { RetainedSofficeContext, SofficeSnapshot } from "./retained-input.js";

/** Keep semantic outline levels separate from the writer's visual heading heuristic. */
export async function retainDocxOutline(xml: OfficeXml, styles: OfficeXml | undefined, storage: PagedStorage, context: RetainedSofficeContext): Promise<IntegerTable> {
  const levels = new IntegerTable(storage), names = new SpanMap(storage, context.signal);
  const key = async (owner: OfficeXml, element: OfficeElement, name: string): Promise<SofficeSnapshot | undefined> => {
    const range = await owner.attribute(element, name);
    if (!range) return undefined;
    const position = storage.allocate(0); let size = 0;
    for await (const bytes of owner.xml.value(range, true)) { context.signal.throwIfAborted(); await storage.append(bytes); size += bytes.length; }
    return {position, size};
  };
  const value = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    if (!range || range.length > 64) return undefined;
    let text = "";
    for await (const bytes of owner.xml.value(range, true)) text += new TextDecoder().decode(bytes);
    return text;
  };
  const property = async (owner: OfficeXml, element: OfficeElement): Promise<number | undefined> => {
    for await (const properties of owner.elements(element.open + 1, element.end, ["pPr"]))
      for await (const outline of owner.elements(properties.open + 1, properties.end, ["outlineLvl"], true)) {
        const raw = await value(owner, outline, "val"), level = Number(raw);
        if (raw !== undefined && raw.trim() !== "" && Number.isInteger(level) && level >= 0 && level <= 9) return level;
      }
    return undefined;
  };
  const namedLevel = (name: string | undefined) => {
    const normalized = name?.toLowerCase().split(" ").join("");
    if (normalized?.length === 8 && normalized.startsWith("heading")) {
      const level = Number(normalized[7]);
      if (level >= 1 && level <= 9) return level - 1;
    }
    return undefined;
  };
  let count = 0, defaultStyle: OfficeElement | undefined;
  if (styles) for await (const style of styles.elements(0, styles.count, ["style"])) {
    const type = await value(styles, style, "type");
    if (type && type !== "paragraph") continue;
    const id = await key(styles, style, "styleId");
    if (!id) continue;
    await names.set(id, {position: style.first, size: style.end + 1 - style.first}); count++;
    if (["1", "true", "on"].includes(await value(styles, style, "default") ?? "")) defaultStyle = style;
  }
  const lookup = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    for await (const selector of owner.elements(element.open + 1, element.end, [name], true)) {
      const id = await key(owner, selector, "val"), span = id && await names.get(id);
      let style: OfficeElement | undefined;
      if (span && styles) for await (const found of styles.elements(span.position, span.position + span.size, ["style"])) { style = found; break; }
      return {style, level: namedLevel(await value(owner, selector, "val"))};
    }
    return undefined;
  };
  for await (const paragraph of xml.elements(0, xml.count, ["p"])) {
    let level = await property(xml, paragraph);
    const selected = await lookup(xml, paragraph, "pStyle");
    let fallback = selected?.level, style = selected?.style ?? defaultStyle;
    for (let visited = 0; style && styles && level === undefined; visited++) {
      context.signal.throwIfAborted();
      if (visited >= count) throw new Error("Invalid DOCX style inheritance cycle");
      level = await property(styles, style);
      fallback ??= namedLevel(await value(styles, style, "styleId"));
      for await (const name of styles.elements(style.open + 1, style.end, ["name"], true)) fallback ??= namedLevel(await value(styles, name, "val"));
      style = (await lookup(styles, style, "basedOn"))?.style;
    }
    level ??= fallback;
    if (level !== undefined && level < 9) await levels.set(BigInt(paragraph.first), BigInt(level + 1));
  }
  return levels;
}
