import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { docxIndent } from "./docx-indent.js";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import type { RetainedSofficeContext, SofficeSnapshot } from "./retained-input.js";

/** Resolve paragraph alignment, indentation and page breaks in bounded storage. */
export async function retainDocxParagraphProperties(xml: OfficeXml, styles: OfficeXml | undefined, storage: PagedStorage, context: RetainedSofficeContext) {
  const breaks = new IntegerTable(storage), alignments = new IntegerTable(storage), indents = new IntegerTable(storage), names = new SpanMap(storage, context.signal);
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
    if (range.length > 64) return "";
    let text = "";
    for await (const bytes of owner.xml.value(range, true)) text += new TextDecoder().decode(bytes);
    return text;
  };
  const property = async (owner: OfficeXml, element: OfficeElement): Promise<boolean | undefined> => {
    for await (const properties of owner.elements(element.open + 1, element.end, ["pPr"]))
      for await (const before of owner.elements(properties.open + 1, properties.end, ["pageBreakBefore"], true))
        return [undefined, "1", "true", "on"].includes(await value(owner, before, "val"));
    return undefined;
  };
  const justification = async (owner: OfficeXml, element: OfficeElement): Promise<string | undefined> => {
    for await (const properties of owner.elements(element.open + 1, element.end, ["pPr"]))
      for await (const alignment of owner.elements(properties.open + 1, properties.end, ["jc"], true))
        return await value(owner, alignment, "val") ?? "";
    return undefined;
  };
  const indentation = async (owner: OfficeXml, element: OfficeElement): Promise<(string | undefined)[]> => {
    for await (const properties of owner.elements(element.open + 1, element.end, ["pPr"]))
      for await (const indent of owner.elements(properties.open + 1, properties.end, ["ind"], true))
        return [await value(owner, indent, "left"), await value(owner, indent, "firstLine"), await value(owner, indent, "hanging")];
    return [undefined, undefined, undefined];
  };
  let defaultIndent: (string | undefined)[] = [];
  let defaults: boolean | undefined, defaultStyle: OfficeElement | undefined, count = 0;
  let defaultAlignment: string | undefined;
  if (styles) {
    for await (const fallback of styles.elements(0, styles.count, ["pPrDefault"])) {
      defaults = await property(styles, fallback);
      defaultAlignment = await justification(styles, fallback);
      defaultIndent = await indentation(styles, fallback);
    }
    for await (const style of styles.elements(0, styles.count, ["style"])) {
      if (await value(styles, style, "type") !== "paragraph") continue;
      const id = await key(styles, style, "styleId");
      if (!id) continue;
      await names.set(id, {position: style.first, size: style.end + 1 - style.first}); count++;
      if (["1", "true", "on"].includes(await value(styles, style, "default") ?? "")) defaultStyle = style;
    }
  }
  const lookup = async (owner: OfficeXml, element: OfficeElement, name: string): Promise<OfficeElement | undefined> => {
    for await (const selector of owner.elements(element.open + 1, element.end, [name], true)) {
      const id = await key(owner, selector, "val"), span = id && await names.get(id);
      if (span && styles) for await (const style of styles.elements(span.position, span.position + span.size, ["style"])) return style;
    }
    return undefined;
  };
  for await (const paragraph of xml.elements(0, xml.count, ["p"])) {
    let enabled = await property(xml, paragraph);
    let alignment = await justification(xml, paragraph);
    const indent = await indentation(xml, paragraph);
    let style = await lookup(xml, paragraph, "pStyle") ?? defaultStyle;
    for (let visited = 0; style && styles; visited++) {
      context.signal.throwIfAborted();
      if (visited >= count) throw new Error("Invalid DOCX style inheritance cycle");
      enabled ??= await property(styles, style);
      alignment ??= await justification(styles, style);
      const inherited = await indentation(styles, style);
      for (let index = 0; index < indent.length; index++) indent[index] ??= inherited[index];
      style = await lookup(styles, style, "basedOn");
    }
    if (enabled ?? defaults) await breaks.set(BigInt(paragraph.first), 1n);
    alignment ??= defaultAlignment;
    for (let index = 0; index < indent.length; index++) indent[index] ??= defaultIndent[index];
    if (indent.some(value => value !== undefined)) {
      const resolved = docxIndent(indent[0], indent[1], indent[2]);
      const bytes = new Uint8Array(16), view = new DataView(bytes.buffer);
      view.setFloat64(0, resolved.left); view.setFloat64(8, resolved.firstLine);
      await indents.set(BigInt(paragraph.first), BigInt(await storage.append(bytes)));
    }
    if (alignment === "center" || alignment === "right") await alignments.set(BigInt(paragraph.first), alignment === "center" ? 1n : 2n);
  }
  // A sectPr ends its section, but its type describes how that section starts.
  // Keep only the incoming section's first block until its properties arrive.
  let sectionStart: number | undefined, afterSection = false;
  for await (const block of xml.elements(0, xml.count, ["p", "tbl", "sectPr"], true)) {
    const name = await xml.name(block.name);
    if (afterSection && name !== "sectPr") { sectionStart = block.first; afterSection = false; }
    let section: OfficeElement | undefined = name === "sectPr" ? block : undefined;
    if (name === "p") for await (const properties of xml.elements(block.open + 1, block.end, ["pPr"])) {
      for await (const candidate of xml.elements(properties.open + 1, properties.end, ["sectPr"], true)) { section = candidate; break; }
    }
    if (!section) continue;
    let type: string | undefined;
    for await (const setting of xml.elements(section.open + 1, section.end, ["type"], true)) type = await value(xml, setting, "val");
    if (sectionStart !== undefined && (type === undefined || type === "nextPage")) await breaks.set(BigInt(sectionStart), 1n);
    sectionStart = undefined; afterSection = true;
  }
  return {breaks, alignments, indents};
}
