import fontData from "./default-font.json" with { type: "json" };
import { OpenTypeFont } from "./opentype.js";
import type { Vec2 } from "./mesh.js";

let defaultFont: OpenTypeFont | undefined;

export interface TextParameters {
  text: string;
  size: number;
  spacing: number;
  halign: string;
  valign: string;
  direction: string;
  font: string;
}

export function selectTextFont(name: string, fonts: readonly OpenTypeFont[]): OpenTypeFont {
  const [family = "", ...attributes] = name.toLowerCase().split(":");
  const style = attributes.find(attribute => attribute.startsWith("style="))?.slice(6) ?? "regular";
  const matches = fonts.filter(font => font.family.toLowerCase() === family);
  return matches.find(font => font.style.toLowerCase() === style) ?? matches[0]
    ?? (defaultFont ??= new OpenTypeFont(Uint8Array.from(atob(fontData.base64), character => character.charCodeAt(0))));
}

export interface TextLayout {
  glyphs: { id: number; x: number; y: number }[];
  position: Vec2;
  size: Vec2;
  offset: Vec2;
  advance: Vec2;
  ascent: number;
  descent: number;
}

/** Metrics and outlines share placement, but retain their distinct coordinate grids. */
export function* layoutText(parameters: TextParameters, font: OpenTypeFont, step: () => boolean, allocate: (count: number) => void): Generator<void, TextLayout> {
  const result: TextLayout = { glyphs: [], position: [0, 0], size: [0, 0], offset: [0, 0], advance: [0, 0], ascent: 0, descent: 0 };
  const scale = parameters.size;
  if (!parameters.text || !Number.isFinite(scale) || scale === 0) return result;
  allocate(parameters.text.length);
  const characters = [...parameters.text.normalize("NFC")];
  const vertical = parameters.direction === "ttb" || parameters.direction === "btt";
  if (parameters.direction === "rtl" || parameters.direction === "btt") characters.reverse();
  const outlineUnit = font.outlineUnit, metricUnit = 100 / 72 / font.unitsPerEm;
  const metric = (value: number): number => Math.round(value * metricUnit * 100000) / 100000;
  let advance = 0, previous = 0, minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let ascent = -Infinity, descent = Infinity;
  for (const character of characters) {
    if (step()) yield;
    const id = font.glyphId(character.codePointAt(0)!);
    if (!vertical) advance += metric(font.kerning(previous, id)) * parameters.spacing;
    const bounds = yield* font.bounds(id, step, allocate);
    const verticalMetrics = vertical ? font.verticalMetrics(id, bounds) : undefined;
    const x = vertical ? -metric(font.advance(id) / 2) : advance;
    const y = verticalMetrics ? -advance - metric(verticalMetrics.originY) : 0;
    result.glyphs.push({ id, x, y });
    if (bounds) {
      const [left, bottom, right, top] = bounds.map((value, i) => (i < 2 ? Math.floor : Math.ceil)(value * outlineUnit / 0.00064) * 0.00064) as [number, number, number, number];
      minX = Math.min(minX, x + left); minY = Math.min(minY, y + bottom);
      maxX = Math.max(maxX, x + right); maxY = Math.max(maxY, y + top);
      ascent = Math.max(ascent, top); descent = Math.min(descent, bottom);
    }
    advance += metric(verticalMetrics?.advance ?? font.advance(id)) * parameters.spacing;
    previous = id;
  }
  result.advance = vertical ? [0, -advance * scale] : [advance * scale, 0];
  const visible = minX !== Infinity;
  if (!visible) return result;
  const dx = vertical
    ? parameters.halign === "left" ? -minX : parameters.halign === "right" ? -maxX : 0
    : parameters.halign === "center" ? -advance / 2 : parameters.halign === "right" ? -advance : 0;
  const dy = vertical
    ? parameters.valign === "center" ? advance / 2 : parameters.valign === "bottom" ? advance : 0
    : parameters.valign === "center" ? -(ascent + descent) / 2 : parameters.valign === "top" ? -ascent : parameters.valign === "bottom" ? -descent : 0;
  result.offset = [dx * scale, dy * scale];
  result.position = [(minX + dx) * scale, (minY + dy) * scale]; result.size = [(maxX - minX) * scale, (maxY - minY) * scale];
  result.ascent = ascent * scale; result.descent = descent * scale;
  for (const glyph of result.glyphs) { if (step()) yield; glyph.x *= scale; glyph.y *= scale; }
  return result;
}
