import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import { retainXmlText } from "./retained-xml-text.js";

/** Resolve paragraph alignment and breaks with style names and cached results in caller storage. */
export async function retainOdtParagraphProperties(content: OfficeXml, styles: OfficeXml | undefined, storage: PagedStorage, signal: AbortSignal) {
  const named = new SpanMap(storage, signal), alignments = new IntegerTable(storage), breaks = new IntegerTable(storage);
  const offset = styles?.count ?? 0;
  let defaultAlignment = 0n, defaultBreak = 0n, count = 0;
  const key = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    return range ? retainXmlText(storage, owner.xml.read(range), signal, false) : undefined;
  };
  const small = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    if (!range || range.length > 32) return undefined;
    let value = "";
    for await (const bytes of owner.xml.value(range, true)) value += new TextDecoder().decode(bytes);
    return value;
  };
  const properties = async (owner: OfficeXml, style: OfficeElement) => {
    let alignment: bigint | undefined, breakBefore: bigint | undefined;
    for await (const properties of owner.elements(style.open + 1, style.end, ["paragraph-properties"], true)) {
      const value = await small(owner, properties, "text-align");
      if (value !== undefined) alignment = value === "center" ? 1n : value === "right" || value === "end" ? 2n : 0n;
      const pageBreak = await small(owner, properties, "break-before");
      if (pageBreak !== undefined) breakBefore = pageBreak === "page" ? 1n : 0n;
    }
    return {alignment, breakBefore};
  };
  for (const owner of [styles, content]) if (owner) {
    for await (const style of owner.elements(0, owner.count, ["style", "default-style"], true)) {
      if (await small(owner, style, "family") !== "paragraph") continue;
      if (await owner.name(style.name) === "default-style") {
        const value = await properties(owner, style);
        defaultAlignment = value.alignment ?? defaultAlignment;
        defaultBreak = value.breakBefore ?? defaultBreak;
        continue;
      }
      const name = await key(owner, style, "name");
      if (name) {
        await named.set(name, {position: style.first + (owner === content ? offset : 0), size: style.end + 1 - style.first});
        count++;
      }
    }
  }
  return async (paragraph: OfficeElement, owner = content) => {
    let name = await key(owner, paragraph, "style-name"), value: bigint | undefined, breakBefore: bigint | undefined, first: number | undefined;
    for (let visited = 0; name; visited++) {
      signal.throwIfAborted();
      const span = await named.get(name);
      if (!span) break;
      if (visited >= count) throw new Error("Invalid ODT paragraph style inheritance cycle");
      first ??= span.position;
      value ??= await alignments.get(BigInt(span.position));
      breakBefore ??= await breaks.get(BigInt(span.position));
      if (value !== undefined && breakBefore !== undefined) break;
      const owner = span.position >= offset ? content : styles!;
      const start = span.position - (owner === content ? offset : 0);
      name = undefined;
      for await (const style of owner.elements(start, start + span.size, ["style"], true)) {
        const direct = await properties(owner, style);
        value ??= direct.alignment;
        breakBefore ??= direct.breakBefore;
        if (value === undefined || breakBefore === undefined) name = await key(owner, style, "parent-style-name");
      }
      if (value !== undefined && breakBefore !== undefined) break;
    }
    value ??= defaultAlignment;
    breakBefore ??= defaultBreak;
    if (first !== undefined) {
      await alignments.set(BigInt(first), value);
      await breaks.set(BigInt(first), breakBefore);
    }
    return {alignment: value === 1n ? "center" as const : value === 2n ? "right" as const : undefined, breakBefore: breakBefore === 1n};
  };
}
