import type {OdtDocxParts} from "./retained-odt-docx-parts.js";
import type {RetainedXml} from "@poe-code/office-xml";
import {IntegerTable, type PagedStorage} from "@poe-code/safe-fs/storage";
import {OfficeXml, SpanMap} from "./retained-office-xml.js";
import {retainXmlText} from "./retained-xml-text.js";
import type {SofficeSnapshot} from "./retained-input.js";
import {escapeHtmlText} from "./html.js";

/** Heading identities and resolved chapter caches share the retained document's storage. */
export async function retainOdtChapters(xml: RetainedXml, storage: PagedStorage, signal: AbortSignal, parts: OdtDocxParts, storyLevels: ReadonlySet<number>) {
  const content = new OfficeXml(xml, storage, signal);
  await content.retain();
  const paragraphs = new IntegerTable(storage), fields = new IntegerTable(storage), styles = new SpanMap(storage, signal);
  const headings: ({style: number; name: SofficeSnapshot; text: SofficeSnapshot} | undefined)[] = new Array(10);
  const definitions = new IntegerTable(storage);
  let count = 0;
  const small = async (element: Parameters<OfficeXml["attribute"]>[0], attribute: string) => {
    const range = await content.attribute(element, attribute);
    if (!range || range.length > 4096) return "";
    let value = "";
    for await (const bytes of xml.value(range, true)) value += new TextDecoder().decode(bytes);
    return value;
  };
  let hasChapter = storyLevels.size > 0;
  for await (const element of content.elements(0, content.count, ["chapter"], true)) {
    if (await small(element, "display") === "name") {hasChapter = true; break;}
  }
  if (!hasChapter) return {paragraphs, fields, headings};
  for await (const element of content.elements(0, content.count, ["h", "chapter"], true)) {
    const level = Number(await small(element, "outline-level"));
    if (!Number.isInteger(level) || level < 1 || level > 10) continue;
    if (await content.name(element.name) === "h") {
      const name = storyLevels.has(level) ? `heading ${level}` : await small(element, "style-name");
      if (!name) {headings[level - 1] = undefined; continue;}
      const bytes = new TextEncoder().encode(name), key = {position: await storage.append(bytes), size: bytes.length};
      let style = (await styles.get(key))?.position;
      if (!style) {
        style = ++count;
        await styles.set(key, {position: style, size: 0});
        const definition = new TextEncoder().encode(`<w:style w:type="paragraph" w:styleId="ChapterHeading${style}"><w:name w:val="${escapeHtmlText(name)}"/></w:style>`);
        await definitions.set(BigInt(style * 2), BigInt(await storage.append(definition)));
        await definitions.set(BigInt(style * 2 + 1), BigInt(definition.length));
      }
      await paragraphs.set(BigInt(element.name.start), BigInt(style));
      const text = await retainXmlText(storage, (async function* () {
        for (let at = element.open + 1; at < element.end; at++) {
          const token = await content.token(at);
          if (token.kind === "text") yield* xml.read(token.range);
          if (token.kind === "start-name" && await content.name(token.range) === "tab") yield new TextEncoder().encode("&#9;");
          if (token.kind === "start-name" && await content.name(token.range) === "s") {
            let open = at + 1;
            while (open < element.end && (await content.token(open)).kind !== "start-end") open++;
            const value = await small({name: token.range, first: at, open, end: open, body: {start: 0, length: 0}}, "c");
            const spaces = value ? Number(value) : 1;
            if (!Number.isSafeInteger(spaces) || spaces < 1 || spaces > 16384) throw new Error("ODF space count exceeds limit");
            yield new TextEncoder().encode("&#32;".repeat(spaces));
          }
        }
      })(), signal);
      headings[level - 1] = {style, name: key, text};
    } else if (await small(element, "display") === "name") {
      const heading = headings[level - 1];
      if (!heading) continue;
      for (const [offset, value] of [heading.name.position, heading.name.size, heading.text.position, heading.text.size].entries())
        await fields.set(BigInt(element.name.start * 4 + offset), BigInt(value));
    }
  }
  if (count) {
    parts.chapterStyles = (async function* () {
      yield new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">');
      for (let style = 1; style <= count; style++) {
        signal.throwIfAborted();
        const position = Number(await definitions.get(BigInt(style * 2))), size = Number(await definitions.get(BigInt(style * 2 + 1)));
        for (let at = 0; at < size; at += 16384) yield new Uint8Array(await storage.read(position + at, Math.min(16384, size - at)));
      }
      yield new TextEncoder().encode('</w:styles>');
    })();
    parts.metadata["[Content_Types].xml"] = parts.metadata["[Content_Types].xml"]!.replace("</Types>", '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>');
  }
  return {paragraphs, fields, headings};
}
