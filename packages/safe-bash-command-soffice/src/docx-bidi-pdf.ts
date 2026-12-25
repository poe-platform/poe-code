import {paintOdtPictureGlow} from "./odt-picture-glow.js";
import {paintOdtPictureDrawShadow} from "./odt-picture-draw-shadow.js";
import {paintOdtPictureFrame} from "./odt-picture-borders.js";
import {docxImageRotationMatrix} from "./docx-image-rotation.js";
import { pictureOpacity } from "./pdf-image-opacity.js";
import {docxLiteralPdfFont, docxFitWidth, docxTypographicSpaces} from "./docx-pdf-font.js";
import {docxNumberingTabUnderlineWidth} from "./docx-tab-stops.js";
import {docxHighlightBounds} from "./docx-highlight.js";
import {docxTrackedGlyphs} from "./docx-tracked-glyphs.js";
import {docxRunWidth, sameDocxRunProperties} from "./docx-run-size.js";
import {runKerning} from "./pptx-kerning.js";
import {docxShadowColor} from "./docx-shadow.js";
import {docxPatternUnderline, drawDocxPatternUnderline} from "./docx-underline.js";
import {docxParagraphAscent, docxFontHeight, docxDoubleStrike, docxDoubleUnderline, docxSingleStrike, docxFontStrike, docxSingleOverline, docxSingleUnderline, docxHighlightMetrics, docxShadowOffset, docxEmphasisPath, docxScript, docxPosition} from "./docx-font-height.js";
import {cosArray, cosDict, cosHexString, cosName, cosNumber, cosStream, cosString, dictGet, dictSet, embedTrueTypeFontInCos, serializeContentAst, type PdfCosDict, type PdfDocument, type PdfContentNode, type PdfPage, type ParsedTrueTypeFont} from "@poe-code/pdf-ast";
import {runBorderLines} from "./docx-run-border.js";
import type {DocxShapedBorder, DocxShapedGlyph, DocxShapedTab} from "./docx-bidi.js";
import type {DocBlock} from "./html.js";

/** Keep each shaped line in a form, as in the retained writer, so extraction
 * follows authored text rather than guessing columns from individual glyphs. */
export function drawDocxBidiLine(doc: PdfDocument, page: PdfPage, line: {note?: boolean; storyDecorations?: PdfContentNode[]; width: number; images: {image: NonNullable<NonNullable<DocBlock["styles"]>[number]["image"]>; x: number}[]; glyphs: DocxShapedGlyph<NonNullable<DocBlock["styles"]>[number]>[]; borders: DocxShapedBorder[]; tabs?: Parameters<typeof docxBidiTabPaths>[0]}, x: number, y: number, size: number, textOriginOffset = 0, bodyBidiOrigin = false, selectionBounds?: {bottom: number; top: number}, continuation?: {uri: string; right: number}, selection?: (annotation: {uri: string; rect: [number, number, number, number]}, tag?: PdfCosDict) => void, endnotePaint = false, tagged = false): void {
  const taggedLinks = tagged && line.glyphs.some(glyph => glyph.style?.uri);
  const pageFonts = page.cosDoc.resolveDict(dictGet(page.getResourcesDict(), "Font")) ?? cosDict({});
  const fonts = new Map<ParsedTrueTypeFont, {name: string; glyphs: Map<number, string>}>();
  const content: PdfContentNode[] = [...docxBidiBorderPaths(line.borders, x, y), ...docxBidiTabPaths(line.tabs ?? [], x, y)];
  let reliefStart = 0, reliefStyle: (typeof line.glyphs)[number]["style"];
  const glyphs = bodyBidiOrigin || line.glyphs.some(glyph => glyph.notePaintOffset !== undefined) ? [...line.glyphs].sort((a, b) => (a.paintIndex ?? a.index) - (b.paintIndex ?? b.index)) : line.glyphs;
  // This renderer also receives ordinary LTR body text solely for kerning.
  // Qualify the whole line so bidi, marks and fallback fonts retain their path.
  const simpleGlyphs = (bodyBidiOrigin || endnotePaint) && glyphs.every(glyph => glyph.unicode.length === 1
    && (glyph.unicode >= " " && glyph.unicode <= "~" || glyph.unicode === "\u00a0"
      || docxTypographicSpaces.has(glyph.unicode) && glyph.style?.fontFamily === "Courier" && glyph.id === glyph.font.getGlyphId(32)) && !glyph.bidiOriginOffset && !glyph.cluster);
  const latinGlyphs = bodyBidiOrigin && simpleGlyphs && glyphs.every(glyph => !docxTypographicSpaces.has(glyph.unicode));
  const latinBody = latinGlyphs && glyphs.every(glyph => glyph.unicode !== "\u00a0");
  const latinNote = !line.tabs?.length && line.note
    && glyphs.every(glyph => [...glyph.unicode].every(char => char >= " " && char <= "~")
      && !glyph.bidiOriginOffset && !glyph.cluster && !glyph.rotation && !glyph.skew && !glyph.y
      && !glyph.style?.verticalAlign && !glyph.style?.position && !glyph.style?.characterSpacing
      && (glyph.style?.horizontalScale ?? 100) === 100);
  const first = glyphs[0], underlineStyle = first?.style;
  const hardBlankUnderline = latinGlyphs && !latinBody
    && (underlineStyle?.underline === 1 || underlineStyle?.underline === 2)
    && underlineStyle.underlineOffset === undefined && !underlineStyle.position
    && !underlineStyle.math && !underlineStyle.pageField && (underlineStyle.horizontalScale ?? 100) === 100;
  // A common hardblank underline can span text and underline colors with the same font/style.
  // Sum shaped advances, including real pair adjustments, without changing glyph paint.
  const deviceUnderline = (latinBody && underlineStyle?.underline === 1 || hardBlankUnderline)
    && !!first && !!textOriginOffset && underlineStyle?.autoKerning
    && !underlineStyle.characterSpacing && !underlineStyle.spaceExpansion && !underlineStyle.verticalAlign
    && !underlineStyle.escapementSize && !underlineStyle.smallCaps && !underlineStyle.emphasis && !underlineStyle.border
    && !underlineStyle.outline && !underlineStyle.shadow && !underlineStyle.emboss && !underlineStyle.imprint
    && glyphs.every((glyph, index) => sameDocxRunProperties(underlineStyle,
      hardBlankUnderline ? {...glyph.style, color: underlineStyle.color, underlineColor: underlineStyle.underlineColor} : glyph.style) && glyph.font === first.font
      && glyph.size === first.size && glyph.y === first.y && glyph.baselineRise === first.baselineRise && !glyph.rotation
      && (!index || glyph.index === glyphs[index - 1]!.index + glyphs[index - 1]!.unicode.length
        && Math.abs(glyph.x - glyphs[index - 1]!.x - glyphs[index - 1]!.advance) < 0.001));
  let trackedGlyphs: ReturnType<typeof docxTrackedGlyphs> | undefined, painted = 0, origin = 0, portionStart = 0, afterSpace = 0;
  let background: {left: number; right: number; rect: {kind: "rect"; x: number; y: number; width: number; height: number}} | undefined;
  let strikeEnd = -1, strikeLeft = 0, strikeWidth = 0;
  let patternEnd = -1, patternLeft = 0, patternWidth = 0;
  const isolatedUnderlines = (latinBody || latinNote) && !!textOriginOffset && !deviceUnderline && !line.images.length
    && glyphs.every(glyph => !glyph.style?.border && glyph.style?.escapementSize === undefined);
  let underlineEnd = -1, underlineLeft = 0, underlineWidth = 0, isolatedUnderline = false;
  let selectionX = x;
  let link: {uri: string; rect: [number, number, number, number]} | undefined;
  let linkStart = 0;
  const finishLink = () => {
    if (!link) return;
    const properties = taggedLinks ? cosDict({}) : undefined;
    if (properties) content.push({kind: "marked-content", tag: "Link", properties, children: content.splice(linkStart)});
    if (selection) selection(link, properties);
    else {
      page.addLinkAnnotation(link);
      if (properties) dictSet(properties, "SofficeLink", cosNumber(page.cosDoc.resolveArray(dictGet(page.pageDict, "Annots"))!.items.length - 1));
    }
    link = undefined;
  };
  for (const [index, glyph] of glyphs.entries()) {
    if (link && link.uri !== glyph.style?.uri) finishLink();
    if (!link) linkStart = content.length;
    if (glyph.cluster && glyph.cluster !== glyphs[index - 1]?.cluster) content.push({
      kind: "state-op", operator: "BDC", operands: [cosName("Span"), cosDict({ActualText: cosString(glyph.cluster.text)})]
    });
    const rotationStart = content.length;
    const encodedFont = docxLiteralPdfFont(glyph.font, glyph.unicode);
    let font = fonts.get(encodedFont);
    if (!font) { font = {name: taggedLinks ? `LinkFont${pageFonts.entries.length + fonts.size}` : `F${fonts.size}`, glyphs: new Map()}; fonts.set(encodedFont, font); }
    font.glyphs.set(glyph.id, glyph.unicode);
    const style = glyph.style, color = style?.color, scale = (style?.horizontalScale ?? 100) / 100;
    const rise = glyph.baselineRise ?? style?.baselineRise ?? docxScript(style?.size ?? size, style?.verticalAlign, style?.bold, style?.italic, style?.fontFamily, style?.emphasis).baselineRise;
    const left = x + glyph.x, bottom = y + glyph.y + rise;
    const quantizedKerning = simpleGlyphs && style?.autoKerning && (!endnotePaint || !style.noteLabel) && !style.characterSpacing && !style.spaceExpansion && !style.verticalAlign
      && !style.smallCaps && !glyph.rotation && !glyph.skew && scale === 1 && !glyph.y
      && (style.fontFamily === "Arial" || style.fontFamily === "Times New Roman" || style.fontFamily === "Courier" || style.fontFamily === "Carlito");
    const paintOffset = glyph.rotation ? 0 : textOriginOffset + (glyph.notePaintOffset ?? (bodyBidiOrigin
      ? (glyph.bidiOriginOffset ?? 0) + (quantizedKerning ? 0 : glyph.bodyPaintOffset ?? 0) : 0));
    const previous = glyphs[index - 1];
    // A selected blank changes its PDF mapping, not the physical shaping face
    // or Writer's cumulative paint portion.
    const sameFont = previous?.font === glyph.font || previous?.font.bytes === glyph.font.bytes
      && (docxTypographicSpaces.has(glyph.unicode) || docxTypographicSpaces.has(previous.unicode));
    const portionBoundary = quantizedKerning && trackedGlyphs
      && (((previous?.style?.color ?? "000000") !== (style?.color ?? "000000")
        || previous?.style?.underline && style?.underline
        && (previous?.style?.underlineColor ?? previous?.style?.color ?? "000000") !== (style?.underlineColor ?? style?.color ?? "000000"))
        && sameFont && previous?.size === glyph.size
        || previous && (previous.size !== glyph.size || !sameFont || previous.style?.sourceFontFamily !== style?.sourceFontFamily
          || previous.style?.characterStyle !== style?.characterStyle))
      && Math.abs(previous.x + previous.advance - glyph.x) <= 0.000001;
    if (!quantizedKerning || !sameDocxRunProperties(previous?.style, style) || !sameFont
      || previous.size !== glyph.size || Math.abs(previous.x + previous.advance - glyph.x) > 0.000001) trackedGlyphs = undefined;
    // Writer divides a blank's integer expansion between its two adjacent
    // advances inside a portion. Its decoration still owns the whole gap.
    const beforeSpace = glyph.spaceExpansion && sameDocxRunProperties(previous?.style, style)
      ? sameDocxRunProperties(glyphs[index + 1]?.style, style) ? Math.floor(glyph.spaceExpansion * 10) / 20 : glyph.spaceExpansion : 0;
    const expansion = afterSpace + beforeSpace;
    afterSpace = (glyph.spaceExpansion ?? 0) - beforeSpace;
    let glyphOffset = beforeSpace + (glyph.kerningPaintOffset ?? 0);
    if (quantizedKerning) {
      const hardBlank = trackedGlyphs && (glyph.unicode === "\u00a0" || previous?.unicode === "\u00a0");
      const kern = trackedGlyphs && !hardBlank ? runKerning(previous!.unicode, glyph.unicode, !!style.bold, !!style.italic, style.fontFamily) * glyph.size : 0;
      if (!trackedGlyphs || hardBlank) {
        // Hard blanks, named styles, family, size and color complete in twips.
        // Accumulate each completed width; rounding raw glyph.x loses prior
        // portions. Endnotes and decoration-only selections retain their layout origin.
        origin = !endnotePaint && (hardBlank || portionBoundary) ? origin + Math.round((glyph.x - portionStart) * 20) / 20 : glyph.x;
        portionStart = glyph.x;
        trackedGlyphs = docxTrackedGlyphs(glyph.size, !!style.bold, !!style.italic, style.fontFamily, 0);
        painted = beforeSpace;
      } else {
        painted += docxRunWidth(previous!.unicode, glyph.size, !!style.bold, !!style.italic, style.fontFamily, false, 0, true) + kern + expansion;
      }
      glyphOffset = origin + painted + trackedGlyphs(glyph.unicode, kern, expansion) - glyph.x;
    }
    if (selectionBounds && glyphs[index - 1]?.style?.uri !== style?.uri) selectionX = Math.round(selectionX * 20) / 20;
    // Writer selects integer-twip cursor extents, including the right endpoint.
    // PDFWriter expands each horizontal edge by seven thousandths of a point.
    // Only the qualified body caller supplies selection bounds.
    if (style?.uri) {
      const start = selectionBounds ? Math.round(selectionX * 20) / 20 - 0.007 : left + paintOffset + glyphOffset;
      const end = selectionBounds ? Math.round((selectionX + glyph.advance) * 20) / 20 + 0.057 : start + glyph.advance;
      const low = selectionBounds?.bottom ?? bottom + Math.min(glyph.font.bbox[1], glyph.font.descender) * glyph.size / 1000;
      const high = selectionBounds?.top ?? bottom + Math.max(glyph.font.bbox[3], glyph.font.ascender) * glyph.size / 1000;
      if (link) link.rect = [Math.min(link.rect[0], start), Math.min(link.rect[1], low), Math.max(link.rect[2], end), Math.max(link.rect[3], high)];
      else link = {uri: style.uri, rect: [start, low, end, high]};
    }
    selectionX += glyph.advance;
    const rgb = color ? [0, 2, 4].map(i => parseInt(color.slice(i, i + 2), 16) / 255) : [0, 0, 0];
    if (style?.highlight) {
      const positioned = style.position === undefined ? undefined : docxPosition(style.position, glyph.size, !!style.bold, !!style.italic, style.fontFamily);
      const {ascent, descent: portionDescent} = positioned ?? docxHighlightMetrics(glyph.size, !!style.bold, !!style.italic, style.fontFamily, glyph.font);
      const descent = portionDescent - (positioned ? 0.05 : 0);
      const highlight = style.highlight;
      const coalesce = (latinBody || latinNote) && style.autoKerning && !glyph.rotation;
      const snap = coalesce && style.position === undefined && !style.verticalAlign && style.escapementSize === undefined;
      let backgroundY = (positioned ? y + glyph.y : bottom) - descent, height = ascent + descent;
      if (snap) {
        // Use the ordinary body band in page coordinates without moving glyphs.
        const band = docxHighlightBounds(page.height - bottom - (latinNote ? docxParagraphAscent(glyph.size, !!style.bold, !!style.italic, style.fontFamily, glyph.font) : ascent),
          docxFontHeight(glyph.size, !!style.bold, !!style.italic, style.fontFamily, glyph.font));
        height = band.width;
        backgroundY = page.height - band.left - height;
      }
      let right = left + glyph.advance;
      if (coalesce && background && previous && sameDocxRunProperties(previous.style, style)
        && previous.font === glyph.font && previous.size === glyph.size && previous.y === glyph.y
        && previous.baselineRise === glyph.baselineRise && glyph.index === previous.index + previous.unicode.length
        && background.rect.y === backgroundY && background.rect.height === height
        && glyph.advance >= 0 && background.right >= background.left && (latinNote || Math.abs(background.right - left) < 1e-9)) {
        // Extend the original fill before its text, including ordinary spaces.
        if (latinNote) right = background.right + glyph.advance;
        // Align the whole portion from its raw layout origin, never each glyph.
        const bounds = snap ? docxHighlightBounds(background.left, right - background.left) : {left: background.left, width: right - background.left};
        background.rect.width = bounds.left + bounds.width - background.rect.x;
        background.right = right;
      } else {
        const bounds = snap ? docxHighlightBounds(left, glyph.advance) : {left, width: glyph.advance};
        const rect = {kind: "rect" as const, x: bounds.left, y: backgroundY, width: bounds.width, height};
        content.push({kind: "graphics-group", ops: [
          {kind: "state-op", operator: "rg", operands: (typeof highlight === "string" ? [0, 2, 4].map(i => parseInt(highlight.slice(i, i + 2), 16) / 255) : [1, 1, 0]).map(value => cosNumber(value))},
          {kind: "path-op", segments: [rect], paint: "f"}
        ]});
        background = coalesce ? {left, right, rect} : undefined;
      }
    } else background = undefined;
    const outlined = style?.outline && !style.emboss && !style.imprint;
    const text: PdfContentNode = {kind: "text-object", commands: [
      {kind: "state-op", operator: "rg", operands: (outlined || (style?.emboss || style?.imprint) && rgb.every(value => value === 0) ? [1, 1, 1] : rgb).map(value => cosNumber(value))},
      {kind: "state-op", operator: "Tr", operands: [cosNumber(outlined ? 2 : 0)]},
      ...(outlined ? [
        {kind: "state-op" as const, operator: "RG", operands: rgb.map(value => cosNumber(value))},
        {kind: "state-op" as const, operator: "w", operands: [cosNumber(0.25)]}
      ] : []),
      {kind: "font", fontName: font.name, size: glyph.size},
      {kind: "matrix", matrix: [scale, 0, glyph.skew * scale, 1, x + glyph.x + paintOffset + glyphOffset, y + glyph.y + rise]},
      {kind: "show-text", token: cosHexString(glyph.id.toString(16).padStart(4, "0"))}
    ]};
    if (style?.shadow && !style.emboss && !style.imprint) {
      const offset = docxShadowOffset(glyph.size, !!style.bold, !!style.italic, style.fontFamily, glyph.font);
      const shadow = docxShadowColor(color ?? "000000");
      content.push({kind: "marked-content", tag: "Artifact", properties: cosDict({ActualText: cosString("")}), children: [{kind: "graphics-group", ops: [
        {kind: "state-op", operator: "cm", operands: [1, 0, 0, 1, offset, -offset].map(value => cosNumber(value))},
        {...text, commands: text.commands.map(command => command.kind === "state-op" && command.operator === "rg"
          ? {...command, operands: [shadow, shadow, shadow].map(value => ({...cosNumber(value), raw: String(value)}))}
          : command.kind === "state-op" && command.operator === "Tr" ? {...command, operands: [cosNumber(0)]} : command)}
      ]}]});
    }
    if (!(style?.emboss || style?.imprint)) reliefStyle = undefined;
    if (style?.emboss || style?.imprint) {
      const offset = style.imprint ? -0.3 : 0.3;
      const relief = rgb.every(value => value === 0) || rgb.every(value => value === 1) ? 0 : 192 / 255;
      if (!sameDocxRunProperties(reliefStyle, style) || glyph.rotation) {reliefStart = content.length; reliefStyle = style;}
      content.splice(reliefStart++, 0, {kind: "marked-content", tag: "Artifact", properties: cosDict({ActualText: cosString("")}), children: [{kind: "graphics-group", ops: [
        {kind: "state-op", operator: "cm", operands: [1, 0, 0, 1, offset, -offset].map(value => cosNumber(value))},
        {...text, commands: text.commands.map(command => command.kind === "state-op" && command.operator === "rg"
          ? {...command, operands: [relief, relief, relief].map(value => ({...cosNumber(value), raw: String(value)}))} : command)}
      ]}]});
    }
    content.push(glyph.actualText === undefined ? text : {kind: "marked-content", tag: "Span", properties: cosDict({ActualText: cosString(glyph.actualText)}), children: [text]});
    if (style?.overline) {
      const overline = docxSingleOverline(glyph.size, !!style.bold, !!style.italic, style.fontFamily, glyph.font);
      const lineY = bottom + overline.offset;
      content.push({kind: "graphics-group", ops: [
        {kind: "state-op", operator: "RG", operands: rgb.map(value => cosNumber(value))},
        {kind: "state-op", operator: "w", operands: [cosNumber(overline.width)]},
        {kind: "path-op", segments: [{kind: "move", x: left, y: lineY}, {kind: "line", x: left + glyph.advance, y: lineY}], paint: "S"}
      ]});
    }
    // Appended wrapping separators retain glyph placement but lie beyond the line width.
    const strikeStyle = (glyph.x < line.width || (style?.horizontalScale ?? 100) !== 100) && !(style?.strikeWords && !glyph.unicode.trim()) ? style?.strike : false;
    if (style && (style.underline || strikeStyle)) {
      if (isolatedUnderlines && index > underlineEnd) {
        // Complete the decoration's draw position in twips, leaving glyph paint untouched.
        underlineEnd = index; underlineWidth = glyph.advance;
        underlineLeft = style.underline === 3 ? Math.round(Math.round((left + paintOffset) * 120) / 6) / 20
          : Math.round((left + paintOffset + glyphOffset) * 20) / 20;
        // Generated labels own their selection even on a line with tabs.
        // Authored tab portions keep their existing glyph paint.
        const markerUnderline = style.start === 0 && style.underlineTab === false;
        isolatedUnderline = (!line.tabs?.length || markerUnderline) && (style.underline === 1 || style.underline === 2 || style.underline === 3) && !!style.autoKerning && style.underlineOffset === undefined
          && !style.characterSpacing && !style.spaceExpansion && !style.verticalAlign && !style.baselineRise
          && !style.position && !style.math && !style.pageField && !style.smallCaps && !style.emphasis
          && !style.outline && !style.shadow && !style.emboss && !style.imprint && scale === 1
          && !glyph.rotation && !glyph.skew;
        // Word lines complete the shaped 1/120pt position in twips, independently
        // of PDF glyph rounding. Stop at spaces, leaving each gap unpainted.
        // Equivalent XML runs share the word; color or font boundaries retain
        // their existing paint path.
        while ((style.underline === 1 || style.underline === 2 || style.underline === 3 && glyph.unicode !== " ") && underlineEnd + 1 < glyphs.length) {
          const previous = glyphs[underlineEnd]!, next = glyphs[underlineEnd + 1]!;
          if (markerUnderline && next.index >= style.end || next.style?.underline !== style.underline || next.index !== previous.index + previous.unicode.length
            || style.underline === 3 && next.unicode === " ") break;
          isolatedUnderline &&= sameDocxRunProperties(style, next.style) && next.font === glyph.font && next.size === glyph.size
            && next.y === glyph.y && next.baselineRise === glyph.baselineRise && !next.rotation && !next.skew
            && (latinNote || Math.abs(next.x - previous.x - previous.advance) < 0.001);
          // Shaping already assigns the outgoing pair to the preceding glyph;
          // the incoming pair positions this selection without adding its width.
          underlineWidth += next.advance; underlineEnd++;
        }
      }
      const deviceStrike = strikeStyle && style.autoKerning && !!textOriginOffset
        && !style.characterSpacing && !glyph.rotation && !style.verticalAlign && !style.smallCaps && !style.emphasis;
      if (deviceStrike && index > strikeEnd) {
        strikeEnd = index; strikeLeft = left + paintOffset; strikeWidth = glyph.advance;
        // Ordinary body and scaled text own continuous strikes across words and spaces.
        // Paint it after the last glyph, retaining logical and style boundaries.
        // Other shaped text keeps its word spans and existing paint order.
        while ((latinBody || scale !== 1 || glyphs[strikeEnd]!.unicode.trim()) && strikeEnd + 1 < glyphs.length) {
          const previous = glyphs[strikeEnd]!, next = glyphs[strikeEnd + 1]!;
          if (scale === 1 && next.x >= line.width || style.strikeWords && !next.unicode.trim() || (latinBody || scale !== 1 ? !sameDocxRunProperties(next.style, style) || next.index !== previous.index + previous.unicode.length
            : !next.unicode.trim() || next.style !== style) || next.font !== glyph.font || next.size !== glyph.size
            || next.y !== glyph.y || next.baselineRise !== glyph.baselineRise || next.rotation
            || Math.abs(next.x - previous.x - previous.advance) > 0.001) break;
          strikeWidth += next.advance; strikeEnd++;
        }
      }
      const doubleStrike = strikeStyle === "double" ? docxDoubleStrike(glyph.size, false, false, style.fontFamily, glyph.font) : undefined;
      const underline = (style.underline === 1 || style.underline === 3) && style.underlineOffset === undefined ? docxSingleUnderline(glyph.size, false, false, style.fontFamily, glyph.font) : undefined;
      const strike = style.fontStrike ? docxFontStrike(glyph.size, false, false, style.fontFamily, glyph.font, style.strike === "bold") : style.strike === true ? docxSingleStrike(glyph.size, false, false, style.fontFamily, glyph.font) : undefined;
      const doubleUnderline = style.underline === 2 ? docxDoubleUnderline(glyph.size, false, false, style.fontFamily, glyph.font) : undefined;
      const devicePattern = (style.underline === 4 || style.underline === 5) && style.autoKerning && !!textOriginOffset
        && !style.characterSpacing && !style.spaceExpansion && !style.verticalAlign
        && !style.escapementSize && !style.smallCaps && !style.emphasis && !style.border
        && !style.outline && !style.shadow && !style.emboss && !style.imprint
        && !glyph.rotation && !glyph.cluster && !glyph.bidiOriginOffset
        && glyph.unicode.length === 1 && (glyph.unicode >= " " && glyph.unicode <= "~" || glyph.unicode === "\u00a0");
      if (devicePattern && index > patternEnd) {
        patternEnd = index; patternLeft = left + paintOffset + glyphOffset; patternWidth = glyph.advance;
        // A hard blank owns its own portion; ordinary spaces share the pattern phase.
        while (glyphs[patternEnd]!.unicode !== "\u00a0" && patternEnd + 1 < glyphs.length) {
          const previous = glyphs[patternEnd]!, next = glyphs[patternEnd + 1]!;
          if (next.unicode.length !== 1 || next.unicode < " " || next.unicode > "~" || !sameDocxRunProperties(style, next.style)
            || next.font !== glyph.font || next.size !== glyph.size || next.y !== glyph.y
            || next.baselineRise !== glyph.baselineRise || next.rotation || next.cluster || next.bidiOriginOffset
            || next.index !== previous.index + previous.unicode.length
            || Math.abs(next.x - previous.x - previous.advance) > 0.05) break;
          patternWidth += next.advance; patternEnd++;
        }
      }
      if (devicePattern && index === patternEnd && style.underline === 4) {
        // Writer passes the complete portion width to drawWaveTextLine.
        // Keep its local paint origin and round the wave extent only once.
        const pattern = docxPatternUnderline(4, 0, patternWidth, 0, glyph.size, false, false, style.fontFamily, glyph.font);
        const paint = style.underlineColor ?? style.color ?? "000000";
        content.push({kind: "graphics-group", ops: [
          {kind: "state-op", operator: "cm", operands: [1, 0, 0, 1, patternLeft, bottom].map(value => cosNumber(value))},
          {kind: "state-op", operator: "RG", operands: [0, 2, 4].map(i => cosNumber(parseInt(paint.slice(i, i + 2), 16) / 255))},
          {kind: "state-op", operator: "w", operands: [cosNumber(pattern.strokeWidth)]},
          {kind: "path-op", segments: [...pattern.segments], paint: "S"}
        ]});
      }
      if (devicePattern && index === patternEnd && style.underline === 5) {
        const metrics = docxSingleUnderline(glyph.size, false, false, style.fontFamily, glyph.font);
        const paint = style.underlineColor ?? style.color ?? "000000";
        content.push({kind: "graphics-group", ops: [
          {kind: "state-op", operator: "cm", operands: [1, 0, 0, 1, patternLeft, bottom].map(value => cosNumber(value))},
          {kind: "state-op", operator: "RG", operands: [0, 2, 4].map(i => cosNumber(parseInt(paint.slice(i, i + 2), 16) / 255))},
          {kind: "state-op", operator: "w", operands: [cosNumber(metrics.width)]},
          {kind: "state-op", operator: "d", operands: [cosArray([cosNumber(metrics.width)]), cosNumber(0)]},
          {kind: "state-op", operator: "J", operands: [cosNumber(0)]},
          {kind: "path-op", segments: [{kind: "move", x: 0, y: -metrics.offset},
            {kind: "line", x: Math.trunc(Math.round(patternWidth * 120) / 12) / 10, y: -metrics.offset}], paint: "S"}
        ]});
      }
      if (!deviceUnderline && !devicePattern && style.underline && style.underline >= 4 && index > patternEnd) {
        patternEnd = index;
        let width = glyph.advance;
        // Keep one phase across ordinary spaces; hard blanks own their portion.
        while (style.underline >= 4 && style.underline <= 15 && !glyph.rotation
          && glyph.unicode.length === 1 && glyph.unicode >= " " && glyph.unicode <= "~" && patternEnd + 1 < glyphs.length) {
          const previous = glyphs[patternEnd]!, next = glyphs[patternEnd + 1]!;
          if (next.unicode.length !== 1 || next.unicode < " " || next.unicode > "~" || next.rotation || next.cluster || glyph.cluster
            || !sameDocxRunProperties(style, next.style) || next.font !== glyph.font || next.size !== glyph.size
            || next.y !== glyph.y || next.baselineRise !== glyph.baselineRise
            || next.index !== previous.index + previous.unicode.length
            || Math.abs(next.x - previous.x - previous.advance) > 0.05) break;
          width = next.x - glyph.x + next.advance; patternEnd++;
        }
        if (style.underline === 4) width += Math.min(0, style.characterSpacing ?? 0) / 20;
        const paint = style.underlineColor ? [0, 2, 4].map(i => parseInt(style.underlineColor!.slice(i, i + 2), 16) / 255) : rgb;
        drawDocxPatternUnderline(page,
          docxPatternUnderline(style.underline, left + (style.underline === 4 ? paintOffset + glyphOffset : bodyBidiOrigin ? paintOffset : 0), left + (style.underline === 4 ? paintOffset + glyphOffset : bodyBidiOrigin ? paintOffset : 0) + width, bottom, glyph.size, false, false, style.fontFamily, glyph.font), {r: paint[0]!, g: paint[1]!, b: paint[2]!});
      }
      for (const offset of [...(doubleUnderline ? doubleUnderline.offsets : style.underline && style.underline < 4 && !(style.underline === 3 && !glyph.unicode.trim()) ? [underline ? -underline.offset : (style.underlineOffset ?? -0.1) * glyph.size] : []), ...(doubleStrike?.offsets ?? (strikeStyle ? [glyph.size * 0.3] : []))]) {
        if (offset < 0 && (deviceUnderline || isolatedUnderline && index < underlineEnd) || offset > 0 && deviceStrike && index < strikeEnd) continue;
        const paint = offset < 0 && style.underlineColor ? [0, 2, 4].map(i => parseInt(style.underlineColor!.slice(i, i + 2), 16) / 255) : rgb;
        const thickness = offset < 0 && underline ? underline.width : offset < 0 && doubleUnderline ? doubleUnderline.width : offset > 0 && strike ? Math.round(strike.width * 20) / 20 : offset > 0 && doubleStrike ? doubleStrike.width : glyph.size * 0.05;
        const lineY = bottom + (offset > 0 && strike ? Math.round(strike.offset * 20) / 20 : offset);
        const local = offset > 0 && deviceStrike || offset < 0 && isolatedUnderline;
        content.push({kind: "graphics-group", ops: [
          ...(local ? [{kind: "state-op" as const, operator: "cm", operands: [1, 0, 0, 1, offset < 0 ? underlineLeft : strikeLeft, bottom].map(value => cosNumber(value))}] : []),
          {kind: "state-op", operator: "RG", operands: paint.map(value => cosNumber(value))},
          {kind: "state-op", operator: "w", operands: [cosNumber(thickness)]},
          {kind: "path-op", segments: [{kind: "move", x: local ? 0 : left, y: local ? lineY - bottom : lineY},
            {kind: "line", x: local ? offset < 0 ? Math.trunc(Math.round(underlineWidth * 120) / 12) / 10 : Math.trunc(strikeWidth * 10 + 1e-9) / 10 : left + glyph.advance, y: local ? lineY - bottom : lineY}], paint: "S"}
        ]});
      }
    }
    if (style?.emphasis) {
      const segments = docxEmphasisPath(glyph.unicode, style.emphasis, x + glyph.x + paintOffset, y + glyph.y + rise, glyph.size, !!style.bold, !!style.italic, style.fontFamily, scale, glyph);
      if (segments.length) content.push({kind: "graphics-group", ops: [
        {kind: "state-op", operator: "rg", operands: rgb.map(value => cosNumber(value))},
        {kind: "path-op", segments, paint: "f*"}
      ]});
    }
    if (glyph.rotation) {
      reliefStyle = undefined;
      const left = x + glyph.x, bottom = y + glyph.y + rise;
      const drawings = content.splice(rotationStart);
      content.push({kind: "graphics-group", ops: [
        {kind: "state-op", operator: "cm", operands: [0, glyph.rotation, -glyph.rotation, 0, left + glyph.rotation * bottom, bottom - glyph.rotation * left].map(value => cosNumber(value))}, ...drawings
      ]});
    }
    if (glyph.cluster && glyph.cluster !== glyphs[index + 1]?.cluster)
      content.push({kind: "state-op", operator: "EMC", operands: []});
    // Generated suffixes own a separate blank portion. Paint it after the
    // marker underline: their small overlap makes stroke order observable.
    if (bodyBidiOrigin && style?.start === 0 && style.underlineTab === false
      && (style.underline === 1 && !style.outline || style.underline === 2)
      && (glyphs[index + 1]?.index ?? Infinity) >= style.end) {
      const tab = line.tabs?.find(tab => tab.style === style);
      const width = tab && docxNumberingTabUnderlineWidth(tab.advance, docxFitWidth(" ", tab.size, style.bold, !!style.italic, style.fontFamily));
      if (tab && width) {
        const single = style.underline === 1 ? docxSingleUnderline(tab.size, style.bold, !!style.italic, style.fontFamily, tab.font) : undefined;
        const metrics = single ? {width: single.width, offsets: [-single.offset]} : docxDoubleUnderline(tab.size, style.bold, !!style.italic, style.fontFamily, tab.font);
        const rise = style.baselineRise ?? docxScript(style.size ?? tab.size, style.verticalAlign, style.bold, style.italic, style.fontFamily, style.emphasis).baselineRise;
        const paint = style.underlineColor ?? style.color ?? "000000";
        content.push({kind: "graphics-group", ops: [
          // Complete the logical tab origin in twips, independently of the
          // marker's glyph origin. Keep the baseline and stroke offset local.
          {kind: "state-op", operator: "cm", operands: [1, 0, 0, 1, Math.round((x + tab.x) * 20) / 20, y + rise].map(value => cosNumber(value))},
          {kind: "state-op", operator: "RG", operands: [0, 2, 4].map(i => cosNumber(parseInt(paint.slice(i, i + 2), 16) / 255))},
          {kind: "state-op", operator: "w", operands: [cosNumber(metrics.width)]},
          ...metrics.offsets.map(offset => ({kind: "path-op" as const,
            segments: [{kind: "move" as const, x: 0, y: offset}, {kind: "line" as const, x: width, y: offset}], paint: "S" as const}))
        ]});
      }
    }
  }
  if (link) {
    if (link.uri === continuation?.uri) link.rect[2] = continuation.right;
    finishLink();
  }
  if (deviceUnderline) {
    const metrics = docxSingleUnderline(first.size, false, false, underlineStyle.fontFamily, first.font);
    const double = underlineStyle.underline === 2 ? docxDoubleUnderline(first.size, false, false, underlineStyle.fontFamily, first.font) : undefined;
    const baseline = y + first.y + (first.baselineRise ?? underlineStyle.baselineRise ?? 0);
    let left = x + first.x + (hardBlankUnderline ? 0 : textOriginOffset), width = 0;
    for (const [index, glyph] of glyphs.entries()) {
      width += glyph.advance;
      const next = glyphs[index + 1];
      if (next && !(hardBlankUnderline && (glyph.unicode === "\u00a0" || next.unicode === "\u00a0"
        || (glyph.style?.color ?? "000000") !== (next.style?.color ?? "000000")
        || (glyph.style?.underlineColor ?? glyph.style?.color ?? "000000") !== (next.style?.underlineColor ?? next.style?.color ?? "000000")))) continue;
      const color = glyph.style?.underlineColor ?? glyph.style?.color ?? "000000";
      // Common text, color and hardblank portions complete separately in twips.
      // Their integer device spans do not move or serialize the shaped glyphs.
      const span = hardBlankUnderline ? Math.trunc(Math.round(width * 20) / 2) / 10
        : Math.trunc(Math.round(width * 120) / 12) / 10;
      content.push({kind: "graphics-group", ops: [
        {kind: "state-op", operator: "cm", operands: [1, 0, 0, 1, left, baseline].map(value => cosNumber(value))},
        {kind: "state-op", operator: "RG", operands: [0, 2, 4].map(i => cosNumber(parseInt(color.slice(i, i + 2), 16) / 255))},
        {kind: "state-op", operator: "w", operands: [cosNumber(double?.width ?? metrics.width)]},
        ...(double?.offsets ?? [-metrics.offset]).map(offset => ({kind: "path-op" as const,
          segments: [{kind: "move" as const, x: 0, y: offset}, {kind: "line" as const, x: span, y: offset}], paint: "S" as const}))
      ]});
      left += Math.round(width * 20) / 20;
      width = 0;
    }
  }
  if (line.storyDecorations) content.push({kind: "graphics-group", ops: [
    {kind: "state-op", operator: "cm", operands: [1, 0, 0, 1, x, y].map(value => cosNumber(value))}, ...line.storyDecorations
  ]});
  if (taggedLinks) {
    for (const [font, entry] of fonts) dictSet(pageFonts, entry.name, embedTrueTypeFontInCos(page.cosDoc, font, entry.glyphs));
    dictSet(page.getResourcesDict(), "Font", pageFonts);
    page.setContentAst([...page.getContentAst(), {kind: "graphics-group", ops: content}]);
  } else {
    const resources = cosDict({Font: cosDict(Object.fromEntries([...fonts].map(([font, entry]) => [entry.name, embedTrueTypeFontInCos(page.cosDoc, font, entry.glyphs)])))});
    const form = page.cosDoc.allocateObject(cosStream(serializeContentAst(content), {dict: cosDict({
      Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray([0, 0, page.width, page.height].map(value => cosNumber(value))), Resources: resources
    })}));
    const pageResources = page.getResourcesDict();
    const objects = page.cosDoc.resolveDict(dictGet(pageResources, "XObject")) ?? cosDict({});
    let name = `Bidi${objects.entries.length}`;
    while (dictGet(objects, name)) name += "_";
    dictSet(objects, name, form); dictSet(pageResources, "XObject", objects);
    page.setContentAst([...page.getContentAst(), {kind: "xobject", name}]);
  }
  for (const {image, x: offset} of line.images) {
    const {bytes, width, height, margins, crop} = image;
    const left = x + offset + (margins?.left ?? 0), bottom = y + (margins?.bottom ?? 0);
    if (image.textFrame) {image.textFrame.x = left; image.textFrame.y = bottom + height; continue;}
    if (image.opacity === 0) continue;
    const embedded = bytes[0] === 0x89 && bytes[1] === 0x50 ? doc.embedPng(bytes) : doc.embedJpg(bytes);
    const imageWidth = (crop ? width * 100000 / (100000 - crop[0] - crop[2]) : width) * (image.flipHorizontal ? -1 : 1);
    const imageHeight = crop ? height * 100000 / (100000 - crop[1] - crop[3]) : height;
    page.drawImage(embedded, {x: left + (image.flipHorizontal ? width : 0) - imageWidth * (crop?.[0] ?? 0) / 100000, y: bottom - imageHeight * (crop?.[3] ?? 0) / 100000, width: imageWidth, height: imageHeight});
    if (crop?.some(value => value !== 0)) {
      const nodes = page.getContentAst(), image = nodes.pop()!;
      nodes.push({kind: "graphics-group", ops: [
        {kind: "path-op", segments: [{kind: "rect", x: left, y: bottom, width, height}], paint: "n", clip: "W"}, image
      ]});
      page.setContentAst(nodes);
    }
    pictureOpacity(page, image.opacity);
    paintOdtPictureFrame(page, image.frameBorders, left, bottom, width, height, image.frameShadow, image.framePadding);
    paintOdtPictureGlow(doc, page, image.drawGlow, left, bottom, width, height);
    paintOdtPictureDrawShadow(doc, page, image.drawShadow, left, bottom, width, height);
    if (image.rotation) {
      const nodes = page.getContentAst(), drawing = nodes.pop()!;
      nodes.push({kind: "graphics-group", ops: [
        {kind: "state-op", operator: "cm", operands: docxImageRotationMatrix(image.rotation, left, bottom, width, height).map(value => cosNumber(value))}, drawing
      ]});
      page.setContentAst(nodes);
    }
  }
}

/** Paint the font portion rectangles without joining across RTL portions. */
export function* docxBidiBorderPaths(borders: readonly DocxShapedBorder[], x: number, y: number): Generator<PdfContentNode> {
  for (const box of borders) {
    const {border} = box;
    const children: PdfContentNode[] = [
      {kind: "state-op", operator: "RG", operands: [0, 2, 4].map(i => cosNumber(parseInt(border.color.slice(i, i + 2), 16) / 255))},
      {kind: "state-op", operator: "w", operands: [cosNumber(border.style === "double" ? border.width / 3 : border.width)]}
    ];
    if (border.style === "dotted" || border.style === "dashed") children.push(
      {kind: "state-op", operator: "d", operands: [cosArray((border.style === "dotted" ? [0.5, 1] : [8, 2.5]).map(value => cosNumber(value))), cosNumber(0)]},
      {kind: "state-op", operator: "J", operands: [cosNumber(0)]}
    );
    let edge = 0;
    for (const [start, y1, end, y2] of runBorderLines(border, x + box.left, x + box.right, y + box.top, y + box.bottom)) {
      let x1 = start, x2 = end;
      const joined = edge === 1 && box.joinRight || edge === 3 && box.joinLeft;
      // Joined portions have no side edge or inset, including the inner band.
      if (edge === 0) {if (box.joinLeft) x1 = x + box.left; if (box.joinRight) x2 = x + box.right - 0.05;}
      if (edge === 2) {if (box.joinRight) x1 = x + box.right - 0.05; if (box.joinLeft) x2 = x + box.left;}
      edge = (edge + 1) % 4;
      if (!joined) children.push({kind: "path-op", segments: [{kind: "move", x: x1, y: y1}, {kind: "line", x: x2, y: y2}], paint: "S"});
    }
    yield {kind: "graphics-group", ops: children};
  }
}

/** A mapped tab owns blank paint independently of glyphs and their origins. */
export function* docxBidiTabPaths(tabs: readonly DocxShapedTab<Pick<NonNullable<DocBlock["styles"]>[number], "underlineTab" | "underline" | "underlineColor" | "color" | "underlineOffset" | "strike" | "strikeWords" | "baselineRise" | "size" | "verticalAlign" | "bold" | "italic" | "fontFamily" | "emphasis">>[], x: number, y: number): Generator<PdfContentNode> {
  for (const tab of tabs) {
    const style = tab.style;
    if (!style) continue;
    const rise = style.baselineRise ?? docxScript(style.size ?? tab.size, style.verticalAlign, style.bold, style.italic, style.fontFamily, style.emphasis).baselineRise;
    if (!style.strikeWords && (style.strike === "double" || style.strike === true && style.underline !== 3)) {
      const single = style.strike === true ? docxSingleStrike(tab.size, false, false, style.fontFamily, tab.font) : undefined;
      const metrics = single ? {width: single.width, offsets: [single.offset]} : docxDoubleStrike(tab.size, false, false, style.fontFamily, tab.font);
      const color = style.color ?? "000000";
      yield {kind: "graphics-group", ops: [
        {kind: "state-op", operator: "cm", operands: [1, 0, 0, 1, 0, y + rise].map(value => cosNumber(value))},
        {kind: "state-op", operator: "RG", operands: [0, 2, 4].map(i => cosNumber(parseInt(color.slice(i, i + 2), 16) / 255))},
        {kind: "state-op", operator: "w", operands: [cosNumber(metrics.width)]},
        ...metrics.offsets.map(offset => ({kind: "path-op" as const, segments: [
          {kind: "move" as const, x: x + tab.x, y: offset},
          {kind: "line" as const, x: x + tab.x + tab.advance, y: offset}
        ], paint: "S" as const}))
      ]};
    }
    if (!style.underlineTab || style.underline !== 1 && style.underline !== 2) continue;
    const single = style.underline === 1 ? docxSingleUnderline(tab.size, false, false, style.fontFamily, tab.font) : undefined;
    const metrics = single ? {width: single.width, offsets: [style.underlineOffset === undefined ? -single.offset : style.underlineOffset * tab.size]}
      : docxDoubleUnderline(tab.size, false, false, style.fontFamily, tab.font);
    const color = style.underlineColor ?? style.color ?? "000000";
    // Writer decorates each blank portion on its 720dpi paint grid. Keep
    // these endpoints separate from the exact advance used for following text.
    yield {kind: "graphics-group", ops: [
      // Keep Writer's text origin separate from the local underline offset:
      // flattening them to absolute Y changes rasterized stroke edges.
      {kind: "state-op", operator: "cm", operands: [1, 0, 0, 1, 0, y + rise].map(value => cosNumber(value))},
      {kind: "state-op", operator: "RG", operands: [0, 2, 4].map(i => cosNumber(parseInt(color.slice(i, i + 2), 16) / 255))},
      {kind: "state-op", operator: "w", operands: [cosNumber(metrics.width)]},
      ...metrics.offsets.map(offset => ({kind: "path-op" as const, segments: [{kind: "move" as const, x: Math.round((x + tab.x) * 10) / 10, y: offset},
        {kind: "line" as const, x: Math.round((x + tab.x + tab.advance) * 10) / 10, y: offset}], paint: "S" as const}))
    ]};
  }
}
