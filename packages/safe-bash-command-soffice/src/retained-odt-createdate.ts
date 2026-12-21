import type { RetainedXml, XmlRange } from "@poe-code/office-xml";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { OfficeXml, SpanMap } from "./retained-office-xml.js";
import { retainDocumentProperty } from "./retained-document-property.js";
import { retainXmlText } from "./retained-xml-text.js";
import type { RetainedSofficeContext, SofficeSnapshot } from "./retained-input.js";

/** Retain date switches and refreshed results by field offset in caller storage. */
export async function retainOdtCreationDates(xml: RetainedXml, styles: RetainedXml | undefined, storage: PagedStorage, context: RetainedSofficeContext, metadata: SofficeSnapshot | undefined): Promise<IntegerTable | undefined> {
  const {signal} = context, encoder = new TextEncoder(), decoder = new TextDecoder();
  let found = false;
  for await (const token of xml.tokens()) {
    if (token.kind !== "start-name" || token.range.length !== 18) continue;
    let name = "";
    for await (const bytes of xml.read(token.range)) name += decoder.decode(bytes);
    if (name === "text:creation-date") { found = true; break; }
  }
  if (!found) return undefined;
  const created = metadata && await retainDocumentProperty(storage, metadata, context, "creation-date", "urn:oasis:names:tc:opendocument:xmlns:meta:1.0");
  const timestamp = created && created.size <= 64 ? decoder.decode(await storage.read(created.position, created.size)).trim() : "";
  // ODF stores the document's wall-clock value; do not shift it to the host zone.
  const date = timestamp && Number.isFinite(Date.parse(timestamp)) ? [timestamp.slice(0, 4), timestamp.slice(5, 7), timestamp.slice(8, 10), timestamp.slice(11, 13) || "00", timestamp.slice(14, 16) || "00", timestamp.slice(17, 19) || "00"] : undefined;
  const content = new OfficeXml(xml, storage, signal), definitions = styles ? new OfficeXml(styles, storage, signal) : undefined;
  await content.retain();
  if (definitions) await definitions.retain();
  const formats = new SpanMap(storage, signal), values = new SpanMap(storage, signal);
  const text = async (document: OfficeXml, range: XmlRange | undefined) => {
    let value = "";
    if (range && range.length <= 32) for await (const bytes of document.xml.value(range, true)) value += decoder.decode(bytes);
    return value;
  };
  for (const document of [definitions, content]) {
    if (!document) continue;
    for await (const style of document.elements(0, document.count, ["date-style"])) {
      const name = await document.attribute(style, "name");
      if (!name) continue;
      const key = await retainXmlText(storage, document.xml.value(name, true), signal, false);
      let supported = true;
      const parts = async function* (result: boolean) {
        for await (const part of document.elements(style.open + 1, style.end, ["year", "month", "day", "hours", "minutes", "seconds", "text"], true)) {
          const kind = await document.name(part.name);
          if (kind === "text") {
            const decoder = new TextDecoder();
            for await (const bytes of document.xml.value(part.body, true)) {
              const literal = decoder.decode(bytes, {stream: true});
              // Writer escapes literal spaces and hyphens in Word date switches.
              yield encoder.encode(result ? literal : Array.from(literal, char => ":/.,".includes(char) ? char : "\\" + char).join(""));
            }
            continue;
          }
          const index = ["year", "month", "day", "hours", "minutes", "seconds"].indexOf(kind);
          if (kind === "month" && await text(document, await document.attribute(part, "textual")) === "true") supported = false;
          const long = await text(document, await document.attribute(part, "style")) === "long";
          const pattern = [long ? "yyyy" : "yy", long ? "MM" : "M", long ? "dd" : "d", long ? "HH" : "H", long ? "mm" : "m", long ? "ss" : "s"][index]!;
          const value = date?.[index] ?? "";
          yield encoder.encode(result ? kind === "year" ? long ? value : value.slice(-2) : long ? value : String(Number(value)) : pattern);
        }
      };
      const format = await retainXmlText(storage, parts(false), signal, false);
      const value = date ? await retainXmlText(storage, parts(true), signal, false) : undefined;
      if (supported && format.size) {
        await formats.set(key, format);
        if (value) await values.set(key, value);
      }
    }
  }
  const fields = new IntegerTable(storage);
  for await (const field of content.elements(0, content.count, ["creation-date"], true)) {
    const name = await content.attribute(field, "data-style-name");
    if (!name) continue;
    const key = await retainXmlText(storage, xml.value(name, true), signal, false);
    const format = await formats.get(key), value = await values.get(key);
    if (format) {
      await fields.set(BigInt(field.name.start * 4), BigInt(format.position));
      await fields.set(BigInt(field.name.start * 4 + 1), BigInt(format.size));
    }
    if (value) {
      await fields.set(BigInt(field.name.start * 4 + 2), BigInt(value.position));
      await fields.set(BigInt(field.name.start * 4 + 3), BigInt(value.size));
    }
  }
  return fields;
}
