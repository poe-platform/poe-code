import {IntegerTable, type PagedStorage} from "@poe-code/safe-fs/storage";
import {OfficeXml, SpanMap, type OfficeElement} from "./retained-office-xml.js";
import {retainXmlText} from "./retained-xml-text.js";
import {odtLength} from "./odt-length.js";
import {odtFontFamily} from "./retained-odt-families.js";
import type {retainOdtFonts} from "./retained-odt-fonts.js";
import type {retainOdtColors} from "./retained-odt-colors.js";
import type {RetainedDropCap} from "./retained-blocks.js";
import type {RetainedOfficeBlocks} from "./retained-office-blocks.js";

/** Keep style names and per-paragraph properties in the caller's paged storage. */
export async function retainOdtDropCaps(content: OfficeXml, styles: OfficeXml | undefined, storage: PagedStorage,
  signal: AbortSignal, blocks: RetainedOfficeBlocks, font: Awaited<ReturnType<typeof retainOdtFonts>>, colors: Awaited<ReturnType<typeof retainOdtColors>>) {
  const named = new SpanMap(storage, signal), retained = new IntegerTable(storage);
  const offset = styles?.count ?? 0;
  let count = 0, defaultStyle: {owner: OfficeXml; element: OfficeElement} | undefined;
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
  for (const owner of [styles, content]) if (owner) {
    for await (const element of owner.elements(0, owner.count, ["style", "default-style"], true)) {
      if (await small(owner, element, "family") !== "paragraph") continue;
      if (await owner.name(element.name) === "default-style") {defaultStyle = {owner, element}; continue;}
      const name = await key(owner, element, "name");
      if (name) {await named.set(name, {position: element.first + (owner === content ? offset : 0), size: element.end + 1 - element.first}); count++;}
    }
  }
  blocks.dropCap = async (snapshot, index) => {
    const key = (snapshot.firstBlock + index) * 2, size = Number(await retained.get(BigInt(key + 1)) ?? 0n);
    return size ? JSON.parse(new TextDecoder().decode(await storage.read(Number(await retained.get(BigInt(key))), size))) as RetainedDropCap : undefined;
  };
  const read = async (owner: OfficeXml, style: OfficeElement): Promise<RetainedDropCap | null | undefined> => {
    for await (const properties of owner.elements(style.open + 1, style.end, ["paragraph-properties"], true)) {
      for await (const cap of owner.elements(properties.open + 1, properties.end, ["drop-cap"], true)) {
        const lines = Number(await small(owner, cap, "lines") ?? 0), value = await small(owner, cap, "length") ?? "1";
        const length = value === "word" ? value : Number(value);
        if (!Number.isInteger(lines) || lines < 2 || lines > 126 || length !== "word" && (!Number.isInteger(length) || length < 1 || length > 126)) return null;
        const distance = odtLength(await small(owner, cap, "distance") ?? "0pt");
        if (distance < 0) throw new Error("Invalid ODT drop-cap distance");
        const face = await font(cap, "text", undefined, owner), color = await colors.characterStyle(cap, owner);
        const family = face.face && face.face.size <= 256 ? new TextDecoder().decode(await storage.read(face.face.position, face.face.size)) : undefined;
        const resolved = odtFontFamily(family), source = family?.toLowerCase();
        return {lines, length, distance, bold: face.bold, italic: face.italic,
          fontFamily: source === "arial" || source === "liberation sans" ? "Arial" : source === "times new roman" || source === "liberation serif" ? "Times New Roman" : resolved,
          color: color ? (color - 1n).toString(16).padStart(6, "0") : undefined};
      }
    }
    return undefined;
  };
  return async (paragraph: OfficeElement, block: number) => {
    let name = await key(content, paragraph, "style-name"), cap: RetainedDropCap | null | undefined;
    for (let visited = 0; name && cap === undefined; visited++) {
      signal.throwIfAborted();
      const span = await named.get(name);
      if (!span) break;
      if (visited >= count) throw new Error("Invalid ODT drop-cap style inheritance cycle");
      const owner = span.position >= offset ? content : styles!, start = span.position - (owner === content ? offset : 0);
      name = undefined;
      for await (const style of owner.elements(start, start + span.size, ["style"], true)) {
        cap = await read(owner, style);
        name = await key(owner, style, "parent-style-name");
      }
    }
    if (cap === undefined && defaultStyle) cap = await read(defaultStyle.owner, defaultStyle.element);
    if (cap) {
      const bytes = new TextEncoder().encode(JSON.stringify(cap));
      await retained.set(BigInt(block * 2), BigInt(await storage.append(bytes)));
      await retained.set(BigInt(block * 2 + 1), BigInt(bytes.length));
    }
  };
}
