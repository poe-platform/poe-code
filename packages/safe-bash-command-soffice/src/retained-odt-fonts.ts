import type { PagedStorage } from "@poe-code/safe-fs/storage";
import type { OfficeElement } from "./retained-office-xml.js";
import { OfficeXml, SpanMap } from "./retained-office-xml.js";
import { retainXmlText } from "./retained-xml-text.js";

/** Style names and inheritance records remain in caller-owned paged storage. */
export async function retainOdtFonts(content: OfficeXml, styles: OfficeXml | undefined, storage: PagedStorage, signal: AbortSignal) {
  const paragraphs = new SpanMap(storage, signal), spans = new SpanMap(storage, signal);
  let count = 0;
  const defaults: {size?: number; bold?: boolean; italic?: boolean} = {};
  const key = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    return range ? retainXmlText(storage, owner.xml.read(range), signal, false) : undefined;
  };
  const value = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    if (!range || range.length > 64) return undefined;
    let result = "";
    for await (const bytes of owner.xml.value(range, true)) result += new TextDecoder().decode(bytes);
    return result;
  };
  const font = async (owner: OfficeXml, element: OfficeElement) => {
    const result: {size?: number; bold?: boolean; italic?: boolean} = {};
    for await (const properties of owner.elements(element.open + 1, element.end, ["text-properties"], true)) {
      const weight = await value(owner, properties, "font-weight");
      if (weight === "bold" || weight === "normal") result.bold = weight === "bold";
      else if (weight && ["100", "200", "300", "400", "500", "600", "700", "800", "900"].includes(weight)) result.bold = Number(weight) >= 600;
      const posture = await value(owner, properties, "font-style");
      if (posture === "italic" || posture === "oblique") result.italic = true;
      else if (posture === "normal") result.italic = false;
      const raw = await value(owner, properties, "font-size");
      if (!raw) continue;
      const units: Record<string, number> = {pt: 1, in: 72, cm: 72 / 2.54, mm: 72 / 25.4, pc: 12};
      const number = raw.slice(0, -2);
      if (!number || [...number].some(c => c !== "." && (c < "0" || c > "9"))) continue;
      const points = Number(number) * (units[raw.slice(-2)] ?? NaN);
      if (Number.isFinite(points) && points > 0) result.size = points;
    }
    return result;
  };
  for (const owner of [styles, content]) if (owner) {
    for await (const element of owner.elements(0, owner.count, ["style", "default-style"], true)) {
      const family = await value(owner, element, "family");
      if (family !== "paragraph" && family !== "text") continue;
      if (await owner.name(element.name) === "default-style") {
        if (family === "paragraph") Object.assign(defaults, await font(owner, element));
        continue;
      }
      const name = await key(owner, element, "name");
      if (name) {
        await (family === "paragraph" ? paragraphs : spans).set(name, {position: element.first + (owner === styles ? content.count : 0), size: element.end + 1 - element.first});
        count++;
      }
    }
  }
  return async (element: OfficeElement, family: "paragraph" | "text", inherited?: {size: number | undefined; bold: boolean | undefined; italic: boolean | undefined}) => {
    let size: number | undefined, bold: boolean | undefined, italic: boolean | undefined;
    let name = await key(content, element, "style-name");
    for (let visited = 0; name; visited++) {
      signal.throwIfAborted();
      const record = await (family === "paragraph" ? paragraphs : spans).get(name);
      if (!record) break;
      if (visited >= count) throw new Error("Invalid ODT font style inheritance cycle");
      const owner = record.position >= content.count ? styles! : content;
      const first = record.position - (owner === styles ? content.count : 0);
      name = undefined;
      for await (const style of owner.elements(first, first + record.size, ["style"], true)) {
        const resolved = await font(owner, style);
        size ??= resolved.size; bold ??= resolved.bold; italic ??= resolved.italic;
        if (size !== undefined && bold !== undefined && italic !== undefined) return {size, bold, italic};
        name = await key(owner, style, "parent-style-name");
      }
    }
    return {size: size ?? inherited?.size ?? (family === "paragraph" ? defaults.size : undefined),
      bold: bold ?? inherited?.bold ?? (family === "paragraph" ? defaults.bold : undefined),
      italic: italic ?? inherited?.italic ?? (family === "paragraph" ? defaults.italic : undefined)};
  };
}
