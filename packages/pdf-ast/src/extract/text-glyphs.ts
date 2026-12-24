import type { PdfPlacedGlyph } from "../ast.js";
import type { ExtractTextOptions } from "./text.js";
import type { PdfTextGlyph } from "./stored-text-glyphs.js";

export type PdfTextGeometry = Pick<PdfPlacedGlyph, "vertical" | "matrix" | "bbox" | "baselineY" | "advanceWidth" | "fontSize">;

export function mergeBBox(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number]
): [number, number, number, number] {
  return [
    Math.min(a[0], b[0]),
    Math.min(a[1], b[1]),
    Math.max(a[2], b[2]),
    Math.max(a[3], b[3]),
  ];
}

/** Keep the first run's metrics when only the font changes within a word. */
export function mergeWordBBox(
  box: readonly [number, number, number, number],
  first: PdfTextGeometry,
  glyph: PdfTextGeometry
): [number, number, number, number] {
  const merged = mergeBBox(box, glyph.bbox);
  if (first.fontSize !== glyph.fontSize || first.vertical !== glyph.vertical) return merged;
  for (let i = 0; i < 4; i++) if (first.matrix[i] !== glyph.matrix[i]) return merged;
  const a = glyphDirection(first), b = glyphDirection(glyph);
  if (Math.abs(a.normal - b.normal) > 1e-7) return merged;
  // Only axis-aligned runs have a perpendicular pair of bounding-box edges.
  // Diagonal, raised, and differently scaled glyphs retain their full union.
  if (Math.abs(a.uy) < 1e-7) { merged[1] = box[1]; merged[3] = box[3]; }
  else if (Math.abs(a.ux) < 1e-7) { merged[0] = box[0]; merged[2] = box[2]; }
  return merged;
}

export function glyphDirection(g: PdfTextGeometry): {
  readonly ux: number;
  readonly uy: number;
  readonly along: number;
  readonly normal: number;
} {
  const a = g.vertical ? -g.matrix[2] : g.matrix[0] ?? 1;
  const b = g.vertical ? -g.matrix[3] : g.matrix[1] ?? 0;
  const len = Math.hypot(a, b) || 1;
  const ux = a / len;
  const uy = b / len;
  const px = g.matrix[4] ?? g.bbox[0];
  const py = g.matrix[5] ?? g.baselineY;
  return {
    ux,
    uy,
    along: px * ux + py * uy,
    normal: -px * uy + py * ux,
  };
}

/** Poppler assigns diagonal text to a quarter-turn axis before grouping it. */
export function textDirection(g: PdfTextGeometry, preserveMirroredOrder = false) {
  const direction = glyphDirection(g);
  const diagonal = Math.abs(direction.ux) > 0.1 && Math.abs(direction.uy) > 0.1;
  if (!diagonal) {
    const [a, b, c, d] = g.matrix;
    // A reflection can advance against Poppler's reading axis. Use the
    // character's other edge for ordering, without changing painted geometry.
    const reversed = !preserveMirroredOrder && a * d - b * c < 0 && (g.vertical
      ? direction.uy > 0.9 : direction.ux < -0.9 || Math.abs(direction.uy) > 0.9);
    if (reversed) return { ux: -direction.ux, uy: -direction.uy,
      along: -direction.along - g.advanceWidth, normal: -direction.normal,
      diagonal, reversed, advance: g.advanceWidth };
    return { ...direction, diagonal, reversed, advance: g.advanceWidth };
  }
  const [ga, gb, gc, gd, x, y] = g.matrix;
  const [a, b, c, d] = g.vertical ? [-gc, -gd, ga, gb] : [ga, gb, gc, gd];
  const horizontal = Math.abs(a * d) > Math.abs(b * c);
  const ux = horizontal ? (a > 0 || d < 0 ? 1 : -1) : 0;
  const uy = horizontal ? 0 : (c < 0 ? 1 : -1);
  return { ux, uy, along: x * ux + y * uy, normal: -x * uy + y * ux,
    diagonal, reversed: false, advance: g.advanceWidth * (direction.ux * ux + direction.uy * uy) };
}

export function sameTextLine(reference: PdfTextGeometry, current: PdfTextGeometry, raw = false, preserveMirroredOrder = false, wordBreakThreshold?: number): boolean {
  const a = textDirection(reference, preserveMirroredOrder), b = textDirection(current, preserveMirroredOrder);
  const referenceSize = Math.abs(reference.fontSize), currentSize = Math.abs(current.fontSize);
  // Raw order starts a new line when a draw jumps wholly behind the previous
  // glyph. Overlapping kerning, reflected reading axes and diagonal grouping
  // retain their existing boundaries.
  if (raw && wordBreakThreshold !== Infinity && !a.reversed && !b.reversed && !a.diagonal && !b.diagonal
    && b.along + b.advance < a.along - Math.min(referenceSize, currentSize) * 0.2) return false;
  // Raised, reduced-size glyphs (Word/Quartz citations use 0.66em at
  // +0.46em) belong to the body baseline. Keep ordinary line spacing strict.
  const superscript = referenceSize < currentSize * 0.8 && a.normal > b.normal
    || currentSize < referenceSize * 0.8 && b.normal > a.normal;
  // A large figure glyph must not absorb multiple small-text baselines.
  // Cap the offset at the smaller em, preserving ordinary raised citations.
  const tolerance = Math.min(referenceSize, currentSize,
    Math.max(referenceSize, currentSize) * (a.diagonal || b.diagonal || superscript ? 0.5 : 0.45));
  return a.ux * b.ux + a.uy * b.uy > 0.85
    && (raw && (a.diagonal || b.diagonal) ? Math.abs(b.normal - a.normal) < tolerance : Math.abs(b.normal - a.normal) <= tolerance);
}

export function textWordBreak(previous: PdfTextGeometry, current: PdfTextGeometry, raw = false, wordBreakThreshold?: number, minWordGap = 0, lineStart?: PdfTextGeometry, preserveMirroredOrder = false): boolean {
  const a = textDirection(previous, preserveMirroredOrder), b = textDirection(current, preserveMirroredOrder);
  if (wordBreakThreshold !== undefined) return b.along - a.along - a.advance > wordBreakThreshold * (previous.bbox[3] - previous.bbox[1]);
  if (raw && (a.reversed || b.reversed)) return true;
  if (raw && (a.diagonal || b.diagonal) && Math.abs(b.normal - a.normal) > 0.5) {
    // Raw output inserts spaces from the axis-aligned word edges, even for
    // vertical words; a baseline change alone only ends the internal word.
    const gap = a.uy !== 0
      ? current.matrix[4] - previous.matrix[4] - (previous.bbox[3] - previous.bbox[1])
      : current.matrix[4] - previous.matrix[4] - a.advance * a.ux;
    return Math.abs(gap) > Math.abs(previous.fontSize) * 0.2;
  }
  // A leading raised marker ends before the full-size footnote text even
  // when their horizontal bounds overlap. Interior citations stay attached.
  if (!raw && lineStart && lineStart.fontSize === previous.fontSize
    && Math.abs(previous.fontSize) < Math.abs(current.fontSize) * 0.8 && a.normal > b.normal
    && Math.abs(textDirection(lineStart, preserveMirroredOrder).normal - a.normal) < Math.abs(previous.fontSize) * 0.1) return true;
  // Poppler starts a word at gaps above 0.1em. Font bounding-box height
  // varies independently of word spacing, so tall fonts must not raise this
  // cutoff; small TJ/Td kerning adjustments still stay within the word.
  return b.along - a.along - a.advance > Math.max(Math.max(Math.abs(previous.fontSize), Math.abs(current.fontSize)) * 0.1, minWordGap);
}

/** Poppler coalesces uniformly spaced single-character words. A line with
 * any multi-character word instead keeps the ordinary 0.1em gap cutoff. */
export class PdfTextWordSpacing {
  constructor(private readonly preserveMirroredOrder = false) {}
  private previous: PdfTextGeometry | undefined;
  private minimum = Infinity;
  private fontSize = 0;
  observe(glyph: PdfTextGlyph): void {
    if (glyph.unicode === " " || glyph.unicode === "\t") { this.previous = undefined; return; }
    this.fontSize ||= Math.abs(glyph.fontSize);
    const units = glyph.storedUnicode ? glyph.storedUnicode.byteLength / 2 : glyph.unicode.length;
    if (units > (glyph.unicode.codePointAt(0)! > 0xffff ? 2 : 1)) this.minimum = 0;
    if (this.previous) {
      const a = textDirection(this.previous, this.preserveMirroredOrder), b = textDirection(glyph, this.preserveMirroredOrder);
      this.minimum = textWordBreak(this.previous, glyph, false, undefined, 0, undefined, this.preserveMirroredOrder)
        ? Math.min(this.minimum, b.along - a.along - a.advance) : 0;
    }
    this.previous = glyph;
  }
  get gap(): number {
    return this.minimum === Infinity ? 0 : Math.min(this.minimum * 1.3, this.fontSize * 0.4);
  }
}

/** Preserve contiguous source runs when separate phrases occupy the same line. */
export type PdfTextRunGlyph = PdfPlacedGlyph & { readonly run: number; readonly runAlong: number };
export class PdfTextRuns {
  private previous: PdfPlacedGlyph | undefined;
  private run = 0;
  private along = 0;
  constructor(private readonly preserveMirroredOrder = false) {}
  push(glyph: PdfPlacedGlyph): { run: number; runAlong: number } {
    // Unmapped marks occupy geometry but cannot start a separate text phrase.
    if (!glyph.unicode.length) return { run: this.run, runAlong: this.along };
    const current = textDirection(glyph, this.preserveMirroredOrder);
    const prior = this.previous && textDirection(this.previous, this.preserveMirroredOrder);
    const gap = prior ? current.along - prior.along - prior.advance : Infinity;
    // TJ kerning can overlap adjacent glyphs in one word. A backward jump
    // still starts a run: a single TJ can also position separate RTL words.
    // Include trailing spaces in that boundary so cell padding cannot sort
    // between the visible glyphs of the next cell.
    const sameShow = glyph.textShow !== undefined && glyph.textShow === this.previous?.textShow
      && prior !== undefined && current.along >= prior.along;
    if (!this.previous || !sameTextLine(this.previous, glyph, false, this.preserveMirroredOrder)
      || (!sameShow && gap < -Math.min(Math.abs(this.previous.fontSize), Math.abs(glyph.fontSize)) * 0.2 && !/^\p{M}/u.test(glyph.unicode))
      || gap > Math.max(Math.abs(this.previous.fontSize), Math.abs(glyph.fontSize)) * 0.7
      || current.reversed || prior?.reversed) {
      this.run++;
      this.along = current.along;
    }
    this.previous = glyph;
    return { run: this.run, runAlong: this.along };
  }
}
export function compareTextRuns(a: PdfTextRunGlyph, b: PdfTextRunGlyph, preserveMirroredOrder = false): number {
  return a.runAlong - b.runAlong || a.run - b.run
    || textDirection(a, preserveMirroredOrder).along - textDirection(b, preserveMirroredOrder).along;
}

/** Keep orientation pools together, reading disjoint vertical bands top first
 * and overlapping columns by their left edge.
 * Four quarter-turn pools require only fixed scratch space. */
export class PdfTextGlyphOrder {
  constructor(private readonly preserveMirroredOrder = false) {}
  private readonly bounds = new Map<number, [number, number, number, number]>();
  private angles: number[] | undefined;
  private readonly diagonalAngles = new Set<number>();
  observe(glyph: PdfPlacedGlyph): void {
    const direction = textDirection(glyph, this.preserveMirroredOrder), angle = Math.round(Math.atan2(direction.uy, direction.ux) / (Math.PI / 2)) & 3;
    if (direction.diagonal) this.diagonalAngles.add(angle);
    const previous = this.bounds.get(angle);
    this.bounds.set(angle, previous ? mergeBBox(previous, glyph.bbox) : [...glyph.bbox]);
    this.angles = undefined;
  }
  compare(a: PdfPlacedGlyph, b: PdfPlacedGlyph): number {
    const da = textDirection(a, this.preserveMirroredOrder), db = textDirection(b, this.preserveMirroredOrder);
    if (da.ux * db.ux + da.uy * db.uy > 0.85) {
      const delta = db.normal - da.normal;
      return sameTextLine(a, b, false, this.preserveMirroredOrder) ? da.along - db.along : delta;
    }
    const aa = Math.round(Math.atan2(da.uy, da.ux) / (Math.PI / 2)) & 3, ab = Math.round(Math.atan2(db.uy, db.ux) / (Math.PI / 2)) & 3;
    if (!this.angles) {
      const remaining = [...this.bounds.keys()].sort((a, b) => this.bounds.get(a)![0] - this.bounds.get(b)![0] || a - b);
      this.angles = [];
      // Resolve vertical precedence before left-edge preference. Pairwise
      // comparisons alone can cycle when a third pool overlaps both bands.
      // Diagonal text is only assigned to a quarter-turn axis for grouping;
      // keep its left-edge precedence rather than treating it as a rotated band.
      while (remaining.length) {
        const next = remaining.findIndex(angle => remaining.every(other =>
          this.diagonalAngles.has(other) || this.diagonalAngles.has(angle)
          || this.bounds.get(other)![1] <= this.bounds.get(angle)![3]));
        this.angles.push(remaining.splice(next, 1)[0]!);
      }
    }
    return this.angles.indexOf(aa) - this.angles.indexOf(ab);
  }
}

export function textGlyphVisible(g: PdfPlacedGlyph, options: ExtractTextOptions): boolean {
  // Unmapped overlays neither emit text nor advance the geometric text flow.
  if (!g.unicode.length && g.advanceWidth === 0) return false;
  if (options.discardInvisible && (g.renderMode === 3 || g.renderMode === 7)) return false;
  if (options.pageBounds) {
    const [x0, y0, x1, y1] = options.pageBounds;
    const x = g.matrix[4], y = g.matrix[5], direction = glyphDirection(g);
    const endX = x + direction.ux * g.advanceWidth, endY = y + direction.uy * g.advanceWidth;
    if (Math.max(x, endX) < Math.min(x0, x1) || Math.min(x, endX) > Math.max(x0, x1)
      || Math.max(y, endY) < Math.min(y0, y1) || Math.min(y, endY) > Math.max(y0, y1)) return false;
  }
  if (options.discardDiagonal) {
    const direction = glyphDirection(g);
    if (Math.abs(direction.ux) > 0.1 && Math.abs(direction.uy) > 0.1) return false;
  }
  if (options.clipText && g.clipRect) {
    const x = (g.bbox[0] + g.bbox[2]) / 2, y = (g.bbox[1] + g.bbox[3]) / 2;
    if (x < g.clipRect[0] || x > g.clipRect[2] || y < g.clipRect[1] || y > g.clipRect[3]) return false;
  }
  return true;
}

/** InDesign may restart a clipping run with a rounded position. Match within
 * 0.01 point, checking adjacent grid cells so boundaries do not split a match. */
export function* textGlyphKeys(g: PdfTextGeometry): Generator<string> {
  const geometry = JSON.stringify([g.matrix.slice(0, 4).map(value => value.toFixed(6)), g.advanceWidth.toFixed(6), g.fontSize.toFixed(6), !!g.vertical]);
  const x = Math.floor(g.matrix[4] * 100), y = Math.floor(g.matrix[5] * 100);
  for (const dx of [0, -1, 1]) for (const dy of [0, -1, 1]) yield geometry + [x + dx, y + dy].join(",") + ":";
}

export function coincidentTextGeometry(a: PdfTextGeometry, b: PdfTextGeometry): boolean {
  return a.matrix.every((value, i) => Math.abs(value - b.matrix[i]!) <= 0.01)
    && a.bbox.every((value, i) => Math.abs(value - b.bbox[i]!) <= 0.01)
    && Math.abs(a.baselineY - b.baselineY) <= 0.01
    && Math.abs(a.advanceWidth - b.advanceWidth) <= 0.000001
    && Math.abs(a.fontSize - b.fontSize) <= 0.000001 && !!a.vertical === !!b.vertical;
}

/** Overlaid marks retain the base letter's end for extraction word spacing.
 * A separately painted spacing acute also becomes a combining mark and takes
 * the letter's selection bounds, without changing painted glyphs or mappings. */
export class PdfTextAccentNormalizer {
  private previous: PdfTextGeometry | undefined;
  push(glyph: PdfPlacedGlyph): PdfPlacedGlyph {
    const previous = this.previous;
    this.previous = glyph.actualText === undefined && !glyph.storedActualText && /^\p{L}$/u.test(glyph.unicode)
      ? { matrix: [...glyph.matrix], bbox: [...glyph.bbox], baselineY: glyph.baselineY,
        advanceWidth: glyph.advanceWidth, fontSize: glyph.fontSize, ...(glyph.vertical ? { vertical: true } : {}) } : undefined;
    const nonspacing = glyph.advanceWidth === 0 && /^\p{Mn}+$/u.test(glyph.unicode);
    if (!previous || (!nonspacing && glyph.unicode !== "\u00b4") || glyph.actualText !== undefined || glyph.storedActualText
      || !!glyph.vertical !== !!previous.vertical || (!nonspacing && glyph.vertical)) return glyph;
    const a = glyphDirection(previous), b = glyphDirection(glyph);
    const offset = b.along - a.along, normal = b.normal - a.normal;
    if (a.ux * b.ux + a.uy * b.uy < 0.999 || offset < 0
      || (!nonspacing && glyph.advanceWidth <= 0) || offset + glyph.advanceWidth > previous.advanceWidth
      || Math.abs(normal) > Math.abs(previous.fontSize) * 0.1) return glyph;
    if (nonspacing) {
      this.previous = previous;
      return { ...glyph, advanceWidth: previous.advanceWidth - offset };
    }
    return { ...glyph, unicode: "\u0301", bbox: [...previous.bbox], baselineY: previous.baselineY,
      advanceWidth: previous.advanceWidth - offset,
      matrix: [glyph.matrix[0], glyph.matrix[1], glyph.matrix[2], glyph.matrix[3],
        glyph.matrix[4] + a.uy * normal, glyph.matrix[5] - a.ux * normal] };
  }
}

/** Collapse ActualText runs and coincident text; raw order keeps all paint runs. */
export class PdfTextGlyphNormalizer {
  private pending: PdfPlacedGlyph | undefined;
  private readonly accents = new PdfTextAccentNormalizer();
  private readonly seen = new Map<string, PdfTextGeometry[]>();
  constructor(private readonly options: ExtractTextOptions = {}) {}
  *push(g: PdfPlacedGlyph): Generator<PdfPlacedGlyph, void, void> {
    if (g.actualText === undefined && g.storedActualText) throw new TypeError("Stored ActualText requires PdfRawTextIndex or streamRawTextChunks");
    const previous = this.pending;
    if (previous && g.actualTextSpan === previous.actualTextSpan && g.actualText === previous.actualText && g.mcid === previous.mcid) {
      this.pending = { ...previous, bbox: mergeBBox(previous.bbox, g.bbox), advanceWidth: previous.advanceWidth + g.advanceWidth };
      return;
    }
    yield* this.finish();
    if (g.actualText !== undefined) this.pending = { ...g, unicode: g.actualText, bbox: [...g.bbox] };
    else if (this.accept(g)) yield this.accents.push(g);
  }
  *finish(): Generator<PdfPlacedGlyph, void, void> {
    const value = this.pending; this.pending = undefined;
    if (value && this.accept(value)) yield this.accents.push(value);
  }
  private accept(glyph: PdfPlacedGlyph): boolean {
    // Unmapped painted glyphs still occupy space in a geometric line.
    // Empty ActualText is an explicit omission, and raw mode keeps its text-only path.
    if (!glyph.unicode.length && (this.options.mode === "raw" || glyph.actualText !== undefined)) return false;
    if (!textGlyphVisible(glyph, this.options)) return false;
    if (this.options.mode === "raw") return true;
    let ownKey: string | undefined;
    for (const geometry of textGlyphKeys(glyph)) {
      const key = geometry + glyph.unicode;
      ownKey ??= key;
      if (this.seen.get(key)?.some(previous => coincidentTextGeometry(previous, glyph))) return false;
    }
    const previous = this.seen.get(ownKey!) ?? [];
    previous.push({ matrix: [...glyph.matrix], bbox: [...glyph.bbox], baselineY: glyph.baselineY,
      advanceWidth: glyph.advanceWidth, fontSize: glyph.fontSize, ...(glyph.vertical ? { vertical: true } : {}) });
    this.seen.set(ownKey!, previous);
    return true;
  }
}

/** Apply the page transform to evaluated glyph bounds and clipping rectangles. */
export function transformTextGlyph(glyph: PdfPlacedGlyph, transform: ExtractTextOptions["textTransform"]): PdfPlacedGlyph {
  if (!transform) return glyph;
  const [a, b, c, d, e, f] = transform, [ga, gb, gc, gd, gx, gy] = glyph.matrix;
  const x = a * gx + c * gy + e, y = b * gx + d * gy + f;
  const [x0, y0, x1, y1] = glyph.bbox;
  const xs = [a*x0+c*y0+e, a*x0+c*y1+e, a*x1+c*y0+e, a*x1+c*y1+e];
  const ys = [b*x0+d*y0+f, b*x0+d*y1+f, b*x1+d*y0+f, b*x1+d*y1+f];
  const bbox: [number, number, number, number] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  let clipRect = glyph.clipRect;
  if (clipRect) {
    const [x0, y0, x1, y1] = clipRect;
    const xs = [a * x0 + c * y0 + e, a * x0 + c * y1 + e, a * x1 + c * y0 + e, a * x1 + c * y1 + e];
    const ys = [b * x0 + d * y0 + f, b * x0 + d * y1 + f, b * x1 + d * y0 + f, b * x1 + d * y1 + f];
    clipRect = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }
  return { ...glyph, bbox, baselineY: y, matrix: [a * ga + c * gb, b * ga + d * gb, a * gc + c * gd, b * gc + d * gd, x, y], ...(clipRect ? { clipRect } : {}) };
}

/** HTML's nominal font size follows the vertical basis of the text transform.
 * Keep extraction's horizontal size and Type3 font calibration independent. */
export function htmlTextFontSize(glyph: Pick<PdfPlacedGlyph, "matrix" | "fontSize" | "type3HtmlFontSize">): number {
  return (glyph.type3HtmlFontSize ?? glyph.fontSize)
    * Math.hypot(glyph.matrix[2], glyph.matrix[3]) / (Math.hypot(glyph.matrix[0], glyph.matrix[1]) || 1);
}

/** Preserve horizontal reflection and half turns; quarter turns keep the
 * existing unrotated HTML fallback. Font size already supplies the scale. */
export function htmlTextTransform(glyph: PdfTextGeometry): readonly [number, number, number, number] | undefined {
  const [a, b, c, d] = glyph.matrix;
  if (glyph.vertical || a >= 0 || b !== 0 || c !== 0 || d === 0) return undefined;
  return [-1, 0, 0, Math.sign(d)];
}

/** HTML uses the baseline origin and font ascent for transformed text,
 * not the selection rectangle's far end. */
export function htmlTextAnchor(glyph: PdfTextGeometry): readonly [number, number] | undefined {
  const [a, b, , d, x, y] = glyph.matrix;
  if (htmlTextTransform(glyph)) return [x, y + (d > 0 ? glyph.bbox[3] - y : y - glyph.bbox[1])];
  if (glyph.vertical || b === 0 || Math.abs(a) > Math.abs(b) * 1e-6) return undefined;
  const ascent = b > 0 ? x - glyph.bbox[0] : glyph.bbox[2] - x;
  return [x, y + ascent];
}

/** HTML limits font ascent/descent independently of selection and rendering bounds. */
export function htmlTextBBox(glyph: PdfTextGeometry): [number, number, number, number] {
  const box: [number, number, number, number] = [...glyph.bbox];
  if (glyph.vertical) return box;
  const { ux, uy } = glyphDirection(glyph);
  if (Math.abs(ux) > 1e-6 && Math.abs(uy) > 1e-6) return box;
  const size = Math.abs(glyph.fontSize) * Math.hypot(glyph.matrix[2], glyph.matrix[3]) / (Math.hypot(glyph.matrix[0], glyph.matrix[1]) || 1);
  const axis = Math.abs(ux) < 1e-6 ? 0 : 1, origin = glyph.matrix[axis + 4]!;
  const [a, b, c, d] = glyph.matrix;
  const reflected = a * d - b * c < 0;
  const positive = (axis === 0 ? uy < 0 : ux > 0) !== reflected;
  box[axis] = Math.max(box[axis]!, origin - size * (positive ? 0.4 : 1.05));
  box[axis + 2] = Math.min(box[axis + 2]!, origin + size * (positive ? 1.05 : 0.4));
  return box;
}
