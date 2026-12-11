import type { PagedStorage } from "@poe-code/safe-fs/storage";
import type { OfficeElement } from "./retained-office-xml.js";
import { OfficeXml, SpanMap } from "./retained-office-xml.js";
import { retainXmlText } from "./retained-xml-text.js";

/** Style names and inheritance records remain in caller-owned paged storage. */
export async function retainOdtSizes(content: OfficeXml, styles: OfficeXml | undefined, storage: PagedStorage, signal: AbortSignal) {
  const paragraphs = new SpanMap(storage, signal), spans = new SpanMap(storage, signal);
  let count = 0;
  let defaults: {size?: number | undefined; bold?: boolean | undefined} = {};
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
  const size = async (owner: OfficeXml, element: OfficeElement) => {
    for await (const properties of owner.elements(element.open + 1, element.end, ["text-properties"], true)) {
      const raw = await value(owner, properties, "font-size");
      if (!raw) continue;
      const units: Record<string, number> = {pt: 1, in: 72, cm: 72 / 2.54, mm: 72 / 25.4, pc: 12};
      const number = raw.slice(0, -2);
      if (!number || [...number].some(c => c !== "." && (c < "0" || c > "9"))) continue;
      const points = Number(number) * (units[raw.slice(-2)] ?? NaN);
      if (Number.isFinite(points) && points > 0) return points;
    }
    return undefined;
  };
  const font = async (owner: OfficeXml, element: OfficeElement) => {
    let bold: boolean | undefined;
    for await (const properties of owner.elements(element.open + 1, element.end, ["text-properties"], true)) {
      const weight = await value(owner, properties, "font-weight");
      if (weight === "bold" || weight === "normal") bold = weight === "bold";
      else if (weight && ["100", "200", "300", "400", "500", "600", "700", "800", "900"].includes(weight)) bold = Number(weight) >= 600;
    }
    return {size: await size(owner, element), bold};
  };
  for (const owner of [styles, content]) if (owner) {
    for await (const element of owner.elements(0, owner.count, ["style", "default-style"], true)) {
      const family = await value(owner, element, "family");
      if (family !== "paragraph" && family !== "text") continue;
      if (await owner.name(element.name) === "default-style") {
        if (family === "paragraph") {
          const properties = await font(owner, element);
          defaults = {size: properties.size ?? defaults.size, bold: properties.bold ?? defaults.bold};
        }
        continue;
      }
      const name = await key(owner, element, "name");
      if (name) {
        await (family === "paragraph" ? paragraphs : spans).set(name, {position: element.first + (owner === styles ? content.count : 0), size: element.end + 1 - element.first});
        count++;
      }
    }
  }
  return async (element: OfficeElement, family: "paragraph" | "text", inherited: {size?: number | undefined; bold?: boolean | undefined} = {}) => {
    let name = await key(content, element, "style-name");
    const result: typeof inherited = {};
    for (let visited = 0; name; visited++) {
      signal.throwIfAborted();
      const record = await (family === "paragraph" ? paragraphs : spans).get(name);
      if (!record) break;
      if (visited >= count) throw new Error("Invalid ODT font style inheritance cycle");
      const owner = record.position >= content.count ? styles! : content;
      const first = record.position - (owner === styles ? content.count : 0);
      name = undefined;
      for await (const style of owner.elements(first, first + record.size, ["style"], true)) {
        const properties = await font(owner, style);
        result.size ??= properties.size; result.bold ??= properties.bold;
        if (result.size !== undefined && result.bold !== undefined) return result;
        name = await key(owner, style, "parent-style-name");
      }
    }
    return {size: result.size ?? inherited.size ?? (family === "paragraph" ? defaults.size : undefined),
      bold: result.bold ?? inherited.bold ?? (family === "paragraph" ? defaults.bold : undefined)};
  };
}
