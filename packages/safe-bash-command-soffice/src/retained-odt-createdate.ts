import type { RetainedXml, XmlRange } from "@poe-code/office-xml";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import { retainXmlText } from "./retained-xml-text.js";
import type { SofficeSnapshot } from "./retained-input.js";

/** Retain date switches and refreshed results by field offset in caller storage. */
export async function retainOdtDateFields(xml: RetainedXml, styles: RetainedXml | undefined, storage: PagedStorage, signal: AbortSignal, fieldName: "time" | "date" | "creation-date" | "modification-date" | "print-date" | "user-defined" | "editing-duration", value: SofficeSnapshot | SpanMap | number | undefined): Promise<IntegerTable | undefined> {
  const encoder = new TextEncoder(), decoder = new TextDecoder();
  let found = false;
  for await (const token of xml.tokens()) {
    if (token.kind !== "start-name" || token.range.length !== fieldName.length + 5) continue;
    let name = "";
    for await (const bytes of xml.read(token.range)) name += decoder.decode(bytes);
    if (name === `text:${fieldName}`) { found = true; break; }
  }
  if (!found) return undefined;
  const content = new OfficeXml(xml, storage, signal), definitions = styles ? new OfficeXml(styles, storage, signal) : undefined;
  await content.retain();
  if (definitions) await definitions.retain();
  const styleBounds = new SpanMap(storage, signal), styleDocuments = new SpanMap(storage, signal);
  const text = async (document: OfficeXml, range: XmlRange | undefined) => {
    let value = "";
    if (range && range.length <= 32) for await (const bytes of document.xml.value(range, true)) value += decoder.decode(bytes);
    return value;
  };
  const render = async (document: OfficeXml, style: OfficeElement, source: SofficeSnapshot | number | undefined) => {
    const timestamp = typeof source !== "number" && source && source.size <= 64 ? decoder.decode(await storage.read(source.position, source.size)).trim() : "";
    // ODF stores the document's wall-clock value; do not shift it to the host zone.
    let date = timestamp && Number.isFinite(Date.parse(timestamp)) ? [timestamp.slice(0, 4), timestamp.slice(5, 7), timestamp.slice(8, 10), timestamp.slice(11, 13) || "00", timestamp.slice(14, 16) || "00", timestamp.slice(17, 19) || "00"] : undefined;
    if (typeof source === "number") {
      const truncate = await text(document, await document.attribute(style, "truncate-on-overflow"));
      const hours = Math.floor(source / 3600);
      date = ["", "", "", String(truncate === "false" || truncate === "0" ? hours : hours % 24).padStart(2, "0"), String(Math.floor(source / 60) % 60).padStart(2, "0"), String(source % 60).padStart(2, "0")];
    }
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
    return supported && format.size ? {format, value} : undefined;
  };
  for (const document of [definitions, content]) {
    if (!document) continue;
    for await (const style of document.elements(0, document.count, [(fieldName === "time" || fieldName === "editing-duration") ? "time-style" : "date-style"])) {
      const name = await document.attribute(style, "name");
      if (!name) continue;
      const key = await retainXmlText(storage, document.xml.value(name, true), signal, false);
      // Keep the style's token bounds so named properties can use different dates.
      await styleBounds.set(key, {position: style.first, size: style.end});
      await styleDocuments.set(key, {position: document === content ? 1 : 0, size: 0});
    }
  }
  const fields = new IntegerTable(storage);
  for await (const field of content.elements(0, content.count, [fieldName], true)) {
    const name = await content.attribute(field, "data-style-name");
    if (!name) continue;
    const key = await retainXmlText(storage, xml.value(name, true), signal, false);
    const bounds = await styleBounds.get(key);
    if (!bounds) continue;
    const document = (await styleDocuments.get(key))?.position ? content : definitions!;
    let timestamp = value instanceof SpanMap ? undefined : value;
    if (value instanceof SpanMap) {
      const name = await content.attribute(field, "name");
      if (name) timestamp = await value.get(await retainXmlText(storage, xml.value(name, true), signal, false));
    }
    if (fieldName === "date" || fieldName === "time") {
      const fixed = await text(content, await content.attribute(field, "fixed"));
      if (fixed !== "true" && fixed !== "1") continue;
      const value = await content.attribute(field, `${fieldName}-value`);
      timestamp = value && value.length <= 64 ? await retainXmlText(storage, xml.value(value, true), signal, false) : undefined;
      if (fieldName === "time" && timestamp) {
        const source = decoder.decode(await storage.read(timestamp.position, timestamp.size));
        const bytes = encoder.encode("1970-01-01T" + source);
        timestamp = {position: await storage.append(bytes), size: bytes.length};
      }
      const adjustment = await text(content, await content.attribute(field, `${fieldName}-adjust`));
      const duration = /^(-)?P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(adjustment);
      if (timestamp && duration) {
        // Writer floors signed adjustments to whole minutes. Use the authored
        // wall-clock components so midnight/leap-day rollover is zone-independent.
        const source = decoder.decode(await storage.read(timestamp.position, timestamp.size));
        const date = new Date((source.length === 10 ? source + "T00:00:00" : source.slice(0, 19)) + "Z");
        const minutes = Math.floor((duration[1] ? -1 : 1) * (Number(duration[2] ?? 0) * 1440 + Number(duration[3] ?? 0) * 60 + Number(duration[4] ?? 0) + Number(duration[5] ?? 0) / 60));
        date.setUTCMinutes(date.getUTCMinutes() + minutes);
        if (Number.isFinite(date.getTime())) {
          const bytes = encoder.encode(date.toISOString());
          timestamp = {position: await storage.append(bytes), size: bytes.length};
        }
      }
    }
    const styles = document.elements(bounds.position, bounds.size + 1, [(fieldName === "time" || fieldName === "editing-duration") ? "time-style" : "date-style"]);
    const style = await styles.next();
    if (style.done) continue;
    const rendered = await render(document, style.value, timestamp);
    const format = rendered?.format, result = rendered?.value;
    if (format) {
      await fields.set(BigInt(field.name.start * 4), BigInt(format.position));
      await fields.set(BigInt(field.name.start * 4 + 1), BigInt(format.size));
    }
    if (result) {
      await fields.set(BigInt(field.name.start * 4 + 2), BigInt(result.position));
      await fields.set(BigInt(field.name.start * 4 + 3), BigInt(result.size));
    }
  }
  return fields;
}
