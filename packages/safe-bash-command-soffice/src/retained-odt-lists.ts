import type { PagedStorage } from "@poe-code/safe-fs/storage";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import { retainXmlText } from "./retained-xml-text.js";
import { odtLength } from "./odt-length.js";
import type { DocxIndent } from "./docx-indent.js";
import type { DocxTabStop } from "./docx-tab-stops.js";

export type OdtListElement = OfficeElement & {list?: {label: string; indent: DocxIndent; tabStops: DocxTabStop[]}};

/** Named rules stay in caller storage; only the active, bounded list ancestry is live. */
export async function retainOdtLists(content: OfficeXml, styles: OfficeXml | undefined, storage: PagedStorage, signal: AbortSignal) {
  const named = new SpanMap(storage, signal), offset = styles?.count ?? 0;
  const key = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    return range ? retainXmlText(storage, owner.xml.read(range), signal, false) : undefined;
  };
  const value = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    if (!range) return undefined;
    if (range.length > 256) throw new Error("Invalid ODT list attribute");
    const decoder = new TextDecoder(); let result = "";
    for await (const bytes of owner.xml.value(range, true)) result += decoder.decode(bytes, {stream: true});
    return result + decoder.decode();
  };
  const number = (value: string | undefined, fallback: number) => {
    if (value === undefined) return fallback;
    const result = Number(value);
    if (!Number.isSafeInteger(result) || result < 0) throw new Error("Invalid ODT list number");
    return result;
  };
  for (const owner of [styles, content]) if (owner) {
    for await (const style of owner.elements(0, owner.count, ["list-style"], true)) {
      const name = await key(owner, style, "name");
      if (name) await named.set(name, {position: style.first + (owner === content ? offset : 0), size: style.end + 1 - style.first});
    }
  }
  async function* walk(first: number, end: number, depth = 0, inherited?: {position: number; size: number}, item?: OdtListElement["list"]): AsyncGenerator<OdtListElement> {
    if (depth > 64) throw new Error("Unsupported ODT list nesting: more than 64 levels");
    for await (const element of content.elements(first, end, ["p", "h", "table", "frame", "list"], true)) {
      if (await content.name(element.name) !== "list") {
        yield item ? {...element, list: item} : element;
        if (item) item = {label: "", indent: {left: item.indent.left, firstLine: 0}, tabStops: []};
        continue;
      }
      const name = await key(content, element, "style-name") ?? inherited;
      const span = name ? await named.get(name) : undefined;
      let rule: {start: number; prefix: string; suffix: string; bullet?: string; indent: DocxIndent; separator: string; tabStop: number} | undefined;
      if (span) {
        const owner = span.position >= offset ? content : styles!;
        const start = span.position - (owner === content ? offset : 0);
        for await (const level of owner.elements(start, start + span.size, ["list-level-style-number", "list-level-style-bullet"], true)) {
          if (number(await value(owner, level, "level"), 1) !== depth + 1) continue;
          const bullet = await owner.name(level.name) === "list-level-style-bullet";
          if (!bullet && await value(owner, level, "num-format") !== "1") continue;
          rule = {start: number(await value(owner, level, "start-value"), 1), prefix: await value(owner, level, "num-prefix") ?? "", suffix: await value(owner, level, "num-suffix") ?? "", indent: {left: 18 * (depth + 1), firstLine: -18}, separator: "\t", tabStop: 18 * (depth + 1)};
          if (bullet) rule.bullet = await value(owner, level, "bullet-char") ?? "";
          for await (const properties of owner.elements(level.open + 1, level.end, ["list-level-properties"], true)) {
            const before = odtLength(await value(owner, properties, "space-before") ?? "0pt");
            const width = odtLength(await value(owner, properties, "min-label-width") ?? "0pt");
            rule.indent = {left: before + width, firstLine: -width};
            rule.tabStop = rule.indent.left;
            if (bullet && !width) rule.separator = " ";
            for await (const alignment of owner.elements(properties.open + 1, properties.end, ["list-level-label-alignment"], true)) {
              rule.indent = {left: odtLength(await value(owner, alignment, "margin-left") ?? "0pt"), firstLine: odtLength(await value(owner, alignment, "text-indent") ?? "0pt")};
              rule.tabStop = odtLength(await value(owner, alignment, "list-tab-stop-position") ?? `${rule.indent.left}pt`);
              const followed = await value(owner, alignment, "label-followed-by");
              rule.separator = followed === "space" ? " " : followed === "nothing" ? "" : "\t";
            }
          }
        }
      }
      let counter = rule?.start ?? 1;
      for await (const child of content.elements(element.open + 1, element.end, ["list-item", "list-header"], true)) {
        const header = await content.name(child.name) === "list-header";
        counter = number(await value(content, child, "start-value"), counter);
        yield* walk(child.open + 1, child.end, depth + 1, name, rule ? {
          label: header ? "" : (rule.bullet ?? `${rule.prefix}${counter}${rule.suffix}`) + rule.separator,
          indent: header ? {left: rule.indent.left, firstLine: 0} : rule.indent,
          tabStops: !header && rule.separator === "\t" ? [{position: rule.tabStop, alignment: "left"}] : []
        } : undefined);
        if (!header) counter++;
      }
    }
  }
  return walk;
}
