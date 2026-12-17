import type {RangeSource} from "@poe-code/spreadsheet-engine/contracts";
import {yieldTurn} from "safe-bash-contracts/yield";
import {escapeHtmlText} from "./html-escape.js";

type Read = (stream: RangeSource, offset: number, length: number) => Promise<DataView>;
type Properties = Map<string, string>;

/** MS-DOC style sheets, formatting pages and SPRMs; all reads are bounded. */
export class Word97Formatting {
  private readonly styles: {position: number; size: number}[] = [];
  private readonly fonts: string[] = [];
  private styleBase = 10;
  private readonly pages = new Map<number, DataView>();
  constructor(private readonly word: RangeSource, private readonly table: RangeSource,
    private readonly read: Read, private readonly signal: AbortSignal) {}

  private invalid(): never {throw new Error("Unsupported binary Word input: invalid or unsupported Word97 formatting");}
  private async pair(index: number) {
    const pair = await this.read(this.word, 154 + index * 8, 8);
    const position = pair.getUint32(0, true), size = pair.getUint32(4, true);
    if (position > this.table.size - size) this.invalid();
    return {position, size};
  }
  async initialize() {
    const styles = await this.pair(1);
    if (styles.size) {
      const header = await this.read(this.table, styles.position, 6), size = header.getUint16(0, true), count = header.getUint16(2, true);
      this.styleBase = header.getUint16(4, true);
      if (size < 4 || count > 4095 || this.styleBase < 10) this.invalid();
      let at = styles.position + 2 + size;
      for (let index = 0; index < count; index++) {
        await yieldTurn(this.signal);
        if (at > styles.position + styles.size - 2) this.invalid();
        const size = (await this.read(this.table, at, 2)).getUint16(0, true);
        at += 2;
        if (at > styles.position + styles.size - size || size > 4096) this.invalid();
        this.styles.push({position: at, size}); at += size;
      }
    }
    const fonts = await this.pair(15);
    if (fonts.size) {
      const header = await this.read(this.table, fonts.position, 4), count = header.getUint16(0, true);
      if (count > 32767 || header.getUint16(2, true)) this.invalid();
      let at = fonts.position + 4;
      for (let index = 0; index < count; index++) {
        await yieldTurn(this.signal);
        const size = (await this.read(this.table, at, 1)).getUint8(0) + 1;
        if (size < 42 || at > fonts.position + fonts.size - size) this.invalid();
        const bytes = await this.read(this.table, at, size);
        let name = "", end = 40;
        for (; end < size - 1; end += 2) {
          const character = bytes.getUint16(end, true);
          if (!character) break;
          name += String.fromCharCode(character);
        }
        if (end >= size - 1) this.invalid();
        this.fonts.push(name); at += size;
      }
    }
  }
  private properties(bytes: DataView, result: Properties, inherited = result): void {
    for (let at = 0; at < bytes.byteLength;) {
      if (at > bytes.byteLength - 2) this.invalid();
      const code = bytes.getUint16(at, true), kind = code >>> 13;
      at += 2;
      let size = [1, 1, 2, 4, 2, 2, 0, 3][kind]!;
      if (kind === 6) {
        if (at >= bytes.byteLength) this.invalid();
        size = bytes.getUint8(at++);
      }
      if (at > bytes.byteLength - size) this.invalid();
      const byte = size ? bytes.getUint8(at) : 0;
      const toggle = (name: string) => {
        if (![0, 1, 128, 129].includes(byte)) this.invalid();
        result.set(name, String(byte === 128 ? +(inherited.get(name) === "1") : byte === 129 ? +(inherited.get(name) !== "1") : byte));
      };
      const toggles: Record<number, string> = {0x0835: "b", 0x0836: "i", 0x0837: "strike", 0x083a: "smallCaps", 0x083b: "caps", 0x083c: "vanish"};
      if (toggles[code]) toggle(toggles[code]);
      else if (code === 0x4a43) result.set("sz", String(bytes.getUint16(at, true)));
      else if (code === 0x4a4f || code === 0x4a50 || code === 0x4a51) {
        const font = this.fonts[bytes.getUint16(at, true)];
        if (font === undefined) this.invalid();
        result.set(code === 0x4a50 ? "fontAsian" : code === 0x4a51 ? "fontHigh" : "font", font);
      } else if (code === 0x2a42) {
        const color = ["auto", "000000", "0000FF", "00FFFF", "00FF00", "FF00FF", "FF0000", "FFFF00", "FFFFFF", "000080", "008080", "008000", "800080", "800000", "808000", "808080", "C0C0C0"][byte];
        if (!color) this.invalid();
        result.set("color", color);
      } else if (code === 0x6870) {
        result.set("color", [0, 1, 2].map(i => bytes.getUint8(at + i).toString(16).padStart(2, "0")).join("").toUpperCase());
      } else if (code === 0x2a3e) {
        const underline = ["none", "single", "words", "double", "dotted", undefined, "thick", "dash", undefined, "dotDash", "dotDotDash", "wave"][byte];
        if (!underline) this.invalid(); result.set("u", underline);
      } else if (code === 0x2a48) {
        const align = ["baseline", "superscript", "subscript"][byte];
        if (!align) this.invalid(); result.set("vertAlign", align);
      } else if (code === 0x2403 || code === 0x2461) {
        const align = ["left", "center", "right", "both", "distribute"][byte];
        if (!align) this.invalid(); result.set("jc", align);
      } else if (code === 0x840e || code === 0x845e) result.set("left", String(bytes.getInt16(at, true)));
      else if (code === 0x840f || code === 0x845d) result.set("right", String(bytes.getInt16(at, true)));
      else if (code === 0x8411 || code === 0x8460) result.set("firstLine", String(bytes.getInt16(at, true)));
      else if (code === 0x6412) {
        const line = bytes.getInt16(at, true), multiple = bytes.getUint16(at + 2, true);
        if (multiple > 1) this.invalid();
        result.set("line", String(Math.abs(line)));
        result.set("lineRule", multiple ? "auto" : line < 0 ? "exact" : "atLeast");
      }
      else if (code === 0xa413 || code === 0xa414) result.set(code === 0xa413 ? "before" : "after", String(bytes.getUint16(at, true)));
      else if (code === 0x2405 || code === 0x2406 || code === 0x2407) result.set(code === 0x2405 ? "keepNext" : code === 0x2406 ? "keepLines" : "pageBreakBefore", String(byte));
      else if (code === 0x460b && bytes.getUint16(at, true) || code === 0x2416 && byte || code === 0x6646 && bytes.getUint32(at, true)) this.invalid(); // Lists and tables need their own import model.
      else if (code === 0x4a30) result.set("characterStyle", String(bytes.getUint16(at, true)));
      at += size;
    }
  }
  private async style(index: number, paragraph: Properties, character: Properties, seen = new Set<number>()): Promise<void> {
    if (index === 4095) return;
    const entry = this.styles[index];
    if (!entry || !entry.size) {if (index) this.invalid(); return;}
    if (seen.has(index) || seen.size >= 32) this.invalid();
    seen.add(index);
    const bytes = await this.read(this.table, entry.position, entry.size);
    if (entry.size < this.styleBase + 2) this.invalid();
    const base = bytes.getUint16(2, true) >>> 4, kind = bytes.getUint16(2, true) & 15, count = bytes.getUint16(4, true) & 15;
    await this.style(base, paragraph, character, seen);
    let at = this.styleBase + 2 + (bytes.getUint16(this.styleBase, true) + 1) * 2;
    for (let index = 0; index < count; index++) {
      if (at & 1) at++;
      if (at > entry.size - 2) this.invalid();
      const size = bytes.getUint16(at, true); at += 2;
      if (at > entry.size - size) this.invalid();
      const skip = kind === 1 && index === 0 ? 2 : 0;
      if (size < skip) this.invalid();
      this.properties(new DataView(bytes.buffer, bytes.byteOffset + at + skip, size - skip), skip ? paragraph : character);
      at += size;
    }
  }
  private async run(fc: number, paragraph: boolean) {
    const index = paragraph ? 13 : 12, entry = await this.pair(index);
    if (!entry.size) return {end: this.word.size, properties: new DataView(new ArrayBuffer(0))};
    if (entry.size < 12 || (entry.size - 4) % 8) this.invalid();
    const count = (entry.size - 4) / 8;
    let low = 0, high = count;
    while (low < high) {
      const mid = Math.floor((low + high) / 2), next = (await this.read(this.table, entry.position + (mid + 1) * 4, 4)).getUint32(0, true);
      if (fc < next) high = mid; else low = mid + 1;
    }
    if (low === count) return {end: this.word.size, properties: new DataView(new ArrayBuffer(0))};
    const bounds = await this.read(this.table, entry.position + low * 4, 8);
    if (fc < bounds.getUint32(0, true)) this.invalid();
    const page = (await this.read(this.table, entry.position + (count + 1) * 4 + low * 4, 4)).getUint32(0, true);
    let bytes = this.pages.get(index);
    if (!bytes || bytes.getUint32(0, true) > fc || bytes.getUint32(bytes.getUint8(511) * 4, true) <= fc) {
      bytes = await this.read(this.word, page * 512, 512); this.pages.set(index, bytes);
    }
    const runs = bytes.getUint8(511), stride = paragraph ? 13 : 1, header = (runs + 1) * 4;
    if (!runs || header + runs * stride > 511) this.invalid();
    for (let i = 0; i < runs; i++) {
      const start = bytes.getUint32(i * 4, true), end = bytes.getUint32((i + 1) * 4, true);
      if (end <= start) this.invalid();
      if (fc < start || fc >= end) continue;
      let at = bytes.getUint8(header + i * stride) * 2;
      if (!at) return {end, properties: new DataView(new ArrayBuffer(0))};
      if (at < header + runs * stride || at >= 511) this.invalid();
      let size = bytes.getUint8(at++);
      if (paragraph) {
        if (!size) {if (at >= 511) this.invalid(); size = bytes.getUint8(at++) * 2;}
        else size = size * 2 - 1;
      }
      if (size > 511 - at) this.invalid();
      return {end, properties: new DataView(bytes.buffer, bytes.byteOffset + at, size)};
    }
    return this.invalid();
  }
  async paragraph(fc: number) {
    const run = await this.run(fc, true), paragraph: Properties = new Map(), character: Properties = new Map();
    if (run.properties.byteLength) {
      if (run.properties.byteLength < 2) this.invalid();
      await this.style(run.properties.getUint16(0, true), paragraph, character);
      this.properties(new DataView(run.properties.buffer, run.properties.byteOffset + 2, run.properties.byteLength - 2), paragraph);
    } else await this.style(0, paragraph, character);
    let xml = "";
    const indents = ["left", "right", "firstLine"], spacing = ["before", "after", "line", "lineRule"];
    for (const keys of [indents, spacing]) {
      const attributes = keys.filter(key => paragraph.has(key)).map(key => {
        const value = paragraph.get(key)!;
        return ` w:${key === "firstLine" && Number(value) < 0 ? "hanging" : key}="${key === "firstLine" ? Math.abs(Number(value)) : value}"`;
      }).join("");
      if (attributes) xml += `<w:${keys === indents ? "ind" : "spacing"}${attributes}/>`;
    }
    for (const [key, value] of paragraph) if (![...indents, ...spacing].includes(key)) xml += `<w:${key} w:val="${value}"/>`;
    return {xml, character};
  }
  async character(fc: number, inherited: Properties) {
    const run = await this.run(fc, false), properties = new Map(inherited);
    const direct: Properties = new Map();
    this.properties(run.properties, direct, inherited);
    const style = direct.get("characterStyle");
    if (style !== undefined) await this.style(Number(style), new Map(), properties);
    this.properties(run.properties, properties, new Map(properties));
    properties.delete("characterStyle");
    let xml = "";
    const font = properties.get("font"), high = properties.get("fontHigh"), asian = properties.get("fontAsian");
    if (font || high || asian) xml += `<w:rFonts${font ? ` w:ascii="${escapeHtmlText(font)}"` : ""}${high || font ? ` w:hAnsi="${escapeHtmlText(high ?? font!)}"` : ""}${asian ? ` w:eastAsia="${escapeHtmlText(asian)}"` : ""}/>`;
    for (const [key, value] of properties) if (!key.startsWith("font")) xml += `<w:${key} w:val="${escapeHtmlText(value)}"/>`;
    return {end: run.end, xml};
  }
}
