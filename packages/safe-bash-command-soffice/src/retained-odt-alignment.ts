import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import { retainXmlText } from "./retained-xml-text.js";

/** Resolve paragraph alignment with style names and cached results in caller storage. */
export async function retainOdtAlignment(content: OfficeXml, styles: OfficeXml | undefined, storage: PagedStorage, signal: AbortSignal) {
  const named = new SpanMap(storage, signal), resolved = new IntegerTable(storage);
  const offset = styles?.count ?? 0;
  let defaults = 0n, count = 0;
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
  const alignment = async (owner: OfficeXml, style: OfficeElement) => {
    for await (const properties of owner.elements(style.open + 1, style.end, ["paragraph-properties"], true)) {
      const value = await small(owner, properties, "text-align");
      if (value !== undefined) return value === "center" ? 1n : value === "right" || value === "end" ? 2n : 0n;
    }
    return undefined;
  };
  for (const owner of [styles, content]) if (owner) {
    for await (const style of owner.elements(0, owner.count, ["style", "default-style"], true)) {
      if (await small(owner, style, "family") !== "paragraph") continue;
      if (await owner.name(style.name) === "default-style") {
        defaults = await alignment(owner, style) ?? defaults;
        continue;
      }
      const name = await key(owner, style, "name");
      if (name) {
        await named.set(name, {position: style.first + (owner === content ? offset : 0), size: style.end + 1 - style.first});
        count++;
      }
    }
  }
  return async (paragraph: OfficeElement): Promise<"center" | "right" | undefined> => {
    let name = await key(content, paragraph, "style-name"), value: bigint | undefined, first: number | undefined;
    for (let visited = 0; name; visited++) {
      signal.throwIfAborted();
      const span = await named.get(name);
      if (!span) break;
      if (visited >= count) throw new Error("Invalid ODT paragraph style inheritance cycle");
      first ??= span.position;
      value = await resolved.get(BigInt(span.position));
      if (value !== undefined) break;
      const owner = span.position >= offset ? content : styles!;
      const start = span.position - (owner === content ? offset : 0);
      name = undefined;
      for await (const style of owner.elements(start, start + span.size, ["style"], true)) {
        value = await alignment(owner, style);
        if (value === undefined) name = await key(owner, style, "parent-style-name");
      }
      if (value !== undefined) break;
    }
    value ??= defaults;
    if (first !== undefined) await resolved.set(BigInt(first), value);
    return value === 1n ? "center" : value === 2n ? "right" : undefined;
  };
}
