import { readImageMetadataFromSource } from "@poe-code/image-ast";
import { escapeHtmlText } from "./html.js";
import type { OdtListElement } from "./retained-odt-lists.js";
import { docxMetadata } from "./docx-parts.js";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { RetainedXml, XmlLexicalToken } from "@poe-code/office-xml";
import { odfDrawTransform } from "./odf-draw-transform.js";
import { odtImagePath, odtImagePlacement } from "./odt-image.js";
import { odtAutoContour } from "./odt-auto-contour.js";
import { odtPictureContour } from "./odt-picture-contour.js";
import { odtLength } from "./odt-length.js";
import { retainXmlText } from "./retained-xml-text.js";
import { SpanMap } from "./retained-office-xml.js";
import type { SofficeSnapshot } from "./retained-input.js";

/** Package relationships share one directory; media remain in the bounded store. */
export class OdtDocxParts {
  readonly metadata: Record<string, string> = {...docxMetadata};
  /** Link occurrences are bounded by page-story content; targets stay in storage. */
  readonly storyLinks = new Map<"header" | "footer", SofficeSnapshot[]>();
  chapterStyles?: AsyncIterable<Uint8Array>;
  imageProperties?: {crops: IntegerTable; monochrome: IntegerTable; grayscale: IntegerTable; watermark: IntegerTable; behindText: IntegerTable; wrapping: IntegerTable; outlines: SpanMap};
  imageStyles?: IntegerTable;
  textFrames?: IntegerTable;
  drawingCount = 0;
  documentCustom?: SofficeSnapshot | undefined;
  readonly userVariables: SpanMap;
  documentSettings?: SofficeSnapshot | undefined;
  documentModified?: SofficeSnapshot | undefined;
  documentPrinted?: SofficeSnapshot | undefined;
  documentCreated?: SofficeSnapshot | undefined;
  documentRevision?: SofficeSnapshot | undefined;
  documentTitle?: SofficeSnapshot | undefined;
  documentLastEditor?: SofficeSnapshot | undefined;
  documentAuthor?: SofficeSnapshot | undefined;
  documentKeywordField?: SofficeSnapshot | undefined;
  documentSubject?: SofficeSnapshot | undefined;
  documentDescription?: SofficeSnapshot | undefined;
  documentKeywords?: SofficeSnapshot | undefined;
  private readonly records: IntegerTable;
  private count = 0;
  private readonly storyImages = new Map<"header" | "footer", number[]>();
  private readonly links: IntegerTable;
  private linkCount = 0;
  private readonly numbering: IntegerTable;
  private readonly listIds: IntegerTable;
  private listCount = 0;
  private readonly comments: IntegerTable;
  private commentCount = 0;
  private readonly notes = new Map<"footnote" | "endnote", {records: IntegerTable; count: number}>();
  constructor(private readonly storage: PagedStorage, private readonly signal: AbortSignal) { this.userVariables = new SpanMap(storage, signal); this.comments = new IntegerTable(storage); this.records = new IntegerTable(storage); this.links = new IntegerTable(storage); this.numbering = new IntegerTable(storage); this.listIds = new IntegerTable(storage); }

  async *hyperlink(xml: RetainedXml, tokens: AsyncIterator<XmlLexicalToken>, picture = false): AsyncGenerator<SofficeSnapshot> {
    let href = false, position = 0, size = 0, internal = false;
    const decoder = new TextDecoder(), encoder = new TextEncoder();
    for (;;) {
      this.signal.throwIfAborted();
      const next = await tokens.next();
      if (next.done) return;
      const token = next.value;
      if (token.kind === "start-end") {
        if (token.empty || !size) return;
        if (internal && !picture) {
          const opening = encoder.encode('<w:hyperlink w:anchor="');
          yield {position: await this.storage.append(opening), size: opening.length};
          // Reuse the escaped target in bounded storage, omitting only the leading #.
          yield {position: position + 1, size: size - 1};
          yield {position: await this.storage.append(encoder.encode('">')), size: 2};
        } else {
          const id = ++this.linkCount;
          await this.links.set(BigInt(id * 2), BigInt(position));
          await this.links.set(BigInt(id * 2 + 1), BigInt(size));
          const opening = encoder.encode(picture
            ? `<a:hlinkClick xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="link${id}"/>`
            : `<w:hyperlink xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="link${id}">`);
          yield {position: await this.storage.append(opening), size: opening.length};
        }
        return;
      }
      if (token.kind === "attribute-name") {
        let name = "";
        if (token.range.length === 10) for await (const bytes of xml.read(token.range)) name += decoder.decode(bytes);
        href = name === "xlink:href";
      }
      if (token.kind === "attribute-value" && href) {
        position = this.storage.allocate(0); size = 0;
        const append = async (text: string) => {
          if (!size) internal = text.startsWith("#");
          const bytes = encoder.encode(escapeHtmlText(text).replaceAll('"', "&quot;"));
          await this.storage.append(bytes); size += bytes.length;
        };
        for await (const bytes of xml.value(token.range, true)) {
          this.signal.throwIfAborted();
          await append(decoder.decode(bytes, {stream: true}));
        }
        await append(decoder.decode());
      }
    }
  }

  async comment(body: SofficeSnapshot, author?: SofficeSnapshot, date?: SofficeSnapshot): Promise<number> {
    const id = this.commentCount++;
    for (const [index, span] of [body, author, date].entries()) {
      await this.comments.set(BigInt(id * 6 + index * 2), BigInt(span?.position ?? 0));
      await this.comments.set(BigInt(id * 6 + index * 2 + 1), BigInt(span?.size ?? 0));
    }
    if (!id) this.metadata["[Content_Types].xml"] = this.metadata["[Content_Types].xml"]!.replace("</Types>", '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/></Types>');
    return id;
  }

  async note(kind: "footnote" | "endnote", body: SofficeSnapshot): Promise<number> {
    let notes = this.notes.get(kind);
    if (!notes) { notes = {records: new IntegerTable(this.storage), count: 0}; this.notes.set(kind, notes); }
    const id = ++notes.count;
    await notes.records.set(BigInt(id * 2), BigInt(body.position));
    await notes.records.set(BigInt(id * 2 + 1), BigInt(body.size));
    if (id === 1) {
      this.metadata["[Content_Types].xml"] = this.metadata["[Content_Types].xml"]!.replace("</Types>", `<Override PartName="/word/${kind}s.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}s+xml"/></Types>`);
    }
    return id;
  }

  async list(list: NonNullable<OdtListElement["list"]>, level = list.bullet?.level ?? 0): Promise<number> {
    const bullet = list.bullet, decimal = list.numbering;
    if (level >= 9) throw new Error("Unsupported DOCX list nesting: more than 9 levels");
    const key = BigInt(bullet ? bullet.style * 2 + 1 : decimal!.id * 2);
    let id = Number(await this.listIds.get(key) ?? 0n);
    if (!id) { id = ++this.listCount; await this.listIds.set(key, BigInt(id)); }
    const index = BigInt(id * 18 + level * 2);
    if (await this.numbering.get(index + 1n)) return id;
    const start = decimal?.start ?? 1;
    if (start > 2147483647) throw new Error("ODT list start exceeds DOCX numbering range");
    if (!this.metadata["[Content_Types].xml"]!.includes('PartName="/word/numbering.xml"')) this.metadata["[Content_Types].xml"] = this.metadata["[Content_Types].xml"]!.replace("</Types>", '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>');
    const left = Math.round(list.indent.left * 20), first = Math.round(list.indent.firstLine * 20);
    const tabs = list.tabStops.map(tab => `<w:tab w:val="num" w:pos="${Math.round(tab.position * 20)}"/>`).join("");
    const separator = bullet ? list.label.slice(bullet.character.length) : decimal!.separator;
    const label = bullet?.character ?? decimal!.pattern ?? `${decimal!.prefix}%1${decimal!.suffix}`;
    const font = bullet ? bullet.font ?? "Arial" : decimal?.font;
    const properties = (font ? `<w:rFonts w:ascii="${escapeHtmlText(font)}" w:hAnsi="${escapeHtmlText(font)}" w:cs="${escapeHtmlText(font)}"/>` : "") +
      (decimal?.size !== undefined ? `<w:sz w:val="${Math.max(1, Math.round(decimal.size * 2))}"/>` : "") +
      (decimal?.bold === undefined ? "" : decimal.bold ? "<w:b/>" : '<w:b w:val="0"/>') +
      (decimal?.italic === undefined ? "" : decimal.italic ? "<w:i/>" : '<w:i w:val="0"/>') +
      (decimal?.strike === undefined ? "" : decimal.strike ? "<w:strike/>" : '<w:strike w:val="0"/>');
    const bytes = new TextEncoder().encode(`<w:lvl w:ilvl="${level}"><w:start w:val="${start}"/><w:numFmt w:val="${bullet ? "bullet" : decimal!.format}"/><w:suff w:val="${separator === "\t" ? "tab" : separator === " " ? "space" : "nothing"}"/><w:lvlText w:val="${escapeHtmlText(label)}"/><w:lvlJc w:val="${list.alignment ?? "left"}"/><w:pPr>${tabs ? `<w:tabs>${tabs}</w:tabs>` : ""}<w:ind w:left="${left}" ${first < 0 ? `w:hanging="${-first}"` : `w:firstLine="${first}"`}/></w:pPr>${properties ? `<w:rPr>${properties}</w:rPr>` : ""}</w:lvl>`);
    await this.numbering.set(index, BigInt(await this.storage.append(bytes)));
    await this.numbering.set(index + 1n, BigInt(bytes.length));
    return id;
  }

  async frame(xml: RetainedXml, tokens: AsyncIterator<XmlLexicalToken>, resources: SpanMap, start: number, click = ""): Promise<string> {
    const attributes = new Map<string, string>(), metadata = new Map<string, string>(), contour = new Map<string, string>();
    let attribute = "", element = "draw:frame", image = false;
    for (;;) {
      this.signal.throwIfAborted();
      const next = await tokens.next();
      if (next.done) break;
      const token = next.value;
      if (token.kind === "text" || token.kind === "cdata") {
        if (element === "svg:title" || element === "svg:desc") {
          const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
          let text = metadata.get(element) ?? "";
          for await (const bytes of xml.value(token.range, false, token.kind === "text")) {
            this.signal.throwIfAborted();
            text += decoder.decode(bytes, {stream: true});
          }
          metadata.set(element, text + decoder.decode());
        }
        continue;
      }
      if (token.kind === "start-end") {
        if (element === "draw:frame" && token.empty) break;
        if (element === "draw:image") image = true;
        if (token.empty) element = "";
        continue;
      }
      if (token.kind === "comment" || token.kind === "instruction") continue;
      if (token.range.length > 4096) throw new Error("Invalid ODT image attribute");
      const span = await retainXmlText(this.storage, xml.read(token.range), this.signal, false);
      const value = new TextDecoder().decode(await this.storage.read(span.position, span.size));
      if (token.kind === "end-name" && value === "draw:frame") break;
      if (token.kind === "start-name") element = value;
      if (token.kind === "end-name") element = "";
      if (token.kind === "attribute-name") attribute = value;
      if (token.kind === "attribute-value" && (element === "draw:contour-polygon" || element === "draw:contour-path")) {
        if (["svg:width", "svg:height", "svg:viewBox", "svg:d", "draw:points", "draw:recreate-on-edit"].includes(attribute)) contour.set(attribute, value);
      } else if (token.kind === "attribute-value" && ["draw:transform", "draw:name", "xlink:href", "svg:width", "svg:height", "text:anchor-type", "svg:x", "svg:y"].includes(attribute)) attributes.set(attribute, value);
    }
    if (!image) return "";
    const path = new TextEncoder().encode(odtImagePath(attributes.get("xlink:href")));
    const resource = await resources.get({ position: await this.storage.append(path), size: path.length });
    if (!resource?.size) throw new Error("Missing referenced ODT image");
    const anchor = attributes.get("text:anchor-type");
    // Text-relative placement belongs to the DOCX drawing, not the PDF page position.
    const textPosition = anchor === "paragraph" || anchor === "char" ? {x: odtLength(attributes.get("svg:x") ?? "0pt"), y: odtLength(attributes.get("svg:y") ?? "0pt")} : undefined;
    const placement = odtImagePlacement(attributes.get("svg:width"), attributes.get("svg:height"), textPosition ? undefined : anchor, attributes.get("svg:x"), attributes.get("svg:y"));
    const cropPosition = await this.imageProperties?.crops.get(BigInt(start));
    let crop: number[] | undefined;
    if (cropPosition !== undefined) {
      const bytes = await this.storage.read(Number(cropPosition), 32), view = new DataView(bytes.buffer, bytes.byteOffset, 32);
      crop = [0, 1, 2, 3].map(index => view.getFloat64(index * 8));
    }
    const stylePosition = await this.imageStyles?.get(BigInt(start));
    let flipHorizontal = false, drawShadow = "";
    let shadow: {width: number; direction: number; color: string; alpha: number} | undefined;
    const margins = [0, 0, 0, 0];
    if (stylePosition !== undefined) {
      const bytes = await this.storage.read(Number(stylePosition), 120), view = new DataView(bytes.buffer, bytes.byteOffset, 120);
      flipHorizontal = view.getFloat64(0) === 1;
      if (view.getFloat64(112)) drawShadow = new TextDecoder().decode(await this.storage.read(view.getFloat64(104), view.getFloat64(112)));
      for (let index = 0; index < 4; index++) {
        margins[index] = view.getFloat64((index + 1) * 8);
        const padding = view.getFloat64((index + 5) * 8);
        if (padding) {
          // Writer subtracts box distances in twips directly from hundredth-mm crops.
          crop ??= [0, 0, 0, 0];
          crop[index] = crop[index]! - padding;
        }
      }
      if (crop?.every(value => value === 0)) crop = undefined;
      if (view.getFloat64(80)) shadow = {width: view.getFloat64(72), direction: view.getFloat64(80), color: view.getFloat64(88).toString(16).padStart(6, "0").toUpperCase(), alpha: view.getFloat64(96)};
    }
    let rotation = 0;
    const transform = attributes.get("draw:transform");
    if (transform) {
      const points = [{x: 0, y: 0}, {x: 1, y: 0}];
      odfDrawTransform(points, transform);
      // Writer stores graphic rotation in tenths of a degree; DrawingML is clockwise.
      const angle = Math.round(Math.atan2(points[1]!.y - points[0]!.y, points[1]!.x - points[0]!.x) * 1800 / Math.PI);
      rotation = ((angle % 3600) + 3600) % 3600;
    }
    const title = metadata.get("svg:title"), description = metadata.get("svg:desc");
    const key = new TextEncoder().encode(String(start));
    const span = await this.imageProperties?.outlines.get({position: await this.storage.append(key), size: key.length});
    const outline = span ? JSON.parse(new TextDecoder().decode(await this.storage.read(span.position, span.size))) as {width: number; color: string} : undefined;
    const wrapPosition = await this.imageProperties?.wrapping.get(BigInt(start));
    let wrap: {wrapText: "bothSides" | "left" | "right" | "largest" | undefined; distances: number[]; fullContour: boolean; polygon?: {x: number; y: number}[]} | undefined;
    if (wrapPosition !== undefined) {
      const bytes = await this.storage.read(Number(wrapPosition), 34), view = new DataView(bytes.buffer, bytes.byteOffset, 34);
      wrap = {wrapText: ([undefined, "bothSides", "left", "right", "largest"] as const)[view.getUint8(32)], distances: [0, 1, 2, 3].map(index => view.getFloat64(index * 8)), fullContour: view.getUint8(33) === 2};
      if (wrap.wrapText && view.getUint8(33) && contour.size) {
        const metadata = await readImageMetadataFromSource({size: resource.size, read: (offset, length) => this.storage.read(resource.position + offset, length)}, this.signal);
        const resolution = metadata.resolution;
        const inches = resolution?.unit === "inch" ? 1 : resolution?.unit === "cm" ? 2.54 : resolution?.unit === "meter" ? 0.0254 : 0;
        const widthTwips = Math.round(metadata.width * 1440 / (inches && resolution!.x > 0 ? resolution!.x * inches : 96));
        const automatic = contour.get("draw:recreate-on-edit")?.trim() === "true";
        const polygon = automatic ? await odtAutoContour(resource, this.storage, this.signal) : odtPictureContour(contour);
        if (polygon?.length) {
          // Polygon::Scale truncates after each scaling operation.
          // Writer's DOCX export stretches right, shrinks bottom and shifts
          // left by 15 twips relative to the image's natural width.
          const move = Math.trunc(21600 * 15 / widthTwips);
          for (const point of polygon) {
            point.x = Math.trunc(Math.trunc(point.x * 21600 / metadata.width) * (21600 + move) / 21600) - move;
            point.y = Math.trunc(Math.trunc(point.y * 21600 / metadata.height) * (21600 - move) / 21600);
            if (![point.x, point.y].every(value => Number.isSafeInteger(value) && value >= -2147483648 && value <= 2147483647)) throw new Error("Invalid DOCX picture contour coordinate");
          }
          wrap.polygon = polygon;
        } else if (automatic) {
          // DOCX uses a full rectangle when edge detection finds no contour.
          wrap.polygon = [{x: 0, y: 0}, {x: 21600, y: 0}, {x: 21600, y: 21600}, {x: 0, y: 21600}, {x: 0, y: 0}];
        }
      }
    }
    const behindText = await this.imageProperties?.behindText.get(BigInt(start)) === 1n;
    return this.image(resource, placement.width, placement.height, undefined, attributes.get("draw:name"), title ? title + (description ? "\n" + description : "") : description, flipHorizontal, crop, rotation ? {rotation, margins} : undefined, await this.imageProperties?.monochrome.get(BigInt(start)) === 1n, await this.imageProperties?.grayscale.get(BigInt(start)) === 1n, await this.imageProperties?.watermark.get(BigInt(start)) === 1n, outline, shadow, drawShadow, click, textPosition ? {...textPosition, behindText, wrap, relativeTo: anchor === "char" ? "character" : "paragraph"} : placement.pagePosition ? {...placement.pagePosition, behindText, wrap, relativeTo: "page"} : undefined);
  }

  async image(resource: SofficeSnapshot, width: number, height: number, story?: "header" | "footer", sourceName?: string, description?: string, flipHorizontal = false, crop?: number[], transform?: {rotation: number; margins: number[]}, monochrome = false, grayscale = false, watermark = false, outline?: {width: number; color: string}, shadow?: {width: number; direction: number; color: string; alpha: number}, drawShadow = "", click = "", anchorPosition?: {x: number; y: number; behindText: boolean; wrap: {wrapText: "bothSides" | "left" | "right" | "largest" | undefined; distances: number[]; fullContour: boolean; polygon?: {x: number; y: number}[]} | undefined; relativeTo: "page" | "paragraph" | "character"}): Promise<string> {
    const header = await this.storage.read(resource.position, Math.min(8, resource.size));
    const png = header.length === 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => header[index] === value);
    if (!png && !(header[0] === 255 && header[1] === 216 && header[2] === 255)) throw new Error("Unsupported ODT image format");
    let sourceRect = "";
    if (crop) {
      const metadata = await readImageMetadataFromSource({size: resource.size, read: (offset, length) => this.storage.read(resource.position + offset, length)}, this.signal);
      const resolution = metadata.resolution;
      const inches = resolution?.unit === "inch" ? 1 : resolution?.unit === "cm" ? 2.54 : resolution?.unit === "meter" ? 0.0254 : 0;
      // Natural size uses authored resolution, or Writer's 96 dpi default.
      const naturalWidth = Math.round(metadata.width * 2540 / (inches && resolution!.x > 0 ? resolution!.x * inches : 96));
      const naturalHeight = Math.round(metadata.height * 2540 / (inches && resolution!.y > 0 ? resolution!.y * inches : 96));
      const edges = crop.map((value, index) => {
        const normalized = value * 100000 / (index % 2 === 0 ? naturalWidth : naturalHeight);
        const rounded = Math.trunc(normalized + (normalized < 0 ? -0.5 : 0.5));
        if (!Number.isSafeInteger(rounded) || rounded < -2147483648 || rounded > 2147483647) throw new Error("Invalid DOCX picture crop");
        return rounded;
      });
      sourceRect = `<a:srcRect l="${edges[0]}" t="${edges[1]}" r="${edges[2]}" b="${edges[3]}"/>`;
    }
    let effectExtent = drawShadow ? '<wp:effectExtent l="0" t="0" r="0" b="0"/>' : "";
    if (transform) {
      // Undo Writer's inclusive shape extent: ODF export subtracts one hundredth-mm,
      // and import restores it before converting back to the unrotated twip size.
      const twips = [width, height].map(size => Math.round((Math.round(size * 2540 / 72) + 1) * 72 / 127) - 1);
      width = twips[0]! / 20; height = twips[1]! / 20;
      const radians = transform.rotation * Math.PI / 1800;
      const boundWidth = Math.round(Math.abs(twips[0]! * Math.cos(radians)) + Math.abs(twips[1]! * Math.sin(radians)));
      const boundHeight = Math.round(Math.abs(twips[0]! * Math.sin(radians)) + Math.abs(twips[1]! * Math.cos(radians)));
      // Word swaps the base rectangle in these counterclockwise angle intervals.
      const angle = 3600 - transform.rotation;
      const swap = angle > 450 && angle <= 1350 || angle > 2250 && angle <= 3150;
      const horizontal = Math.trunc((boundWidth - twips[swap ? 1 : 0]!) / 2);
      const vertical = Math.trunc((boundHeight - twips[swap ? 0 : 1]!) / 2);
      // Word ignores inline distances. Fold wrap margins into nonnegative extents.
      const effects = transform.margins.map((margin, index) => Math.max(0, margin + (index % 2 === 0 ? horizontal : vertical)) * 635);
      effectExtent = `<wp:effectExtent l="${effects[0]}" t="${effects[1]}" r="${effects[2]}" b="${effects[3]}"/>`;
    }
    const id = ++this.count, cx = Math.round(width * 12700), cy = Math.round(height * 12700);
    let extentX = cx, extentY = cy, shadowEffect = drawShadow;
    if (shadow && !drawShadow) {
      const reserve = shadow.width * 635;
      extentX -= reserve; extentY -= reserve;
      const left = shadow.direction === 13500000 || shadow.direction === 8100000;
      const top = shadow.direction === 13500000 || shadow.direction === 18900000;
      effectExtent = `<wp:effectExtent l="${left ? reserve : 0}" t="${top ? reserve : 0}" r="${left ? 0 : reserve}" b="${top ? 0 : reserve}"/>`;
      shadowEffect = `<a:effectLst><a:outerShdw dist="${Math.trunc(Math.SQRT2 * shadow.width) * 635}" dir="${shadow.direction}"><a:srgbClr val="${shadow.color}">${shadow.alpha === 100000 ? "" : `<a:alpha val="${shadow.alpha}"/>`}</a:srgbClr></a:outerShdw></a:effectLst>`;
    }
    const name = escapeHtmlText(sourceName ?? `Image ${id}`);
    for (const [field, value] of [resource.position, resource.size, Number(png)].entries()) await this.records.set(BigInt(id * 3 + field), BigInt(value));
    if (story) {
      const images = this.storyImages.get(story) ?? [];
      images.push(id);
      this.storyImages.set(story, images);
    }
    let wrapping = "";
    if (anchorPosition) {
      const wrap = anchorPosition.wrap;
      const contourWrap = wrap?.fullContour ? "wrapThrough" : "wrapTight";
      wrapping = !wrap ? "<wp:wrapNone/>" : !wrap.wrapText ? "<wp:wrapTopAndBottom/>"
        : wrap.polygon ? `<wp:${contourWrap} wrapText="${wrap.wrapText}"><wp:wrapPolygon edited="0">${wrap.polygon.map((point, index) => `<wp:${index ? "lineTo" : "start"} x="${point.x}" y="${point.y}"/>`).join("")}</wp:wrapPolygon></wp:${contourWrap}>`
        : `<wp:wrapSquare wrapText="${wrap.wrapText}"/>`;
    }
    const alternative = description ? ` descr="${escapeHtmlText(description).replaceAll("\n", "&#10;").replaceAll("\r", "&#13;").replaceAll("\t", "&#9;")}"` : "";
    return `<w:r><w:drawing><wp:${anchorPosition ? "anchor" : "inline"} xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="${anchorPosition?.wrap?.distances[1] ?? 0}" distB="${anchorPosition?.wrap?.distances[3] ?? 0}" distL="${anchorPosition?.wrap?.distances[0] ?? 0}" distR="${anchorPosition?.wrap?.distances[2] ?? 0}"${anchorPosition ? ` simplePos="0" relativeHeight="${id + 1}" behindDoc="${anchorPosition.behindText ? 1 : 0}" locked="0" layoutInCell="${anchorPosition.relativeTo === "paragraph" ? 1 : 0}" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="${anchorPosition.relativeTo === "paragraph" ? "column" : anchorPosition.relativeTo}"><wp:posOffset>${Math.round(anchorPosition.x * 12700)}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="${anchorPosition.relativeTo === "character" ? "line" : anchorPosition.relativeTo}"><wp:posOffset>${Math.round(anchorPosition.y * 12700)}</wp:posOffset></wp:positionV>` : ">"}<wp:extent cx="${extentX}" cy="${extentY}"/>${effectExtent}${wrapping}<wp:docPr id="${++this.drawingCount}" name="${name}"${alternative}${click ? `>${click}</wp:docPr>` : "/>"}<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${id}" name="${name}"${alternative}${click ? `>${click}</pic:cNvPr>` : "/>"}<pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="image${id}"${watermark ? '><a:lum bright="70000" contrast="-70000"/></a:blip>' : grayscale ? "><a:grayscl/></a:blip>" : monochrome ? '><a:biLevel thresh="50000"/></a:blip>' : watermark ? '><a:lum bright="70000" contrast="-70000"/></a:blip>' : "/>"}${sourceRect}<a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm${flipHorizontal ? ' flipH="1"' : ""}${transform ? ` rot="${transform.rotation * 6000}"` : ""}><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${outline ? `<a:ln w="${Math.round(outline.width * 12700)}"><a:solidFill><a:srgbClr val="${outline.color.toUpperCase()}"/></a:solidFill></a:ln>` : ""}${shadowEffect}</pic:spPr></pic:pic></a:graphicData></a:graphic></wp:${anchorPosition ? "anchor" : "inline"}></w:drawing></w:r>`;
  }

  async *parts(): AsyncGenerator<{ name: string; source: AsyncIterable<Uint8Array> }> {
    const encoder = new TextEncoder(), storage = this.storage, signal = this.signal;
    if (this.chapterStyles) yield {name: "word/styles.xml", source: this.chapterStyles};
    for (const [name, part] of [["docProps/custom.xml", this.documentCustom], ["word/settings.xml", this.documentSettings]] as const) {
      const endnotes = name === "word/settings.xml" && this.notes.has("endnote");
      if (part?.size) yield {name, source: (async function* () {
        const size = part.size - (endnotes ? "</w:settings>".length : 0);
        for (let offset = 0; offset < size; offset += 16384) {
          signal.throwIfAborted();
          yield new Uint8Array(await storage.read(part.position + offset, Math.min(16384, size - offset)));
        }
        signal.throwIfAborted();
        if (endnotes) yield encoder.encode('<w:endnotePr><w:pos w:val="docEnd"/><w:numFmt w:val="lowerRoman"/><w:endnote w:id="-1"/><w:endnote w:id="0"/></w:endnotePr></w:settings>');
      })()};
    }
    const properties = [["cp:lastPrinted", this.documentPrinted], ["dcterms:modified", this.documentModified], ["dcterms:created", this.documentCreated], ["cp:revision", this.documentRevision], ["dc:title", this.documentTitle], ["cp:lastModifiedBy", this.documentLastEditor], ["dc:creator", this.documentAuthor], ["dc:subject", this.documentSubject], ["dc:description", this.documentDescription], ["cp:keywords", this.documentKeywords]] as const;
    if (properties.some(([, value]) => value?.size)) yield {name: "docProps/core.xml", source: (async function* () {
      yield encoder.encode('<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">');
      for (const [name, value] of properties) {
        if (!value?.size) continue;
        yield encoder.encode(`<${name}${(name === "dcterms:created" || name === "dcterms:modified") ? ' xsi:type="dcterms:W3CDTF"' : ""}>`);
        const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
        // Leave room for XML escaping while keeping every emitted chunk below 16 KiB.
        for (let offset = 0; offset < value.size; offset += 2048) {
          signal.throwIfAborted();
          const bytes = await storage.read(value.position + offset, Math.min(2048, value.size - offset));
          yield encoder.encode(escapeHtmlText(decoder.decode(bytes, {stream: true})));
        }
        yield encoder.encode(escapeHtmlText(decoder.decode()) + `</${name}>`);
      }
      yield encoder.encode("</cp:coreProperties>");
    })()};
    const header = this.metadata["word/header1.xml"] !== undefined;
    const footer = this.metadata["word/footer1.xml"] !== undefined;
    const styles = this.chapterStyles !== undefined;
    const settings = this.documentSettings !== undefined;
    if (!styles && !settings && !this.count && !this.linkCount && !header && !footer && !this.listCount && !this.notes.size && !this.commentCount) return;
    const links = this.links, linkCount = this.linkCount;
    const records = this.records, count = this.count, numbering = this.numbering, listCount = this.listCount;
    const comments = this.comments, commentCount = this.commentCount;
    const storyImages = this.storyImages;
    const storyLinks = this.storyLinks;
    for (const kind of new Set([...storyLinks.keys(), ...storyImages.keys()])) yield {name: `word/_rels/${kind}1.xml.rels`, source: (async function* () {
      yield encoder.encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">');
      for (const [index, target] of (storyLinks.get(kind) ?? []).entries()) {
        yield encoder.encode(`<Relationship Id="link${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" TargetMode="External" Target="`);
        const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
        for (let offset = 0; offset < target.size; offset += 2048) {
          signal.throwIfAborted();
          const bytes = await storage.read(target.position + offset, Math.min(2048, target.size - offset));
          yield encoder.encode(escapeHtmlText(decoder.decode(bytes, {stream: true})).replaceAll('"', "&quot;"));
        }
        yield encoder.encode(escapeHtmlText(decoder.decode()).replaceAll('"', "&quot;") + '"/>');
      }
      for (const id of storyImages.get(kind) ?? []) {
        signal.throwIfAborted();
        const extension = await records.get(BigInt(id * 3 + 2)) ? "png" : "jpeg";
        yield encoder.encode(`<Relationship Id="image${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${id}.${extension}"/>`);
      }
      yield encoder.encode("</Relationships>");
    })()};
    if (commentCount) yield {name: "word/comments.xml", source: (async function* () {
      yield encoder.encode('<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">');
      for (let id = 0; id < commentCount; id++) {
        signal.throwIfAborted();
        yield encoder.encode(`<w:comment w:id="${id}"`);
        // Author and date are already escaped attributes; body is rendered DOCX.
        for (const index of [1, 2, 0]) {
          const position = Number(await comments.get(BigInt(id * 6 + index * 2))), size = Number(await comments.get(BigInt(id * 6 + index * 2 + 1)));
          if (index && !size) continue;
          yield encoder.encode(index === 0 ? ">" : index === 1 ? ' w:author="' : ' w:date="');
          for (let offset = 0; offset < size; offset += 16384) {
            signal.throwIfAborted();
            yield new Uint8Array(await storage.read(position + offset, Math.min(16384, size - offset)));
          }
          if (index) yield encoder.encode('"');
        }
        yield encoder.encode("</w:comment>");
      }
      yield encoder.encode("</w:comments>");
    })()};
    const notes = this.notes;
    for (const [kind, {records, count}] of notes) yield {name: `word/${kind}s.xml`, source: (async function* () {
      yield encoder.encode(`<w:${kind}s xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:${kind} w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:${kind}><w:${kind} w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:${kind}>`);
      for (let id = 1; id <= count; id++) {
        signal.throwIfAborted();
        const position = Number(await records.get(BigInt(id * 2))), size = Number(await records.get(BigInt(id * 2 + 1)));
        yield encoder.encode(`<w:${kind} w:id="${id}">`);
        for (let offset = 0; offset < size; offset += 16384) {
          signal.throwIfAborted();
          yield new Uint8Array(await storage.read(position + offset, Math.min(16384, size - offset)));
        }
        yield encoder.encode(`</w:${kind}>`);
      }
      yield encoder.encode(`</w:${kind}s>`);
    })()};
    if (listCount) yield {name: "word/numbering.xml", source: (async function* () {
      yield encoder.encode('<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">');
      for (let id = 1; id <= listCount; id++) {
        signal.throwIfAborted();
        yield encoder.encode(`<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="multilevel"/>`);
        for (let level = 0; level < 9; level++) {
          const index = BigInt(id * 18 + level * 2), size = Number(await numbering.get(index + 1n) ?? 0n);
          if (size) yield new Uint8Array(await storage.read(Number(await numbering.get(index)), size));
        }
        yield encoder.encode("</w:abstractNum>");
      }
      for (let id = 1; id <= listCount; id++) {
        signal.throwIfAborted();
        yield encoder.encode(`<w:num w:numId="${id}"><w:abstractNumId w:val="${id}"/></w:num>`);
      }
      yield encoder.encode("</w:numbering>");
    })()};
    for (let id = 1; id <= count; id++) {
      const position = Number(await records.get(BigInt(id * 3))), size = Number(await records.get(BigInt(id * 3 + 1)));
      const extension = await records.get(BigInt(id * 3 + 2)) ? "png" : "jpeg";
      yield { name: `word/media/image${id}.${extension}`, source: (async function* () {
        for (let offset = 0; offset < size; offset += 16384) {
          signal.throwIfAborted();
          yield new Uint8Array(await storage.read(position + offset, Math.min(16384, size - offset)));
        }
      })() };
    }
    const storyImageIds = new Set([...storyImages.values()].flat());
    yield { name: "word/_rels/document.xml.rels", source: (async function* () {
      yield encoder.encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">');
      for (let id = 1; id <= linkCount; id++) {
        const position = Number(await links.get(BigInt(id * 2))), size = Number(await links.get(BigInt(id * 2 + 1)));
        const internal = (await storage.read(position, 1))[0] === 35; // Leading # in the retained target.
        yield encoder.encode(`<Relationship Id="link${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink"${internal ? "" : ' TargetMode="External"'} Target="`);
        for (let offset = 0; offset < size; offset += 16384) {
          signal.throwIfAborted();
          yield new Uint8Array(await storage.read(position + offset, Math.min(16384, size - offset)));
        }
        yield encoder.encode('"/>');
      }
      for (let id = 1; id <= count; id++) {
        if (storyImageIds.has(id)) continue;
        signal.throwIfAborted();
        const extension = await records.get(BigInt(id * 3 + 2)) ? "png" : "jpeg";
        yield encoder.encode(`<Relationship Id="image${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${id}.${extension}"/>`);
      }
      if (commentCount) yield encoder.encode('<Relationship Id="comments" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>');
      for (const kind of notes.keys()) yield encoder.encode(`<Relationship Id="${kind}s" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/>`);
      if (styles) yield encoder.encode('<Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>');
      if (settings) yield encoder.encode('<Relationship Id="settings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>');
      if (listCount) yield encoder.encode('<Relationship Id="numbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>');
      if (header) yield encoder.encode('<Relationship Id="header" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>');
      if (footer) yield encoder.encode('<Relationship Id="footer" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>');
      yield encoder.encode("</Relationships>");
    })() };
  }
}
