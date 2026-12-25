import { dateLocale } from "@poe-code/spreadsheet-engine/formatting/date-locale";
import { ZipDirectoryIndex, ZipWriteChain } from "@poe-code/office-package";
import { encodeTextStream } from "@poe-code/spreadsheet-engine/encoding/encode-stream";
import type { Cell, ImportedValue, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext, WorkingStorage } from "@poe-code/spreadsheet-engine/contracts";
import { SsconvertError } from "@poe-code/spreadsheet-engine/contracts";
import { parseFormatSections, type FormatSection } from "@poe-code/spreadsheet-engine/formatting/sections";
import { scanFormat } from "@poe-code/spreadsheet-engine/formatting/numeric";
import { createOdfXml, odfObject, odfAttributes, odfChildren, odfNamespaces } from "@poe-code/spreadsheet-engine/codecs/odf-write-support";

export async function createOdfStyles(xml: ReturnType<typeof createOdfXml>, extended: boolean, book: Workbook, context: CapabilityContext,
  storage?: WorkingStorage, admitContentBytes?: (bytes: number) => void) {
  const e = xml.element, styles: string[] = [];
  const keys = storage ? new ZipDirectoryIndex(storage, { maximumKeyLength: Infinity, signal: context.signal }) : new Map<string, number>();
  const reservedNames = storage ? new ZipDirectoryIndex(storage, { maximumKeyLength: Infinity, signal: context.signal }) : new Map<string, number>();
  const tape = storage ? new ZipWriteChain(storage, 16384, context.signal, async signal => { signal.throwIfAborted(); }) : undefined;
  const buffer = tape ? new Uint8Array(16384) : undefined;
  let used = 0, total = 0, nextName = 0;
  function dispose() { buffer?.fill(0); }
  context.own(dispose);
  async function append(...fragments: string[]): Promise<void> {
    if (!tape) { styles.push(...fragments); return; }
    async function* content() { yield* fragments; }
    for await (const bytes of encodeTextStream(content(), "UTF-8", false, context)) {
      if (bytes.length > context.limits.outputBytes - total)
        throw new SsconvertError("resource-limit", "ssconvert OpenDocument output bytes limit exceeded");
      admitContentBytes?.(bytes.length); total += bytes.length;
      for (let offset = 0; offset < bytes.length;) {
        const take = Math.min(buffer!.length - used, bytes.length - offset);
        buffer!.set(bytes.subarray(offset, offset + take), used); used += take; offset += take;
        if (used === buffer!.length) { await tape.append([buffer!], used); used = 0; }
      }
    }
  }
  async function* render(): AsyncGenerator<string | Uint8Array> {
    if (!tape) { yield* styles; return; }
    if (used) { await tape.append([buffer!.subarray(0, used)], used); used = 0; }
    buffer!.fill(0);
    yield* tape.read();
  }
  function admitMetadata(value: ImportedValue | undefined, active = new Set<object>(), depth = 0) {
    xml.charge(typeof value === "string" ? value.length : 1);
    if (value === null || typeof value !== "object") return;
    if (active.has(value)) throw new SsconvertError("invalid-request", "Invalid cyclic OpenDocument style metadata");
    if (depth > (context.limits.xmlDepth ?? Infinity)) throw new SsconvertError("resource-limit", "ssconvert OpenDocument style metadata depth limit exceeded");
    active.add(value);
    try {
      if (Array.isArray(value)) for (const child of value) admitMetadata(child, active, depth + 1);
      else for (const [key, child] of Object.entries(value)) { xml.charge(key.length); admitMetadata(child, active, depth + 1); }
    } finally { active.delete(value); }
  }
  async function reserveNames(value: ImportedValue | undefined) {
    xml.charge(); const name = odfAttributes(value, odfNamespaces.style).name;
    if (name) await reservedNames.set(name, 0);
    for (const child of odfChildren(value)) await reserveNames(child);
  }
  for (const record of book.unsupportedRecords ?? []) if (["styles", "automatic-styles"].includes(record.kind)) {
    const node = odfObject(record.data)?.xml; admitMetadata(node); await reserveNames(node);
  }
  async function reserve(cell: Pick<Cell, "style">) {
    const node = cell.style?.odf;
    if (node) { admitMetadata(node); await reserveNames(node); }
  }
  for (const sheet of book.sheets) for (const cell of sheet.cells) await reserve(cell);
  function color(value: string | undefined) {
    if (!value) return undefined;
    const parts = value.split(":");
    if (parts.length !== 3 || parts.some(c => !c || [...c].some(d => !"0123456789abcdefABCDEF".includes(d))))
      throw new SsconvertError("invalid-request", "Invalid OpenDocument style color");
    return "#" + parts.map(c => Math.round(parseInt(c, 16) / 257).toString(16).padStart(2, "0")).join("");
  }
  function sectionStyle(section: FormatSection, name: string, maps = ""): { xml: string; kind: "date" | "time" | "float" | "string" } {
    const host = { book, context, tick: xml.charge };
    const format = section.pattern;
    const tokens = scanFormat(format, host), raw = tokens.filter(t => !t.literal).map(t => t.text).join("").toLowerCase();
    const kind = raw.includes("y") || raw.includes("d") ? "date" : raw.includes("h") || raw.includes("s") ? "time" : raw.includes("@") ? "string" : "float";
    const colors: Readonly<Record<string, string>> = { black: "#000000", blue: "#0000ff", cyan: "#00ffff", green: "#00ff00", magenta: "#ff00ff", red: "#ff0000", white: "#ffffff", yellow: "#ffff00" };
    const properties = section.color && colors[section.color.toLowerCase()]
      ? e("style:text-properties", { "fo:color": colors[section.color.toLowerCase()] }) : "";
    let body = "";
    if (format === "General") return { kind: "float", xml: e("number:number-style", { "style:name": name }, properties + e("number:number", { "number:min-integer-digits": 1 }) + maps) };
    if (kind === "date" || kind === "time") {
      let elapsed = false;
      for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i]!, c = t.text.toLowerCase();
        if (t.literal) { body += e("number:text", {}, xml.escape(t.text)); continue; }
        const amPm = c === "a" ? ["am/pm", "a/p"].find(marker => [...marker].every((letter, offset) =>
          tokens[i + offset]?.literal === false && tokens[i + offset]!.text.toLowerCase() === letter)) : undefined;
        if (amPm) { body += e("number:am-pm"); i += amPm.length - 1; continue; }
        // parseFormatSections leaves only validated elapsed-time tags unquoted.
        if (c === "[") { elapsed = true; i++; }
        const token = tokens[i]!, field = token.text.toLowerCase();
        if (field === "]") continue;
        let n = 1; while (tokens[i+1]?.text.toLowerCase() === field && !tokens[i+1]?.literal) { i++; n++; }
        const minute = field === "m" && (kind === "time" || tokens.slice(0,i).some(t => !t.literal && t.text.toLowerCase() === "h") && tokens.slice(i+1).some(t => !t.literal && t.text.toLowerCase() === "s"));
        const tag = field === "y" ? "year" : field === "d" ? n > 2 ? "day-of-week" : "day" : field === "m" ? minute ? "minutes" : "month" : field === "h" ? "hours" : field === "s" ? "seconds" : undefined;
        const textualMonth = tag === "month" && n > 2;
        const long = tag === "year" || tag === "day-of-week" || textualMonth ? n > 3 : n > 1;
        if (tag) body += e("number:" + tag, { "number:style": long ? "long" : "short", "number:textual": textualMonth ? "true" : undefined });
        else body += e("number:text", {}, xml.escape(token.text.repeat(n)));
      }
      const locale = section.locale ? dateLocale(section.locale) : undefined;
      return { kind, xml: e("number:" + kind + "-style", { "style:name": name, "number:language": locale?.language, "number:country": locale?.country, "number:truncate-on-overflow": elapsed ? "false" : undefined }, properties + body + maps) };
    }
    if (kind === "string") return { kind, xml: e("number:text-style", { "style:name": name }, properties + tokens.map(t => !t.literal && t.text === "@" ? e("number:text-content") : e("number:text", {}, xml.escape(t.text))).join("") + maps) };
    if (raw.includes("e") || raw.includes("/")) {
      const exponent = format.toLowerCase().indexOf("e"), slash = format.indexOf("/");
      if (exponent > 0 && slash < 0) {
        const mantissa = format.slice(0, exponent).split("."), sign = format[exponent + 1];
        const digits = format.slice(exponent + 2);
        if (mantissa.length <= 2 && mantissa[0] === "0" &&
            [...(mantissa[1] ?? "")].every(c => c === "0") &&
            (sign === "+" || sign === "-") && digits.length && [...digits].every(c => c === "0")) {
          body = e("number:scientific-number", { "number:decimal-places": mantissa[1]?.length ?? 0,
            "number:min-integer-digits": 1, "number:min-exponent-digits": digits.length,
            "number:forced-exponent-sign": sign === "+" ? "true" : "false" });
        }
      } else if (slash > 0 && exponent < 0) {
        const left = format.slice(0, slash), denominator = format.slice(slash + 1);
        const boundary = left.lastIndexOf(" "), whole = boundary < 0 ? undefined : left.slice(0, boundary);
        const numerator = left.slice(boundary + 1);
        const fixed = denominator.length > 0 && [...denominator].every(c => "0123456789".includes(c)) && Number.isSafeInteger(Number(denominator)) && Number(denominator) > 0;
        if ((whole === undefined || whole === "#" || whole.length > 0 && [...whole].every(c => c === "0")) &&
            numerator.length && [...numerator].every(c => c === "?") &&
            (fixed || denominator.length > 0 && [...denominator].every(c => c === "?"))) {
          body = e("number:fraction", { "number:min-integer-digits": whole === undefined ? undefined : whole === "#" ? 0 : whole.length,
            "number:min-numerator-digits": numerator.length,
            "number:min-denominator-digits": fixed ? undefined : denominator.length,
            "number:denominator-value": fixed ? Number(denominator) : undefined });
        }
      }
      if (!body) throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: ODF numeric format " + format);
      return { kind, xml: e("number:number-style", { "style:name": name }, properties + body + maps) };
    }
    const digit = (i: number) => tokens[i] && !tokens[i]!.literal && "0#?".includes(tokens[i]!.text);
    const first = tokens.findIndex((t,i) => digit(i)), dot = tokens.findIndex(t => !t.literal && t.text === ".");
    let last = -1; for (let i = 0; i < tokens.length; i++) if (digit(i)) last = i;
    if (first < 0) return { kind, xml: e("number:number-style", { "style:name": name }, properties +
      (format ? e("number:number", { "number:decimal-places": 0, "number:min-integer-digits": 0 }) +
        tokens.map(t => e("number:text", {}, xml.escape(t.text))).join("") : e("number:text")) + maps) };
    if (raw.includes("e") || raw.includes("/"))
      throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: ODF numeric format " + format);
    const decimals = dot < 0 ? 0 : tokens.slice(dot+1,last+1).filter(t => !t.literal && "0#?".includes(t.text)).length;
    const min = tokens.slice(first,dot < 0 ? last+1 : dot).filter(t => !t.literal && t.text === "0").length;
    const integerEnd = dot < 0 ? last + 1 : dot;
    let position = tokens.slice(first, integerEnd).filter(t => !t.literal && "0#?".includes(t.text)).length;
    let embedded = "", literal = "";
    for (let i = first; i < integerEnd; i++) {
      xml.charge();
      if (digit(i)) {
        if (literal) embedded += e("number:embedded-text", { "number:position": position }, xml.escape(literal));
        literal = ""; position--;
      } else if (tokens[i]!.literal || tokens[i]!.text !== ",") literal += tokens[i]!.text;
    }
    if (literal) embedded += e("number:embedded-text", { "number:position": position }, xml.escape(literal));
    body = tokens.slice(0,first).map(t => e("number:text", {}, xml.escape(t.text))).join("") +
      e("number:number", { "number:decimal-places": decimals, "number:min-integer-digits": min, "number:grouping": raw.includes(",") ? "true" : "false" }, embedded) +
      tokens.slice(last+1).map(t => e("number:text", {}, xml.escape(t.text))).join("");
    return { kind, xml: e(raw.includes("%") ? "number:percentage-style" : "number:number-style", { "style:name": name }, properties + body + maps) };
  }
  function numberStyle(format: string, sections: readonly FormatSection[], name: string) {
    if (format === "General") return { xml: "", kind: "float" as const };
    let definitions = "", maps = "";
    const styles = sections.map((section, index) => {
      const last = index === sections.length - 1, sectionName = last ? name : name + "_s" + index;
      if (!last) {
        const condition = section.condition ?? { operator: index === 0 ? sections.length === 2 ? ">=" : ">" : index === 1 ? "<" : "=", value: 0 };
        maps += e("style:map", { "style:condition": "value()" + condition.operator + condition.value, "style:apply-style-name": sectionName });
      }
      const style = sectionStyle(section, sectionName, last ? maps : "");
      definitions += style.xml;
      return style;
    });
    return { xml: definitions, kind: styles[0]!.kind };
  }
  async function register(cell: Pick<Cell, "style" | "format">): Promise<{ name?: string | undefined; kind: "date" | "time" | "float" | "string" }> {
    xml.charge();
    const original = odfObject(cell.style?.odf), node = cell.style?.gnumeric, a = odfAttributes(node);
    const format = cell.format ?? a.Format ?? "General";
    if (original) return { name: odfAttributes(original, odfNamespaces.style).name, kind: format.toLowerCase().includes("y") || format.toLowerCase().includes("d") ? "date" : format.toLowerCase().includes("h") ? "time" : "float" };
    if (!node && format === "General") return { kind: "float" };
    admitMetadata(node); xml.charge(format.length);
    const sections = parseFormatSections(format, { book, context, tick: xml.charge });
    const key = JSON.stringify([node,format]); xml.charge(key.length);
    const existing = await keys.get(key);
    let index = existing ?? nextName, name = "ce" + index;
    if (existing === undefined) {
      for (;;) {
        const names = [name, "N" + name, ...sections.slice(0, -1).map((_, i) => "N" + name + "_s" + i)];
        let taken = false;
        for (const candidate of names) { xml.charge(); if (await reservedNames.get(candidate) !== undefined) taken = true; }
        if (!taken) { for (const candidate of names) await reservedNames.set(candidate, 0); break; }
        name = "ce" + ++index;
      }
      nextName = index + 1;
    }
    const number = numberStyle(format, sections, "N" + name);
    if (existing !== undefined) return { name, kind: number.kind };
    await keys.set(key, index);
    const p: Record<string,string|number|undefined> = {}, text: Record<string,string|number|undefined> = {}, paragraph: Record<string,string|number|undefined> = {};
    p["fo:background-color"] = Number(a.Shade ?? 0) ? color(a.Back) : undefined;
    if (extended && a.Shade !== undefined) { p["gnm:pattern"] = a.Shade; p["gnm:background-colour"] = color(a.Back); p["gnm:pattern-colour"] = color(a.PatternColor); }
    if (a.WrapText !== undefined) p["fo:wrap-option"] = Number(a.WrapText) ? "wrap" : "no-wrap";
    if (a.ShrinkToFit !== undefined) p["style:shrink-to-fit"] = String(Boolean(Number(a.ShrinkToFit)));
    if (a.Rotation !== undefined) p["style:rotation-angle"] = a.Rotation;
    if (a.Locked !== undefined || a.Hidden !== undefined) p["style:cell-protect"] = Number(a.Hidden) ? "formula-hidden" + (Number(a.Locked) ? " protected" : "") : Number(a.Locked) ? "protected" : "none";
    const horizontal: Readonly<Record<string,string>> = { "GNM_HALIGN_LEFT": "start", "GNM_HALIGN_RIGHT": "end", "GNM_HALIGN_CENTER": "center", "GNM_HALIGN_JUSTIFY": "justify", "2": "start", "4": "end", "8": "center" };
    const vertical: Readonly<Record<string,string>> = { "GNM_VALIGN_TOP": "top", "GNM_VALIGN_BOTTOM": "bottom", "GNM_VALIGN_CENTER": "middle", "1": "top", "2": "bottom", "4": "middle" };
    paragraph["fo:text-align"] = horizontal[a.HAlign ?? ""]; p["style:vertical-align"] = vertical[a.VAlign ?? ""];
    text["fo:color"] = color(a.Fore);
    const font = odfChildren(node).find(n => odfObject(n)?.name === "Font"), f = odfAttributes(font);
    if (font) {
      text["fo:font-family"] = typeof odfObject(font)?.text === "string" ? odfObject(font)!.text as string : undefined;
      text["fo:font-size"] = f.Unit ? f.Unit + "pt" : undefined;
      if (f.Bold !== undefined) text["fo:font-weight"] = Number(f.Bold) ? "bold" : "normal";
      if (f.Italic !== undefined) text["fo:font-style"] = Number(f.Italic) ? "italic" : "normal";
      if (f.Underline !== undefined) {
        const underline = Number(f.Underline), low = underline === 3 || underline === 4;
        text["style:text-underline-style"] = underline ? "solid" : "none";
        text["style:text-underline-type"] = underline === 2 || underline === 4 ? "double" : underline ? "single" : "none";
        text["style:text-underline-width"] = "auto";
        text["style:text-underline-color"] = "font-color";
        text["style:text-underline-mode"] = "continuous";
        if (extended && low) text["gnm:text-underline-placement"] = "low";
      }
      if (f.StrikeThrough !== undefined) text["style:text-line-through-style"] = Number(f.StrikeThrough) ? "solid" : "none";
      if (f.Script !== undefined) text["style:text-position"] = Number(f.Script) < 0 ? "sub 80%" : Number(f.Script) > 0 ? "super 80%" : "0% 100%";
    }
    const borders = odfChildren(odfChildren(node).find(n => odfObject(n)?.name === "StyleBorder"));
    const sides: Readonly<Record<string,string>> = { Top: "top", Bottom: "bottom", Left: "left", Right: "right" };
    const lines = ["none", "solid", "solid", "dashed", "dotted", "solid", "double", "solid", "dashed", "dash-dot", "dash-dot", "dash-dot-dot", "dash-dot-dot"];
    for (const border of borders) {
      xml.charge(); const b = odfAttributes(border), side = sides[String(odfObject(border)?.name)];
      if (side) p["fo:border-" + side] = `${[0,1,2,1,1,3,1,0.5,2,1,2,1,2][Number(b.Style)] ?? 1}pt ${lines[Number(b.Style)] ?? "solid"} ${color(b.Color) ?? "#000000"}`;
    }
    await append(number.xml, e("style:style", { "style:name": name, "style:family": "table-cell", "style:data-style-name": number.xml ? "N" + name : undefined },
      e("style:table-cell-properties", p) + e("style:paragraph-properties", paragraph) + e("style:text-properties", text)));
    return { name, kind: number.kind };
  }
  return { register, reserve, styles, render, dispose };
}

export function odfPrintProperties(records: readonly ImportedValue[], xml: ReturnType<typeof createOdfXml>, extended: boolean) {
  const properties: Record<string,string|number|undefined> = { "style:print": "charts drawings objects" };
  let paper: readonly [number, number] | undefined;
  for (const source of records) for (const n of odfChildren(source)) {
    xml.charge(); const v = odfObject(n), a = odfAttributes(n);
    if (v?.name === "orientation" && typeof v.text === "string") properties["style:print-orientation"] = v.text;
    if (v?.name === "paper") {
      const sizes: Readonly<Record<string, readonly [number, number]>> = {
        iso_a4: [210 * 72 / 25.4, 297 * 72 / 25.4],
        iso_a3: [297 * 72 / 25.4, 420 * 72 / 25.4], na_letter: [612, 792]
      };
      const width = Number(a.width), height = Number(a.height);
      paper = Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0
        ? [width, height] : typeof v.text === "string" ? sizes[v.text] : undefined;
    }
    if (v?.name === "Margins") for (const margin of odfChildren(n)) {
      const side = odfObject(margin)?.name, a = odfAttributes(margin);
      // Keep implicit Calc defaults implicit so read/write cycles reuse page styles.
      if (typeof side === "string" && ["top", "bottom", "left", "right"].includes(side) && a.Points && Number(a.Points) !== 2 * 72 / 2.54)
        properties["fo:margin-" + side] = a.Points + "pt";
    }
    if (v?.name === "Scale") {
      if (a.type === "fit") {
        if (extended) { if (Number(a.cols) > 0) properties["gnm:scale-to-X"] = a.cols; if (Number(a.rows) > 0) properties["gnm:scale-to-Y"] = a.rows; }
        else if (Number(a.cols) > 0 && Number(a.rows) > 0) properties["style:scale-to-pages"] = Number(a.cols) * Number(a.rows);
      } else if (a.percentage) properties["style:scale-to"] = a.percentage + "%";
    }
  }
  if (paper) {
    const [width, height] = properties["style:print-orientation"] === "landscape" ? [paper[1], paper[0]] : paper;
    properties["fo:page-width"] = width + "pt";
    properties["fo:page-height"] = height + "pt";
  }
  return properties;
}

export function odfPrintHeaders(records: readonly ImportedValue[], xml: ReturnType<typeof createOdfXml>) {
  const headers = new Map<string, string>();
  for (const source of records) for (const node of odfChildren(source)) {
    xml.charge(); const name = odfObject(node)?.name;
    if (name !== "Header" && name !== "Footer") continue;
    const attributes = odfAttributes(node);
    let regions = "";
    for (const [section, region] of [["Left", "left"], ["Middle", "center"], ["Right", "right"]] as const) {
      const value = attributes[section];
      if (value) regions += xml.element("style:region-" + region, {}, xml.element("text:p", {}, xml.text(value)));
    }
    headers.set(name, regions ? xml.element("style:" + name.toLowerCase(), {}, regions) : "");
  }
  return (headers.get("Header") ?? "") + (headers.get("Footer") ?? "");
}
