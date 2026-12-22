import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { RetainedXml } from "@poe-code/office-xml";
import { OfficeXml, type OfficeElement } from "./retained-office-xml.js";
import { retainOdtLists } from "./retained-odt-lists.js";
import type { OdtDocxParts } from "./retained-odt-docx-parts.js";
import { odtLength } from "./odt-length.js";

/** Resolve editable list references by paragraph offset in caller storage. */
export async function retainOdtDocxLists(xml: RetainedXml, styles: RetainedXml | undefined, storage: PagedStorage, signal: AbortSignal, parts: OdtDocxParts): Promise<IntegerTable> {
  const content = new OfficeXml(xml, storage, signal), definitions = styles ? new OfficeXml(styles, storage, signal) : undefined;
  await content.retain();
  if (definitions) await definitions.retain();
  const walk = await retainOdtLists(content, definitions, storage, signal), paragraphs = new IntegerTable(storage);
  for await (const paragraph of walk(0, content.count)) {
    if ((!paragraph.list?.bullet && !paragraph.list?.numbering) || !["p", "h"].includes(await content.name(paragraph.name))) continue;
    const id = await parts.list(paragraph.list);
    await paragraphs.set(BigInt(paragraph.name.start), BigInt(id * 9 + (paragraph.list.bullet?.level ?? 0)));
  }
  const value = async (owner: OfficeXml, element: OfficeElement, name: string, fallback = "") => {
    const range = await owner.attribute(element, name);
    if (!range) return fallback;
    if (range.length > 256) throw new Error("Invalid ODT outline attribute");
    const decoder = new TextDecoder(); let result = "";
    for await (const bytes of owner.xml.value(range, true)) result += decoder.decode(bytes, {stream: true});
    return result + decoder.decode();
  };
  const number = (value: string, minimum: number, maximum: number) => {
    const result = Number(value);
    if (!Number.isInteger(result) || result < minimum || result > maximum) throw new Error("Invalid ODT outline number");
    return result;
  };
  // The document outline is one multilevel instance, independent of ordinary lists.
  // At most nine DOCX levels are live; the serialized rules remain in caller storage.
  for (const owner of [definitions, content]) if (owner) {
    for await (const outline of owner.elements(0, owner.count, ["outline-style"])) {
      const levels: (number | undefined)[] = new Array(9);
      for await (const rule of owner.elements(outline.open + 1, outline.end, ["outline-level-style"], true)) {
        const format = await value(owner, rule, "num-format");
        if (!["1", "I", "a"].includes(format)) continue;
        const level = number(await value(owner, rule, "level", "1"), 1, 9) - 1;
        const start = number(await value(owner, rule, "start-value", "1"), 0, 2147483647);
        const display = number(await value(owner, rule, "display-levels", "1"), 1, 10);
        const prefix = await value(owner, rule, "num-prefix"), suffix = await value(owner, rule, "num-suffix");
        const pattern = prefix + Array.from({length: Math.min(display, level + 1)}, (_, index) => `%${Math.max(1, level + 2 - display) + index}`).join(".") + suffix;
        let indent = {left: 0, firstLine: 0}, separator = "\t", tabStop = 0;
        for await (const properties of owner.elements(rule.open + 1, rule.end, ["list-level-properties"], true)) {
          const before = odtLength(await value(owner, properties, "space-before", "0pt"));
          const width = odtLength(await value(owner, properties, "min-label-width", "0pt"));
          indent = {left: before + width, firstLine: -width}; tabStop = indent.left;
          for await (const alignment of owner.elements(properties.open + 1, properties.end, ["list-level-label-alignment"], true)) {
            indent = {left: odtLength(await value(owner, alignment, "margin-left", "0pt")), firstLine: odtLength(await value(owner, alignment, "text-indent", "0pt"))};
            tabStop = odtLength(await value(owner, alignment, "list-tab-stop-position", `${indent.left}pt`));
            const followed = await value(owner, alignment, "label-followed-by");
            separator = followed === "space" ? " " : followed === "nothing" ? "" : "\t";
          }
        }
        levels[level] = await parts.list({label: "", indent, tabStops: separator === "\t" ? [{position: tabStop, alignment: "left"}] : [],
          numbering: {id: 0, level, start, prefix, suffix, separator, pattern, format: format === "I" ? "upperRoman" : format === "a" ? "lowerLetter" : "decimal"}}, level);
      }
      for await (const heading of content.elements(0, content.count, ["h", "tracked-changes"], true)) {
        if (await content.name(heading.name) !== "h") continue;
        const level = number(await value(content, heading, "outline-level", "1"), 1, 10) - 1;
        const id = levels[level];
        if (id !== undefined) await paragraphs.set(BigInt(heading.name.start), BigInt(id * 9 + level));
      }
      return paragraphs;
    }
  }
  return paragraphs;
}
