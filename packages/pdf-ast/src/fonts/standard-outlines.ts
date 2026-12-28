import { PdfFontAllocation, type PdfFontAllocationOptions } from "./memory.js";
import { createCffGlyphRenderer } from "./cff.js";
import type { PdfPathSegment } from "../ast.js";
import { CFFParser, Stream, getGlyphsUnicode, getDingbatsGlyphsUnicode, getEncoding, SymbolSetEncoding, ZapfDingbatsEncoding } from "../vendor/pdfjs-fonts.mjs";
import { decodeFlate } from "../cos/filters.js";
import { parseTrueTypeFont, type ParsedTrueTypeFont } from "./truetype.js";
import { CJK_FONT_BLOCKS } from "@poe-code/document-fonts/cjk-blocks";
import { STANDARD_FONT_CFF_BASE64 } from "./standard-font-data.js";
import { normalizeStandard14FontName, type Standard14FontName } from "./standard14.js";

export interface StandardFontOutlines {
  readonly encoding: readonly string[];
  readonly defaultUnicode: ReadonlyMap<number, string>;
  getAdvanceWidth1000(codePoint: number): number | undefined;
  getGlyphOutline(codePoint: number, vertical?: boolean): PdfPathSegment[];
}

const fontCache = new Map<Standard14FontName, StandardFontOutlines>();
let cachedGlyphsUnicodeMap: Record<string, number> | undefined;
let cachedDingbatsUnicodeMap: Record<string, number> | undefined;
let fontCacheEvictScheduled = false;

function scheduleFontCacheEviction(): void {
  if (fontCacheEvictScheduled) return;
  fontCacheEvictScheduled = true;
  queueMicrotask(() => {
    fontCacheEvictScheduled = false;
    fontCache.clear();
    cachedGlyphsUnicodeMap = undefined;
    cachedDingbatsUnicodeMap = undefined;
  });
}

export function getStandardFontOutlines(name: string, options: Pick<PdfFontAllocationOptions, "onAllocation"> = {}): StandardFontOutlines {
  const standardName = normalizeStandard14FontName(name);
  if (!options.onAllocation) scheduleFontCacheEviction();
  const cached = options.onAllocation ? undefined : fontCache.get(standardName);
  if (cached) return cached;
  const allocation = new PdfFontAllocation(options);
  const allocationOptions = { onAllocation: (bytes: number) => allocation.admit(bytes) };
  // Encoding is needed for text extraction; the CFF program is only needed
  // when painting or measuring substitute outlines. Admit each to this owner.
  allocation.admit(1024 * 1024 + 256 * 128);
  const unicodeByName = standardName === "ZapfDingbats" ? (cachedDingbatsUnicodeMap ??= getDingbatsGlyphsUnicode()) : (cachedGlyphsUnicodeMap ??= getGlyphsUnicode());
  function loadOutlines() {
    allocation.admit(1024 + STANDARD_FONT_CFF_BASE64[standardName].length * 3);
    const binary = atob(STANDARD_FONT_CFF_BASE64[standardName]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const cff = new CFFParser(new Stream(bytes), {}, false, allocationOptions.onAllocation).parse();
    allocation.admit(cff.charset.charset.length * 512);
    const glyphIds = new Map<number, number>();
    const aliases = new Map<number, number>();
    cff.charset.charset.forEach((glyphName, gid) => {
      const cp = typeof glyphName === "string" ? unicodeByName[glyphName] : undefined;
      if (cp !== undefined) {
        glyphIds.set(cp, gid);
        const normalized = String.fromCodePoint(cp).normalize("NFKC");
        if ([...normalized].length === 1) aliases.set(normalized.codePointAt(0)!, gid);
        // Adobe names use the mathematical increment character for Greek Delta.
        if (glyphName === "Delta") aliases.set(0x0394, gid);
        // An explicit PDF soft-hyphen glyph is visible, unlike a layout break hint.
        if (glyphName === "hyphen") aliases.set(0x00ad, gid);
      }
    });
    for (const [codePoint, gid] of aliases) {
      if (!glyphIds.has(codePoint)) glyphIds.set(codePoint, gid);
    }
    return { cff, glyphIds, renderGlyph: createCffGlyphRenderer(cff, allocationOptions) };
  }
  let outlines: ReturnType<typeof loadOutlines> | undefined;
  let symbolFallback: StandardFontOutlines | undefined;
  let dingbatsFallback: StandardFontOutlines | undefined;
  const cjkFallbacks = new Map<number, ParsedTrueTypeFont>();
  const defaultUnicode = new Map<number, string>();
  const encoding = standardName === "Symbol" ? SymbolSetEncoding : standardName === "ZapfDingbats" ? ZapfDingbatsEncoding : getEncoding("StandardEncoding")!;
  encoding.forEach((glyphName, code) => {
    const cp = unicodeByName[glyphName];
    // Undefined built-in codes must not fall back to WinAnsi text or outlines.
    defaultUnicode.set(code, cp === undefined ? "" : String.fromCodePoint(cp));
  });
  const font: StandardFontOutlines = {
    encoding,
    defaultUnicode,
    getAdvanceWidth1000(codePoint) {
      const { cff, glyphIds } = outlines ??= loadOutlines();
      const gid = glyphIds.get(codePoint);
      return gid === undefined ? undefined : cff.widths[gid];
    },
    getGlyphOutline(codePoint, vertical = false) {
      const { glyphIds, renderGlyph } = outlines ??= loadOutlines();
      const gid = glyphIds.get(codePoint);
      if (gid === undefined) {
        if (standardName === "Symbol" || standardName === "ZapfDingbats") return [];
        // Standard14 omits these Czech composites but includes their bases and
        // the spacing caron. Compose only missing outlines; PDF widths still
        // determine advances, and Encoding still determines glyph selection.
        const letter = String.fromCodePoint(codePoint);
        if ("čěřČĚŘ".includes(letter)) {
          const base = renderGlyph(glyphIds.get(letter.normalize("NFD").codePointAt(0)!)!);
          const accent = renderGlyph(glyphIds.get(0x02c7)!);
          const bounds = (segments: PdfPathSegment[]) => {
            let left = Infinity, right = -Infinity, top = -Infinity;
            for (const segment of segments) {
              if (segment.kind === "close") continue;
              left = Math.min(left, segment.x);
              right = Math.max(right, segment.x);
              top = Math.max(top, segment.y);
            }
            return { left, right, top };
          };
          const body = bounds(base), mark = bounds(accent);
          const dx = (body.left + body.right - mark.left - mark.right) / 2;
          const dy = Math.max(0, body.top - bounds(renderGlyph(glyphIds.get(0x78)!)).top);
          allocation.admit((base.length + accent.length) * 128);
          return [...base, ...accent.map(segment => {
            if (segment.kind === "close") return segment;
            if (segment.kind === "cubic") return { ...segment, x: segment.x + dx, y: segment.y + dy,
              x1: segment.x1 + dx, y1: segment.y1 + dy, x2: segment.x2 + dx, y2: segment.y2 + dy };
            return { ...segment, x: segment.x + dx, y: segment.y + dy };
          })];
        }
        const symbol = (symbolFallback ??= getStandardFontOutlines("Symbol", allocationOptions)).getGlyphOutline(codePoint);
        if (symbol.length) return symbol;
        const dingbats = (dingbatsFallback ??= getStandardFontOutlines("ZapfDingbats", allocationOptions)).getGlyphOutline(codePoint);
        if (dingbats.length) return dingbats;
        const block = Math.floor(codePoint / 256), data = CJK_FONT_BLOCKS[block];
        if (!data) return [];
        let fallback = cjkFallbacks.get(block);
        if (!fallback) {
          const [decodedLength, encoded] = data;
          // Admit base64 scratch, bounded Flate growth and the retained font bytes.
          allocation.admit(encoded.length * 3 + decodedLength * 3 + 65536);
          const binary = atob(encoded), compressed = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) compressed[i] = binary.charCodeAt(i);
          fallback = parseTrueTypeFont(decodeFlate(compressed, undefined, decodedLength), allocationOptions);
          cjkFallbacks.set(block, fallback);
        }
        const fallbackGid = (vertical ? data[2][codePoint] : undefined) ?? fallback.getGlyphId(codePoint);
        return fallbackGid ? fallback.getGlyphOutlineByGid(fallbackGid) : [];
      }
      return renderGlyph(gid);
    },
  };
  if (!options.onAllocation) fontCache.set(standardName, font);
  return font;
}
