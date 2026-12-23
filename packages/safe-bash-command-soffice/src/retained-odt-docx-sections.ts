import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { RetainedXml } from "@poe-code/office-xml";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import { odtLength } from "./odt-length.js";

/** Column changes at body section boundaries, retained in caller storage. */
export async function retainOdtDocxSections(xml: RetainedXml, stylesXml: RetainedXml | undefined, storage: PagedStorage, signal: AbortSignal, pageCount = 1, pageGap = 0) {
  const content = new OfficeXml(xml, storage, signal), definitions = stylesXml ? new OfficeXml(stylesXml, storage, signal) : undefined;
  await content.retain();
  if (definitions) await definitions.retain();
  const styles = new SpanMap(storage, signal), counts = new IntegerTable(storage), gaps = new IntegerTable(storage);
  const separators = new IntegerTable(storage);
  const stack = new IntegerTable(storage);
  let styleCount = 0;
  const attribute = async (source: OfficeXml, element: OfficeElement, name: string, maximum = 64) => {
    const range = await source.attribute(element, name);
    if (!range) return undefined;
    if (range.length > maximum) throw new Error("Invalid ODT section columns");
    let value = "";
    const decoder = new TextDecoder();
    for await (const bytes of source.xml.value(range, true)) value += decoder.decode(bytes, {stream: true});
    return value + decoder.decode();
  };
  const retain = async (value: string) => {
    const bytes = new TextEncoder().encode(value);
    return {position: await storage.append(bytes), size: bytes.length};
  };
  type Style = {count?: number; gap?: number; separator?: boolean; parent?: string};
  for (const source of [definitions, content]) if (source) {
    for await (const style of source.elements(0, source.count, ["style"], true)) {
      if (await attribute(source, style, "family") !== "section") continue;
      const name = await attribute(source, style, "name", 4096);
      if (name === undefined) continue;
      const properties: Style = {};
      const parent = await attribute(source, style, "parent-style-name", 4096);
      if (parent !== undefined) properties.parent = parent;
      for await (const section of source.elements(style.open + 1, style.end, ["section-properties"])) {
        for await (const columns of source.elements(section.open + 1, section.end, ["columns"], true)) {
          properties.count = Number(await attribute(source, columns, "column-count") ?? 1);
          properties.gap = Math.round(odtLength(await attribute(source, columns, "column-gap") ?? "0pt") * 20);
          properties.separator = false;
          for await (const separator of source.elements(columns.open + 1, columns.end, ["column-sep"], true)) {
            properties.separator = !!separator; break;
          }
          if (!Number.isSafeInteger(properties.count) || properties.count < 1 || properties.count > 32767 || !Number.isSafeInteger(properties.gap) || properties.gap < 0)
            throw new Error("Invalid ODT section columns");
          break;
        }
      }
      await styles.set(await retain(name), await retain(JSON.stringify(properties)));
      styleCount++;
    }
  }
  for await (const body of content.elements(0, content.count, ["body"])) {
    for await (const text of content.elements(body.open + 1, body.end, ["text"])) {
      let depth = 0, count = pageCount, gap = Math.round(pageGap * 20), separator = false;
      for (let index = text.open + 1; index < text.end; index++) {
        const token = await content.token(index);
        if (depth && index === Number(await stack.get(BigInt((depth - 1) * 4)))) {
          depth--;
          count = Number(await stack.get(BigInt(depth * 4 + 1)));
          gap = Number(await stack.get(BigInt(depth * 4 + 2)));
          separator = await stack.get(BigInt(depth * 4 + 3)) === 1n;
          await counts.set(BigInt(token.range.start), BigInt(count));
          await gaps.set(BigInt(token.range.start), BigInt(gap));
          await separators.set(BigInt(token.range.start), separator ? 1n : 0n);
        }
        if (token.kind !== "start-name") continue;
        const tag = await content.name(token.range);
        if (!["section", "p", "h", "table", "tracked-changes", "frame"].includes(tag)) continue;
        for await (const element of content.elements(index, text.end, [tag], true)) {
          if (tag !== "section" || element.open === element.end) {index = element.end; break;}
          let name = await attribute(content, element, "style-name", 4096), remaining = styleCount + 1;
          const properties: Style = {};
          while (name !== undefined) {
            signal.throwIfAborted();
            if (!remaining--) throw new Error("Cyclic ODT section style inheritance");
            const span = await styles.get(await retain(name));
            if (!span) break;
            const style = JSON.parse(new TextDecoder().decode(await storage.read(span.position, span.size))) as Style;
            if (style.count !== undefined) properties.count ??= style.count;
            if (style.gap !== undefined) properties.gap ??= style.gap;
            if (style.separator !== undefined) properties.separator ??= style.separator;
            name = style.parent;
          }
          await stack.set(BigInt(depth * 4), BigInt(element.end));
          await stack.set(BigInt(depth * 4 + 1), BigInt(count));
          await stack.set(BigInt(depth * 4 + 2), BigInt(gap));
          await stack.set(BigInt(depth * 4 + 3), separator ? 1n : 0n);
          depth++;
          count = properties.count ?? count;
          gap = properties.gap ?? gap;
          separator = properties.separator ?? separator;
          await counts.set(BigInt(token.range.start), BigInt(count));
          await gaps.set(BigInt(token.range.start), BigInt(gap));
          await separators.set(BigInt(token.range.start), separator ? 1n : 0n);
          index = element.open;
          break;
        }
      }
    }
  }
  return {counts, gaps, separators};
}
