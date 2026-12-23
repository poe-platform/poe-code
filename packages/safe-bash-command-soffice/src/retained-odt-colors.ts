import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import { retainXmlText } from "./retained-xml-text.js";

/** Resolve ODF text paint by token; style names and nesting stay in caller storage. */
export async function retainOdtColors(content: OfficeXml, styles: OfficeXml | undefined, storage: PagedStorage, signal: AbortSignal, property: "color" | "background-color" | "text-underline-color" | "text-overline-color" = "color") {
  const paragraphs = new SpanMap(storage, signal), spans = new SpanMap(storage, signal);
  const colors = new IntegerTable(storage), scopes = new IntegerTable(storage), resolved = new IntegerTable(storage);
  const offset = styles?.count ?? 0;
  let defaults = 0n, styleCount = 0;
  const key = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    return range ? retainXmlText(storage, owner.xml.read(range), signal, false) : undefined;
  };
  const small = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    if (!range || range.length > 32) return "";
    let value = "";
    for await (const bytes of owner.xml.value(range, true)) value += new TextDecoder().decode(bytes);
    return value;
  };
  const paint = async (owner: OfficeXml, style: OfficeElement) => {
    for await (const properties of owner.elements(style.open + 1, style.end, ["text-properties"], true)) {
      const color = await small(owner, properties, property);
      if (property === "background-color" && color === "transparent") return 0x1000001n;
      if ((property === "text-underline-color" || property === "text-overline-color") && color === "font-color") return 0x1000001n;
      if (color.length === 7 && color[0] === "#" && Array.from(color.slice(1)).every(char => "0123456789abcdefABCDEF".includes(char)))
        return BigInt(parseInt(color.slice(1), 16) + 1);
    }
    return 0n;
  };
  for (const owner of [styles, content]) if (owner) {
    for await (const style of owner.elements(0, owner.count, ["style", "default-style"], true)) {
      const family = await small(owner, style, "family");
      if (family !== "paragraph" && family !== "text") continue;
      if (await owner.name(style.name) === "default-style") {
        if (family === "paragraph") defaults = await paint(owner, style);
        continue;
      }
      const name = await key(owner, style, "name");
      if (name) {
        await (family === "paragraph" ? paragraphs : spans).set(name, {position: style.first + (owner === content ? offset : 0), size: style.end + 1 - style.first});
        styleCount++;
      }
    }
  }
  const inherit = async (element: OfficeElement, source = content, family = spans, fallback = 0n) => {
    let name = await key(source, element, "style-name"), color = 0n, first: number | undefined;
    for (let visited = 0; name; visited++) {
      signal.throwIfAborted();
      const span = await family.get(name);
      if (!span) break;
      if (visited >= styleCount) throw new Error("Invalid ODT color style inheritance cycle");
      first ??= span.position;
      const cached = await resolved.get(BigInt(span.position));
      if (cached !== undefined) { color = cached; break; }
      const owner = span.position >= offset ? content : styles!;
      const start = span.position - (owner === content ? offset : 0);
      name = undefined;
      for await (const style of owner.elements(start, start + span.size, ["style"], true)) {
        color = await paint(owner, style);
        if (!color) name = await key(owner, style, "parent-style-name");
      }
      if (color) break;
    }
    if (first !== undefined) await resolved.set(BigInt(first), color);
    // A named character style replaces the default unvisited hyperlink style.
    if (first === undefined && property === "color" && await source.name(element.name) === "a") return 0x000080n + 1n;
    return color || fallback;
  };
  let active = 0n, depth = 0;
  for (let at = 0; at < content.count; at++) {
    const token = await content.token(at);
    if (token.kind === "start-name") {
      const first = at, name = await content.name(token.range);
      if ((name === "chapter" || name === "bibliography-mark" || name === "s" || name === "sequence" || name === "sequence-ref" || name === "bookmark-ref" || name === "reference-ref" || name === "variable-get" || name === "user-field-get" || name === "text-input" || name === "drop-down" || name === "placeholder" || name === "paragraph-count" || name === "tab" || name === "page-number" || name === "page-count" || name === "line-break" || name === "title" || name === "description" || name === "subject" || name === "keywords" || name === "initial-creator" || name === "creator" || name === "word-count" || name === "character-count" || name === "editing-cycles" || name === "editing-duration" || name === "time" || name === "date" || name === "creation-date" || name === "modification-date" || name === "print-date" || name === "user-defined") && active) await colors.set(BigInt(at), active);
      while (++at < content.count && (await content.token(at)).kind !== "start-end") { /* Opening attributes. */ }
      if (at === content.count) break;
      if ((await content.token(at)).empty) continue;
      await scopes.set(BigInt(depth++), active);
      const element = {name: token.range, first, open: at, end: at, body: {start: 0, length: 0}};
      if (name === "p" || name === "h") {
        active = await inherit(element, content, paragraphs, defaults);
        if (active) await colors.set(BigInt(first), active);
      }
      else if (name === "span" || name === "ruby-text" || name === "a" && property === "color") active = await inherit(element, content, spans, active);
    } else if (token.kind === "end-name" && depth) active = await scopes.get(BigInt(--depth)) ?? 0n;
    else if ((token.kind === "text" || token.kind === "cdata") && active) await colors.set(BigInt(at), active);
  }
  return Object.assign(colors, {characterStyle: inherit});
}
