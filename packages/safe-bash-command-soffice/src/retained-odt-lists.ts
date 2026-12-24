import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import { retainXmlText } from "./retained-xml-text.js";
import { retainOdtFonts } from "./retained-odt-fonts.js";
import { odtLength } from "./odt-length.js";
import type { DocxIndent } from "./docx-indent.js";
import { formatCounter } from "./retained-docx-numbering.js";
import type { DocxTabStop } from "./docx-tab-stops.js";

export type OdtListElement = OfficeElement & {list?: {label: string; alignment?: "center" | "right"; relativeSize?: number; indent: DocxIndent; tabStops: DocxTabStop[]; unlabeledBulletLevel?: number; bullet?: {style: number; level: number; character: string; font?: string}; numbering?: {format: "decimal" | "upperRoman" | "lowerRoman" | "lowerLetter" | "upperLetter"; id: number; level: number; start: number; prefix: string; suffix: string; separator: string; pattern?: string; font?: string; bold?: boolean; italic?: boolean; strike?: boolean; size?: number}}};

/** Named rules stay in caller storage; only the active, bounded list ancestry is live. */
export async function retainOdtLists(content: OfficeXml, styles: OfficeXml | undefined, storage: PagedStorage, signal: AbortSignal) {
  const named = new SpanMap(storage, signal), contentFaces = new SpanMap(storage, signal), styleFaces = new SpanMap(storage, signal), offset = styles?.count ?? 0;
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
    for await (const face of owner.elements(0, owner.count, ["font-face"], true)) {
      const name = await key(owner, face, "name"), family = await key(owner, face, "font-family");
      if (name && family) await (owner === content ? contentFaces : styleFaces).set(name, family);
    }
    for await (const style of owner.elements(0, owner.count, ["list-style"], true)) {
      const name = await key(owner, style, "name");
      if (name) await named.set(name, {position: style.first + (owner === content ? offset : 0), size: style.end + 1 - style.first});
    }
  }
  const fonts = await retainOdtFonts(content, styles, storage, signal);
  let listId = 0;
  async function* walk(first: number, end: number, presentation = false, depth = 0, inherited?: {position: number; size: number}, item?: OdtListElement["list"]): AsyncGenerator<OdtListElement> {
    if (depth > 64) throw new Error("Unsupported ODT list nesting: more than 64 levels");
    // Each presentation frame starts a walk; sibling lists share only its counter.
    let nextCounter: number | undefined;
    // Completed sibling sequences stay in caller storage across ordinary paragraphs.
    const references = new SpanMap(storage, signal), previousLists = new SpanMap(storage, signal), sequences = new IntegerTable(storage);
    for await (const element of content.elements(first, end, ["p", "h", "table", "frame", "list", "tracked-changes"], true)) {
      if (await content.name(element.name) === "tracked-changes") continue;
      if (await content.name(element.name) !== "list") {
        yield item ? {...element, list: item} : element;
        if (item) {
          const level = item.bullet?.level ?? item.unlabeledBulletLevel;
          item = {label: "", indent: {left: item.indent.left, firstLine: 0}, tabStops: [], ...(level !== undefined ? {unlabeledBulletLevel: level} : {})};
        }
        continue;
      }
      const name = await key(content, element, "style-name") ?? inherited;
      const span = name ? await named.get(name) : undefined;
      let rule: {format: "decimal" | "upperRoman" | "lowerRoman" | "lowerLetter" | "upperLetter"; start: number; prefix: string; suffix: string; bullet?: string; font?: string; bold?: boolean; italic?: boolean; strike?: boolean; size?: number; relativeSize?: number; alignment?: "center" | "right"; indent: DocxIndent; separator: string; tabStop: number} | undefined;
      if (span) {
        const owner = span.position >= offset ? content : styles!;
        const start = span.position - (owner === content ? offset : 0);
        for await (const level of owner.elements(start, start + span.size, ["list-level-style-number", "list-level-style-bullet"], true)) {
          if (number(await value(owner, level, "level"), 1) !== depth + 1) continue;
          const bullet = await owner.name(level.name) === "list-level-style-bullet";
          const format = await value(owner, level, "num-format");
          if (!bullet && format !== "1" && format !== "I" && format !== "i" && format !== "a" && format !== "A") continue;
          rule = {format: format === "I" ? "upperRoman" : format === "i" ? "lowerRoman" : format === "A" ? "upperLetter" : format === "a" ? "lowerLetter" : "decimal", start: number(await value(owner, level, "start-value"), 1), prefix: await value(owner, level, "num-prefix") ?? "", suffix: await value(owner, level, "num-suffix") ?? "", indent: {left: 18 * (depth + 1), firstLine: -18}, separator: "\t", tabStop: 18 * (depth + 1)};
          if (bullet) rule.bullet = await value(owner, level, "bullet-char") ?? "";
          else {
            const resolved = await fonts(level, "text", undefined, owner);
            if (resolved.face) {
              if (resolved.face.size > 256) throw new Error("Invalid ODT list font");
              rule.font = new TextDecoder().decode(await storage.read(resolved.face.position, resolved.face.size));
            }
            if (resolved.size !== undefined) rule.size = resolved.size;
            if (resolved.bold !== undefined) rule.bold = resolved.bold;
            if (resolved.italic !== undefined) rule.italic = resolved.italic;
            if (typeof resolved.strike === "boolean") rule.strike = resolved.strike;
          }
          for await (const properties of owner.elements(level.open + 1, level.end, ["text-properties"], true)) {
            const name = await key(owner, properties, "font-name");
            const face = name ? await (owner === content ? contentFaces : styleFaces).get(name) : undefined;
            if (face && face.size <= 256) rule.font = new TextDecoder().decode(await storage.read(face.position, face.size));
            const family = await value(owner, properties, "font-family");
            if (!face && family !== undefined) rule.font = family;
            const size = await value(owner, properties, "font-size");
            if (size?.endsWith("%")) {
              const percent = Number(size.slice(0, -1));
              if (!Number.isFinite(percent) || percent <= 0) throw new Error("Invalid ODT list font size");
              rule.relativeSize = percent;
            } else if (!bullet && size !== undefined) rule.size = odtLength(size);
            if (rule.font) {
              rule.font = rule.font.trim();
              if ((rule.font[0] === "'" || rule.font[0] === '"') && rule.font.at(-1) === rule.font[0]) rule.font = rule.font.slice(1, -1);
            }
          }
          for await (const properties of owner.elements(level.open + 1, level.end, ["list-level-properties"], true)) {
            const alignment = await value(owner, properties, "text-align");
            if (alignment === "center" || alignment === "right" || alignment === "end") rule.alignment = alignment === "end" ? "right" : alignment;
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
      let previous: {position: number; size: number} | undefined;
      if (!presentation && rule && rule.bullet === undefined) {
        const reference = await key(content, element, "continue-list");
        const continuation = await value(content, element, "continue-numbering");
        previous = reference ? await references.get(reference)
          : name && (continuation === "true" || continuation === "1") ? await previousLists.get(name) : undefined;
        if (previous) counter = Number(await sequences.get(BigInt(previous.position * 3)));
      }
      if (presentation && rule && rule.bullet === undefined) {
        const continuation = await value(content, element, "continue-numbering");
        if (continuation !== "false" && continuation !== "0") counter = nextCounter ?? counter;
      }
      let numbering: NonNullable<OdtListElement["list"]>["numbering"];
      for await (const child of content.elements(element.open + 1, element.end, ["list-item", "list-header"], true)) {
        const header = await content.name(child.name) === "list-header";
        const start = await value(content, child, "start-value");
        counter = number(start, counter);
        if (!header && rule && rule.bullet === undefined && (!numbering || start !== undefined)) {
          const id = previous && start === undefined ? Number(await sequences.get(BigInt(previous.position * 3 + 1))) : ++listId;
          const initial = previous && start === undefined ? Number(await sequences.get(BigInt(previous.position * 3 + 2))) : counter;
          numbering = {format: rule.format, id, level: depth, start: initial, prefix: rule.prefix, suffix: rule.suffix, separator: rule.separator, ...(rule.font !== undefined ? {font: rule.font} : {}), ...(rule.size !== undefined ? {size: rule.size} : {}), ...(rule.bold !== undefined ? {bold: rule.bold} : {}), ...(rule.italic !== undefined ? {italic: rule.italic} : {}), ...(rule.strike !== undefined ? {strike: rule.strike} : {})};
        }
        yield* walk(child.open + 1, child.end, presentation, depth + 1, name, rule ? {
          ...(!header && rule.relativeSize !== undefined ? {relativeSize: rule.relativeSize} : {}),
          ...(header && rule.bullet !== undefined ? {unlabeledBulletLevel: depth} : {}),
          ...(!header && rule.bullet !== undefined ? {bullet: {style: span!.position, level: depth, character: rule.bullet, ...(rule.font !== undefined ? {font: rule.font} : {})}} : {}),
          ...(!header && rule.alignment ? {alignment: rule.alignment} : {}),
          label: header ? "" : (rule.bullet ?? `${rule.prefix}${formatCounter(counter, rule.format)}${rule.suffix}`) + rule.separator,
          indent: header ? {left: rule.indent.left, firstLine: 0} : rule.indent,
          ...(!header && numbering ? {numbering} : {}),
          tabStops: !header && rule.separator === "\t" ? [{position: rule.tabStop, alignment: "left"}] : []
        } : undefined);
        if (!header) counter++;
      }
      if (!presentation && numbering) {
        const row = BigInt(element.first * 3);
        await sequences.set(row, BigInt(counter));
        await sequences.set(row + 1n, BigInt(numbering.id));
        await sequences.set(row + 2n, BigInt(numbering.start));
        const record = {position: element.first, size: 1}, id = await key(content, element, "id");
        if (id) await references.set(id, record);
        if (name) await previousLists.set(name, record);
      }
      if (presentation && rule && rule.bullet === undefined) nextCounter = counter;
    }
  }
  return walk;
}
