import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import { odtLength } from "./odt-length.js";
import { retainXmlText } from "./retained-xml-text.js";
import { odtExportFontHeight } from "./docx-font-height.js";
import { odtFontFamily } from "./retained-odt-families.js";
import type { DocxLineSpacing } from "./docx-line-spacing.js";

interface OdtSpacing { before?: number; after?: number; lineSpacing?: DocxLineSpacing }

/** Resolve paragraph spacing with style names and cached results in caller storage. */
export async function retainOdtSpacing(content: OfficeXml, styles: OfficeXml | undefined, storage: PagedStorage, signal: AbortSignal) {
  const named = new SpanMap(storage, signal), resolved = new IntegerTable(storage);
  const offset = styles?.count ?? 0;
  const defaults: OdtSpacing = {};
  let count = 0;
  const key = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    return range ? retainXmlText(storage, owner.xml.read(range), signal, false) : undefined;
  };
  const small = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    if (!range || range.length > 32) return undefined;
    let value = "";
    for await (const bytes of owner.xml.value(range, true)) value += new TextDecoder().decode(bytes);
    return value;
  };
  const spacing = async (owner: OfficeXml, style: OfficeElement) => {
    const value: OdtSpacing = {};
    for await (const properties of owner.elements(style.open + 1, style.end, ["paragraph-properties"], true)) {
      for (const [field, name] of [["before", "margin-top"], ["after", "margin-bottom"]] as const) {
        const length = await small(owner, properties, name);
        if (length !== undefined) value[field] = Math.max(0, odtLength(length));
      }
      const height = await small(owner, properties, "line-height");
      if (height !== undefined) {
        const proportional = height === "normal" || height.endsWith("%");
        const number = height.endsWith("%") ? height.slice(0, -1).trim() : "";
        const percent = Number(number || NaN);
        // Preserve decimal import syntax below one percent and reject negatives.
        if (percent < 1 && [...number].some(character => !"-0123456789.".includes(character))
          || percent < 0) throw new Error("Invalid ODT line height");
        // The shared layout stores proportional spacing in 240ths. Round up
        // so its integer-percent conversion retains values such as 101%.
        // XMLLineHeightHdl imports positive fractions as half-up whole percents.
        // Writer maps the rounded zero to normal before applying its positive floor.
        const roundedPercent = Math.round(percent);
        const line = height === "normal" || roundedPercent === 0 ? 240 : proportional
          ? Math.ceil(roundedPercent * 240 / 100)
          : Math.round(odtLength(height) * 20);
        if (!Number.isSafeInteger(line) || line <= 0 || line > 2147483647) throw new Error("Invalid ODT line height");
        value.lineSpacing = {line, rule: proportional ? "auto" : "exact"};
      } else {
        const minimum = await small(owner, properties, "line-height-at-least");
        if (minimum !== undefined) {
          const line = Math.round(odtLength(minimum) * 20);
          if (!Number.isSafeInteger(line) || line < 0 || line > 2147483647) throw new Error("Invalid ODT minimum line height");
          value.lineSpacing = {line, rule: "atLeast"};
        } else {
          const leading = await small(owner, properties, "line-spacing");
          if (leading !== undefined) {
            const line = Math.round(odtLength(leading) * 20);
            if (!Number.isSafeInteger(line) || line < 0 || line > 2147483647) throw new Error("Invalid ODT added leading");
            value.lineSpacing = {line, rule: "leading"};
          }
        }
      }
    }
    return value;
  };
  for (const owner of [styles, content]) if (owner) {
    for await (const style of owner.elements(0, owner.count, ["style", "default-style"], true)) {
      if (await small(owner, style, "family") !== "paragraph") continue;
      if (await owner.name(style.name) === "default-style") {
        Object.assign(defaults, await spacing(owner, style));
        continue;
      }
      const name = await key(owner, style, "name");
      if (name) {
        await named.set(name, {position: style.first + (owner === content ? offset : 0), size: style.end + 1 - style.first});
        count++;
      }
    }
  }
  return async (paragraph: OfficeElement, owner = content) => {
    let name = await key(owner, paragraph, "style-name"), first: number | undefined;
    const value: OdtSpacing = {};
    for (let visited = 0; name; visited++) {
      signal.throwIfAborted();
      const span = await named.get(name);
      if (!span) break;
      if (visited >= count) throw new Error("Invalid ODT paragraph style inheritance cycle");
      first ??= span.position;
      const before = await resolved.get(BigInt(span.position * 3));
      const after = await resolved.get(BigInt(span.position * 3 + 1));
      const line = await resolved.get(BigInt(span.position * 3 + 2));
      if (before !== undefined && after !== undefined && line !== undefined) {
        if (before) value.before ??= Number(before - 1n) / 20;
        if (after) value.after ??= Number(after - 1n) / 20;
        if (line) value.lineSpacing ??= {line: Number(line / 4n), rule: line % 4n === 3n ? "leading" : line % 4n === 2n ? "atLeast" : line % 4n === 1n ? "exact" : "auto"};
        break;
      }
      const owner = span.position >= offset ? content : styles!;
      const start = span.position - (owner === content ? offset : 0);
      name = undefined;
      for await (const style of owner.elements(start, start + span.size, ["style"], true)) {
        const inherited = await spacing(owner, style);
        // Writer imports either vertical margin as a pair, filling the other
        // from document defaults. Styles with neither margin inherit the pair.
        if (inherited.before !== undefined || inherited.after !== undefined) {
          inherited.before ??= defaults.before ?? 0;
          inherited.after ??= defaults.after ?? 0;
        }
        if (inherited.before !== undefined) value.before ??= inherited.before;
        if (inherited.after !== undefined) value.after ??= inherited.after;
        if (inherited.lineSpacing !== undefined) value.lineSpacing ??= inherited.lineSpacing;
        name = await key(owner, style, "parent-style-name");
      }
      if (value.before !== undefined && value.after !== undefined && value.lineSpacing !== undefined) break;
    }
    const result = {before: value.before ?? defaults.before, after: value.after ?? defaults.after, lineSpacing: value.lineSpacing ?? defaults.lineSpacing};
    if (first !== undefined) {
      await resolved.set(BigInt(first * 3), result.before === undefined ? 0n : BigInt(Math.round(result.before * 20)) + 1n);
      await resolved.set(BigInt(first * 3 + 1), result.after === undefined ? 0n : BigInt(Math.round(result.after * 20)) + 1n);
      await resolved.set(BigInt(first * 3 + 2), result.lineSpacing ? BigInt(result.lineSpacing.line) * 4n + (result.lineSpacing.rule === "leading" ? 3n : result.lineSpacing.rule === "atLeast" ? 2n : result.lineSpacing.rule === "exact" ? 1n : 0n) : 0n);
    }
    return result;
  };
}

/** Word exporters truncate the ODT integer percent in 240ths; PDF retains it. */
export function odtExportProportionalSpacing(line: number): number {
  return Math.floor(Math.trunc(line * 100 / 240) * 240 / 100);
}

/** Word has no added-leading rule; use the paragraph font's minimum height. */
export function odtExportLineSpacing(spacing: DocxLineSpacing | undefined, font?: {size?: number | undefined; bold?: boolean | undefined; italic?: boolean | undefined; sourceFontFamily?: string | undefined}): DocxLineSpacing | undefined {
  if (spacing?.rule === "leading") return {rule: "atLeast", line: spacing.line + odtExportFontHeight(font?.size ?? 12, font?.bold, font?.italic, odtFontFamily(font?.sourceFontFamily) ?? "Times-Roman")};
  if (spacing?.rule === "auto") return {rule: "auto", line: odtExportProportionalSpacing(spacing.line)};
  return spacing;
}
