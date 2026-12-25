import {odtNoteTable} from "./odt-note-table.js";
import {odtPageField, type OdtPageField} from "./odt-page-field.js";
import {resolveDocxLink} from "./retained-docx-link.js";
import {docxRunWidth} from "./docx-run-size.js";
import {odtPictureContour} from "./odt-picture-contour.js";
import {odtAutoContour} from "./odt-auto-contour.js";
import {odtSoftEdgeRadius} from "./odt-picture-soft-edge.js";
import {odtPictureGlow, type OdtPictureGlow} from "./odt-picture-glow.js";
import {odtPictureShadow} from "./odt-picture-shadow.js";
import {odtPictureDrawShadow, type OdtPictureDrawShadow} from "./odt-picture-draw-shadow.js";
import {odtPictureTone, retainOdtPictureTone} from "./odt-picture-tone.js";
import { odtImageRotation } from "./odt-image-rotation.js";
import { odtLowercase } from "./odt-lowercase.js";
import { odtCapitalize } from "./odt-capitalize.js";
import { docxDisplayUppercase } from "./docx-small-caps.js";
import { footnoteHeight, type FootnoteLine } from "./docx-footnotes.js";
import { DocxStoryLines, type DocxStoryStyle } from "./docx-stories.js";
import { retainOdtComment } from "./retained-odt-comments.js";
import { docxFontHeight, docxFontDescent, docxParagraphAscent, rtfSuperscript } from "./docx-font-height.js";
import { docxFontFamilies } from "./docx-run-font.js";
import { odfBorders, type OdpCellBorders } from "./odp-cell-borders.js";
import { yieldTurn } from "safe-bash-contracts/yield";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { RetainedXml } from "@poe-code/office-xml";
import { OfficeXml, type OfficeElement, SpanMap } from "./retained-office-xml.js";
import type { SofficeSnapshot } from "./retained-input.js";
import type { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import type { RetainedContentControl } from "./retained-blocks.js";
import { retainXmlText } from "./retained-xml-text.js";
import { RetainedSpans } from "./retained-spans.js";
import { retainOdfPageLayouts } from "./retained-odf-page-layout.js";
import { retainOdtFonts } from "./retained-odt-fonts.js";
import { retainOdtColors } from "./retained-odt-colors.js";
import { retainOdtFamilies, odtFontFamily } from "./retained-odt-families.js";
import { retainOdtTabs } from "./retained-odt-tabs.js";
import { retainOdtParagraphProperties } from "./retained-odt-paragraph-properties.js";
import {retainOdtDropCaps} from "./retained-odt-drop-caps.js";
import { retainOdtNoteDefaults } from "./retained-odt-note-defaults.js";
import { odtExportLineSpacing, retainOdtSpacing } from "./retained-odt-spacing.js";
import { retainOdtLists, type OdtListElement } from "./retained-odt-lists.js";
import { retainOdtInsertions } from "./retained-odt-insertions.js";
import { retainOdtBibliographySequence } from "./retained-odt-bibliography-sequence.js";
import { odfLineMarker } from "./odf-line-marker.js";
import { odfStrokeDash } from "./odf-stroke-dash.js";
import { odtLength } from "./odt-length.js";
import { odtFramePosition } from "./odt-frame-position.js";
import { ellipseArc } from "./ellipse-arc.js";
import { odfDrawTransform } from "./odf-draw-transform.js";
import { odtPictureOpacity, odtImageGamma, odtImageBlue, odtImagePath, odtImagePlacement, odtGraphicMargins, odtImageCrop, type OdtImageMargins } from "./odt-image.js";
import { readImageMetadataFromSource } from "@poe-code/image-ast";

/** ODT PDF blocks retain text, frame order and packaged media in caller storage. */
export async function retainOdtBlocks(xml: RetainedXml, storage: PagedStorage, signal: AbortSignal, blocks: RetainedOfficeBlocks, resources: SpanMap, stylesXml?: RetainedXml, bodyFontSize = 11, filterOptions?: string, sections?: IntegerTable, inputPath?: string, tabsRelativeToIndent = true): Promise<void> {
  const bookmarkBlocks = new IntegerTable(storage);
  blocks.bookmarks = async function* (snapshot, index) {
    const position = Number(await bookmarkBlocks.get(BigInt((snapshot.firstBlock + index) * 2)));
    const size = Number(await bookmarkBlocks.get(BigInt((snapshot.firstBlock + index) * 2 + 1)));
    for (let at = 0; at < size; at += 24) {
      signal.throwIfAborted();
      const bytes = await storage.read(position + at, 24), view = new DataView(bytes.buffer, bytes.byteOffset, 24);
      yield {offset: view.getFloat64(0), name: {position: view.getFloat64(8), size: view.getFloat64(16)}};
    }
  };
  const index = new OfficeXml(xml, storage, signal);
  await index.retain();
  const definitions = stylesXml ? new OfficeXml(stylesXml, storage, signal) : undefined;
  if (definitions) await definitions.retain();
  const insertions = await retainOdtInsertions(index, storage, signal);
  const font = await retainOdtFonts(index, definitions, storage, signal);
  const colors = await retainOdtColors(index, definitions, storage, signal);
  const underlineColors = await retainOdtColors(index, definitions, storage, signal, "text-underline-color");
  const overlineColors = await retainOdtColors(index, definitions, storage, signal, "text-overline-color");
  const backgrounds = await retainOdtColors(index, definitions, storage, signal, "background-color");
  const families = await retainOdtFamilies(index, definitions, storage, signal);
  const paragraphProperties = await retainOdtParagraphProperties(index, definitions, storage, signal);
  const dropCaps = await retainOdtDropCaps(index, definitions, storage, signal, blocks, font, colors);
  let noteParagraphProperties: typeof paragraphProperties | undefined;
  const spacing = await retainOdtSpacing(index, definitions, storage, signal);
  const lists = await retainOdtLists(index, definitions, storage, signal);
  const tabs = await retainOdtTabs(index, definitions, storage, signal);
  blocks.odtDefaultTabDistance = tabs.authoredDefaultDistance;
  const attribute = async (element: OfficeElement, name: string, maximum = 64, source = index) => {
    const range = await source.attribute(element, name);
    if (!range) return undefined;
    if (range.length > maximum) throw new Error("Invalid ODT image attribute");
    const decoder = new TextDecoder(); let value = "";
    for await (const bytes of source.xml.value(range, true)) value += decoder.decode(bytes, {stream: true});
    return value + decoder.decode();
  };
  let bibliographyNumbered = false, bibliographyByPosition = true;
  let bibliographyPrefix = "[", bibliographySuffix = "]";
  for (const source of [definitions, index]) {
    if (!source) continue;
    for await (const configuration of source.elements(0, source.count, ["bibliography-configuration"], true)) {
      bibliographyNumbered = ["true", "1"].includes(await attribute(configuration, "numbered-entries", 64, source) ?? "");
      bibliographyByPosition = !["false", "0"].includes(await attribute(configuration, "sort-by-position", 64, source) ?? "");
      bibliographyPrefix = await attribute(configuration, "prefix", 4096, source) ?? (bibliographyNumbered ? "[" : "");
      bibliographySuffix = await attribute(configuration, "suffix", 4096, source) ?? (bibliographyNumbered ? "]" : "");
    }
  }
  const bibliographyNumbers = bibliographyNumbered && bibliographyByPosition ? await retainOdtBibliographySequence(index, storage, signal) : undefined;
  const rubyStyles = new SpanMap(storage, signal);
  const pageStyles = new SpanMap(storage, signal), rowStyles = new SpanMap(storage, signal);
  const strokeDashes = new SpanMap(storage, signal), markers = new SpanMap(storage, signal);
  const graphicStyles = new SpanMap(storage, signal), cellStyles = new SpanMap(storage, signal), tableStyles = new SpanMap(storage, signal), columnStyles = new SpanMap(storage, signal);
  let defaultCellBorders = new Map<string, string>();
  let defaultVerticalAlign: string | undefined, defaultCellVerticalAlign: string | undefined, defaultMirror: string | undefined;
  let defaultClip: string | undefined, defaultColorMode: string | undefined;
  let defaultPositioning: Record<string, string> = {};
  let defaultMinimumRowHeight: number | undefined;
  let defaultFill: {fill?: string | undefined; fillColor?: string | undefined; opacity?: string | undefined} = {};
  let defaultCellFill: typeof defaultFill = {};
  let defaultStroke: {stroke?: string | undefined; strokeColor?: string | undefined; strokeWidth?: string | undefined; strokeOpacity?: string | undefined; strokeDash?: string | undefined; strokeLinejoin?: string | undefined; strokeLinecap?: string | undefined; markerStart?: string | undefined; markerEnd?: string | undefined; markerStartWidth?: string | undefined; markerEndWidth?: string | undefined; markerStartCenter?: string | undefined; markerEndCenter?: string | undefined} = {};
  let styleCount = 0, defaults: OdtImageMargins = {}, defaultPadding: OdtImageMargins = {}, defaultCellPadding: OdtImageMargins = {};
  const key = async (name: string) => {
    const bytes = new TextEncoder().encode(name);
    return {position: await storage.append(bytes), size: bytes.length};
  };
  for (const source of [definitions, index]) {
    if (!source) continue;
    for await (const marker of source.elements(0, source.count, ["marker"], true)) {
      const name = await attribute(marker, "name", 4096, source);
      const path = await attribute(marker, "d", 4096, source), viewBox = await attribute(marker, "viewBox", 256, source);
      if (name === undefined || path === undefined || viewBox === undefined) continue;
      // ViewBox origin translation cancels when docking by the polygon's own bounds.
      await markers.set(await key(name), await key(path));
    }
    for await (const dash of source.elements(0, source.count, ["stroke-dash"], true)) {
      const name = await attribute(dash, "name", 4096, source);
      if (name === undefined) continue;
      const attributes: Record<string, string> = {};
      for (const field of ["dots1", "dots1-length", "dots2", "dots2-length", "distance"]) {
        const value = await attribute(dash, field, 64, source);
        if (value !== undefined) attributes[field] = value;
      }
      const bytes = new TextEncoder().encode(JSON.stringify(attributes));
      await strokeDashes.set(await key(name), {position: await storage.append(bytes), size: bytes.length});
    }
    const pageStoryStyles = source === definitions ? (await source.elements(0, source.count, ["automatic-styles"]).next()).value : undefined;
    for await (const style of source.elements(0, source.count, ["style", "default-style"], true)) {
      const family = await attribute(style, "family", 64, source);
      // styles.xml automatic graphic styles belong to page stories, not body frames.
      if (family === "graphic" && pageStoryStyles && style.first > pageStoryStyles.open && style.first < pageStoryStyles.end) continue;
      if (family === "ruby") {
        const name = await attribute(style, "name", 4096, source);
        if (name === undefined) continue;
        let alignment: string | undefined, position: string | undefined;
        for await (const properties of source.elements(style.open + 1, style.end, ["ruby-properties"], true)) {
          alignment = await attribute(properties, "ruby-align", 64, source);
          position = await attribute(properties, "ruby-position", 64, source);
        }
        await rubyStyles.set(await key(name), await key(JSON.stringify({alignment, position, parent: await attribute(style, "parent-style-name", 4096, source)})));
        styleCount++;
        continue;
      }
      if (family === "table-row") {
        let height: number | undefined, minimumHeight: number | undefined;
        for await (const properties of source.elements(style.open + 1, style.end, ["table-row-properties"], true)) {
          const value = await attribute(properties, "row-height", 64, source);
          if (value !== undefined) height = odtLength(value);
          const minimum = await attribute(properties, "min-row-height", 64, source);
          if (minimum !== undefined) minimumHeight = odtLength(minimum);
        }
        if (height !== undefined && height < 0) throw new Error("Invalid ODP table row height");
        if (minimumHeight !== undefined && minimumHeight < 0) throw new Error("Invalid ODT minimum row height");
        if (await source.name(style.name) === "default-style") {
          defaultMinimumRowHeight = minimumHeight;
          continue;
        }
        const name = await attribute(style, "name", 4096, source);
        if (name === undefined) continue;
        const parent = await attribute(style, "parent-style-name", 4096, source);
        const bytes = new TextEncoder().encode(JSON.stringify({height, minimumHeight, parent}));
        await rowStyles.set(await key(name), {position: await storage.append(bytes), size: bytes.length});
        styleCount++;
        continue;
      }
      if (family === "table" || family === "table-column") {
        const name = await attribute(style, "name", 4096, source);
        if (name === undefined) continue;
        let width: number | undefined, relative: number | undefined, borderModel: string | undefined;
        let before: number | undefined, after: number | undefined;
        for await (const properties of source.elements(style.open + 1, style.end, [`${family}-properties`], true)) {
          const value = await attribute(properties, family === "table" ? "width" : "column-width", 64, source);
          if (value !== undefined) width = odtLength(value);
          borderModel = await attribute(properties, "border-model", 64, source) ?? borderModel;
          const top = await attribute(properties, "margin-top", 64, source), bottom = await attribute(properties, "margin-bottom", 64, source);
          if (top !== undefined) before = odtLength(top);
          if (bottom !== undefined) after = odtLength(bottom);
          const weight = await attribute(properties, "rel-column-width", 64, source);
          if (weight?.endsWith("*")) relative = Number(weight.slice(0, -1));
        }
        if (width !== undefined && width <= 0 || relative !== undefined && (!Number.isFinite(relative) || relative <= 0))
          throw new Error("Invalid ODT table width");
        const parent = await attribute(style, "parent-style-name", 4096, source);
        const bytes = new TextEncoder().encode(JSON.stringify({width, relative, borderModel, before, after, parent}));
        await (family === "table" ? tableStyles : columnStyles).set(await key(name), {position: await storage.append(bytes), size: bytes.length});
        styleCount++;
        continue;
      }
      if (family !== "graphic" && family !== "table-cell" && family !== "drawing-page") continue;
      const attributes = new Map<string, string>();
      let clip: string | undefined;
      for await (const properties of source.elements(style.open + 1, style.end, family === "table-cell" ? ["table-cell-properties", "graphic-properties"] : [`${family}-properties`], true)) {
        if (family === "graphic") clip = await attribute(properties, "clip", 280, source) ?? clip;
        for (const name of ["horizontal-pos", "horizontal-rel", "vertical-pos", "vertical-rel", "softedge-radius", "glow-radius", "glow-color", "glow-transparency", "wrap", "wrap-contour", "wrap-contour-mode", "run-through", "shadow", "shadow-offset-x", "shadow-offset-y", "shadow-color", "shadow-opacity", "shadow-blur", "color-inversion", "image-opacity", "luminance", "contrast", "green", "red", "margin", "margin-left", "margin-top", "margin-right", "margin-bottom", "padding", "padding-left", "padding-top", "padding-right", "padding-bottom", "fill", "fill-color", "background-color", "opacity", "stroke", "stroke-color", "stroke-width", "stroke-opacity", "stroke-dash", "stroke-linejoin", "stroke-linecap", "marker-start", "marker-end", "marker-start-width", "marker-end-width", "marker-start-center", "marker-end-center", "textarea-vertical-align", "vertical-align", "border", "border-top", "border-right", "border-bottom", "border-left", "visibility", "mirror", "color-mode", "blue", "gamma"]) {
          const value = await attribute(properties, name, ["stroke-dash", "marker-start", "marker-end"].includes(name) ? 4096 : 64, source);
          if (value !== undefined) attributes.set(name, value);
        }
      }
      const borders = family === "table-cell" || family === "graphic" ? Object.fromEntries([...attributes].filter(([name]) => name === "border" || name.startsWith("border-"))) : undefined;
      const verticalAlign = attributes.get("textarea-vertical-align") ?? (family === "table-cell" ? attributes.get("vertical-align") : undefined);
      const fill = {fill: attributes.get("fill"), fillColor: attributes.get("fill-color"), opacity: attributes.get("opacity")};
      if (family === "table-cell" && attributes.has("background-color")) {
        const background = attributes.get("background-color")!;
        fill.fill ??= background === "transparent" ? "none" : "solid";
        if (background !== "transparent") fill.fillColor ??= background;
      }
      const stroke = {stroke: attributes.get("stroke"), strokeColor: attributes.get("stroke-color"), strokeWidth: attributes.get("stroke-width"), strokeOpacity: attributes.get("stroke-opacity"), strokeDash: attributes.get("stroke-dash"), strokeLinejoin: attributes.get("stroke-linejoin"), strokeLinecap: attributes.get("stroke-linecap"), markerStart: attributes.get("marker-start"), markerEnd: attributes.get("marker-end"), markerStartWidth: attributes.get("marker-start-width"), markerEndWidth: attributes.get("marker-end-width"), markerStartCenter: attributes.get("marker-start-center"), markerEndCenter: attributes.get("marker-end-center")};
      const mirror = attributes.get("mirror"), colorMode = attributes.get("color-mode");
      const positioning = Object.fromEntries([...attributes].filter(([name]) => ["horizontal-pos", "horizontal-rel", "vertical-pos", "vertical-rel", "wrap", "wrap-contour", "wrap-contour-mode", "run-through"].includes(name)));
      const margins = odtGraphicMargins(attributes);
      const padding = odtGraphicMargins(attributes, "padding");
      if (await source.name(style.name) === "default-style") {
        if (family === "drawing-page") continue;
        if (family === "table-cell") { defaultCellVerticalAlign = verticalAlign; defaultCellPadding = padding; defaultCellFill = fill; defaultCellBorders = new Map(Object.entries(borders ?? {})); }
        else { defaultPositioning = positioning; defaultColorMode = colorMode; defaultClip = clip; defaultMirror = mirror; defaultVerticalAlign = verticalAlign; defaults = margins; defaultPadding = padding; defaultFill = fill; defaultStroke = stroke; }
        continue;
      }
      const name = await attribute(style, "name", 4096, source);
      if (name === undefined) continue;
      const parent = await attribute(style, "parent-style-name", 4096, source);
      const visibility = family === "drawing-page" ? attributes.get("visibility") : undefined;
      const value = new TextEncoder().encode(JSON.stringify({positioning, softEdgeRadius: odtSoftEdgeRadius(attributes.get("softedge-radius")), frameShadow: attributes.get("shadow"), drawGlow: family === "graphic" ? odtPictureGlow(attributes, parent) : undefined, drawShadow: family === "graphic" ? odtPictureDrawShadow(attributes, parent) : undefined, colorInversion: ["true", "1"].includes(attributes.get("color-inversion")?.trim() ?? ""), gamma: attributes.get("gamma"), blue: attributes.get("blue"), imageOpacity: attributes.get("image-opacity"), luminance: attributes.get("luminance"), contrast: attributes.get("contrast"), green: attributes.get("green"), red: attributes.get("red"), colorMode, clip, borders, margins, padding, parent, verticalAlign, visibility, mirror, ...fill, ...stroke}));
      const position = await storage.append(value);
      await (family === "drawing-page" ? pageStyles : family === "graphic" ? graphicStyles : cellStyles).set(await key(name), {position, size: value.length}); styleCount++;
    }
  }
  const margins = async (name: string | undefined, field: "margins" | "padding" = "margins", cell = false): Promise<OdtImageMargins> => {
    let result: OdtImageMargins = {}, remaining = styleCount + 1;
    while (name !== undefined) {
      if (!remaining--) throw new Error("Cyclic ODT style inheritance");
      const span = await (cell ? cellStyles : graphicStyles).get(await key(name));
      if (!span) break;
      const style = JSON.parse(new TextDecoder().decode(await storage.read(span.position, span.size))) as {margins: OdtImageMargins; padding: OdtImageMargins; parent?: string};
      result = {...style[field], ...result}; name = style.parent;
    }
    return {...(cell ? defaultCellPadding : field === "padding" ? defaultPadding : defaults), ...result};
  };
  const cellBorders = async (name: string | undefined): Promise<OdpCellBorders> => {
    let result: OdpCellBorders = {}, remaining = styleCount + 1;
    while (name !== undefined) {
      signal.throwIfAborted();
      if (!remaining--) throw new Error("Cyclic ODT style inheritance");
      const span = await cellStyles.get(await key(name));
      if (!span) break;
      const style = JSON.parse(new TextDecoder().decode(await storage.read(span.position, span.size))) as {borders?: Record<string, string>; parent?: string};
      result = {...odfBorders(new Map(Object.entries(style.borders ?? {})), presentation ? "presentation" : "table"), ...result}; name = style.parent;
    }
    return {...odfBorders(defaultCellBorders, presentation ? "presentation" : "table"), ...result};
  };
  const verticalAlign = async (name: string | undefined, cell = false): Promise<string | undefined> => {
    let remaining = styleCount + 1;
    while (name !== undefined) {
      if (!remaining--) throw new Error("Cyclic ODT style inheritance");
      const span = await (cell ? cellStyles : graphicStyles).get(await key(name));
      if (!span) break;
      const style = JSON.parse(new TextDecoder().decode(await storage.read(span.position, span.size))) as {verticalAlign?: string; parent?: string};
      if (style.verticalAlign !== undefined) return style.verticalAlign;
      name = style.parent;
    }
    return cell ? defaultCellVerticalAlign : defaultVerticalAlign;
  };
  const cellFill = async (name: string | undefined): Promise<string | undefined> => {
    let remaining = styleCount + 1;
    const paint: typeof defaultFill = {};
    while (name !== undefined) {
      signal.throwIfAborted();
      if (!remaining--) throw new Error("Cyclic ODT style inheritance");
      const span = await cellStyles.get(await key(name));
      if (!span) break;
      const style = JSON.parse(new TextDecoder().decode(await storage.read(span.position, span.size))) as typeof defaultFill & {parent?: string};
      paint.fill ??= style.fill; paint.fillColor ??= style.fillColor; name = style.parent;
    }
    if ((paint.fill ?? defaultCellFill.fill) !== "solid") return;
    const color = paint.fillColor ?? defaultCellFill.fillColor;
    if (color?.length !== 7 || color[0] !== "#" || !Array.from(color.slice(1)).every(char => "0123456789abcdefABCDEF".includes(char)))
      throw new Error("Invalid ODT cell fill color");
    return color.slice(1);
  };
  const graphicPaint = async (element: OfficeElement) => {
    let name = await attribute(element, "style-name", 4096), remaining = styleCount + 1;
    const paint: typeof defaultFill & typeof defaultStroke = {};
    while (name !== undefined) {
      signal.throwIfAborted();
      if (!remaining--) throw new Error("Cyclic ODT style inheritance");
      const span = await graphicStyles.get(await key(name));
      if (!span) break;
      const style = JSON.parse(new TextDecoder().decode(await storage.read(span.position, span.size))) as typeof paint & {parent?: string};
      paint.fill ??= style.fill; paint.fillColor ??= style.fillColor; paint.opacity ??= style.opacity;
      paint.stroke ??= style.stroke; paint.strokeColor ??= style.strokeColor; paint.strokeWidth ??= style.strokeWidth; paint.strokeOpacity ??= style.strokeOpacity; paint.strokeDash ??= style.strokeDash; paint.strokeLinejoin ??= style.strokeLinejoin; paint.strokeLinecap ??= style.strokeLinecap;
      for (const field of ["markerStart", "markerEnd", "markerStartWidth", "markerEndWidth", "markerStartCenter", "markerEndCenter"] as const) paint[field] ??= style[field];
      name = style.parent;
    }
    // Impress object defaults apply only after authored styles and document defaults.
    paint.fill ??= defaultFill.fill ?? "solid"; paint.fillColor ??= defaultFill.fillColor ?? "#729fcf"; paint.opacity ??= defaultFill.opacity;
    paint.stroke ??= defaultStroke.stroke; paint.strokeColor ??= defaultStroke.strokeColor; paint.strokeWidth ??= defaultStroke.strokeWidth; paint.strokeOpacity ??= defaultStroke.strokeOpacity; paint.strokeDash ??= defaultStroke.strokeDash; paint.strokeLinejoin ??= defaultStroke.strokeLinejoin; paint.strokeLinecap ??= defaultStroke.strokeLinecap;
    for (const field of ["markerStart", "markerEnd", "markerStartWidth", "markerEndWidth", "markerStartCenter", "markerEndCenter"] as const) paint[field] ??= defaultStroke[field];
    return paint;
  };
  const stroke = (paint: typeof defaultStroke) => {
    if (paint.stroke === "none") return;
    const color = paint.strokeColor ?? "#3465a4";
    if (color.length !== 7 || color[0] !== "#" || ![...color.slice(1)].every(char => "0123456789abcdefABCDEF".includes(char)))
      throw new Error("Invalid ODP stroke color");
    const width = odtLength(paint.strokeWidth ?? "0pt");
    if (width < 0) throw new Error("Invalid ODP stroke width");
    return {width, color: parseInt(color.slice(1), 16)};
  };
  const strokeDash = async (paint: typeof defaultStroke, width: number): Promise<number[]> => {
    if (paint.stroke !== "dash" || !paint.strokeDash) return [];
    const span = await strokeDashes.get(await key(paint.strokeDash));
    if (!span) return [];
    return odfStrokeDash(JSON.parse(new TextDecoder().decode(await storage.read(span.position, span.size))) as Record<string, string>, width);
  };
  const line = async (element: OfficeElement) => {
    const style = await graphicPaint(element), paint = stroke(style);
    if (!paint) return;
    const alpha = style.strokeOpacity;
    const opacity = alpha === undefined ? 1 : alpha.endsWith("%") ? Number(alpha.slice(0, -1)) / 100 : NaN;
    if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) throw new Error("Invalid ODP line opacity");
    if (opacity === 0) return;
    const start = {x: odtLength(await attribute(element, "x1") ?? "0pt"), y: odtLength(await attribute(element, "y1") ?? "0pt")};
    const end = {x: odtLength(await attribute(element, "x2") ?? "0pt"), y: odtLength(await attribute(element, "y2") ?? "0pt")};
    const transform = await attribute(element, "transform", 4096);
    if (transform) odfDrawTransform([start, end], transform);
    const marker = async (name: string | undefined, width: string | undefined, center: string | undefined, head: typeof start, tail: typeof start) => {
      if (!name) return;
      const path = await markers.get(await key(name));
      if (!path) return;
      const size = odtLength(width ?? "0.2cm");
      if (size < 0 || center !== undefined && center !== "true" && center !== "false") throw new Error("Invalid ODF line marker style");
      return odfLineMarker(new TextDecoder().decode(await storage.read(path.position, path.size)), size, center === "true", head, tail);
    };
    const startMarker = await marker(style.markerStart, style.markerStartWidth, style.markerStartCenter, start, end);
    const endMarker = await marker(style.markerEnd, style.markerEndWidth, style.markerEndCenter, end, start);
    await blocks.addLine({startMarker, endMarker, x1: start.x, y1: start.y, x2: end.x, y2: end.y, ...paint, opacity, cap: style.strokeLinecap === "round" ? 1 : style.strokeLinecap === "square" ? 2 : 0, dash: await strokeDash(style, paint.width)});
  };
  const rectangle = async (element: OfficeElement) => {
    const paint = await graphicPaint(element);
    const outline = stroke(paint);
    const alpha = paint.strokeOpacity;
    const strokeOpacity = alpha === undefined ? 1 : alpha.endsWith("%") ? Number(alpha.slice(0, -1)) / 100 : NaN;
    if (outline && (!Number.isFinite(strokeOpacity) || strokeOpacity < 0 || strokeOpacity > 1)) throw new Error("Invalid ODP rectangle stroke opacity");
    let color = -1, opacity = 1;
    if (paint.fill === "solid") {
      const fill = paint.fillColor;
      if (fill?.length !== 7 || fill[0] !== "#" || !Array.from(fill.slice(1)).every(char => "0123456789abcdefABCDEF".includes(char)))
        throw new Error("Invalid ODP rectangle fill color");
      const alpha = paint.opacity;
      opacity = alpha === undefined ? 1 : alpha.endsWith("%") ? Number(alpha.slice(0, -1)) / 100 : NaN;
      if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) throw new Error("Invalid ODP rectangle opacity");
      if (opacity > 0) color = parseInt(fill.slice(1), 16);
    }
    if (color < 0 && !outline) return;
    const x = odtLength(await attribute(element, "x") ?? "0pt"), y = odtLength(await attribute(element, "y") ?? "0pt");
    const width = odtLength(await attribute(element, "width")), height = odtLength(await attribute(element, "height"));
    if (width <= 0 || height <= 0) throw new Error("Invalid ODP rectangle dimensions");
    const transform = await attribute(element, "transform", 4096);
    const dash = outline ? await strokeDash(paint, outline.width) : [];
    const cornerRadius = Math.max(0, odtLength(await attribute(element, "corner-radius") ?? "0pt"));
    const corners = transform || dash.length ? [{x, y: y + height}, {x, y}, {x: x + width, y}, {x: x + width, y: y + height}] : undefined;
    // LibreOffice starts rectangle dashes at the bottom midpoint, toward the left.
    if (dash.length) corners!.unshift({x: x + width / 2, y: y + height});
    if (corners && transform) odfDrawTransform(corners, transform);
    await blocks.addRectangle({x, y, width, height, corners, cornerRadius, cap: paint.strokeLinecap === "round" ? 1 : paint.strokeLinecap === "square" ? 2 : 0, lineJoin: paint.strokeLinejoin === "miter" ? 0 : paint.strokeLinejoin === "bevel" ? 2 : 1, dash, color, opacity, stroke: outline?.color ?? -1, strokeWidth: outline?.width ?? 0, strokeOpacity});
    return color;
  };
  const tableProperties = async (element: OfficeElement, styles: SpanMap) => {
    let name = await attribute(element, "style-name", 4096), remaining = styleCount + 1;
    const result: {width?: number; relative?: number; borderModel?: string; before?: number; after?: number} = {};
    while (name !== undefined) {
      if (!remaining--) throw new Error("Cyclic ODT style inheritance");
      const span = await styles.get(await key(name));
      if (!span) break;
      const style = JSON.parse(new TextDecoder().decode(await storage.read(span.position, span.size))) as typeof result & {parent?: string};
      if (style.width !== undefined) result.width ??= style.width;
      if (style.relative !== undefined) result.relative ??= style.relative;
      if (style.borderModel !== undefined) result.borderModel ??= style.borderModel;
      if (style.before !== undefined) result.before ??= style.before;
      if (style.after !== undefined) result.after ??= style.after;
      name = style.parent;
    }
    return result;
  };
  const text = (first: number, end: number) => retainXmlText(storage, (async function* () {
    for (let at = first; at < end; at++) {
      const token = await index.token(at);
      if (token.kind === "text") yield* xml.read(token.range);
    }
  })(), signal);
  // Definitions remain in caller storage and are consumed only at a body anchor.
  const deletions = new SpanMap(storage, signal);
  for await (const changes of index.elements(0, index.count, ["tracked-changes"])) {
    for await (const region of index.elements(changes.open + 1, changes.end, ["changed-region"])) {
      const id = await attribute(region, "id", 4096);
      if (id === undefined) continue;
      for await (const deletion of index.elements(region.open + 1, region.end, ["deletion"])) {
        let first: number | undefined, end = 0;
        for await (const part of index.elements(deletion.open + 1, deletion.end, ["change-info", "p", "h"])) {
          if (await index.name(part.name) === "change-info") continue;
          first ??= part.first; end = part.end;
        }
        if (first !== undefined) await deletions.set(await key(id), {position: first, size: end - first});
      }
    }
  }
  let textFrame: {x: number; y: number; width: number; height: number; first: boolean; rotation: number; writer?: boolean | undefined; anchor?: number | undefined; verticalAlign?: string | undefined} | undefined;
  let tableFrame: typeof textFrame;
  let frameTextColor: bigint | undefined;
  let firstParagraph: number | undefined, lastParagraph: number | undefined;
  let endnotesStarted = false, inlinePictures = false;
  const formattedText = async (first: number, end: number, heading: boolean, element: OdtListElement, cell = false, inline = false): Promise<SofficeSnapshot & {styles: SofficeSnapshot; trim: number; alignments?: SofficeSnapshot; hasTabs: boolean; labelOffset: number; notes: FootnoteLine[]; bookmarks: SofficeSnapshot}> => {
    const runs = new RetainedSpans(storage, signal), formats = new RetainedSpans(storage, signal), bookmarks = new RetainedSpans(storage, signal);
    const alignments = cell ? new RetainedSpans(storage, signal) : undefined;
    const notes: FootnoteLine[] = [];
    const paragraphFont = await font(element, "paragraph");
    let {face, size, bold, italic, strikeWords, underlineWords, overlineWords, combine, rotation, emphasis, overline, underline, strike, textPosition, hidden, outline, shadow, relief, autoKerning, characterSpacing, horizontalScale, smallCaps, textTransform, turkishCase, westernLanguage, westernCountry, asianLanguage, asianCountry, complexLanguage, complexCountry} = paragraphFont;
    // Named paragraph styles own their weight; only unnamed headings use the fallback.
    if (heading && await attribute(element, "style-name", 4096)) bold ??= false;
    if (presentation) size ??= 18;
    let stack = 0, length = 0, trim = -1, last = 0, hasTabs = false;
    let cellParagraph = false;
    let wordStart: boolean = true, terminalSpace = false, rawSpace = false;
    let portionStart: number | undefined;
    let normalRun: {position: number; start: number; length: number} | undefined;
    let namedHint = 0, paintedHint = 0;
    let automaticFamily = false, paintedFamily: SofficeSnapshot | undefined;
    let sizeHint = false, paintedSizeHint: number | undefined;
    let underlineHint = false, paintedUnderlineHint: boolean | number | undefined;
    let strikeHint = false, paintedStrikeHint: typeof strike;
    let uri: SofficeSnapshot | undefined;
    let emptyParagraph: {start: number; size: number | undefined; bold: boolean | undefined; italic: boolean | undefined; family: bigint} | undefined;
    const retainEmptyParagraph = async () => {
      if (!emptyParagraph || length !== emptyParagraph.start) return;
      const bytes = new Uint8Array(120), view = new DataView(bytes.buffer);
      // Include the preceding separator so a final empty paragraph has an active
      // font when the cell measurer finishes its last line. No glyph is added.
      view.setFloat64(0, Math.max(0, length - 1)); view.setFloat64(8, length ? 2 : 1);
      view.setFloat64(16, Number(emptyParagraph.bold ?? false)); view.setFloat64(24, Number(emptyParagraph.italic ?? false));
      view.setFloat64(72, emptyParagraph.size ?? bodyFontSize); bytes[89] = Number(emptyParagraph.family);
      await formats.add({position: await storage.append(bytes), size: bytes.length});
      if (trim < 0) trim = length;
      last = length;
    };
    const list = element.list;
    let labelOffset = 0;
    if (list?.label) {
      const bytes = new TextEncoder().encode(list.label);
      await runs.add({position: await storage.append(bytes), size: bytes.length});
      length = last = bytes.length; trim = 0; hasTabs = list.label.includes("\t");
      if (!presentation && list.alignment) {
        const family = list.numbering?.font !== undefined ? odtFontFamily(list.numbering.font) : docxFontFamilies[Number(await families.get(BigInt(element.open)) ?? 0n) - 1];
        labelOffset = docxRunWidth(list.label.endsWith("\t") ? list.label.slice(0, -1) : list.label, list.numbering?.size ?? size ?? bodyFontSize, list.numbering?.bold ?? bold ?? heading, list.numbering?.italic ?? italic ?? false, family, autoKerning) / (list.alignment === "center" ? 2 : 1);
      }
      if (endnotesStarted || !presentation && (list.numbering?.font !== undefined || list.numbering?.size !== undefined || list.numbering?.bold !== undefined || list.numbering?.italic !== undefined || list.numbering?.strike !== undefined)) {
        // Authored list font properties apply only to the label; story labels otherwise use the paragraph font.
        const style = new Uint8Array(120), view = new DataView(style.buffer);
        view.setFloat64(8, bytes.length);
        view.setFloat64(16, Number(list.numbering?.bold ?? bold ?? heading)); view.setFloat64(24, Number(list.numbering?.italic ?? italic ?? false));
        view.setFloat64(72, list.numbering?.size ?? size ?? bodyFontSize);
        style[86] = Number(list.numbering?.strike ?? false);
        style[89] = list.numbering?.font !== undefined ? docxFontFamilies.indexOf(odtFontFamily(list.numbering.font) ?? "Helvetica") + 1 : Number(await families.get(BigInt(element.open)) ?? 0n);
        if (list.numbering?.font !== undefined) {
          const face = new TextEncoder().encode(list.numbering.font);
          view.setFloat64(96, await storage.append(face)); view.setFloat64(104, face.length);
        }
        await formats.add({position: await storage.append(style), size: style.length});
      }
    }
    let ruby: import("./docx-ruby.js").DocxRuby | undefined;
    let rubyRange: {base: OfficeElement; annotation: OfficeElement; end: number} | undefined;
    let placeholderEnd = -1, textControlEnd = -1;
    let textControl: {value: SofficeSnapshot; description?: SofficeSnapshot | undefined; checked?: boolean | undefined} | undefined;
    let contentControl: RetainedContentControl | undefined, contentControlEnd = -1;
    let formText = false;
    let documentField: {end: number; emitted: boolean; value: typeof blocks.documentTitle} | undefined;
    let resume: {at: number; first: number; end: number; face: typeof face; size: typeof size; bold: typeof bold; italic: typeof italic; strikeWords: boolean | undefined; underlineWords: boolean | undefined; overlineWords: boolean | undefined; combine: typeof combine; rotation: typeof rotation; emphasis: typeof emphasis; overline: typeof overline; underline: typeof underline; strike: typeof strike; textPosition: typeof textPosition; hidden: typeof hidden; outline: typeof outline; shadow: typeof shadow; relief: typeof relief; autoKerning: typeof autoKerning; characterSpacing: typeof characterSpacing; horizontalScale: typeof horizontalScale; smallCaps: typeof smallCaps; textTransform: typeof textTransform; turkishCase: typeof turkishCase; westernLanguage: typeof westernLanguage; westernCountry: typeof westernCountry; asianLanguage: typeof asianLanguage; asianCountry: typeof asianCountry; complexLanguage: typeof complexLanguage; complexCountry: typeof complexCountry} | undefined;
    for (let at = first; at < end || resume; at++) {
      if (at >= end && resume) {
        ({at, end, face, size, bold, italic, strikeWords, underlineWords, overlineWords, combine, rotation, emphasis, overline, underline, strike, textPosition, hidden, outline, shadow, relief, autoKerning, characterSpacing, horizontalScale, smallCaps, textTransform, turkishCase, westernLanguage, westernCountry, asianLanguage, asianCountry, complexLanguage, complexCountry} = resume);
        resume = undefined;
        if (at >= end) break;
      }
      // Visit annotation before base so the existing ruby shaper keeps both
      // rows together, while each row restores its own character-style scope.
      if (rubyRange && ruby) {
        if (ruby.annotation && at > rubyRange.annotation.end) {
          at = rubyRange.base.first;
          ruby = {...ruby, annotation: false};
        } else if (!ruby.annotation && at > rubyRange.base.end) {
          at = rubyRange.end;
          ruby = undefined; rubyRange = undefined;
        }
      }
      const token = await index.token(at);
      if (token.kind === "start-name" && await index.name(token.range) === "ruby") {
        if (ruby) throw new Error("Unsupported nested ODT ruby");
        for await (const pair of index.elements(at, end, ["ruby"], true)) {
          let alignment: string | undefined, position: string | undefined;
          let name = await attribute(pair, "style-name", 4096);
          for (let visited = 0; name; visited++) {
            signal.throwIfAborted();
            if (visited >= styleCount) throw new Error("Invalid ODT ruby style inheritance cycle");
            const record = await rubyStyles.get(await key(name));
            if (!record) break;
            const style = JSON.parse(new TextDecoder().decode(await storage.read(record.position, record.size))) as {alignment?: string; position?: string; parent?: string};
            alignment ??= style.alignment; position ??= style.position; name = style.parent;
          }
          if (position && position !== "above") throw new Error(`Unsupported ODT ruby position: ${position}`);
          const align = alignment === "distribute-space" ? "distributeSpace" : alignment === "distribute-letter" ? "distributeLetter" : alignment ?? "center";
          if (align !== "center" && align !== "left" && align !== "right" && align !== "distributeSpace" && align !== "distributeLetter") throw new Error(`Unsupported ODT ruby alignment: ${alignment}`);
          const base = (await index.elements(pair.open + 1, pair.end, ["ruby-base"]).next()).value;
          const annotation = (await index.elements(pair.open + 1, pair.end, ["ruby-text"]).next()).value;
          if (!base || !annotation) throw new Error("Invalid ODT ruby ranges");
          ruby = {id: pair.first, annotation: true, alignment: align};
          rubyRange = {base, annotation, end: pair.end};
          at = annotation.first - 1;
          break;
        }
        continue;
      }
      if (at >= contentControlEnd) contentControl = undefined;
      if (!blocks.authoredOdtTabStops && token.kind === "start-name" && await index.name(token.range) === "content-control") {
        for await (const field of index.elements(at, end, ["content-control"], true)) {
          const combo = ["true", "1"].includes(await attribute(field, "combobox") ?? "");
          const dropdown = ["true", "1"].includes(await attribute(field, "dropdown") ?? "");
          const date = !combo && !dropdown && ["true", "1"].includes(await attribute(field, "date") ?? "");
          if (!combo && !dropdown && !date) break;
          const choices = new RetainedSpans(storage, signal);
          if (!date) for await (const item of index.elements(field.open + 1, field.end, ["list-item"], true)) {
            const label = await index.attribute(item, "display-text") ?? await index.attribute(item, "value");
            const span = label ? await retainXmlText(storage, xml.read(label), signal, false) : {position: 0, size: 0};
            const bytes = new Uint8Array(16), view = new DataView(bytes.buffer);
            view.setFloat64(0, span.position); view.setFloat64(8, span.size);
            await choices.add({position: await storage.append(bytes), size: bytes.length});
          }
          const value = await retainXmlText(storage, (async function* () {
            for (let part = field.open + 1; part < field.end; part++) {
              const token = await index.token(part);
              if (token.kind === "text") yield* xml.read(token.range);
            }
          })(), signal, false);
          const alias = await index.attribute(field, "alias");
          const format = date ? await index.attribute(field, "date-format") : undefined;
          contentControl = {value, choices: date ? undefined : await choices.finish(), selectionOnly: !combo,
            dateFormat: date ? format ? await retainXmlText(storage, xml.read(format), signal, false) : {position: 0, size: 0} : undefined,
            description: alias ? await retainXmlText(storage, xml.read(alias), signal, false) : undefined};
          contentControlEnd = field.end;
          break;
        }
      }
      if (token.kind === "start-name" && ["fieldmark-start", "fieldmark-end"].includes(await index.name(token.range))) {
        const starting = await index.name(token.range) === "fieldmark-start";
        for await (const field of index.elements(at, end, ["fieldmark-start", "fieldmark-end"], true)) {
          if (starting ? await attribute(field, "type") === "vnd.oasis.opendocument.field.FORMTEXT" : formText) {
            if (starting && formText) throw new Error("Unsupported nested ODT text field");
            formText = starting;
            // Zero-length boundary runs retain empty fields without inserting glyphs.
            const bytes = new Uint8Array(120), view = new DataView(bytes.buffer);
            view.setFloat64(0, length);
            const payload = new TextEncoder().encode(JSON.stringify({formTextBoundary: starting ? "start" : "end"}));
            view.setFloat64(48, await storage.append(payload)); view.setFloat64(56, payload.length);
            bytes[118] = 2;
            await formats.add({position: await storage.append(bytes), size: bytes.length});
            normalRun = undefined;
            if (trim < 0) trim = length;
            last = length; terminalSpace = false;
          }
          at = field.end;
          break;
        }
        continue;
      }
      let checkbox: boolean | undefined, checkboxEnd = at;
      let dropdown: SofficeSnapshot | undefined, dropdownEnd = at;
      if (token.kind === "start-name" && await index.name(token.range) === "fieldmark") {
        for await (const field of index.elements(at, end, ["fieldmark"], true)) {
          if (!blocks.authoredOdtTabStops && await attribute(field, "type") === "vnd.oasis.opendocument.field.FORMDROPDOWN") {
            let selected = 0;
            for await (const parameter of index.elements(field.open + 1, field.end, ["param"], true)) {
              if (await attribute(parameter, "name") !== "Dropdown_Selected") continue;
              const value = Number(await attribute(parameter, "value"));
              if (Number.isSafeInteger(value) && value >= 0) selected = value;
            }
            dropdown = {position: 0, size: 0}; dropdownEnd = field.end;
            // Replay the field's parameters so only its selected label is retained.
            // Choices can precede the index and need no in-memory list or size cap.
            let choice = 0;
            for await (const parameter of index.elements(field.open + 1, field.end, ["param"], true)) {
              if (await attribute(parameter, "name") !== "Dropdown_ListEntry" || choice++ !== selected) continue;
              const value = await index.attribute(parameter, "value");
              if (value) dropdown = await retainXmlText(storage, xml.read(value), signal, false);
              break;
            }
          }
          if (blocks.authoredOdtTabStops && await attribute(field, "type") === "vnd.oasis.opendocument.field.FORMDROPDOWN") {
            const entries = new RetainedSpans(storage, signal);
            let selected = 0;
            for await (const parameter of index.elements(field.open + 1, field.end, ["param"], true)) {
              const name = await attribute(parameter, "name"), value = await index.attribute(parameter, "value");
              if (name === "Dropdown_Selected" && value && value.length <= 10) {
                const result = Number(await attribute(parameter, "value"));
                if (Number.isSafeInteger(result) && result >= 0) selected = result;
              } else if (name === "Dropdown_ListEntry") {
                const span = value ? await retainXmlText(storage, xml.read(value), signal, false) : {position: 0, size: 0};
                const bytes = new Uint8Array(16), view = new DataView(bytes.buffer);
                view.setFloat64(0, span.position); view.setFloat64(8, span.size);
                await entries.add({position: await storage.append(bytes), size: bytes.length});
              }
            }
            // Point fields own a zero-length style at their original text offset.
            // Labels stay in caller storage rather than growing an in-memory list.
            const payload = new TextEncoder().encode(JSON.stringify({documentField: {
              name: "form-dropdown", id: field.first, fixed: false, form: {}, selected, entries: await entries.finish()
            }}));
            const bytes = new Uint8Array(120), view = new DataView(bytes.buffer);
            view.setFloat64(0, length);
            view.setFloat64(48, await storage.append(payload)); view.setFloat64(56, payload.length);
            bytes[118] = 2;
            await formats.add({position: await storage.append(bytes), size: bytes.length});
            normalRun = undefined;
            rawSpace = terminalSpace = false;
            if (trim < 0) trim = length;
            last = length;
            at = field.end;
          }
          if (await attribute(field, "type") === "vnd.oasis.opendocument.field.FORMCHECKBOX") {
            checkbox = false; checkboxEnd = field.end;
            for await (const parameter of index.elements(field.open + 1, field.end, ["param"], true))
              if (await attribute(parameter, "name") === "Checkbox_Checked") checkbox = await attribute(parameter, "value") === "true";
          }
          break;
        }
      }
      if (at >= textControlEnd) textControl = undefined;
      if (!textControl && token.kind === "start-name" && await index.name(token.range) === "content-control") {
        for await (const field of index.elements(at, end, ["content-control"], true)) {
          let editable = true;
          for (const kind of ["combobox", "combo-box", "dropdown", "date", "picture"])
            if (["true", "1"].includes(await attribute(field, kind) ?? "")) editable = false;
          if (!editable) break;
          // Retain the complete value before layout splits it into styled runs
          // and lines. The shared PDF writer owns field identity and clipping.
          const value = new RetainedSpans(storage, signal);
          for (let part = field.open + 1; part < field.end; part++) {
            const token = await index.token(part);
            if (token.kind === "text") await value.add(await retainXmlText(storage, xml.read(token.range), signal, false));
            else if (token.kind === "start-name") {
              const name = await index.name(token.range);
              if (name === "line-break" || name === "tab") await value.add({position: await storage.append(Uint8Array.of(name === "tab" ? 9 : 10)), size: 1});
              else if (name === "s") for await (const spaces of index.elements(part, field.end, ["s"], true, true)) {
                const count = Number(await attribute(spaces, "c") ?? 1);
                if (!Number.isSafeInteger(count) || count < 1) throw new Error("Invalid ODT space count");
                const position = storage.allocate(count), bytes = new Uint8Array(Math.min(count, 16384)).fill(32);
                for (let offset = 0; offset < count; offset += bytes.length) {
                  await yieldTurn(signal);
                  await storage.write(position + offset, bytes.subarray(0, Math.min(bytes.length, count - offset)));
                }
                await value.add({position, size: count});
                break;
              }
            }
          }
          const alias = await index.attribute(field, "alias");
          textControl = {value: await value.finish(), description: alias ? await retainXmlText(storage, xml.read(alias), signal, false) : undefined,
            checked: ["true", "1"].includes(await attribute(field, "checkbox") ?? "") ? ["true", "1"].includes(await attribute(field, "checked") ?? "") : undefined};
          textControlEnd = field.end;
          break;
        }
      }
      let placeholderRun: SofficeSnapshot | undefined;
      let placeholderDescription: SofficeSnapshot | undefined;
      if (token.kind === "start-name" && await index.name(token.range) === "placeholder") {
        for await (const field of index.elements(at, end, ["placeholder"], true)) {
          if (await attribute(field, "placeholder-type") === "text") {
            placeholderEnd = field.end;
            let label = await retainXmlText(storage, (async function* () {
              for (let part = field.open + 1; part < field.end; part++) {
                const token = await index.token(part);
                if (token.kind === "text") yield* xml.read(token.range);
              }
            })(), signal, false);
            // Writer normalizes the authored name, then lays out its angle-bracket
            // expansion even when PDF painting hides the field (including <>).
            if (label.size && (await storage.read(label.position, 1))[0] === 60) label = {position: label.position + 1, size: label.size - 1};
            if (label.size && (await storage.read(label.position + label.size - 1, 1))[0] === 62) label = {position: label.position, size: label.size - 1};
            const position = await storage.append(Uint8Array.of(60));
            for (let offset = 0; offset < label.size; offset += 16384) {
              await yieldTurn(signal);
              await storage.append(await storage.read(label.position + offset, Math.min(16384, label.size - offset)));
            }
            await storage.append(Uint8Array.of(62));
            placeholderRun = {position, size: label.size + 2};
            const description = await index.attribute(field, "description");
            if (description) placeholderDescription = await retainXmlText(storage, xml.read(description), signal, false);
          }
          break;
        }
      }
      const placeholder = at < placeholderEnd;
      if (documentField && at >= documentField.end) documentField = undefined;
      if (token.kind === "start-name" && ["title", "keywords", "subject", "editing-cycles", "description", "creator"].includes(await index.name(token.range))) {
        for await (const field of index.elements(at, end, ["title", "keywords", "subject", "editing-cycles", "description", "creator"], true)) {
          if (await attribute(field, "fixed") !== "true") documentField = {end: field.end, emitted: false, value: await index.name(field.name) === "keywords" ? blocks.documentKeywords : await index.name(field.name) === "title" ? blocks.documentTitle : await index.name(field.name) === "subject" ? blocks.documentSubject : await index.name(field.name) === "editing-cycles" ? blocks.documentRevision : await index.name(field.name) === "description" ? blocks.documentDescription : blocks.documentModified ? blocks.documentLastEditor : undefined};
          break;
        }
      }
      if (!resume && token.kind === "start-name" && ["change", "change-start"].includes(await index.name(token.range))) {
        for await (const anchor of index.elements(at, end, ["change", "change-start"], true)) {
          const id = await attribute(anchor, "change-id", 4096);
          const name = id === undefined ? undefined : await key(id);
          const deletion = name && await deletions.get(name);
          if (deletion?.size) {
            await deletions.set(name!, {position: 0, size: 0});
            resume = {at: anchor.end + 1, first: deletion.position, end, face, size, bold, italic, strikeWords, underlineWords, overlineWords, combine, rotation, emphasis, overline, underline, strike, textPosition, hidden, outline, shadow, relief, autoKerning, characterSpacing, horizontalScale, smallCaps, textTransform, turkishCase, westernLanguage, westernCountry, asianLanguage, asianCountry, complexLanguage, complexCountry};
            at = deletion.position - 1; end = deletion.position + deletion.size;
          }
          break;
        }
        continue;
      }
      if (token.kind === "start-name" && await index.name(token.range) === "annotation") {
        for await (const comment of index.elements(at, end, ["annotation"], true)) {
          await formats.add(await retainOdtComment(index, comment, storage, signal, length));
          blocks.hasComments = true;
          blocks.comments ??= blocks.odtComments.bind(blocks);
          at = comment.end; break;
        }
        continue;
      }
      if ((cell || inline) && token.kind === "start-name" && await index.name(token.range) === "frame") {
        for await (const image of index.elements(at, end, ["frame"], true)) {
          if (cell) await frame(image, false, trim < 0 ? 0 : length - trim);
          else if (["page", "paragraph"].includes(await attribute(image, "anchor-type") ?? "")) {
            // A text frame separates the authored blanks on either side of its anchor.
            if (!(await index.elements(image.open + 1, image.end, ["text-box"], true).next()).done) { terminalSpace = false; rawSpace = false; }
            at = image.end; break;
          }
          else if (await frame(image, false, undefined, {formats, offset: length, uri, size, bold, italic, family: await families.get(BigInt(at))})) {
            const bytes = new TextEncoder().encode("\ufffc");
            await runs.add({position: await storage.append(bytes), size: bytes.length});
            if (trim < 0) trim = length;
            last = length += bytes.length; terminalSpace = false; rawSpace = false;
          }
          at = image.end; break;
        }
        continue;
      }
      let citation: SofficeSnapshot | undefined, noteEnd = at, footnoteReference = false;
      let endnoteContent: NonNullable<Exclude<FootnoteLine, string>["content"]> & {id: number} | undefined;
      if (token.kind === "start-name" && await index.name(token.range) === "note") {
        for await (const note of index.elements(at, end, ["note"], true)) {
          const kind = await attribute(note, "note-class");
          if (kind !== "footnote" && kind !== "endnote") break;
          const endnote = kind === "endnote";
          if (!endnote && (cell || textFrame)) throw new Error("Unsupported ODT footnote reference location");
          const margins = blocks.pageSize.margins;
          const width = blocks.pageSize.width - (margins?.left ?? 54) - (margins?.right ?? 54);
          for await (const marker of index.elements(note.open + 1, note.end, ["note-citation"])) {
            citation = await text(marker.open + 1, marker.end);
          }
          if (!citation?.size || citation.size > 4096) throw new Error("Invalid ODT note citation");
          if (endnote && !blocks.authoredOdtTabStops) { noteEnd = note.end; break; }
          noteParagraphProperties ??= await retainOdtParagraphProperties(index, definitions, storage, signal,
            await retainOdtNoteDefaults(index, definitions, storage, signal));
          footnoteReference = !endnote;
          const noteText = new RetainedSpans(storage, signal), noteStyles = new RetainedSpans(storage, signal), noteParagraphs = new RetainedSpans(storage, signal);
          const firstLine = notes.length;
          let noteLength = 0, firstParagraph = true;
          for await (const body of index.elements(note.open + 1, note.end, ["note-body"])) {
            for await (const nested of index.elements(body.open + 1, body.end, ["note"], true)) {
              throw new Error(`Unsupported nested ODT ${kind} at ${nested.open}`);
            }
            for await (const paragraph of index.elements(body.open + 1, body.end, ["p", "h"], true)) {
              const span = await formattedText(paragraph.open + 1, paragraph.end, false, paragraph);
              const resolved = await font(paragraph, "paragraph");
              const face = resolved.face && resolved.face.size <= 4096 ? new TextDecoder().decode(await storage.read(resolved.face.position, resolved.face.size)) : undefined;
              const base: DocxStoryStyle = {size: resolved.size ?? bodyFontSize, bold: !!resolved.bold, italic: !!resolved.italic,
                underline: resolved.underline ?? false, strike: resolved.strike ?? false, strikeWords: resolved.strikeWords, fontFamily: odtFontFamily(face)};
              const {indent, alignment} = await noteParagraphProperties(paragraph);
              const paragraphSpacing = await spacing(paragraph);
              const record = new Uint8Array(104), recordView = new DataView(record.buffer);
              recordView.setFloat64(0, paragraphSpacing.before === undefined ? 0 : Math.round(paragraphSpacing.before * 20) + 1);
              recordView.setFloat64(8, paragraphSpacing.after === undefined ? 0 : Math.round(paragraphSpacing.after * 20) + 1);
              const lineSpacing = odtExportLineSpacing(paragraphSpacing.lineSpacing, {size: base.size, sourceFontFamily: face});
              recordView.setFloat64(16, lineSpacing?.line ?? 0);
              recordView.setFloat64(24, lineSpacing?.rule === "exact" ? 1 : lineSpacing?.rule === "atLeast" ? 2 : 0);
              recordView.setFloat64(32, alignment === "center" ? 1 : alignment === "right" ? 2 : alignment === "both" ? 3 : 0);
              recordView.setFloat64(40, indent.left); recordView.setFloat64(48, indent.firstLine); recordView.setFloat64(56, indent.right);
              recordView.setBigUint64(72, BigInt(Math.round((base.size ?? bodyFontSize) * 2)) << 5n);
              recordView.setFloat64(88, resolved.face?.position ?? 0); recordView.setFloat64(96, resolved.face?.size ?? 0);
              await noteParagraphs.add({position: await storage.append(record), size: record.length});
              await noteText.add(span);
              await noteText.add({position: await storage.append(Uint8Array.of(30)), size: 1});
              for (let offset = 0; offset < span.styles.size; offset += 120) {
                const style = new Uint8Array(await storage.read(span.styles.position + offset, 120)), view = new DataView(style.buffer);
                view.setFloat64(0, view.getFloat64(0) - span.trim + noteLength);
                await noteStyles.add({position: await storage.append(style), size: style.length});
              }
              noteLength += span.size + 1;
              // RTF owns endnote pagination; retain authored paragraphs, not layout lines.
              if (endnote) continue;
              const lines = new DocxStoryLines(width - indent.left - indent.right,
                blocks.pageSize.height - footnoteHeight(notes), indent.firstLine);
              if (firstParagraph) {
                lines.add(new TextDecoder().decode(await storage.read(citation.position, citation.size)), base);
                lines.finishMarker();
                firstParagraph = false;
              }
              const add = async (start: number, end: number, style: DocxStoryStyle) => {
                const decoder = new TextDecoder();
                for (let offset = start; offset < end; offset += 16384) {
                  await yieldTurn(signal);
                  lines.add(decoder.decode(await storage.read(span.position + offset, Math.min(16384, end - offset)), {stream: true}), style);
                }
                lines.add(decoder.decode(), style);
              };
              let offset = 0;
              for await (const style of blocks.readStyles(span.styles.position, span.styles.size, -span.trim)) {
                const start = Math.max(0, style.start), end = Math.min(span.size, style.start + style.length);
                if (end <= start) continue;
                await add(offset, start, base);
                await add(start, end, {...base, ...style, size: style.size ?? base.size!, underline: style.underline ?? false, strike: style.strike ?? false});
                offset = end;
              }
              await add(offset, span.size, base);
              lines.endLine();
              for (const line of lines.lines) {
                for (const run of line.runs) run.x += indent.left;
                let ascent = 0, descent = 0;
                for (const run of line.runs) if ("text" in run) {
                  ascent = Math.max(ascent, docxParagraphAscent(run.size ?? bodyFontSize, run.bold, run.italic, run.fontFamily));
                  descent = Math.max(descent, Math.round(docxFontDescent(run.size ?? bodyFontSize, run.bold, run.italic, run.fontFamily) * 20) / 20);
                }
                notes.push({...line, height: ascent + descent || line.height, descent});
              }
            }
          }
          const retained = notes[firstLine];
          const content = {text: await noteText.finish(), styles: await noteStyles.finish(), paragraphs: await noteParagraphs.finish()};
          if (endnote) endnoteContent = {...content, id: note.open};
          else if (retained && typeof retained !== "string") retained.content = content;
          if (footnoteHeight(notes) > blocks.pageSize.height) throw new Error("Unsupported ODT footnotes: notes do not fit on page");
          noteEnd = note.end; break;
        }
      }
      if (token.kind === "start-name" && ["alphabetical-index-mark", "alphabetical-index-mark-start", "alphabetical-index-mark-end"].includes(await index.name(token.range))) {
        // Index marks have no ink, but end Writer's current text portion.
        if (!hidden) portionStart = length;
        continue;
      }
      if (token.kind === "start-name" && ["bookmark", "bookmark-start", "bookmark-end"].includes(await index.name(token.range))) {
        // Both range endpoints split paint portions; only the start owns a destination.
        if (!hidden) portionStart = length;
        if (await index.name(token.range) === "bookmark-end") continue;
        for await (const mark of index.elements(at, end, ["bookmark", "bookmark-start"], true, true)) {
          const name = await index.attribute(mark, "name");
          if (name && !hidden) {
            const span = {position: storage.allocate(0), size: 0};
            for await (const bytes of xml.value(name, true)) {
              signal.throwIfAborted();
              await storage.append(bytes); span.size += bytes.length;
            }
            const bytes = new Uint8Array(24), view = new DataView(bytes.buffer);
            view.setFloat64(0, length); view.setFloat64(8, span.position); view.setFloat64(16, span.size);
            await bookmarks.add({position: await storage.append(bytes), size: 24});
          }
          at = mark.open; break;
        }
        continue;
      }
      const pageCount = token.kind === "start-name" && await index.name(token.range) === "page-count";
      let pageField = false, pageFieldFormat = 0, fieldEnd = at;
      if (pageCount) for await (const field of index.elements(at, end, ["page-count"], true)) {
        const format = await attribute(field, "num-format");
        pageFieldFormat = format === undefined ? 0 : Math.max(0, ["1", "i", "I", "a", "A"].indexOf(format)) + 1;
        break;
      }
      let pageAdjustment: OdtPageField | undefined;
      let bibliography: SofficeSnapshot | undefined, bibliographyIdentifier: SofficeSnapshot | undefined;
      if ((bibliographyNumbers || !presentation && !bibliographyNumbered) && token.kind === "start-name" && await index.name(token.range) === "bibliography-mark") {
        for await (const mark of index.elements(at, end, ["bibliography-mark"], true)) {
          const number = await bibliographyNumbers?.get(BigInt(mark.first));
          if (number !== undefined) {
            const bytes = new TextEncoder().encode(`${bibliographyPrefix}${number}${bibliographySuffix}`);
            bibliography = {position: await storage.append(bytes), size: bytes.length};
          } else if (!bibliographyNumbered) {
            const identifier = await index.attribute(mark, "identifier");
            const position = storage.allocate(0);
            let size = 0, head = "";
            const decoder = new TextDecoder();
            const prefix = new TextEncoder().encode(bibliographyPrefix);
            await storage.append(prefix); size += prefix.length;
            if (identifier) for await (const bytes of xml.value(identifier, true)) {
              signal.throwIfAborted();
              if (head.length < 8) head = (head + decoder.decode(bytes, {stream: true})).trimStart().slice(0, 8);
              await storage.append(bytes); size += bytes.length;
            }
            // Imported DOCX CITATION marks already carry their title display.
            if (!head.startsWith("CITATION")) {
              const suffix = new TextEncoder().encode(bibliographySuffix);
              await storage.append(suffix); size += suffix.length;
              bibliography = {position, size};
            }
          }
          if (bibliography) {
            fieldEnd = mark.end;
            const identifier = await index.attribute(mark, "identifier");
            if (identifier) {
              const retained = {position: storage.allocate(0), size: 0};
              for await (const bytes of xml.value(identifier, true)) {
                signal.throwIfAborted();
                await storage.append(bytes); retained.size += bytes.length;
              }
              bibliographyIdentifier = retained;
            }
          }
          break;
        }
      }
      if (token.kind === "start-name" && await index.name(token.range) === "page-number") {
        for await (const field of index.elements(at, end, ["page-number"], true)) {
          const selection = await attribute(field, "select-page");
          if (selection === undefined || ["current", "next", "previous"].includes(selection)) {
            pageAdjustment = odtPageField(await attribute(field, "page-adjust"), selection);
            pageField = true;
            const format = await attribute(field, "num-format");
            pageFieldFormat = format === undefined ? 0 : Math.max(0, ["1", "i", "I", "a", "A"].indexOf(format)) + 1;
            fieldEnd = field.end;
          }
          break;
        }
      }
      const lineBreak = token.kind === "start-name" && await index.name(token.range) === "line-break";
      if (token.kind === "start-name" && ["p", "h"].includes(await index.name(token.range))) {
        // Cell text contains paragraph boundaries; each paragraph starts with its own style.
        await retainEmptyParagraph();
        if ((length || emptyParagraph) && at !== resume?.first) {
          await runs.add({position: await storage.append(Uint8Array.of(10)), size: 1});
          length++;
        }
        for await (const paragraph of index.elements(at, end, ["p", "h"], true, true)) {
          if (alignments) {
            const {alignment} = await paragraphProperties(paragraph);
            const bytes = new Uint8Array(16), view = new DataView(bytes.buffer);
            view.setFloat64(0, length);
            view.setFloat64(8, alignment === "center" ? 0.5 : alignment === "right" ? 1 : 0);
            await alignments.add({position: await storage.append(bytes), size: bytes.length});
          }
          wordStart = true; rawSpace = false;
          ({face, size, bold, italic, strikeWords, underlineWords, overlineWords, combine, rotation, emphasis, overline, underline, strike, textPosition, hidden, outline, shadow, relief, autoKerning, characterSpacing, horizontalScale, smallCaps, textTransform, turkishCase, westernLanguage, westernCountry, asianLanguage, asianCountry, complexLanguage, complexCountry} = await font(paragraph, "paragraph"));
          if (presentation) size ??= 18;
          if (cell && !presentation) emptyParagraph = {start: length, size, bold, italic,
            family: await families.get(BigInt(paragraph.open)) ?? 0n};
          cellParagraph = !(await index.token(paragraph.open)).empty;
          at = paragraph.open; break;
        }
      } else if (token.kind === "end-name" && ["p", "h"].includes(await index.name(token.range))) {
        // Cell indentation outside a paragraph is not an authored terminal space.
        cellParagraph = false;
      } else if (token.kind === "start-name" && await index.name(token.range) === "a") {
        uri = undefined;
        for await (const link of index.elements(at, end, ["a"], true, true)) {
          const href = await index.attribute(link, "href");
          if (href && !(await index.token(link.open)).empty) {
            const position = storage.allocate(0); let size = 0;
            // Decode the XML attribute exactly once and keep the destination in caller storage.
            for await (const bytes of xml.value(href, true)) {
              signal.throwIfAborted();
              await storage.append(bytes); size += bytes.length;
            }
            // ODT hrefs are relative to the package's content.xml stream.
            if (size) uri = inputPath ? await resolveDocxLink(storage, {position, size}, `${inputPath}/content.xml`, signal) : {position, size};
          }
          at = link.open; break;
        }
      } else if (token.kind === "end-name" && await index.name(token.range) === "a") {
        uri = undefined;
      } else if (token.kind === "start-name" && (await index.name(token.range) === "span" || ruby?.annotation && await index.name(token.range) === "ruby-text")) {
        for await (const span of index.elements(at, end, ["span", "ruby-text"], true, true)) {
          const resolved = await font(span, "text", {face, size, bold, italic, strikeWords, underlineWords, overlineWords, combine, rotation, emphasis, overline, underline, strike, textPosition, hidden, outline, shadow, relief, autoKerning, characterSpacing, horizontalScale, smallCaps, textTransform, turkishCase, westernLanguage, westernCountry, asianLanguage, asianCountry, complexLanguage, complexCountry});
          if (ruby?.annotation && !resolved.hasFontSize && await index.name(span.name) === "ruby-text") resolved.size = (size ?? bodyFontSize) / 2;
          if (emptyParagraph && length === emptyParagraph.start) emptyParagraph = {start: length,
            size: resolved.size, bold: resolved.bold, italic: resolved.italic,
            family: await families.get(BigInt(span.open)) ?? emptyParagraph.family};
          const hintStart = !presentation && !cell && !textFrame && !endnotesStarted && !hidden
            && !resolved.hidden && resolved.hasStyle ? length : -1;
          if ((await index.token(span.open)).empty) {
            if (hintStart >= 0) portionStart = length;
          } else {
            const bytes = new Uint8Array(200), view = new DataView(bytes.buffer);
            view.setFloat64(80, hintStart);
            view.setFloat64(88, hintStart >= 0 ? resolved.namedStyle : 0);
            view.setFloat64(96, namedHint);
            view.setFloat64(0, stack); view.setFloat64(8, sizeHint ? -size! : size ?? 0); view.setFloat64(16, italic === undefined ? NaN : Number(italic)); view.setFloat64(24, bold === undefined ? NaN : Number(bold));
            view.setFloat64(33, textPosition?.offset ?? NaN); view.setFloat64(41, textPosition?.scale ?? 100);
            bytes[32] = (strike === undefined ? 3 : strike === "double" ? 2 : Number(!!strike)) | (hidden ? 4 : 0) | (outline ? 8 : 0) | (shadow ? 16 : 0) | (relief === "embossed" ? 32 : relief === "engraved" ? 64 : relief === "none" ? 128 : 0);
            view.setFloat64(50, characterSpacing ?? NaN);
            // Scale is at most 32767; its spare high bit retains strike presence.
            view.setUint16(58, (horizontalScale ?? 0) | (strikeHint ? 32768 : 0));
            bytes[60] = (underlineWords === undefined ? 128 : underlineWords ? 64 : 0) | (strike === "bold" ? 32 : 0) | (smallCaps === undefined ? 2 : Number(smallCaps)) | ((textTransform === "none" ? 1 : textTransform === "uppercase" ? 2 : textTransform === "lowercase" ? 3 : textTransform === "capitalize" ? 4 : 0) << 2);
            bytes[61] = (strike === "X" ? 128 : strike === "/" ? 64 : 0) | (strikeWords === undefined ? 2 : Number(strikeWords)) | (autoKerning === undefined ? 8 : autoKerning ? 4 : 0) | (overline === "bold" ? 48 : overline === undefined ? 32 : overline ? 16 : 0);
            bytes[62] = (overlineWords === undefined ? 128 : overlineWords ? 64 : 0) | (turkishCase === undefined ? 32 : turkishCase ? 16 : 0) | (rotation === undefined ? 2 : rotation === 270 ? 3 : Number(rotation)) | (combine === undefined ? 8 : combine ? 4 : 0);
            bytes[63] = ((emphasis ?? 15) << 4) | (overline === "double-wave" ? 8 : overline === "dot-dot-dash" ? 7 : overline === "dot-dash" ? 6 : overline === "long-dash" ? 5 : overline === "dash" ? 4 : overline === "dotted" ? 3 : overline === "wave" ? 2 : Number(overline === "double"));
            // Keep automatic underline presence beside its value, independently of size.
            bytes[49] = (underline === undefined ? 127 : Number(underline)) | (underlineHint ? 128 : 0);
            // Font names are nonempty; their saved length sign retains declaration presence.
            view.setFloat64(64, face?.position ?? 0); view.setFloat64(72, automaticFamily ? -face!.size : face?.size ?? 0);
            view.setFloat64(104, westernLanguage?.position ?? 0); view.setFloat64(112, westernLanguage?.size ?? 0);
            view.setFloat64(120, westernCountry?.position ?? 0); view.setFloat64(128, westernCountry?.size ?? 0);
            view.setFloat64(136, asianLanguage?.position ?? 0); view.setFloat64(144, asianLanguage?.size ?? 0);
            view.setFloat64(152, asianCountry?.position ?? 0); view.setFloat64(160, asianCountry?.size ?? 0);
            view.setFloat64(168, complexLanguage?.position ?? 0); view.setFloat64(176, complexLanguage?.size ?? 0);
            view.setFloat64(184, complexCountry?.position ?? 0); view.setFloat64(192, complexCountry?.size ?? 0);
            stack = storage.allocate(200); await storage.write(stack, bytes);
            if (view.getFloat64(88)) namedHint = stack;
            automaticFamily ||= hintStart >= 0 && !resolved.namedStyle && resolved.hasFontFamily;
            // Size is positive; its saved sign retains declaration presence in
            // the existing paged stack without copying a hint set per run.
            sizeHint ||= hintStart >= 0 && !resolved.namedStyle && resolved.hasFontSize;
            underlineHint ||= hintStart >= 0 && !resolved.namedStyle && resolved.hasUnderline;
            strikeHint ||= hintStart >= 0 && !resolved.namedStyle && resolved.hasStrike;
            ({face, size, bold, italic, strikeWords, underlineWords, overlineWords, combine, rotation, emphasis, overline, underline, strike, textPosition, hidden, outline, shadow, relief, autoKerning, characterSpacing, horizontalScale, smallCaps, textTransform, turkishCase, westernLanguage, westernCountry, asianLanguage, asianCountry, complexLanguage, complexCountry} = resolved);
          }
          at = span.open; break;
        }
      } else if (token.kind === "end-name" && (await index.name(token.range) === "span" || ruby?.annotation && await index.name(token.range) === "ruby-text") && stack) {
        const bytes = await storage.read(stack, 200), view = new DataView(bytes.buffer, bytes.byteOffset, 200);
        westernLanguage = view.getFloat64(112) ? {position: view.getFloat64(104), size: view.getFloat64(112)} : undefined;
        westernCountry = view.getFloat64(128) ? {position: view.getFloat64(120), size: view.getFloat64(128)} : undefined;
        asianLanguage = view.getFloat64(144) ? {position: view.getFloat64(136), size: view.getFloat64(144)} : undefined;
        asianCountry = view.getFloat64(160) ? {position: view.getFloat64(152), size: view.getFloat64(160)} : undefined;
        complexLanguage = view.getFloat64(176) ? {position: view.getFloat64(168), size: view.getFloat64(176)} : undefined;
        complexCountry = view.getFloat64(192) ? {position: view.getFloat64(184), size: view.getFloat64(192)} : undefined;
        namedHint = view.getFloat64(96);
        // Compare effective byte offsets, after ordinary whitespace collapse.
        // Empty hints carry a boundary, never the discarded font's metrics.
        if (view.getFloat64(80) === length) portionStart = length;
        automaticFamily = view.getFloat64(72) < 0;
        face = view.getFloat64(72) ? {position: view.getFloat64(64), size: Math.abs(view.getFloat64(72))} : undefined;
        overlineWords = bytes[62]! & 128 ? undefined : !!(bytes[62]! & 64);
        turkishCase = bytes[62]! & 32 ? undefined : !!(bytes[62]! & 16);
        rotation = (bytes[62]! & 3) === 3 ? 270 : bytes[62]! & 2 ? undefined : !!(bytes[62]! & 1);
        combine = bytes[62]! & 8 ? undefined : !!(bytes[62]! & 4);
        strikeWords = bytes[61]! & 2 ? undefined : !!(bytes[61]! & 1);
        emphasis = (bytes[63]! >> 4) === 15 ? undefined : bytes[63]! >> 4;
        const savedOverline = bytes[63]! & 15;
        overline = savedOverline === 8 ? "double-wave" : savedOverline === 7 ? "dot-dot-dash" : savedOverline === 6 ? "dot-dash" : savedOverline === 5 ? "long-dash" : savedOverline === 4 ? "dash" : savedOverline === 3 ? "dotted" : savedOverline === 2 ? "wave" : savedOverline ? "double" : (bytes[61]! & 48) === 48 ? "bold" : bytes[61]! & 32 ? undefined : !!(bytes[61]! & 16);
        autoKerning = bytes[61]! & 8 ? undefined : !!(bytes[61]! & 4);
        underlineWords = bytes[60]! & 128 ? undefined : !!(bytes[60]! & 64);
        smallCaps = (bytes[60]! & 3) === 2 ? undefined : !!(bytes[60]! & 1);
        textTransform = ([undefined, "none", "uppercase", "lowercase", "capitalize"] as const)[(bytes[60]! >> 2) & 7];
        horizontalScale = (view.getUint16(58) & 32767) || undefined;
        strikeHint = !!(view.getUint16(58) & 32768);
        characterSpacing = Number.isNaN(view.getFloat64(50)) ? undefined : view.getFloat64(50);
        textPosition = Number.isNaN(view.getFloat64(33)) ? undefined : {offset: view.getFloat64(33), scale: view.getFloat64(41)};
        sizeHint = view.getFloat64(8) < 0;
        underlineHint = !!(bytes[49]! & 128);
        const savedUnderline = bytes[49]! & 127;
        stack = view.getFloat64(0); size = Math.abs(view.getFloat64(8)) || undefined; italic = Number.isNaN(view.getFloat64(16)) ? undefined : !!view.getFloat64(16); bold = Number.isNaN(view.getFloat64(24)) ? undefined : !!view.getFloat64(24); underline = savedUnderline === 127 ? undefined : savedUnderline > 1 ? savedUnderline : !!savedUnderline; strike = bytes[61]! & 128 ? "X" : bytes[61]! & 64 ? "/" : bytes[60]! & 32 ? "bold" : (bytes[32]! & 3) === 3 ? undefined : (bytes[32]! & 3) === 2 ? "double" : !!(bytes[32]! & 1); hidden = !!(bytes[32]! & 4); outline = !!(bytes[32]! & 8); shadow = !!(bytes[32]! & 16); relief = bytes[32]! & 32 ? "embossed" : bytes[32]! & 64 ? "engraved" : bytes[32]! & 128 ? "none" : undefined;
      } else if (token.kind === "start-name" && await index.name(token.range) === "tab") {
        if (hidden) continue;
        const position = await storage.append(new Uint8Array([9]));
        await runs.add({position, size: 1});
        const bytes = new Uint8Array(120), view = new DataView(bytes.buffer);
        view.setFloat64(0, length); view.setFloat64(8, 1);
        view.setFloat64(16, Number(bold ?? heading)); view.setFloat64(24, Number(italic ?? false));
        view.setFloat64(72, size ?? bodyFontSize);
        // Native tabs paint leaders with the authored face, like text runs.
        if (face && face.size <= 4096) {view.setFloat64(96, face.position); view.setFloat64(104, face.size);}
        bytes[89] = Number(await families.get(BigInt(at)) ?? 0n);
        const color = await colors.get(BigInt(at));
        if (color) bytes.set(new TextEncoder().encode((Number(color) - 1).toString(16).padStart(6, "0")), 80);
        await formats.add({position: await storage.append(bytes), size: bytes.length});
        if (trim < 0) trim = length;
        last = ++length; terminalSpace = false; rawSpace = false; hasTabs = true; wordStart = true;
      } else if (checkbox !== undefined || dropdown || placeholderRun || bibliography || citation || pageField || token.kind === "text" || pageCount || lineBreak || token.kind === "start-name" && await index.name(token.range) === "s") {
        if (hidden) { at = Math.max(at, noteEnd, fieldEnd, checkboxEnd, dropdownEnd, placeholderRun ? placeholderEnd : at); continue; }
        if (documentField?.emitted) continue;
        const counted = checkbox === undefined && !dropdown && !placeholderRun && !documentField && token.kind === "start-name" && !bibliography && !citation && !lineBreak && !pageCount && !pageField;
        let run;
        if (checkbox !== undefined) run = {position: await storage.append(new TextEncoder().encode("\ufffc")), size: 3};
        else if (dropdown) run = dropdown;
        else if (documentField) {
          run = documentField.value ?? {position: 0, size: 0};
          documentField.emitted = true;
        } else if (placeholderRun) run = placeholderRun;
        else if (bibliography) run = bibliography;
        else if (citation) run = citation;
        else if (pageField) run = {position: await storage.append(Uint8Array.of(49)), size: 1};
        else if (counted) {
          let count = 1;
          for await (const spaces of index.elements(at, end, ["s"], true, true)) {
            const value = await attribute(spaces, "c");
            if (value !== undefined) {
              count = Number(value);
              if (!Number.isSafeInteger(count) || count < 1) throw new Error("Invalid ODT space count");
            }
            break;
          }
          const position = storage.allocate(count);
          const buffer = new Uint8Array(Math.min(count, 16384)).fill(32);
          for (let offset = 0; offset < count; offset += buffer.length) {
            await yieldTurn(signal);
            await storage.write(position + offset, buffer.subarray(0, Math.min(buffer.length, count - offset)));
          }
          run = {position, size: count};
        } else run = pageCount ? {position: await storage.append(Uint8Array.of(49)), size: 1}
          : lineBreak ? {position: await storage.append(Uint8Array.of(10)), size: 1}
          : await retainXmlText(storage, xml.read(token.range), signal, false);
        if (!presentation && !dropdown && !documentField && !bibliography && !citation && !pageField && !pageCount && !lineBreak && !counted) {
          // Fold lexical TAB/LF/CR into U+0020 before recording displayed style offsets.
          // The state belongs to the paragraph, not a text span or storage chunk.
          let used = 0;
          for (let offset = 0; offset < run.size; offset += 16384) {
            await yieldTurn(signal);
            const bytes = new Uint8Array(await storage.read(run.position + offset, Math.min(16384, run.size - offset)));
            const whitespace = bytes.includes(9) || bytes.includes(10) || bytes.includes(13);
            let size = 0;
            for (const value of bytes) {
              const byte = value === 9 || value === 10 || value === 13 ? 32 : value;
              if (byte !== 32 || !rawSpace) bytes[size++] = byte;
              rawSpace = byte === 32;
            }
            if (whitespace || used !== offset || size !== bytes.length) await storage.write(run.position + used, bytes.subarray(0, size));
            used += size;
          }
          run = {...run, size: used};
        } else rawSpace = false;
        if ((textTransform === "uppercase" || textTransform === "lowercase" || textTransform === "capitalize") && !pageField && !pageCount && !citation) {
          // Match DOCX's PDF text preparation; keep source bytes and use displayed
          // UTF-8 lengths for subsequent runs when a case mapping changes the encoded length.
          const source = run, position = storage.allocate(0);
          const decoder = new TextDecoder("utf-8", {ignoreBOM: true}), encoder = new TextEncoder();
          let size = 0, previousCased = false, pendingSigma: number | undefined;
          for (let offset = 0; offset < source.size; offset += 16384) {
            await yieldTurn(signal);
            const chunk = await storage.read(source.position + offset, Math.min(16384, source.size - offset));
            const text = decoder.decode(chunk, {stream: offset + 16384 < source.size});
            const capitalized: ReturnType<typeof odtCapitalize> | undefined = textTransform === "capitalize" ? odtCapitalize(text, wordStart, turkishCase) : undefined;
            if (capitalized) wordStart = capitalized.wordStart;
            const bytes = encoder.encode(capitalized?.text ?? (textTransform === "uppercase" ? docxDisplayUppercase(text, turkishCase) : odtLowercase(text, turkishCase)));
            await storage.append(bytes);
            if (textTransform === "lowercase") {
              // Final sigma depends on word context across storage chunks. Both
              // forms occupy two UTF-8 bytes, so resolving it never moves runs.
              let at = position + size;
              for (const character of text) {
                if (!/\p{Case_Ignorable}/u.test(character)) {
                  const cased = /\p{Cased}/u.test(character);
                  if (pendingSigma !== undefined) {
                    await storage.write(pendingSigma, encoder.encode(cased ? "σ" : "ς"));
                    pendingSigma = undefined;
                  }
                  if (character === "Σ") {
                    if (previousCased) pendingSigma = at;
                    else await storage.write(at, encoder.encode("σ"));
                  }
                  previousCased = cased;
                }
                const lower = odtLowercase(character, turkishCase), point = lower.codePointAt(0)!;
                at += lower.length === 1 ? (point < 128 ? 1 : point < 2048 ? 2 : 3) : encoder.encode(lower).length;
              }
            }
            size += bytes.length;
          }
          if (pendingSigma !== undefined) await storage.write(pendingSigma, encoder.encode("ς"));
          run = {position, size};
        }
        const decoder = new TextDecoder(); let offset = length;
        const inspect = (text: string) => { for (const char of text) {
          wordStart = char === " " || char === "\t" || lineBreak;
          const point = char.codePointAt(0)!, bytes = point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
          if (counted || lineBreak || char.trim()) { if (trim < 0) trim = offset; last = offset + bytes; terminalSpace = false; }
          else if (!presentation && (!cell || cellParagraph) && !textFrame && char === " " && trim >= 0 && offset === last && !terminalSpace) {
            last = offset + bytes; terminalSpace = true;
          }
          offset += bytes;
        } };
        for (let offset = 0; offset < run.size; offset += 16384) inspect(decoder.decode(await storage.read(run.position + offset, Math.min(16384, run.size - offset)), {stream: true}));
        inspect(decoder.decode());
        if (run.size) {
          // Automatic font hints merge equal declarations, including nested copies.
          // Presence still distinguishes an explicit family from paragraph inheritance.
          const familyHint = automaticFamily ? face : undefined;
          if (length && familyHint !== paintedFamily) {
            if (familyHint?.size !== paintedFamily?.size) portionStart = length;
            else if (familyHint && paintedFamily) for (let at = 0; at < familyHint.size; at += 16384) {
              signal.throwIfAborted();
              const size = Math.min(16384, familyHint.size - at);
              const left = await storage.read(familyHint.position + at, size), right = await storage.read(paintedFamily.position + at, size);
              if (!left.every((byte, index) => byte === right[index])) { portionStart = length; break; }
            }
          }
          paintedFamily = familyHint;
          // Equal automatic size hints coalesce, but an explicit size is not
          // the same hint as an inherited paragraph size with the same value.
          const currentSizeHint = sizeHint ? size : undefined;
          if (length && currentSizeHint !== paintedSizeHint) portionStart = length;
          paintedSizeHint = currentSizeHint;
          // GetNextAttrImpl retains explicit no-underline boundaries even when
          // the paragraph is plain. Equal automatic declarations still join.
          const currentUnderlineHint = underlineHint ? underline : undefined;
          if (length && currentUnderlineHint !== paintedUnderlineHint) portionStart = length;
          paintedUnderlineHint = currentUnderlineHint;
          // Strike declarations have their own provenance, including explicit none.
          // Equivalent adjacent/nested automatic declarations still coalesce.
          const currentStrikeHint = strikeHint ? strike : undefined;
          if (length && currentStrikeHint !== paintedStrikeHint) portionStart = length;
          paintedStrikeHint = currentStrikeHint;
          // Writer joins equal adjacent hint sets, but keeps a nested copy of
          // the same named style. Compare identity and count, not effective paint.
          // The existing paged span stack owns both chains; no name cache or
          // per-run copies of the active hints are needed.
          let current = namedHint, previous = paintedHint;
          while (current !== previous) {
            signal.throwIfAborted();
            if (!current || !previous) { portionStart = length; break; }
            const left = await storage.read(current + 88, 16), right = await storage.read(previous + 88, 16);
            const a = new DataView(left.buffer, left.byteOffset, 16), b = new DataView(right.buffer, right.byteOffset, 16);
            if (a.getFloat64(0) !== b.getFloat64(0)) { portionStart = length; break; }
            current = a.getFloat64(8); previous = b.getFloat64(8);
          }
          paintedHint = namedHint;
        }
        // Writer's Placeholder character format supplies teal, dotted prompt ink.
        const color = placeholder ? 0x008081n : await colors.get(BigInt(at)) ?? (cell ? undefined : frameTextColor);
        const family = await families.get(BigInt(at));
        const background = await backgrounds.get(BigInt(at));
        const runPosition = citation ? {offset: 101, scale: 58} : textPosition;
        const runStrike = !!resume || strike;
        const insertion = !!await insertions.get(BigInt(at));
        const runUnderline = placeholder ? 5 : underlineWords && (underline === true || underline === 1) ? 3 : underline || insertion;
        const underlineColor = placeholder ? undefined : runUnderline ? await underlineColors.get(BigInt(at)) : undefined;
        const overlineColor = overline ? await overlineColors.get(BigInt(at)) : undefined;
        // Plain body runs need a scoped i0 when the RTF paragraph mark is italic.
        const formatted = westernLanguage || asianLanguage || complexLanguage || endnoteContent || ruby || contentControl || checkbox !== undefined || textControl || placeholder || bibliographyIdentifier || portionStart !== undefined && run.size || combine !== undefined || rotation !== undefined || emphasis !== undefined || overline !== undefined || overlineWords !== undefined || autoKerning !== undefined || smallCaps || horizontalScale !== undefined || characterSpacing !== undefined || runPosition !== undefined || pageField || pageCount || counted || size !== undefined || bold !== undefined || italic || blocks.authoredOdtTabStops && paragraphFont.rtfItalic && !cell && !textFrame && !list && !endnotesStarted || runUnderline || runStrike || outline || shadow || relief !== undefined || color || (background && background <= 0x1000000n) || family || uri;
        if (formatted || blocks.authoredOdtTabStops && italic === false) {
          const bytes = new Uint8Array(120), view = new DataView(bytes.buffer);
          view.setFloat64(0, length); view.setFloat64(8, run.size); view.setFloat64(16, Number(bold ?? heading)); view.setFloat64(24, Number(italic ?? false)); view.setFloat64(72, size ?? (counted || bold !== undefined ? (heading ? 18 : bodyFontSize) : 0));
          if (uri) { view.setFloat64(32, uri.position); view.setFloat64(40, uri.size); }
          view.setInt32(112, characterSpacing ?? 0);
          view.setUint16(116, horizontalScale ?? 0);
          bytes[118] = ((emphasis === 0 ? 5 : emphasis ?? 0) << 4) | (outline ? 1 : 0) | (shadow ? 4 : 0) | (relief === "engraved" ? 8 : 0);
          // Line breaks separate rotated and combined portions.
          bytes[119] = (footnoteReference ? 2 : 0) | (relief === "embossed" ? 1 : 0) | (rotation === true && !lineBreak ? 16 : 0) | (combine && !lineBreak ? 32 : 0);
          bytes[86] = (runStrike === "double" ? 2 : runStrike === "bold" ? 3 : Number(!!runStrike)) | (strikeWords ? 4 : 0) | (overline === "bold" ? 24 : overline === "double" ? 16 : overline ? 8 : 0) | (overlineWords === undefined ? 0 : overlineWords ? 32 : 64) | (autoKerning ? 128 : 0);
          // The high underline bit retains displayed revision membership.
          bytes[87] = Number(runUnderline) | (insertion || resume ? 128 : 0);
          if (underlineColor && underlineColor <= 0x1000000n) view.setUint32(92, Number(underlineColor));
          if (background && background <= 0x1000000n) {
            // ODF text runs have no math payload; retain RGB in its unused slot.
            bytes[88] = 2; view.setUint32(48, Number(background) - 1);
          }
          bytes[90] = (smallCaps && (textTransform === undefined || textTransform === "none") ? 1 : 0) | (counted ? 2 : 0) | (runStrike === "bold" ? 32 : 0);
          if ((bytes[90]! & 1) && turkishCase) bytes[88]! |= 128;
          if (runPosition && (runPosition.offset || runPosition.scale !== 100)) {
            const base = size ?? (heading ? 18 : bodyFontSize);
            const face = docxFontFamilies[Number(family ?? 0n) - 1] ?? "Helvetica";
            if (Math.abs(runPosition.offset) <= 100) {
              // VCL uses a 12pt device font when the logical height is zero.
              // Keep the original size below for escapement and line metrics.
              const reduced = Math.floor(base * 20 * runPosition.scale / 100) / 20 || 12;
              view.setFloat64(72, Math.round(reduced * 10) / 10);
              view.setFloat64(64, Math.trunc(Math.round(docxFontHeight(base, !!bold, !!italic, face) * 20) * runPosition.offset / 100) / 20);
              // Only displaced text reserves the original font's line metrics.
              if (runPosition.offset) {
                bytes[88] = bytes[88]! | 4; view.setFloat64(104, base);
              }
            } else if (runPosition.offset > 0) {
              const raised = rtfSuperscript(base, !!bold, !!italic, face, runPosition.scale);
              view.setFloat64(72, raised.size);
              view.setFloat64(64, raised.baselineRise);
            } else {
              const reduced = Math.round(base * runPosition.scale / 100 * 10) / 10;
              view.setFloat64(72, reduced);
              // Automatic subscript aligns the reduced font's descent with the base font.
              view.setFloat64(64, (Math.round(docxFontDescent(reduced, !!bold, !!italic, face) * 10)
                - Math.round(docxFontDescent(base, !!bold, !!italic, face) * 10)) / 10);
            }
            bytes[90] |= 64;
          }
          bytes[91] = pageCount ? 2 | (pageFieldFormat << 2) : 0;
          if (counted) bytes[90]! |= 2;
          // Low bits identify the page field; upper bits retain explicit formats.
          if (pageField) {
            bytes[91] = 1 | (pageFieldFormat << 2);
          }
          if (pageField || pageCount) {
            // Source identity lets text export reuse the paginated field value.
            bytes[90] |= 4;
            view.setFloat64(96, token.range.start);
          }
          if (color) bytes.set(new TextEncoder().encode((Number(color) - 1).toString(16).padStart(6, "0")), 80);
          bytes[89] = Number(family ?? 0n);
          // Keep authored selection separate from ODT layout metrics. Positioned
          // runs and fields already own these slots and retain their current path.
          if (!presentation && !textFrame && !endnotesStarted && (face?.size === 5 || face?.size === 9 || face?.size === 15) && !runPosition && !pageField && !pageCount && !citation
            && ["arial", "helvetica", "liberation sans", "times new roman"].includes(new TextDecoder().decode(await storage.read(face.position, face.size)).toLowerCase())) {
            view.setFloat64(96, face.position); view.setFloat64(104, face.size);
          }
          if (westernLanguage || asianLanguage || complexLanguage || pageAdjustment || endnoteContent || ruby || contentControl || checkbox !== undefined || textControl || placeholder || bibliographyIdentifier || blocks.authoredOdtTabStops && autoKerning === undefined || portionStart !== undefined && run.size || runStrike === "/" || runStrike === "X" || rotation === 270 && !lineBreak || overline === "dotted" || overline === "dash" || overline === "long-dash" || overline === "dot-dash" || overline === "dot-dot-dash" || overline === "wave" || overline === "double-wave" || overlineColor && overlineColor <= 0x1000000n) {
            const language = westernLanguage ? new TextDecoder().decode(await storage.read(westernLanguage.position, westernLanguage.size)) : undefined;
            const country = westernCountry ? new TextDecoder().decode(await storage.read(westernCountry.position, westernCountry.size)) : undefined;
            const languageAsian = asianLanguage ? new TextDecoder().decode(await storage.read(asianLanguage.position, asianLanguage.size)) : undefined;
            const countryAsian = asianCountry ? new TextDecoder().decode(await storage.read(asianCountry.position, asianCountry.size)) : undefined;
            const languageComplex = complexLanguage ? new TextDecoder().decode(await storage.read(complexLanguage.position, complexLanguage.size)) : undefined;
            const countryComplex = complexCountry ? new TextDecoder().decode(await storage.read(complexCountry.position, complexCountry.size)) : undefined;
            const payload = new TextEncoder().encode(JSON.stringify({
              language: language && language !== "none" ? language + (country && country !== "none" ? `-${country}` : "") : undefined,
              languageAsian: languageAsian && languageAsian !== "none" ? languageAsian + (countryAsian && countryAsian !== "none" ? `-${countryAsian}` : "") : undefined,
              languageComplex: languageComplex && languageComplex !== "none" ? languageComplex + (countryComplex && countryComplex !== "none" ? `-${countryComplex}` : "") : undefined,
              odtPageField: pageAdjustment,
              ruby,
              endnote: endnoteContent,
              // RTF distinguishes omitted kerning from an authored false value.
              autoKerningAbsent: blocks.authoredOdtTabStops && autoKerning === undefined ? true : undefined,
              checkbox,
              contentControl,
              textControl,
              placeholder: placeholder || undefined,
              placeholderField: placeholderRun ? {value: placeholderRun, description: placeholderDescription} : undefined,
              strike: runStrike === "/" || runStrike === "X" ? runStrike : undefined,
              portionStart: run.size ? portionStart : undefined,
              bibliographyIdentifier,
              rotation: rotation === 270 && !lineBreak ? 270 : undefined,
              overline: overline === "dotted" || overline === "dash" || overline === "long-dash" || overline === "dot-dash" || overline === "dot-dot-dash" || overline === "wave" || overline === "double-wave" ? overline : undefined,
              overlineColor: overlineColor && overlineColor <= 0x1000000n ? (Number(overlineColor) - 1).toString(16).padStart(6, "0") : undefined,
              shading: background && background <= 0x1000000n ? (Number(background) - 1).toString(16).padStart(6, "0") : false
            }));
            const position = storage.allocate(payload.length);
            await storage.write(position, payload);
            view.setFloat64(48, position); view.setFloat64(56, payload.length);
            bytes[88]! &= ~2;
            bytes[118]! |= 2;
          }
          // An authored normal posture is formatting, but equivalent normal
          // spans share one RTF run even when the XML splits their text.
          if (!formatted && normalRun && normalRun.start + normalRun.length === length) {
            normalRun.length += run.size;
            view.setFloat64(0, normalRun.start); view.setFloat64(8, normalRun.length);
            await storage.write(normalRun.position, bytes);
          } else {
            const position = storage.allocate(120); await storage.write(position, bytes);
            await formats.add({position, size: 120});
            normalRun = !formatted ? {position, start: length, length: run.size} : undefined;
          }
        }
        if (run.size) portionStart = undefined;
        await runs.add(run); length += run.size;
        if (pageCount) {
          // Retain one field marker; cached contents are not document text.
          for await (const field of index.elements(at, end, ["page-count"], true)) {
            at = field.end; break;
          }
        }
        if (checkbox !== undefined) at = checkboxEnd;
        if (dropdown) at = dropdownEnd;
        if (placeholderRun) at = placeholderEnd;
        if (pageField || bibliography) at = fieldEnd;
        if (citation) at = noteEnd;
      }
    }
    await retainEmptyParagraph();
    const joined = await runs.finish();
    const marks = await bookmarks.finish();
    for (let at = 0; at < marks.size; at += 24) {
      signal.throwIfAborted();
      const bytes = new Uint8Array(await storage.read(marks.position + at, 24)), view = new DataView(bytes.buffer);
      view.setFloat64(0, Math.min(Math.max(0, last - Math.max(0, trim)), Math.max(0, view.getFloat64(0) - Math.max(0, trim))));
      await storage.write(marks.position + at, bytes);
    }
    if (terminalSpace) await formats.add({position: await storage.append(new Uint8Array(120)), size: 120});
    let styles = await formats.finish();
    if (terminalSpace) {
      // Split off only the normalized terminal glyph, keeping its original
      // font and byte offsets without preserving raw internal whitespace.
      let terminal = new Uint8Array(120);
      new DataView(terminal.buffer).setFloat64(16, Number(heading));
      for (let at = styles.size - 240; at >= 0; at -= 120) {
        await yieldTurn(signal);
        const bytes = new Uint8Array(await storage.read(styles.position + at, 120)), view = new DataView(bytes.buffer);
        if (bytes[90]! & 128) continue;
        const start = view.getFloat64(0);
        if (start > last - 1) { styles = {...styles, size: styles.size - 120}; continue; }
        if (start + view.getFloat64(8) > last - 1) {
          terminal = bytes.slice();
          view.setFloat64(8, last - 1 - start);
          await storage.write(styles.position + at, bytes);
        }
        break;
      }
      const view = new DataView(terminal.buffer);
      view.setFloat64(0, last - 1); view.setFloat64(8, 1); terminal[90]! |= 2;
      await storage.write(styles.position + styles.size - 120, terminal);
    }
    return {position: joined.position + Math.max(0, trim), size: trim < 0 ? 0 : last - trim,
      ...(alignments ? {alignments: await alignments.finish()} : {}),
      styles, trim: Math.max(0, trim), hasTabs, labelOffset, notes, bookmarks: marks};
  };
  const paragraph = async (first: number, end: number, heading: boolean, element: OdtListElement, properties: Awaited<ReturnType<typeof paragraphProperties>>) => {
    const span = await formattedText(first, end, heading, element, false, inlinePictures);
    const list = element.list;
    // Only a complete paragraph owns an empty line; fragments around frames do not.
    if (span.size || !presentation && first === element.open + 1 && end === element.end) {
      if (!span.size) {
        const {size, bold, italic} = await font(element, "paragraph");
        const bytes = new Uint8Array(120), view = new DataView(bytes.buffer);
        view.setFloat64(16, Number(bold ?? (heading && !await attribute(element, "style-name", 4096))));
        view.setFloat64(24, Number(italic ?? false));
        view.setFloat64(72, size ?? (heading || presentation ? 18 : bodyFontSize));
        bytes[89] = Number(await families.get(BigInt(element.open)) ?? 0n);
        const formats = new RetainedSpans(storage, signal);
        await formats.add(span.styles);
        await formats.add({position: await storage.append(bytes), size: bytes.length});
        span.styles = await formats.finish();
      }
      const right = !presentation && blocks.tabOverSpacing === false && blocks.tabOverMargin === false
        ? (textFrame?.width ?? blocks.pageSize.width - (blocks.pageSize.margins?.left ?? 54) - (blocks.pageSize.margins?.right ?? 54)) - properties.indent.right
        : Infinity;
      const stops = blocks.authoredOdtTabStops ? await tabs.stops(element, undefined, true)
        : span.hasTabs ? await tabs.stops(element, textFrame?.width ?? blocks.pageSize.width, false, tabsRelativeToIndent ? properties.indent.left : 0, right) : [];
      for (const stop of list?.tabStops ?? []) {
        const existing = stops.findIndex(value => value.position === stop.position);
        if (existing >= 0) stops[existing] = stop;
        else stops.push(stop);
      }
      stops.sort((a, b) => a.position - b.position);
      if (textFrame) await blocks.setTextFrame(textFrame);
      firstParagraph ??= blocks.snapshot().count;
      lastParagraph = blocks.snapshot().count;
      if (list?.bullet || list?.numbering) await blocks.setOdtList(list);
      await blocks.addFootnotes(span.notes);
      if (span.bookmarks.size) {
        await bookmarkBlocks.set(BigInt(lastParagraph * 2), BigInt(span.bookmarks.position));
        await bookmarkBlocks.set(BigInt(lastParagraph * 2 + 1), BigInt(span.bookmarks.size));
      }
      await blocks.paragraph(span, heading, span.styles, -span.trim, properties.alignment, {...properties.indent, ...(list ? {...list.indent, firstLine: list.indent.firstLine - span.labelOffset} : {firstLine: firstParagraph === lastParagraph ? properties.indent.firstLine : 0})}, stops);
      if (!presentation) await blocks.setTextAlignment(lastParagraph, blocks.snapshot().count, properties.textAlignment);
      if (!presentation && properties.centerLastLine) await blocks.setCenterLastLine(lastParagraph, blocks.snapshot().count);
      if (!presentation && !properties.snapToGrid) await blocks.setUnsnapped(lastParagraph, blocks.snapshot().count);
      if (!presentation && first === element.open + 1) await dropCaps(element, lastParagraph);
      if ((blocks.ignoreTabsAndBlanksForLineCalculation || blocks.applyTextAttrToEmptyLineAtEndOfParagraph === false) && !presentation && !textFrame) {
        // Blank first lines and terminal lines without text-attribute inheritance
        // need the paragraph font independently of the surrounding spans.
        const {size, bold, italic, face} = await font(element, "paragraph");
        const packed = BigInt(Math.round((size ?? (heading ? 18 : bodyFontSize)) * 2)) << 5n
          | (bold ?? (heading && !await attribute(element, "style-name", 4096)) ? 2n : 0n) | (italic ? 4n : 0n);
        await blocks.setParagraphFont(lastParagraph, blocks.snapshot().count, packed, face ?? {position: storage.allocate(0), size: 0});
      }
      if (!presentation) await blocks.setParagraphBox(lastParagraph, properties.box);
      await blocks.setParagraphFill(lastParagraph, blocks.snapshot().count, properties.background);
      if (list) element.list = {label: "", indent: {left: list.indent.left, firstLine: 0}, tabStops: []};
      if (textFrame) textFrame.first = false;
    }
  };
  const frame = async (element: OfficeElement, continues = false, cellTextOffset?: number, inline?: {formats: RetainedSpans; offset: number; uri: SofficeSnapshot | undefined; size: number | undefined; bold: boolean | undefined; italic: boolean | undefined; family: bigint | undefined}) => {
    for await (const image of index.elements(element.open + 1, element.end, ["image", "text-box"], true)) {
      if (await index.name(image.name) === "text-box") {
        if (presentation || !inline || await attribute(element, "anchor-type") !== "as-char") continue;
        const width = odtLength(await attribute(element, "width")), height = odtLength(await attribute(element, "height"));
        if (width <= 0 || height <= 0) throw new Error("Invalid ODT text frame dimensions");
        const payload = new TextEncoder().encode(JSON.stringify({textFrame: {id: element.first, width, height}}));
        const bytes = new Uint8Array(120), view = new DataView(bytes.buffer);
        view.setFloat64(0, inline.offset); view.setFloat64(8, 3);
        view.setFloat64(16, Number(inline.bold ?? false)); view.setFloat64(24, Number(inline.italic ?? false));
        view.setFloat64(72, inline.size ?? bodyFontSize); bytes[89] = Number(inline.family ?? 0n);
        view.setFloat64(48, await storage.append(payload)); view.setFloat64(56, payload.length);
        bytes[118] = 2;
        await inline.formats.add({position: await storage.append(bytes), size: bytes.length});
        return true;
      }
      const path = odtImagePath(await attribute(image, "href", 4096));
      const bytes = new TextEncoder().encode(path), position = await storage.append(bytes);
      const resource = await resources.get({position, size: bytes.length});
      if (!resource?.size) throw new Error("Missing referenced ODT image");
      const anchor = presentation ? "page" : await attribute(element, "anchor-type");
      const placement = odtImagePlacement(await attribute(element, "width"), await attribute(element, "height"), anchor === "paragraph" && cellTextOffset === undefined ? "page" : anchor === "char" && inline ? "as-char" : anchor, await attribute(element, "x"), await attribute(element, "y"), anchor === "page" && !presentation ? await attribute(element, "anchor-page-number") : undefined);
      let name = await attribute(element, "style-name", 4096), remaining = styleCount + 1;
      const imageMargins = await margins(name);
      const padding = presentation ? {} : await margins(name, "padding");
      // Transformed Draw pictures use text-box padding, not Writer bitmap insets.
      const transform = await attribute(element, "transform", 4096);
      const framePadding = !transform && Object.values(padding).some(value => value !== 0) ? padding : undefined;
      let frameBorders: OdpCellBorders = {};
      let mirror: string | undefined, clip: string | undefined, mode: string | undefined, shadow: string | undefined;
      let blue = 0, gamma = 1, firstStyle = true;
      let positioning: Record<string, string> = {};
      while (name !== undefined) {
        signal.throwIfAborted();
        if (!remaining--) throw new Error("Cyclic ODT style inheritance");
        const span = await graphicStyles.get(await key(name));
        if (!span) break;
        const style = JSON.parse(new TextDecoder().decode(await storage.read(span.position, span.size))) as {positioning?: Record<string, string>; frameShadow?: string; mirror?: string; clip?: string; colorMode?: string; blue?: string; gamma?: string; borders?: Record<string, string>; parent?: string};
        // Writer ignores named-parent color adjustments.
        if (firstStyle && !presentation) { blue = odtImageBlue(style.blue); gamma = odtImageGamma(style.gamma); }
        firstStyle = false;
        mirror ??= style.mirror; clip ??= style.clip; mode ??= style.colorMode; shadow ??= style.frameShadow;
        positioning = {...style.positioning, ...positioning};
        if (!presentation) frameBorders = {...odfBorders(new Map(Object.entries(style.borders ?? {})), "picture"), ...frameBorders};
        name = style.parent;
      }
      positioning = {...defaultPositioning, ...positioning};
      if (anchor === "char" && (positioning["horizontal-rel"] !== "char" || positioning["vertical-rel"] !== "char"
        || positioning["horizontal-pos"] !== "from-left" || positioning["vertical-pos"] !== "from-top"))
        throw new Error("Unsupported ODT character-relative image position");
      const characterPosition = anchor === "char" ? {x: odtLength(await attribute(element, "x") ?? "0pt"), y: odtLength(await attribute(element, "y") ?? "0pt")} : undefined;
      if (anchor === "paragraph" && ((positioning["horizontal-rel"] ?? "paragraph") !== "paragraph" || (positioning["vertical-rel"] ?? "paragraph") !== "paragraph"
        || (positioning["horizontal-pos"] ?? "from-left") !== "from-left" || (positioning["vertical-pos"] ?? "from-top") !== "from-top"))
        throw new Error("Unsupported ODT paragraph-relative image position");
      let pagePosition: import("./retained-blocks.js").RetainedImage["pagePosition"] = anchor === "paragraph" && placement.pagePosition
        ? {...placement.pagePosition, horizontalRelativeFrom: "paragraph" as const, verticalRelativeFrom: "paragraph" as const}
        : !presentation && placement.pagePosition ? {...placement.pagePosition, wrapTopAndBottom: positioning.wrap?.trim() === "none", wrapBothSides: positioning.wrap?.trim() === "parallel", wrapLeft: positioning.wrap?.trim() === "left", wrapRight: positioning.wrap?.trim() === "right", wrapDynamic: positioning.wrap?.trim() === "dynamic", behindText: positioning.wrap?.trim() === "run-through" && positioning["run-through"]?.trim() === "background"} : placement.pagePosition;
      if (!presentation && pagePosition && positioning["wrap-contour"]?.trim() === "true"
        && (pagePosition.wrapBothSides || pagePosition.wrapLeft || pagePosition.wrapRight || pagePosition.wrapDynamic)) {
        for await (const shape of index.elements(element.open + 1, element.end, ["contour-polygon", "contour-path"], true)) {
          const attributes = new Map<string, string>();
          for (const name of ["svg:width", "svg:height", "svg:viewBox", "svg:d", "draw:points", "draw:recreate-on-edit"]) {
            const value = await attribute(shape, name.slice(name.indexOf(":") + 1), 4096);
            if (value !== undefined) attributes.set(name, value);
          }
          const contour = attributes.get("draw:recreate-on-edit")?.trim() === "true"
            ? await odtAutoContour(resource, storage, signal) : odtPictureContour(attributes);
          if (contour) {
            const metadata = await readImageMetadataFromSource({size: resource.size, read: (offset, length) => storage.read(resource.position + offset, length)}, signal);
            for (const point of contour) {
              point.x = point.x * placement.width / metadata.width;
              point.y = point.y * placement.height / metadata.height;
            }
            pagePosition = {...pagePosition, contour, fullContour: positioning["wrap-contour-mode"]?.trim() === "full"};
          }
          break;
        }
      }
      const frameShadow = presentation ? undefined : odtPictureShadow(shadow);
      mode = (mode ?? defaultColorMode)?.trim();
      const colorMode = mode === "greyscale" || mode === "watermark" || mode === "mono" ? mode : undefined;
      const flipHorizontal = (mirror ?? defaultMirror) === "horizontal";
      clip ??= defaultClip;
      const crop = clip === undefined ? undefined : odtImageCrop(clip, await readImageMetadataFromSource({size: resource.size,
        read: (offset, length) => storage.read(resource.position + offset, length)}, signal));
      let picture = resource, opacity = 1;
      let drawGlow: OdtPictureGlow | undefined, softEdgeRadius: number | undefined;
      let colorInversion = false, drawShadow: OdtPictureDrawShadow | undefined;
      // Writer ignores picture adjustments from named parents/default styles.
      const localName = await attribute(element, "style-name", 4096);
      const local = !presentation && localName !== undefined ? await graphicStyles.get(await key(localName)) : undefined;
      if (local) {
        const style = JSON.parse(new TextDecoder().decode(await storage.read(local.position, local.size))) as {softEdgeRadius?: number; drawGlow?: OdtPictureGlow; drawShadow?: OdtPictureDrawShadow; imageOpacity?: string; luminance?: string; contrast?: string; green?: string; red?: string; colorInversion?: boolean};
        drawShadow = style.drawShadow; drawGlow = style.drawGlow;
        colorInversion = !!style.colorInversion;
        softEdgeRadius = style.softEdgeRadius;
        opacity = odtPictureOpacity(style.imageOpacity);
        const tone = odtPictureTone(style.luminance, style.contrast, style.green, style.red);
        if (tone) picture = await retainOdtPictureTone(storage, resource, tone, signal);
      }
      const rotation = presentation ? 0 : odtImageRotation(placement, imageMargins, transform);
      if (pagePosition && placement.pagePosition)
        pagePosition = {...pagePosition, x: placement.pagePosition.x, y: placement.pagePosition.y};
      if (inline) {
        const payload = new TextEncoder().encode(JSON.stringify({...picture, characterPosition, uri: inline.uri, softEdgeRadius, drawGlow, drawShadow, colorInversion, ...placement, rotation, crop, margins: imageMargins, flipHorizontal, colorMode, opacity, blue, gamma, frameShadow, framePadding, frameBorders: Object.keys(frameBorders).length ? frameBorders : undefined}));
        const bytes = new Uint8Array(120), view = new DataView(bytes.buffer);
        view.setFloat64(0, inline.offset); view.setFloat64(8, 3);
        if (characterPosition) {
          view.setFloat64(16, Number(inline.bold ?? false)); view.setFloat64(24, Number(inline.italic ?? false));
          view.setFloat64(72, inline.size ?? bodyFontSize); bytes[89] = Number(inline.family ?? 0n);
        }
        view.setFloat64(48, await storage.append(payload)); view.setFloat64(56, payload.length);
        bytes[88] = 3; // Retained image payload, sharing the math payload slots.
        await inline.formats.add({position: await storage.append(bytes), size: bytes.length});
      } else await blocks.addImage({...picture, drawGlow, drawShadow, colorInversion, opacity, blue, gamma, frameShadow, framePadding, frameBorders: Object.keys(frameBorders).length ? frameBorders : undefined}, placement.width, placement.height, rotation, flipHorizontal, false, crop, pagePosition, cellTextOffset, imageMargins, continues, undefined, undefined, undefined, 0, 0, undefined, softEdgeRadius, undefined, undefined, undefined, colorMode);
      // ODF permits alternate representations in one frame. Use its first image.
      return true;
    }
  };
  let presentation = false;
  async function* visibleDrawings(first: number, end: number): AsyncGenerator<OfficeElement> {
    while (first < end) {
      const drawings = index.elements(first, end, ["g", "p", "h", "table", "frame", "notes", "ellipse", "circle", "line", "rect"], true);
      first = end;
      for await (const element of drawings) {
        const tag = await index.name(element.name);
        if (tag === "notes") continue;
        const display = await attribute(element, "display");
        if (display === "none" || display === "printer") continue;
        // Enter visible groups without a nesting stack; hidden groups are skipped whole.
        if (tag === "g") { first = element.open + 1; break; }
        yield element;
      }
    }
  }
  async function* elements(): AsyncGenerator<OdtListElement> {
    for await (const body of index.elements(0, index.count, ["presentation"])) {
      presentation = true;
      const pageLayout = definitions ? await retainOdfPageLayouts(definitions, storage, signal) : undefined;
      const defaultSize = {...blocks.pageSize};
      let filter: Record<string, unknown> = {};
      if (filterOptions?.trim().startsWith("{")) {
        try { const parsed = JSON.parse(filterOptions); if (parsed && typeof parsed === "object") filter = parsed; }
        catch { /* Invalid JSON FilterData uses the default export settings. */ }
      }
      const enabled = (key: string) => {
        const option = filter[key];
        const value = option && typeof option === "object" && "value" in option ? option.value : option;
        return value === true || value === "true";
      };
      const exportNotes = enabled("ExportNotesPages"), onlyNotes = exportNotes && enabled("ExportOnlyNotesPages");
      blocks.slidesAndNotes = exportNotes && !onlyNotes;
      let slides = 0;
      // Impress exports all ordinary slides before the corresponding notes pages.
      for (const notes of exportNotes ? onlyNotes ? [true] : [false, true] : [false]) {
        for await (const page of index.elements(body.open + 1, body.end, ["page"], true)) {
          let visibility = await attribute(page, "visibility");
          let pageStyle = await attribute(page, "style-name", 4096), remainingStyles = styleCount + 1;
          while (pageStyle !== undefined && visibility === undefined) {
            signal.throwIfAborted();
            if (!remainingStyles--) throw new Error("Cyclic ODP page style inheritance");
            const span = await pageStyles.get(await key(pageStyle));
            if (!span) break;
            const style = JSON.parse(new TextDecoder().decode(await storage.read(span.position, span.size))) as {visibility?: string; parent?: string};
            visibility = style.visibility; pageStyle = style.parent;
          }
          if (!enabled("ExportHiddenSlides") && visibility === "hidden") continue;
          if (slides++) await blocks.addPageBreak();
          blocks.notesPageSize = undefined;
          const range = await index.attribute(page, "master-page-name");
          const selected = range ? await retainXmlText(storage, xml.read(range), signal, false) : undefined;
          const layout = await pageLayout?.(selected, notes);
          blocks.pageSize = notes ? {width: 612, height: 792, ...layout?.size} : {...defaultSize, ...layout?.size};
          let content: OfficeElement | undefined = notes ? undefined : page;
          if (notes) for await (const element of index.elements(page.open + 1, page.end, ["notes"], true)) { content = element; break; }
          if (notes && !content) {
            blocks.notesPageSize = blocks.pageSize;
            blocks.pageSize = {...defaultSize, ...(await pageLayout?.(selected, false))?.size};
            content = page;
          }
          let styleName = content ? await attribute(content, "style-name", 4096) : undefined, remaining = styleCount + 1;
          let fill: string | undefined, color: string | undefined;
          while (styleName !== undefined) {
            signal.throwIfAborted();
            if (!remaining--) throw new Error("Cyclic ODP page style inheritance");
            const span = await pageStyles.get(await key(styleName));
            if (!span) break;
            const style = JSON.parse(new TextDecoder().decode(await storage.read(span.position, span.size))) as {fill?: string; fillColor?: string; parent?: string};
            fill ??= style.fill; color ??= style.fillColor; styleName = style.parent;
          }
          blocks.slideBackground = fill === "solid" && color?.length === 7 && color[0] === "#" &&
            Array.from(color.slice(1)).every(char => "0123456789abcdefABCDEF".includes(char)) ? color.slice(1) : undefined;
          const first = blocks.snapshot().count;
          const name = await index.attribute(page, "name");
          if (!notes && name?.length) await blocks.setPageOutline(first, xml.value(name, true));
          for await (const element of visibleDrawings(content ? content.open + 1 : page.end, content?.end ?? page.end)) {
            const tag = await index.name(element.name);
            if (tag === "rect") {
              await rectangle(element);
              yield* index.elements(element.open + 1, element.end, ["p", "h", "table"], true);
              continue;
            }
            if (tag === "line") { await line(element); continue; }
            if (tag === "ellipse" || tag === "circle") {
              const kind = await attribute(element, "kind");
              if (kind !== undefined && kind !== "full" && kind !== "arc" && kind !== "section" && kind !== "cut") continue;
              const open = kind === "arc";
              const paint = await graphicPaint(element), outline = stroke(paint);
              const strokeAlpha = paint.strokeOpacity;
              const strokeOpacity = strokeAlpha === undefined ? 1 : strokeAlpha.endsWith("%") ? Number(strokeAlpha.slice(0, -1)) / 100 : NaN;
              if (outline && (!Number.isFinite(strokeOpacity) || strokeOpacity < 0 || strokeOpacity > 1)) throw new Error("Invalid ODP ellipse stroke opacity");
              const ellipseStroke = outline && strokeOpacity > 0 ? {...outline, opacity: strokeOpacity, cap: paint.strokeLinecap === "round" ? 1 : paint.strokeLinecap === "square" ? 2 : 0, dash: await strokeDash(paint, outline.width), lineJoin: kind !== "section" && kind !== "cut" || paint.strokeLinejoin === "miter" ? 0 : paint.strokeLinejoin === "bevel" ? 2 : 1} : undefined;
              const color = paint.fillColor, alpha = paint.opacity;
              let fillColor = !open && paint.fill === "solid" && color?.length === 7 && color[0] === "#" && Array.from(color.slice(1)).every(char => "0123456789abcdefABCDEF".includes(char)) ? parseInt(color.slice(1), 16) : undefined;
              let opacity = 1;
              if (fillColor !== undefined) {
                opacity = alpha === undefined ? 1 : alpha.endsWith("%") ? Number(alpha.slice(0, -1)) / 100 : NaN;
                if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) throw new Error("Invalid ODP ellipse opacity");
                if (opacity === 0) fillColor = undefined;
              }
              if (fillColor !== undefined || ellipseStroke) {
                const radius = await attribute(element, "r"), radiusX = await attribute(element, "rx"), radiusY = await attribute(element, "ry");
                const centered = radius !== undefined || radiusX !== undefined || radiusY !== undefined;
                const width = centered ? 2 * odtLength(radius ?? radiusX ?? "0pt") : odtLength(await attribute(element, "width"));
                const height = centered ? 2 * odtLength(radius ?? radiusY ?? "0pt") : odtLength(await attribute(element, "height"));
                if (width < 0 || height < 0) throw new Error("Invalid ODP ellipse dimensions");
                const x = odtLength(await attribute(element, centered ? "cx" : "x") ?? "0pt") - (centered ? width / 2 : 0);
                const y = odtLength(await attribute(element, centered ? "cy" : "y") ?? "0pt") - (centered ? height / 2 : 0);
                if (width && height) {
                  const rx = width / 2, ry = height / 2, k = 4 * (Math.sqrt(2) - 1) / 3;
                  const cx = x + rx, cy = y + ry;
                  // Start at the bottom and trace leftward to preserve ODF dash placement.
                  const points = open || kind === "section" || kind === "cut"
                    ? ellipseArc(cx, cy, rx, ry, Number(await attribute(element, "start-angle") ?? 0), Number(await attribute(element, "end-angle") ?? 0))
                    : [
                    {x: cx, y: cy + ry},
                    {x: cx - k * rx, y: cy + ry}, {x: cx - rx, y: cy + k * ry}, {x: cx - rx, y: cy},
                    {x: cx - rx, y: cy - k * ry}, {x: cx - k * rx, y: cy - ry}, {x: cx, y: cy - ry},
                    {x: cx + k * rx, y: cy - ry}, {x: cx + rx, y: cy - k * ry}, {x: cx + rx, y: cy},
                    {x: cx + rx, y: cy + k * ry}, {x: cx + k * rx, y: cy + ry}, {x: cx, y: cy + ry}
                  ];
                  if (kind === "section") points.unshift({x: cx, y: cy});
                  if (points.length < 2) continue;
                  const transform = await attribute(element, "transform", 4096);
                  if (transform) odfDrawTransform(points, transform);
                  if (kind === undefined || kind === "full") {
                    // Reflected full ellipses retain their winding and dash start.
                    // Reversing the closed cubic chain swaps controls as well as endpoints.
                    const [start, , , quarter, , , opposite] = points;
                    if ((quarter!.x - start!.x) * (opposite!.y - start!.y)
                      - (quarter!.y - start!.y) * (opposite!.x - start!.x) < 0) points.reverse();
                  }
                  await blocks.addEllipse({points, open, fill: fillColor, stroke: ellipseStroke, opacity});
                }
              }
              continue;
            }
            if (tag !== "frame") { yield element; continue; }
            if (await frame(element)) continue;
            const background = await rectangle(element);
            if (background !== undefined && background >= 0) {
              // LibreOffice Color::IsDark (24.8): perceived luminance, with its
              // default-shape blue exception. Explicit run colors take priority.
              const luminance = ((background & 255) * 29 + (background >> 8 & 255) * 151 + (background >> 16) * 76) >> 8;
              frameTextColor = luminance <= (background === 0x729fcf ? 62 : 156) ? 0x1000000n : 1n;
            }
            const width = await attribute(element, "width"), height = await attribute(element, "height");
            if (width !== undefined && height !== undefined) {
              const padding = await margins(await attribute(element, "style-name", 4096), "padding");
              // Impress's default text distances: 0.25 cm horizontally, 0.125 cm vertically.
              const left = padding.left ?? 72 / 2.54 / 4, top = padding.top ?? 72 / 2.54 / 8;
              const position = odtFramePosition(await attribute(element, "x"), await attribute(element, "y"), await attribute(element, "transform", 4096));
              tableFrame = {...position, width: odtLength(width), height: odtLength(height), first: true};
              const cos = Math.cos(position.rotation), sin = Math.sin(position.rotation);
              textFrame = {x: position.x + cos * left + sin * top, y: position.y - sin * left + cos * top,
                rotation: position.rotation,
                width: odtLength(width) - left - (padding.right ?? 72 / 2.54 / 4),
                height: odtLength(height) - top - (padding.bottom ?? 72 / 2.54 / 8), first: true,
                verticalAlign: await verticalAlign(await attribute(element, "style-name", 4096))};
              if (textFrame.width <= 0 || textFrame.height <= 0) throw new Error("Invalid ODP text frame dimensions");
            }
            yield* lists(element.open + 1, element.end, true);
            textFrame = undefined; tableFrame = undefined; frameTextColor = undefined;
          }
          if (blocks.snapshot().count === first) await blocks.paragraph({position: storage.allocate(0), size: 0}, false);
        }
      }
      return;
    }
    blocks.addParagraphSpacing = true;
    yield* lists(0, index.count);
    if (sections) blocks.pageSize.sectionIndex = Number(await sections.get(0n));
    // RTF emits the retained endnote at its citation, without duplicate trailing text.
    if (blocks.authoredOdtTabStops) return;
    // Endnotes are a separate story, paginated after the complete document body.
    // Walk the retained XML again instead of keeping an unbounded note queue.
    for await (const note of index.elements(0, index.count, ["note"], true)) {
      if (await attribute(note, "note-class") !== "endnote") continue;
      if (!endnotesStarted) {
        noteParagraphProperties ??= await retainOdtParagraphProperties(index, definitions, storage, signal,
          await retainOdtNoteDefaults(index, definitions, storage, signal));
        await blocks.addPageBreak();
        // Writer's separate Endnote page style defaults to 2 cm margins.
        const margin = Math.round(2 * 72 / 2.54 * 20) / 20;
        blocks.pageSize = {...blocks.pageSize, margins: {top: margin, bottom: margin, left: margin, right: margin, header: 0, footer: 0}};
        endnotesStarted = true;
      }
      let label = "";
      for await (const citation of index.elements(note.open + 1, note.end, ["note-citation"])) {
        const span = await text(citation.open + 1, citation.end);
        if (!span.size || span.size > 4096) throw new Error("Invalid ODT note citation");
        label = new TextDecoder().decode(await storage.read(span.position, span.size));
      }
      for await (const body of index.elements(note.open + 1, note.end, ["note-body"])) {
        for await (const element of lists(body.open + 1, body.end)) {
          const table = await odtNoteTable(index, element);
          if (table && !label) {yield table; continue;}
          const {indent} = await noteParagraphProperties!(element);
          // A hanging label ends at the paragraph's text margin; zero-indent notes stay inline.
          const hanging = label && indent.firstLine < 0;
          yield label ? {...element, list: {label: label + (hanging ? "\t" : ""), indent,
            tabStops: hanging ? [{position: indent.left, alignment: "left"}] : []}} : element;
          label = "";
        }
      }
    }
  }
  let pageSection = Number(await sections?.get(0n) ?? 0n);
  for await (const element of elements()) {
    delete blocks.pageSize.sectionType;
    const section = await sections?.get(BigInt(element.name.start));
    if (section !== undefined) blocks.pageSize.sectionIndex = Number(section);
    const tag = await index.name(element.name);
    if (tag === "frame") { await frame(element); continue; }
    if (tag === "table") {
      const properties = await tableProperties(element, tableStyles);
      const firstBlock = blocks.snapshot().count;
      blocks.cellBorderModel = presentation ? undefined : properties.borderModel === "collapsing" ? "collapsing" : "separating";
      // Retain the loss of structure so editable exporters can reject atomically.
      for await (const part of index.elements(element.open + 1, element.end,
        ["table", "covered-table-cell", "table-cell", "table-row"], true, true)) {
        const name = await index.name(part.name);
        if (name === "table") blocks.hasUnsupportedOdtTable = true;
        for (const property of ["number-rows-spanned", "number-columns-repeated", "number-rows-repeated"]) {
          const value = await attribute(part, property);
          if (value !== undefined && value !== "1") blocks.hasUnsupportedOdtTable = true;
        }
      }
      const total = tableFrame?.width ?? properties.width;
      const grid: {width?: number; relative?: number}[] = [];
      for await (const column of index.elements(element.open + 1, element.end, ["table-column"], true)) {
        const count = Number(await attribute(column, "number-columns-repeated") ?? 1);
        if (!Number.isSafeInteger(count) || count < 1 || grid.length + count > 63)
          throw new Error("Unsupported ODT table grid: expected at most 63 columns");
        const width = await tableProperties(column, columnStyles);
        for (let repeat = 0; repeat < count; repeat++) grid.push(width);
      }
      let columns = 0, rows = 0;
      // One active owner per grid column; covered rows retain empty grid cells.
      const merges: ({end: number; columns: number; borders: OdpCellBorders} | undefined)[] = [];
      blocks.beginTable();
      for await (const row of index.elements(element.open + 1, element.end, ["table-row"])) {
        rows++;
        let covered = 0, rowColumns = 0;
        for await (const cell of index.elements(row.open + 1, row.end, ["table-cell", "covered-table-cell"], true)) {
          if (await index.name(cell.name) === "covered-table-cell") {
            if (covered) { covered--; continue; }
            const merge = merges[rowColumns];
            const span = merge && merge.end >= rows ? merge.columns : 1;
            const borders = merge && merge.end >= rows ? {...merge.borders, top: null,
              ...(merge.end > rows ? {bottom: null} : {})} : {};
            if (!merge || merge.end < rows) blocks.hasUnsupportedOdtTable = true;
            if (rowColumns + span > 63) throw new Error("Unsupported ODT table grid");
            await blocks.cell({position: 0, size: 0}, false, true, undefined, undefined, undefined, undefined, span, borders, 0);
            covered = span - 1; rowColumns += span;
            continue;
          }
          if (covered) blocks.hasUnsupportedOdtTable = true;
          let colSpan = Number(await attribute(cell, "number-columns-spanned") ?? 1);
          if (!Number.isSafeInteger(colSpan) || colSpan < 1) {
            blocks.hasUnsupportedOdtTable = true; colSpan = 1;
          }
          if (rowColumns + colSpan > 63) throw new Error("Unsupported ODT table grid");
          const rowSpan = Number(await attribute(cell, "number-rows-spanned") ?? 1);
          if (!Number.isSafeInteger(rowSpan) || rowSpan < 1 || !Number.isSafeInteger(rows + rowSpan))
            throw new Error("Invalid ODT row span");
          const styleName = await attribute(cell, "style-name", 4096), padding = await margins(styleName, "padding", true);
          const alignment = await verticalAlign(styleName, true);
          const borders = await cellBorders(styleName);
          if (!presentation) for (const side of ["top", "right", "bottom", "left"] as const)
            padding[side] = (padding[side] ?? 6) + (blocks.cellBorderModel === "separating" || side === "top" || side === "bottom" ? borders[side]?.width ?? 0 : 0);
          if (rowSpan > 1) merges[rowColumns] = {end: rows + rowSpan - 1, columns: colSpan, borders};
          covered = colSpan - 1; rowColumns += colSpan;
          await blocks.cell(await formattedText(cell.open + 1, cell.end, false, cell, true), false, true, await cellFill(styleName), undefined, undefined,
            {...padding, top: padding.top ?? 6, bottom: padding.bottom ?? 6, ...(alignment === "bottom" ? {alignment: "bottom" as const} : alignment === "middle" ? {alignment: "center" as const} : {})}, colSpan, rowSpan > 1 ? {...borders, bottom: null} : borders, rowSpan);
        }
        if (covered) blocks.hasUnsupportedOdtTable = true;
        columns = Math.max(columns, rowColumns);
        let height: number | undefined;
        let name = await attribute(row, "style-name", 4096), remaining = styleCount + 1;
        while (name !== undefined) {
          signal.throwIfAborted();
          if (!remaining--) throw new Error("Cyclic ODT style inheritance");
          const span = await rowStyles.get(await key(name));
          if (!span) break;
          const style = JSON.parse(new TextDecoder().decode(await storage.read(span.position, span.size))) as {height?: number; minimumHeight?: number; parent?: string};
          height ??= presentation ? style.height : style.minimumHeight;
          name = style.parent;
        }
        if (!presentation) height ??= defaultMinimumRowHeight;
        await blocks.endRow(undefined, false, undefined, height);
      }
      let widths: number[] | undefined;
      if (total !== undefined || grid.some(column => column.width !== undefined)) {
        if (columns > 63 || grid.length && grid.length !== columns) throw new Error("Unsupported ODT table grid");
        if (!grid.length) for (let column = 0; column < columns; column++) grid.push({});
        const relative = grid.every(column => column.relative !== undefined);
        if (relative && total !== undefined) widths = grid.map(column => column.relative!);
        else {
          const specified = grid.reduce((sum, column) => sum + (column.width ?? 0), 0);
          const missing = grid.filter(column => column.width === undefined).length;
          const fallback = total !== undefined && missing ? (total - specified) / missing : 468 / columns;
          widths = grid.map(column => column.width ?? fallback);
        }
        const sum = widths.reduce((sum, width) => sum + width, 0);
        if (total !== undefined) widths = widths.map(width => width * total / sum);
        if (widths.some(width => !Number.isFinite(width) || width <= 0)) throw new Error("Invalid ODT table width");
      }
      if (tableFrame && rows) await blocks.setTextFrame(tableFrame);
      await blocks.endTable(false, undefined, widths);
      if (!presentation && rows) await blocks.setParagraphSpacing(firstBlock, firstBlock, properties.before ?? 0, properties.after ?? 0);
      continue;
    }
    const properties = await (endnotesStarted ? noteParagraphProperties! : paragraphProperties)(element);
    if (!presentation && properties.sectionType) {
      const stories = await blocks.sectionStories(blocks.pageSize.sectionIndex ?? 0);
      blocks.pageSize = {...blocks.pageSize, sectionIndex: ++pageSection, sectionType: properties.sectionType};
      if (stories) await blocks.setSectionStories(pageSection, stories);
    }
    if (!presentation && (properties.breakBefore || properties.columnBreakBefore) && blocks.snapshot().count) await blocks.addPageBreak(true, properties.columnBreakBefore);
    if (!presentation) blocks.pageNumberStart = properties.pageNumberStart;
    firstParagraph = lastParagraph = undefined;
    let first = element.open + 1;
    // Keep image-only paragraphs on their established block layout.
    inlinePictures = false;
    for (let at = first; !presentation && at < element.end && !inlinePictures; at++) {
      const token = await index.token(at);
      if (token.kind === "start-name" && ["frame", "annotation"].includes(await index.name(token.range))) {
        for await (const child of index.elements(at, element.end, ["frame", "annotation"], true)) {
          if (await index.name(child.name) === "frame" && (["char", "paragraph"].includes(await attribute(child, "anchor-type") ?? "")
            || !(await index.elements(child.open + 1, child.end, ["text-box"], true).next()).done)) inlinePictures = true;
          at = child.end; break;
        }
      } else if (token.kind === "text" || token.kind === "cdata") {
        const decoder = new TextDecoder();
        for await (const bytes of xml.read(token.range)) if (decoder.decode(bytes, {stream: true}).trim()) { inlinePictures = true; break; }
      }
    }
    // Floating pictures have independent coordinates, not a boundary in the
    // paragraph. Retain them before the text without assigning its spacing.
    if (inlinePictures) for await (const child of index.elements(first, element.end, ["frame", "annotation"], true))
      if (await index.name(child.name) === "frame" && ["page", "paragraph"].includes(await attribute(child, "anchor-type") ?? "")) await frame(child);
    const firstBlock = blocks.snapshot().count;
    const images = (async function* () {
      for await (const child of index.elements(first, element.end, ["frame", "annotation"], true))
        if (await index.name(child.name) === "frame" && !(inlinePictures && ["as-char", "page", "char", "paragraph"].includes(await attribute(child, "anchor-type") ?? ""))) yield child;
    })()[Symbol.asyncIterator]();
    let current = await images.next();
    while (!current.done) {
      const image = current.value, next = await images.next();
      await paragraph(first, image.first, tag === "h", element, properties);
      let adjacent = !next.done;
      if (!next.done) {
        for (let at = image.end + 1; at < next.value.first; at++) {
          const token = await index.token(at);
          if (token.kind === "text" || token.kind === "cdata") { adjacent = false; break; }
        }
        adjacent &&= await attribute(image, "anchor-type") !== "page" && await attribute(next.value, "anchor-type") !== "page";
      }
      await frame(image, adjacent);
      first = image.end + 1; current = next;
    }
    await paragraph(first, element.end, tag === "h", element, properties);
    if (!presentation && blocks.snapshot().count > firstBlock) {
      const {before, after, lineSpacing} = await spacing(element);
      // Paragraph margins surround all its content, including image-only blocks.
      await blocks.setParagraphSpacing(firstBlock, blocks.snapshot().count - 1, before ?? 0, after ?? 0);
      if (firstParagraph !== undefined && lastParagraph !== undefined) {
        if (tag === "h") {
          const value = Number(await attribute(element, "outline-level"));
          const level = Number.isInteger(value) && value >= 1 ? Math.min(value, 10) : 1;
          await blocks.setOutline(firstParagraph, lastParagraph + 1, level);
        }
        // Writer CalcRealHeight (itrform2.cxx) floors positive proportional
        // leading at 50%, independently of first-line shrinking. Keep the
        // shared ODT spacing importer unchanged for editable exports.
        await blocks.setLineSpacing(firstParagraph, lastParagraph + 1,
          lineSpacing?.rule === "auto" && lineSpacing.line < 120 ? {...lineSpacing, line: 120} : lineSpacing);
        // Editable RTF also needs the inherited font for empty paragraph marks.
        if (lineSpacing?.rule === "leading" || blocks.authoredOdtTabStops) {
          const resolved = await font(element, "paragraph", undefined, index, blocks.authoredOdtTabStops);
          // Keep resolved face bits for leading; the spare bits own RTF marks.
          const bits = (await colors.get(BigInt(element.first)) ?? 0n) << 17n | BigInt(Math.round((resolved.size ?? bodyFontSize) * 2)) << 5n | (resolved.bold ? 2n : 0n) | (resolved.italic ? 4n : 0n) | (blocks.authoredOdtTabStops && resolved.rtfBold ? 8n : 0n) | (blocks.authoredOdtTabStops && resolved.rtfItalic ? 16n : 0n);
          await blocks.setParagraphFont(firstParagraph, lastParagraph + 1, bits, resolved.face ?? {position: 0, size: 0});
        }
      }
    }
    if (!presentation) for await (const drawing of index.elements(element.open + 1, element.end, ["frame", "annotation", "note"], true)) {
      if (await index.name(drawing.name) !== "frame") continue;
      for await (const box of index.elements(drawing.open + 1, drawing.end, ["text-box"], true)) {
        const inline = await attribute(drawing, "anchor-type") === "as-char";
        const padding = await margins(await attribute(drawing, "style-name", 4096), "padding");
        textFrame = {writer: true, anchor: inline ? drawing.first : undefined,
          x: (inline ? 0 : odtLength(await attribute(drawing, "x") ?? "0pt")) + (padding.left ?? 0),
          y: (inline ? 0 : odtLength(await attribute(drawing, "y") ?? "0pt")) + (padding.top ?? 0),
          width: odtLength(await attribute(drawing, "width")) - (padding.left ?? 0) - (padding.right ?? 0),
          height: odtLength(await attribute(drawing, "height")) - (padding.top ?? 0) - (padding.bottom ?? 0), first: true, rotation: 0};
        if (textFrame.width <= 0 || textFrame.height <= 0) throw new Error("Invalid ODT text frame dimensions");
        inlinePictures = false;
        for await (const child of lists(box.open + 1, box.end, true)) {
          const tag = await index.name(child.name);
          if (tag !== "p" && tag !== "h") continue;
          firstParagraph = lastParagraph = undefined;
          const first = blocks.snapshot().count;
          await paragraph(child.open + 1, child.end, tag === "h", child, await paragraphProperties(child));
          const {before, after, lineSpacing} = await spacing(child);
          if (blocks.snapshot().count > first) {
            await blocks.setParagraphSpacing(first, blocks.snapshot().count - 1, before ?? 0, after ?? 0);
            await blocks.setLineSpacing(first, blocks.snapshot().count, lineSpacing);
          }
        }
        textFrame = undefined;
      }
    }
  }
  if (!presentation) {
    blocks.roundBodyFontHeight = true;
    // Writer adds one 720dpi PDF1 pixel to ordinary LTR body glyphs. Until
    // writing modes are imported for layout, leave documents declaring other
    // frame directions on their existing path (including inherited modes).
    let ltr = true;
    for (const source of [definitions, index]) if (source) {
      for await (const properties of source.elements(0, source.count, ["paragraph-properties", "page-layout-properties"], true)) {
        const range = await source.attribute(properties, "writing-mode");
        if (range && (range.length > 16 || await attribute(properties, "writing-mode", 16, source) !== "lr-tb")) ltr = false;
      }
    }
    if (ltr) blocks.bodyGlyphOriginOffset = 0.1;
  }
  if (!blocks.snapshot().count && !presentation) await blocks.paragraph(await text(0, index.count), false);
}
