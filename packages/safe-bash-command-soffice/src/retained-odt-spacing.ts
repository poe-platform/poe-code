import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import { odtLength } from "./odt-length.js";
import { retainXmlText } from "./retained-xml-text.js";

/** Resolve paragraph margins with style names and cached results in caller storage. */
export async function retainOdtSpacing(content: OfficeXml, styles: OfficeXml | undefined, storage: PagedStorage, signal: AbortSignal) {
  const named = new SpanMap(storage, signal), resolved = new IntegerTable(storage);
  const offset = styles?.count ?? 0;
  const defaults: {before?: number; after?: number} = {};
  let count = 0;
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
  const spacing = async (owner: OfficeXml, style: OfficeElement) => {
    const value: {before?: number; after?: number} = {};
    for await (const properties of owner.elements(style.open + 1, style.end, ["paragraph-properties"], true)) {
      for (const [field, name] of [["before", "margin-top"], ["after", "margin-bottom"]] as const) {
        const length = await small(owner, properties, name);
        if (length !== undefined) value[field] = Math.max(0, odtLength(length));
      }
    }
    return value;
  };
  for (const owner of [styles, content]) if (owner) {
    for await (const style of owner.elements(0, owner.count, ["style", "default-style"], true)) {
      if (await small(owner, style, "family") !== "paragraph") continue;
      if (await owner.name(style.name) === "default-style") {
        Object.assign(defaults, await spacing(owner, style));
        continue;
      }
      const name = await key(owner, style, "name");
      if (name) {
        await named.set(name, {position: style.first + (owner === content ? offset : 0), size: style.end + 1 - style.first});
        count++;
      }
    }
  }
  return async (paragraph: OfficeElement) => {
    let name = await key(content, paragraph, "style-name"), first: number | undefined;
    const value: {before?: number; after?: number} = {};
    for (let visited = 0; name; visited++) {
      signal.throwIfAborted();
      const span = await named.get(name);
      if (!span) break;
      if (visited >= count) throw new Error("Invalid ODT paragraph style inheritance cycle");
      first ??= span.position;
      const before = await resolved.get(BigInt(span.position * 2));
      const after = await resolved.get(BigInt(span.position * 2 + 1));
      if (before !== undefined && after !== undefined) {
        if (before) value.before ??= Number(before - 1n) / 20;
        if (after) value.after ??= Number(after - 1n) / 20;
        break;
      }
      const owner = span.position >= offset ? content : styles!;
      const start = span.position - (owner === content ? offset : 0);
      name = undefined;
      for await (const style of owner.elements(start, start + span.size, ["style"], true)) {
        const inherited = await spacing(owner, style);
        if (inherited.before !== undefined) value.before ??= inherited.before;
        if (inherited.after !== undefined) value.after ??= inherited.after;
        name = await key(owner, style, "parent-style-name");
      }
      if (value.before !== undefined && value.after !== undefined) break;
    }
    const result = {before: value.before ?? defaults.before, after: value.after ?? defaults.after};
    if (first !== undefined) {
      await resolved.set(BigInt(first * 2), result.before === undefined ? 0n : BigInt(Math.round(result.before * 20)) + 1n);
      await resolved.set(BigInt(first * 2 + 1), result.after === undefined ? 0n : BigInt(Math.round(result.after * 20)) + 1n);
    }
    return result;
  };
}
