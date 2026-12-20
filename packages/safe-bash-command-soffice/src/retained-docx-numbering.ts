import { docxRunBorder, type DocxRunBorder } from "./docx-run-border.js";
import { docxNoteHighlight } from "./docx-highlight.js";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import type { SofficeSnapshot } from "./retained-input.js";
import { retainXmlText } from "./retained-xml-text.js";
import type { XmlRange } from "@poe-code/office-xml";
import { docxRunSize, docxRunSpacing } from "./docx-run-size.js";
import { docxRunColor } from "./docx-color.js";
import { docxRunUnderline, docxRunUnderlineColor } from "./docx-underline.js";
import { docxRunStrike } from "./docx-strike.js";

export function formatCounter(number: number, format: string): string {
  if (!Number.isSafeInteger(number) || number <= 0) return String(number);
  let marker = "";
  if (format === "upperLetter" || format === "lowerLetter") {
    while (number > 0) {
      number--;
      marker = String.fromCharCode(65 + number % 26) + marker;
      number = Math.floor(number / 26);
    }
  } else if (format === "upperRoman" || format === "lowerRoman") {
    for (const [value, numeral] of [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]] as const) {
      const count = Math.floor(number / value);
      // LibreOffice repeats M past 3999. Bound the label to one retained text
      // chunk, as for note letters, before allocating an authored expansion.
      if (marker.length + count * numeral.length > 16384) throw new Error("Roman list number exceeds supported range");
      marker += numeral.repeat(count);
      number %= value;
    }
  } else return String(number);
  return format === "lowerLetter" || format === "lowerRoman" ? marker.toLowerCase() : marker;
}

/** LibreOffice DOCX list and note letters repeat: Z, AA, BB, ... ZZ, AAA. */
export function formatDocxCounter(number: number, format: string): string {
  if (!Number.isSafeInteger(number) || number <= 0 || format !== "upperLetter" && format !== "lowerLetter") return formatCounter(number, format);
  const length = Math.ceil(number / 26);
  // Bound the expanded label before allocating it from an authored start.
  if (length > 16384) throw new Error("DOCX letter label exceeds supported size");
  return String.fromCharCode((format === "upperLetter" ? 65 : 97) + (number - 1) % 26).repeat(length);
}

/** Numbering definitions and per-list counters stay in caller-owned storage. */
export class DocxNumbering {
  private readonly abstracts: SpanMap;
  private readonly instances: SpanMap;
  private readonly counters: IntegerTable;
  private readonly appliedOverrides: IntegerTable;
  private readonly styles: SpanMap;
  private styleCount = 0;
  private defaultStyle?: SofficeSnapshot;
  constructor(private readonly xml: OfficeXml, private readonly storage: PagedStorage, private readonly signal: AbortSignal, private readonly styleXml?: OfficeXml) {
    this.styles = new SpanMap(storage, signal);
    this.abstracts = new SpanMap(storage, signal);
    this.instances = new SpanMap(storage, signal);
    this.counters = new IntegerTable(storage);
    this.appliedOverrides = new IntegerTable(storage);
  }
  private async key(owner: OfficeXml, range: XmlRange): Promise<SofficeSnapshot> {
    const position = this.storage.allocate(0); let size = 0;
    for await (const bytes of owner.xml.read(range)) { this.signal.throwIfAborted(); await this.storage.append(bytes); size += bytes.length; }
    return { position, size };
  }
  private async value(owner: OfficeXml, range?: XmlRange): Promise<string> {
    if (!range || range.length > 4096) return "";
    const span = await retainXmlText(this.storage, owner.xml.read(range), this.signal, false);
    return new TextDecoder().decode(await this.storage.read(span.position, span.size));
  }
  private async property(owner: OfficeXml, element: OfficeElement, name: string): Promise<XmlRange | undefined> {
    for await (const child of owner.elements(element.open + 1, element.end, [name], true, true)) return owner.attribute(child, "val");
  }
  private async child(owner: OfficeXml, element: OfficeElement, name: string): Promise<OfficeElement | undefined> {
    for await (const child of owner.elements(element.open + 1, element.end, [name], true)) return child;
  }
  async retain(): Promise<void> {
    if (this.styleXml) for await (const style of this.styleXml.elements(0, this.styleXml.count, ["style"])) {
      if (await this.value(this.styleXml, await this.styleXml.attribute(style, "type")) !== "paragraph") continue;
      const id = await this.styleXml.attribute(style, "styleId");
      if (!id) continue;
      const span = { position: style.first, size: style.end - style.first + 1 };
      await this.styles.set(await this.key(this.styleXml, id), span);
      this.styleCount++;
      if (["1", "true", "on"].includes(await this.value(this.styleXml, await this.styleXml.attribute(style, "default")))) this.defaultStyle = span;
    }
    for await (const element of this.xml.elements(0, this.xml.count, ["abstractNum", "num"])) {
      const abstract = await this.xml.name(element.name) === "abstractNum";
      const id = await this.xml.attribute(element, abstract ? "abstractNumId" : "numId");
      if (id) await (abstract ? this.abstracts : this.instances).set(await this.key(this.xml, id), { position: element.first, size: element.end - element.first + 1 });
    }
  }
  async resolve(owner: OfficeXml, paragraph: OfficeElement) {
    let id: SofficeSnapshot | undefined, levelValue: string | undefined;
    const inherit = async (source: OfficeXml, element: OfficeElement) => {
      const paragraphProperties = await this.child(source, element, "pPr");
      const properties = paragraphProperties && await this.child(source, paragraphProperties, "numPr");
      if (!properties) return;
      const numId = await this.property(source, properties, "numId");
      if (!id && numId) id = await this.key(source, numId);
      const level = await this.property(source, properties, "ilvl");
      if (levelValue === undefined && level) levelValue = await this.value(source, level);
    };
    await inherit(owner, paragraph);
    const paragraphProperties = await this.child(owner, paragraph, "pPr");
    const selector = paragraphProperties && await this.property(owner, paragraphProperties, "pStyle");
    let style = selector ? await this.styles.get(await this.key(owner, selector)) : this.defaultStyle;
    for (let visited = 0; style && this.styleXml; visited++) {
      this.signal.throwIfAborted();
      if (visited >= this.styleCount) throw new Error("Invalid DOCX style inheritance cycle");
      const span = style;
      style = undefined;
      for await (const element of this.styleXml.elements(span.position, span.position + span.size, ["style"])) {
        await inherit(this.styleXml, element);
        const parent = await this.property(this.styleXml, element, "basedOn");
        if (parent) style = await this.styles.get(await this.key(this.styleXml, parent));
      }
    }
    if (!id || id.size === 1 && (await this.storage.read(id.position, 1))[0] === 48) return;
    const instance = await this.instances.get(id);
    if (!instance) return;
    const level = Number(levelValue || "0");
    if (!Number.isInteger(level) || level < 0 || level > 8) return;
    let abstractId: XmlRange | undefined;
    // Word supports nine levels; retain only their spans, never the full definitions.
    const definitions: (OfficeElement | undefined)[] = new Array(9);
    const starts: (string | undefined)[] = new Array(9);
    for await (const num of this.xml.elements(instance.position, instance.position + instance.size, ["num"])) {
      abstractId = await this.property(this.xml, num, "abstractNumId");
      for await (const child of this.xml.elements(num.open + 1, num.end, ["lvlOverride"])) {
        const index = Number(await this.value(this.xml, await this.xml.attribute(child, "ilvl")));
        if (!Number.isInteger(index) || index < 0 || index > 8) continue;
        const start = await this.property(this.xml, child, "startOverride");
        if (start) starts[index] = await this.value(this.xml, start);
        for await (const definition of this.xml.elements(child.open + 1, child.end, ["lvl"])) definitions[index] = definition;
      }
    }
    let abstractDefinition: OfficeElement | undefined;
    const abstract = abstractId && await this.abstracts.get(await this.key(this.xml, abstractId));
    if (abstract) for await (const candidate of this.xml.elements(abstract.position, abstract.position + abstract.size, ["lvl"])) {
      const index = Number(await this.value(this.xml, await this.xml.attribute(candidate, "ilvl")));
      if (index === level) abstractDefinition = candidate;
      if (Number.isInteger(index) && index >= 0 && index <= 8) definitions[index] ??= candidate;
    }
    const definition = definitions[level];
    if (!definition) return;
    return {id: (abstract ?? instance).position, instance, level, definitions, starts, definition, abstractDefinition, xml: this.xml};
  }
  async next(owner: OfficeXml, paragraph: OfficeElement, pdf = false): Promise<{ id: number; level: number; ordered: boolean; number: number; initialStarts: number[]; levelFormats: string[]; isLegal: boolean | undefined; format: string; template: string; marker: string; border: DocxRunBorder | false | undefined; emphasis: number | undefined; imprint: boolean | undefined; emboss: boolean | undefined; shadow: boolean | undefined; outline: boolean | undefined; verticalAlign: string | undefined; autoKerning: boolean | undefined; characterSpacing: number | undefined; caps: boolean | undefined; smallCaps: boolean | undefined; turkishCase: boolean | undefined; strike: boolean | undefined; doubleStrike: boolean | undefined; underline: number; underlineColor: string | undefined; highlight: string | false | undefined; shading: string | false | undefined; italic: boolean | undefined; color: string | undefined; suffix: string; size: number | undefined; bold: boolean | undefined; alignment: string } | undefined> {
    const resolved = await this.resolve(owner, paragraph);
    if (!resolved) return;
    const {id, instance, level, definitions, starts, definition} = resolved;
    const format = await this.value(this.xml, await this.property(this.xml, definition, "numFmt"));
    const template = await this.value(this.xml, await this.property(this.xml, definition, "lvlText"));
    const legal = await this.child(this.xml, definition, "isLgl");
    const isLegal = legal && ["", "1", "true", "on"].includes(await this.value(this.xml, await this.xml.attribute(legal, "val")));
    const initialStarts: number[] = [], levelFormats: string[] = [];
    for (let index = 0; index <= level; index++) {
      const ancestor = definitions[index];
      const start = Number(starts[index] ?? (ancestor && await this.value(this.xml, await this.property(this.xml, ancestor, "start")) || "0"));
      if (!Number.isSafeInteger(start)) return;
      initialStarts.push(start);
      levelFormats.push(index === level ? format : ancestor ? await this.value(this.xml, await this.property(this.xml, ancestor, "numFmt")) : "");
    }
    const start = initialStarts[level]!;
    // Instances share their abstract list's stream; identical definitions with
    // different identities remain separate. Missing abstracts keep the instance.
    const key = BigInt(id * 2), previous = await this.counters.get(key);
    const counts: (number | null)[] = previous === undefined ? [] : JSON.parse(new TextDecoder().decode(await this.storage.read(Number(previous), Number(await this.counters.get(key + 1n)))));
    const restart = starts[level] !== undefined && await this.appliedOverrides.get(BigInt(instance.position)) === undefined;
    counts[level] = restart || counts[level] == null ? start : counts[level]! + 1;
    // Writer applies an explicit startOverride only once per numId.
    if (restart) await this.appliedOverrides.set(BigInt(instance.position), 1n);
    counts.length = level + 1;
    // Skipped ancestors already count at their start; a later explicit item advances them.
    for (let index = 0; index < level; index++) counts[index] ??= initialStarts[index]!;
    const bytes = new TextEncoder().encode(JSON.stringify(counts)), position = this.storage.allocate(0);
    await this.storage.append(bytes);
    await this.counters.set(key, BigInt(position)); await this.counters.set(key + 1n, BigInt(bytes.length));
    const ordered = format !== "bullet" && format !== "none";
    let marker = template || (ordered ? `%${level + 1}.` : "•");
    if (ordered) for (let index = 0; index <= 8; index++) {
      const placeholder = `%${index + 1}`;
      if (!marker.includes(placeholder)) continue;
      this.signal.throwIfAborted();
      const referenced = definitions[index];
      const referencedFormat = isLegal ? "decimal" : referenced ? await this.value(this.xml, await this.property(this.xml, referenced, "numFmt")) : "";
      const referencedStart = counts[index] ?? Number(starts[index] ?? (referenced && await this.value(this.xml, await this.property(this.xml, referenced, "start")) || "0"));
      marker = marker.replaceAll(placeholder, formatDocxCounter(referencedStart, referencedFormat));
    }
    if (format === "none") marker = "";
    const properties = await this.child(this.xml, definition, "rPr");
    const kern = properties && await this.child(this.xml, properties, "kern");
    const kernValue = kern && await this.value(this.xml, await this.xml.attribute(kern, "val"));
    const threshold = kernValue === undefined ? undefined : Number(kernValue);
    if (kern && (!kernValue?.trim() || !Number.isInteger(threshold) || threshold! < 0)) throw new Error("Invalid DOCX kerning threshold");
    const verticalAlign = properties && await this.property(this.xml, properties, "vertAlign");
    const shadow = properties && await this.child(this.xml, properties, "shadow");
    const emphasis = properties && await this.child(this.xml, properties, "em");
    const emboss = properties && await this.child(this.xml, properties, "emboss");
    const outline = properties && await this.child(this.xml, properties, "outline");
    const smallCaps = properties && await this.child(this.xml, properties, "smallCaps");
    const caps = properties && await this.child(this.xml, properties, "caps");
    const language = properties && await this.child(this.xml, properties, "lang");
    const abstractProperties = await this.child(this.xml, resolved.abstractDefinition ?? definition, "rPr");
    let underline = properties && await this.child(this.xml, properties, "u");
    const abstractUnderline = abstractProperties && await this.child(this.xml, abstractProperties, "u");
    let underlineValue = underline && await this.xml.attribute(underline, "val");
    const abstractUnderlineValue = abstractUnderline && await this.xml.attribute(abstractUnderline, "val");
    // Only the recorded single/none underline follows the abstract character style.
    if ([undefined, "none", "single"].includes(underlineValue ? await this.value(this.xml, underlineValue) : undefined)
      && [undefined, "none", "single"].includes(abstractUnderlineValue ? await this.value(this.xml, abstractUnderlineValue) : undefined)) {
      underline = abstractUnderline; underlineValue = abstractUnderlineValue;
    }
    const highlight = properties && await this.child(this.xml, properties, "highlight");
    const shading = properties && await this.child(this.xml, properties, "shd");
    const shadingKind = shading && await this.value(this.xml, await this.xml.attribute(shading, "val"));
    const shadingFill = shading && await this.value(this.xml, await this.xml.attribute(shading, "fill"));
    const underlineKind = underline ? docxRunUnderline(underlineValue ? await this.value(this.xml, underlineValue) : undefined) : 0;
    const underlinePaint = underline && underlineKind ? await this.xml.attribute(underline, "color") : undefined;
    const underlineColor = underline && underlineKind ? docxRunUnderlineColor(underlinePaint ? await this.value(this.xml, underlinePaint) : undefined,
      !!(await this.xml.attribute(underline, "themeColor") || await this.xml.attribute(underline, "themeTint") || await this.xml.attribute(underline, "themeShade")), pdf) : undefined;
    const strike = properties && await this.child(this.xml, properties, "strike");
    const strikeValue = strike && await this.xml.attribute(strike, "val");
    const doubleStrike = properties && await this.child(this.xml, properties, "dstrike");
    const doubleStrikeValue = doubleStrike && await this.xml.attribute(doubleStrike, "val");
    const italic = properties && await this.child(this.xml, properties, "i");
    const imprint = properties && await this.child(this.xml, properties, "imprint");
    const size = properties && await this.property(this.xml, properties, "sz");
    // Writer's label character style comes from the abstract level, even with a level override.
    const spacing = abstractProperties && await this.property(this.xml, abstractProperties, "spacing");
    const paint = properties && await this.child(this.xml, properties, "color");
    const color = paint ? docxRunColor(await this.value(this.xml, await this.xml.attribute(paint, "val")),
      !!(await this.xml.attribute(paint, "themeColor") || await this.xml.attribute(paint, "themeTint") || await this.xml.attribute(paint, "themeShade"))) : undefined;
    const border = properties && await this.child(this.xml, properties, "bdr");
    const borderValues = [];
    if (border) for (const name of ["val", "sz", "color", "space"]) {
      const value = await this.xml.attribute(border, name);
      borderValues.push(value ? await this.value(this.xml, value) : undefined);
    }
    const bold = properties && await this.child(this.xml, properties, "b");
    const suffix = await this.value(this.xml, await this.property(this.xml, definition, "suff"));
    const alignment = await this.value(this.xml, await this.property(this.xml, definition, "lvlJc"));
    return { id, level, ordered, number: counts[level]!, initialStarts, levelFormats, isLegal, format, template: template || `%${level + 1}.`, marker, alignment, strike: strike ? docxRunStrike("strike", strikeValue ? await this.value(this.xml, strikeValue) : undefined) === true : undefined, italic: italic ? ["", "1", "true", "on"].includes(await this.value(this.xml, await this.xml.attribute(italic, "val"))) : undefined, color, suffix: suffix === "nothing" ? "" : suffix === "space" ? " " : "\t",
      border: border ? docxRunBorder(borderValues[0], borderValues[1], borderValues[2], borderValues[3]) ?? false : undefined,
      shading: shading ? (!shadingKind || shadingKind === "clear") && shadingFill && shadingFill !== "auto" ? docxRunColor(shadingFill, false) : false : undefined,
      highlight: highlight ? docxNoteHighlight(await this.value(this.xml, await this.xml.attribute(highlight, "val"))) ?? false : undefined,
      doubleStrike: doubleStrike ? docxRunStrike("dstrike", doubleStrikeValue ? await this.value(this.xml, doubleStrikeValue) : undefined) === "double" : undefined,
      underline: underlineKind, underlineColor, autoKerning: threshold === undefined ? undefined : threshold !== 0,
      shadow: shadow ? ["", "1", "true", "on"].includes(await this.value(this.xml, await this.xml.attribute(shadow, "val"))) : undefined,
      emphasis: emphasis ? Math.max(0, ["none", "dot", "circle", "comma", "underDot"].indexOf(await this.value(this.xml, await this.xml.attribute(emphasis, "val")))) : undefined,
      emboss: emboss ? ["", "1", "true", "on"].includes(await this.value(this.xml, await this.xml.attribute(emboss, "val"))) : undefined,
      outline: outline ? ["", "1", "true", "on"].includes(await this.value(this.xml, await this.xml.attribute(outline, "val"))) : undefined,
      verticalAlign: verticalAlign ? await this.value(this.xml, verticalAlign) : undefined,
      imprint: imprint ? ["", "1", "true", "on"].includes(await this.value(this.xml, await this.xml.attribute(imprint, "val"))) : undefined,
      smallCaps: smallCaps ? ["", "1", "true", "on"].includes(await this.value(this.xml, await this.xml.attribute(smallCaps, "val"))) : undefined,
      caps: caps ? ["", "1", "true", "on"].includes(await this.value(this.xml, await this.xml.attribute(caps, "val"))) : undefined,
      turkishCase: language ? (await this.value(this.xml, await this.xml.attribute(language, "val"))).toLowerCase().split("-")[0] === "tr" : undefined,
      characterSpacing: spacing ? docxRunSpacing(await this.value(this.xml, spacing)) : undefined,
      size: size ? docxRunSize(await this.value(this.xml, size)) : undefined,
      bold: bold ? !["0", "false", "off"].includes(await this.value(this.xml, await this.xml.attribute(bold, "val"))) : undefined };
  }
}
