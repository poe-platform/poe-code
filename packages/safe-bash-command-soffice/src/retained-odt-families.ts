import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { docxFontFamilies, type DocxFontFamily } from "./docx-run-font.js";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import { retainXmlText } from "./retained-xml-text.js";

/** Font declarations, style chains and nested scopes stay in caller storage. */
export async function retainOdtFamilies(content: OfficeXml, styles: OfficeXml | undefined, storage: PagedStorage, signal: AbortSignal): Promise<IntegerTable> {
  const paragraphs = new SpanMap(storage, signal), spans = new SpanMap(storage, signal);
  const contentFaces = new SpanMap(storage, signal), styleFaces = new SpanMap(storage, signal);
  const fonts = new IntegerTable(storage), scopes = new IntegerTable(storage), resolved = new IntegerTable(storage);
  const offset = styles?.count ?? 0;
  let defaults = 0n, count = 0;
  const key = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    return range ? retainXmlText(storage, owner.xml.read(range), signal, false) : undefined;
  };
  const value = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    if (!range || range.length > 4096) return undefined;
    const decoder = new TextDecoder(); let text = "";
    for await (const bytes of owner.xml.value(range, true)) text += decoder.decode(bytes, {stream: true});
    return text + decoder.decode();
  };
  const family = async (owner: OfficeXml, element: OfficeElement): Promise<DocxFontFamily | undefined> => {
    const names = await value(owner, element, "font-family");
    return odtFontFamily(names, await value(owner, element, "font-family-generic"), await value(owner, element, "font-pitch"));
  };
  for (const owner of [styles, content]) if (owner) {
    const faces = owner === content ? contentFaces : styleFaces;
    for await (const face of owner.elements(0, owner.count, ["font-face"], true)) {
      const name = await key(owner, face, "name"), font = await family(owner, face);
      if (name && font) await faces.set(name, {position: docxFontFamilies.indexOf(font) + 1, size: 0});
    }
  }
  const properties = async (owner: OfficeXml, element: OfficeElement) => {
    for await (const property of owner.elements(element.open + 1, element.end, ["text-properties"], true)) {
      const name = await key(owner, property, "font-name");
      const face = name ? await (owner === content ? contentFaces : styleFaces).get(name) : undefined;
      if (face) return BigInt(face.position);
      const font = await family(owner, property);
      if (font) return BigInt(docxFontFamilies.indexOf(font) + 1);
    }
    return 0n;
  };
  for (const owner of [styles, content]) if (owner) {
    for await (const style of owner.elements(0, owner.count, ["style", "default-style"], true)) {
      const family = await value(owner, style, "family");
      if (family !== "paragraph" && family !== "text") continue;
      if (await owner.name(style.name) === "default-style") {
        if (family === "paragraph") defaults = await properties(owner, style) || defaults;
        continue;
      }
      const name = await key(owner, style, "name");
      if (name) {
        await (family === "paragraph" ? paragraphs : spans).set(name, {position: style.first + (owner === content ? offset : 0), size: style.end + 1 - style.first});
        count++;
      }
    }
  }
  const inherit = async (element: OfficeElement, family: SpanMap, fallback: bigint) => {
    let name = await key(content, element, "style-name"), font = 0n, first: number | undefined;
    for (let visited = 0; name; visited++) {
      signal.throwIfAborted();
      const span = await family.get(name);
      if (!span) break;
      if (visited >= count) throw new Error("Invalid ODT font family inheritance cycle");
      first ??= span.position;
      const cached = await resolved.get(BigInt(span.position));
      if (cached !== undefined) { font = cached; break; }
      const owner = span.position >= offset ? content : styles!;
      const start = span.position - (owner === content ? offset : 0);
      name = undefined;
      for await (const style of owner.elements(start, start + span.size, ["style"], true)) {
        font = await properties(owner, style);
        if (!font) name = await key(owner, style, "parent-style-name");
      }
      if (font) break;
    }
    if (first !== undefined) await resolved.set(BigInt(first), font);
    return font || fallback;
  };
  let active = 0n, depth = 0;
  for (let at = 0; at < content.count; at++) {
    const token = await content.token(at);
    if (token.kind === "start-name") {
      const first = at, name = await content.name(token.range);
      if ((name === "bibliography-mark" || name === "s" || name === "tab" || name === "page-number" || name === "page-count" || name === "line-break" || name === "placeholder") && active) await fonts.set(BigInt(at), active);
      while (++at < content.count && (await content.token(at)).kind !== "start-end") { /* Opening attributes. */ }
      if (at === content.count) break;
      const empty = (await content.token(at)).empty, previous = active;
      if (!empty) await scopes.set(BigInt(depth++), active);
      const element = {name: token.range, first, open: at, end: at, body: {start: 0, length: 0}};
      if (name === "p" || name === "h") {
        active = await inherit(element, paragraphs, defaults);
        if (active) await fonts.set(BigInt(element.open), active);
      }
      else if (name === "span" || name === "ruby-text") {
        active = await inherit(element, spans, active);
        if (active) await fonts.set(BigInt(element.open), active);
      }
      if (empty) active = previous;
    } else if (token.kind === "end-name" && depth) active = await scopes.get(BigInt(--depth)) ?? 0n;
    else if ((token.kind === "text" || token.kind === "cdata") && active) await fonts.set(BigInt(at), active);
  }
  return fonts;
}

export function odtFontFamily(names?: string, generic?: string, pitch?: string): DocxFontFamily | undefined {
  for (let name of names?.split(",") ?? []) {
    name = name.trim().toLowerCase();
    if ((name[0] === "'" || name[0] === '"') && name.at(-1) === name[0]) name = name.slice(1, -1);
    switch (name) {
      case "times new roman": case "times": case "times-roman": case "liberation serif": case "serif": return "Times-Roman";
      case "courier new": case "courier": case "liberation mono": case "monospace": return "Courier";
      case "arial": case "helvetica": case "liberation sans": case "sans-serif": return "Helvetica";
      case "cambria": case "caladea": return "Caladea";
      case "calibri": case "carlito": return "Carlito";
    }
  }
  if (generic === "modern" || pitch === "fixed") return "Courier";
  if (generic === "roman") return "Times-Roman";
  // An authored unavailable face resets an inherited family to the existing fallback.
  return names !== undefined || generic !== undefined || pitch !== undefined ? "Helvetica" : undefined;
}
