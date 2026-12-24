import {retainDocxVariables} from "./retained-docx-variables.js";
import {retainLower} from "./retained-lower.js";
import {resolveDocxLink} from "./retained-docx-link.js";
import {odtColumnProperties} from "./odt-columns.js";
import {SpanMap} from "./retained-office-xml.js";
import {readBookmarkRanges, type RetainedBookmark} from "./retained-docx-bookmarks.js";
import {createZipCodec, type ZipSealedArchive} from "@poe-code/office-package";
import {readImageMetadataFromSource} from "@poe-code/image-ast";
import {IntegerTable, type PagedStorage} from "@poe-code/safe-fs/storage";
import {yieldTurn} from "safe-bash-contracts/yield";
import {docxPictureDashes} from "./docx-image-effects.js";
import {retainImageTone} from "./retained-image-tone.js";
import {odtPictureMargins} from "./odt-picture-margins.js";
import {docxCombineBrackets} from "./docx-combine-brackets.js";
import {resolveDocxTableBorder} from "./docx-table-borders.js";
import {RetainedSpans} from "./retained-spans.js";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import type {FootnoteLine} from "./docx-footnotes.js";
import type {DocxNoteTable} from "./retained-docx-note-tables.js";
import type {RetainedTextBlocks, RetainedImage} from "./retained-blocks.js";
import type {SofficeSnapshot} from "./retained-input.js";
import {noRunBorder, unpackRunBorder, type DocxRunBorder} from "./docx-run-border.js";
import type {DocxTabStop} from "./docx-tab-stops.js";
import type {DocxStories, DocxStoryStyle} from "./docx-stories.js";
import {docxPageNumberFormats, sameDocxPageSize, type DocxPageSize} from "./docx-page-size.js";

const mime = "application/vnd.oasis.opendocument.text";
const imageFormats = [
  {extension: "jpg", mediaType: "image/jpeg"},
  {extension: "png", mediaType: "image/png"},
  {extension: "bmp", mediaType: "image/bmp"},
  {extension: "gif", mediaType: "image/gif"},
  {extension: "tiff", mediaType: "image/tiff"}
];
const namespaces = 'xmlns:field="urn:openoffice:names:experimental:ooo-ms-interop:xmlns:field:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0" xmlns:ooow="http://openoffice.org/2004/writer" xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0"';
// XML readers normalize literal CR/CRLF; character references preserve authored CR.
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("\r", "&#13;");
const text = (value: string) => escape(value).replaceAll(" ", "<text:s/>").replaceAll("\t", "<text:tab/>").replaceAll("\n", "<text:line-break/>");

function odtUnhandledFieldStart(instruction: string, fieldId = 65): string {
  return '<field:fieldmark-start field:type="vnd.oasis.opendocument.field.UNHANDLED"><field:param field:name="vnd.oasis.opendocument.field.code" field:value="' + escape(instruction).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;") + '"/><field:param field:name="vnd.oasis.opendocument.field.id" field:value="' + fieldId + '"/></field:fieldmark-start><field:fieldmark-separator/>';
}

function odtLanguage(value: string | undefined, suffix: "" | "-asian" | "-complex" = ""): string {
  if (!value) return "";
  const namespace = suffix ? "style" : "fo";
  let locale: Intl.Locale;
  try {locale = new Intl.Locale(value);} catch {return ` style:rfc-language-tag${suffix}="${escape(value)}"`;}
  // Word infers a country for a bare language. Keep scripts, variants and
  // extensions in the full ODF tag instead of treating them as a country.
  // Word resolves bare Arabic to Saudi Arabia; CLDR maximization chooses Egypt.
  const country = locale.region ?? (value === "ar" ? "SA" : value === locale.language ? locale.maximize().region : undefined);
  return ` ${namespace}:language${suffix}="${escape(locale.language)}" ${namespace}:country${suffix}="${escape(country ?? "none")}"` +
    (locale.script ? ` style:script${suffix}="${escape(locale.script)}"` : "") +
    (value !== locale.language && value !== `${locale.language}-${locale.region}` ? ` style:rfc-language-tag${suffix}="${escape(value)}"` : "");
}

function odtRunBorder(border: DocxRunBorder): string {
  const kind = border.style === "thick" || !border.style ? "solid" : border.style === "dotDash" ? "dash-dot" : border.style === "dotDotDash" ? "dash-dot-dot" : border.style;
  let properties = ` loext:border="${border.width}pt ${kind} #${border.color}" loext:padding="${border.space}pt"`;
  if (border.style === "double") {
    const component = border.width / 3;
    properties += ` loext:border-line-width="${component}pt ${component}pt ${component}pt"`;
  }
  return properties;
}

// Writer starts TextToTable with 65535 twips and equal integer cell widths.
// Resizing truncates cumulative boundaries. GetTabCols truncates them to 10000
// units; NewSetTabCols truncates back to twips and moves only changed separators.
// Unchanged separators retain their resized boundary, including its rounding
// residual. See ndtbl.cxx lcl_SetTableBoxWidths2 and swtable.cxx lcl_ModifyBoxes.
function odtColumnWidths(widths: number[]): number[] {
  const total = widths.reduce((sum, width) => sum + width, 0);
  if (!total) return widths;
  const twips = Math.round(total * 20);
  let cumulative = 0, previous = 0;
  return widths.map((width, index) => {
    cumulative += width;
    const resized = Math.trunc(Math.trunc(65535 / widths.length) * (index + 1) * twips / 65535);
    const oldPosition = Math.trunc(Math.trunc(resized * 10000 / twips) * twips / 10000);
    const newPosition = Math.trunc(Math.round(Math.round(cumulative * 20) * 10000 / twips) * twips / 10000);
    const boundary = index + 1 === widths.length || oldPosition === newPosition ? resized : newPosition;
    const result = (boundary - previous) / 20;
    previous = boundary;
    return result;
  });
}

/** Reuse the retained Word reader and ZIP codec: media, XML and indexes stay in caller storage. */
export async function retainTextOdt(storage: PagedStorage, document: RetainedOfficeBlocks, signal: AbortSignal, inputPath?: string): Promise<ZipSealedArchive> {
  const body = new RetainedSpans(storage, signal), styles = new RetainedSpans(storage, signal), masters = new RetainedSpans(storage, signal);
  const userValues = new SpanMap(storage, signal), userNames = new SpanMap(storage, signal), missingVariables = new RetainedSpans(storage, signal);
  const variableDeclarations = new RetainedSpans(storage, signal), variables = new SpanMap(storage, signal);
  const sequenceDeclarations = new RetainedSpans(storage, signal), sequences = new SpanMap(storage, signal);
  const labelStyles = new RetainedSpans(storage, signal), paragraphStyles = new IntegerTable(storage), storyParagraphStyles = new IntegerTable(storage);
  const endnotes = new IntegerTable(storage), images = new IntegerTable(storage), imageSources = new IntegerTable(storage), encoder = new TextEncoder(), snapshot = document.snapshot();
  const frameNames = new SpanMap(storage, signal);
  let firstFrameName = 1, nextFrameName = 2;
  let serial = 0, imageCount = 0, endnoteCount = 0, hasFootnotes = false, hasTables = false, hasStories = false, hasLineGrid = false;
  let statistics: {words: number; characters: number} | undefined;
  const countStatistics = async () => {
    let words = 0, characters = 0;
    const count = async (source: AsyncIterable<Uint8Array>) => {
      let inWord = false;
      const decoder = new TextDecoder();
      for await (const bytes of source) {
        for (const character of decoder.decode(bytes, {stream: true})) {
          characters++;
          if (!character.trim()) inWord = false;
          else if (!inWord) { words++; inWord = true; }
        }
        await yieldTurn(signal);
      }
    };
    for (let block = 0; block < snapshot.count; block++) {
      signal.throwIfAborted();
      const table = await document.table(snapshot, block);
      if (table) {
        for (let row = 0; row < table.rows; row++) for (let column = 0, cells = await table.cells(row); column < cells; column++) {
          if (await table.rowSpan?.(row, column) === 0) continue;
          if (table.sourceParagraphs) {
            for await (const paragraph of table.sourceParagraphs(row, column)) await count(paragraph.text);
          } else await count(table.streamCell(row, column));
        }
      } else await count(document.streamBlock(snapshot, block));
    }
    return {words, characters};
  };
  const dataStyles = new Set<"N0" | "N99">();
  const pictureDashes = new Set<keyof typeof docxPictureDashes>();
  const gutterAtTop = document.stories?.gutterAtTop;
  const append = async (spans: RetainedSpans, value: string) => {
    for (let offset = 0; offset < value.length;) {
      signal.throwIfAborted();
      let end = Math.min(value.length, offset + 4096);
      if (end < value.length && value.charCodeAt(end - 1) >= 0xd800 && value.charCodeAt(end - 1) <= 0xdbff) end--;
      const bytes = encoder.encode(value.slice(offset, end));
      await spans.add({position: await storage.append(bytes), size: bytes.length}); offset = end;
    }
  };
  const openStringVariable = async (output: RetainedSpans, field: {variable: string; value: string; cache?: SofficeSnapshot} | {variable: string; description: string}) => {
    const {variable} = field;
    const bytes = encoder.encode(variable), key = {position: await storage.append(bytes), size: bytes.length};
    const name = escape(variable).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
    if (!await variables.get(key)) {
      await variables.set(key, key);
      await append(variableDeclarations, `<text:variable-decl office:value-type="string" text:name="${name}"/>`);
    }
    if ("description" in field) {
      const description = escape(field.description).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
      await append(output, `<text:variable-input text:name="${name}" text:description="${description}" text:display="none" text:formula="ooow:`);
    } else if (field.cache) {
      await append(output, `<text:variable-set text:name="${name}" text:display="none" text:formula="ooow:`);
    } else {
      const escapedValue = escape(field.value).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
      await append(output, `<text:variable-set text:name="${name}" text:display="none" text:formula="ooow:${escapedValue}" office:value-type="string" office:string-value="${escapedValue}">`);
    }
  };
  const declareSequence = async (sequence: string) => {
    const name = encoder.encode(sequence), key = {position: await storage.append(name), size: name.length};
    if (!await sequences.get(key)) {
      await sequences.set(key, key);
      await append(sequenceDeclarations, `<text:sequence-decl text:display-outline-level="0" text:name="${escape(sequence)}"/>`);
    }
  };
  function* storySequences(parts: DocxStories<SofficeSnapshot>["header"]): Generator<string> {
    for (const part of parts) {
      if ("text" in part && part.sequence) yield part.sequence;
      else if ("row" in part) for (const cell of part.row) yield* storySequences(cell.parts);
    }
  }
  async function* read(span: SofficeSnapshot) {
    for (let offset = 0; offset < span.size; offset += 16384) {
      signal.throwIfAborted();
      yield new Uint8Array(await storage.read(span.position + offset, Math.min(16384, span.size - offset)));
    }
  }
  if (document.docxVariables) for (let index = 0; index < document.docxVariables.count; index++) {
    const {values} = document.docxVariables;
    const name = {position: Number(await values.get(BigInt(index * 4))), size: Number(await values.get(BigInt(index * 4 + 1)))};
    const value = {position: Number(await values.get(BigInt(index * 4 + 2))), size: Number(await values.get(BigInt(index * 4 + 3)))};
    const escaped = new RetainedSpans(storage, signal), decoder = new TextDecoder("utf-8", {ignoreBOM: true});
    for await (const bytes of read(value))
      await append(escaped, escape(decoder.decode(bytes, {stream: true})).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;"));
    await append(escaped, escape(decoder.decode()));
    await userValues.set(await retainLower(storage, read(name), signal), await escaped.finish());
  }
  const openUserField = async (output: RetainedSpans, variable: string) => {
    const bytes = encoder.encode(variable), name = {position: await storage.append(bytes), size: bytes.length};
    const key = await retainLower(storage, read(name), signal), original = await userNames.get(key) ?? name;
    await userNames.set(key, original);
    const value = await userValues.get(key);
    await append(output, `<text:user-field-get text:name="${escape(new TextDecoder("utf-8", {ignoreBOM: true}).decode(await storage.read(original.position, original.size))).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;")}">`);
    if (value) await output.add(value);
    return {key, name: original, ...(!value ? {cache: new RetainedSpans(storage, signal)} : {})};
  };
  const finishUserField = async (output: RetainedSpans, field: Awaited<ReturnType<typeof openUserField>>) => {
    const value = await field.cache!.finish();
    await userValues.set(field.key, value);
    await output.add(value);
    await append(missingVariables, '<text:user-field-decl office:value-type="string" text:name="');
    await append(missingVariables, escape(new TextDecoder("utf-8", {ignoreBOM: true}).decode(await storage.read(field.name.position, field.name.size))).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;"));
    await append(missingVariables, '" office:string-value="');
    await missingVariables.add(value);
    await append(missingVariables, '"/>');
  };
  let styleReferences: {first: SpanMap; previous: SpanMap; through: number} | undefined;
  const styleReferenceText = async (output: RetainedSpans, name: string) => {
    // Index the first match once for forward lookup, then advance the preceding
    // match with body order. Names and block positions stay in paged storage.
    const initial = !styleReferences;
    styleReferences ??= {first: new SpanMap(storage, signal), previous: new SpanMap(storage, signal), through: 0};
    for (let index = styleReferences.through; index < (initial ? snapshot.count : bodyBlock + 1); index++) {
      signal.throwIfAborted();
      if (index % 256 === 0) await yieldTurn(signal);
      const identity = (await document.paragraphSpacing(snapshot, index)).context?.style;
      const definition = identity === undefined ? undefined : await document.paragraphStyleDefinitions?.get(identity);
      if (definition === undefined) continue;
      const bytes = await storage.read(Number(definition), 24), view = new DataView(bytes.buffer, bytes.byteOffset, 24);
      const key = {position: view.getFloat64(0), size: view.getFloat64(8)};
      const first = initial && !await styleReferences.first.get(key);
      if (!first && index > bodyBlock) continue;
      const record = new Uint8Array(8);
      new DataView(record.buffer).setFloat64(0, index);
      const value = {position: await storage.append(record), size: record.length};
      if (first) await styleReferences.first.set(key, value);
      if (index <= bodyBlock) await styleReferences.previous.set(key, value);
    }
    styleReferences.through = bodyBlock + 1;
    const bytes = encoder.encode(name), key = {position: await storage.append(bytes), size: bytes.length};
    const reference = await styleReferences.previous.get(key) ?? await styleReferences.first.get(key);
    if (!reference) {await append(output, "Error: Reference source not found"); return;}
    const record = await storage.read(reference.position, reference.size);
    const block = new DataView(record.buffer, record.byteOffset, record.byteLength).getFloat64(0);
    const list = await document.docxList(snapshot, block);
    const decoder = new TextDecoder();
    let skip = list?.prefixBytes ?? 0;
    for await (const bytes of document.streamBlock(snapshot, block)) {
      const start = Math.min(skip, bytes.length); skip -= start;
      await append(output, escape(decoder.decode(bytes.subarray(start), {stream: true})));
      await yieldTurn(signal);
    }
    await append(output, escape(decoder.decode()));
  };
  const style = async (family: string, properties: string, master = "", parent = "") => {
    const name = `S${++serial}`;
    await append(styles, `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}${master ? ` style:master-page-name="${master}"` : ""}>${properties}</style:style>`);
    return name;
  };
  const picture = async (output: RetainedSpans, image: RetainedImage) => {
    image = await retainImageTone(storage, image, signal);
    // Retained payloads are immutable storage spans; transformed payloads have
    // their own positions. Keep only scalar identities in the bounded index.
    let index = await imageSources.get(BigInt(image.position));
    if (index === undefined) {
      const signature = await storage.read(image.position, Math.min(8, image.size));
      const format = signature[0] === 137 && signature[1] === 80 && signature[2] === 78 && signature[3] === 71 ? 1
        : signature[0] === 255 && signature[1] === 216 ? 0
        : signature[0] === 66 && signature[1] === 77 ? 2
        : signature[0] === 71 && signature[1] === 73 && signature[2] === 70 && signature[3] === 56 && (signature[4] === 55 || signature[4] === 57) && signature[5] === 97 ? 3
        : (signature[0] === 73 && signature[1] === 73 && signature[2] === 42 && signature[3] === 0)
          || (signature[0] === 77 && signature[1] === 77 && signature[2] === 0 && signature[3] === 42) ? 4 : undefined;
      if (format === undefined) throw new Error("Unsupported ODT image: expected PNG, JPEG, BMP, GIF or TIFF");
      index = BigInt(imageCount++);
      for (const [field, value] of [image.position, image.size, format].entries()) await images.set(index * 3n + BigInt(field), BigInt(value));
      await imageSources.set(BigInt(image.position), index);
    }
    const format = imageFormats[Number(await images.get(index * 3n + 2n))]!;
    const name = `Pictures/image${index + 1n}.${format.extension}`;
    const position = image.pagePosition;
    // A half-turn plus horizontal mirroring preserves vertical reflection in Writer.
    const rotation = ((image.rotation ?? 0) + (image.flipVertical ? 180 : 0)) % 360;
    let graphicProperties = Boolean(image.flipHorizontal) !== Boolean(image.flipVertical) ? ' style:mirror="horizontal"' : "";
    if (image.colorMode) graphicProperties += ` draw:color-mode="${image.colorMode}"`;
    if (image.brightness !== undefined) graphicProperties += ` draw:luminance="${Math.trunc(image.brightness / 1000)}%"`;
    if (image.contrast !== undefined) graphicProperties += ` draw:contrast="${Math.trunc(image.contrast / 1000)}%"`;
    if (image.opacity !== undefined && image.opacity !== 1) graphicProperties += ` draw:image-opacity="${Math.round(image.opacity * 100)}%"`;
    const margins = rotation ? odtPictureMargins(image) : image.margins;
    for (const side of ["left", "top", "right", "bottom"] as const) {
      const margin = margins && (margins[side] ?? 0);
      if (margin !== undefined) graphicProperties += ` fo:margin-${side}="${margin}pt"`;
    }
    if (position) graphicProperties += ` style:horizontal-pos="from-left" style:horizontal-rel="${position.horizontalRelativeFrom === "margin" ? "page-content" : "page"}" style:vertical-pos="from-top" style:vertical-rel="${position.verticalRelativeFrom ?? "page"}" style:wrap="run-through" style:run-through="${position.behindText ? "background" : "foreground"}"`;
    else graphicProperties += ' style:vertical-pos="top" style:vertical-rel="baseline"';
    if (image.crop?.some(edge => edge !== 0)) {
      const metadata = await readImageMetadataFromSource({size: image.size, read: (offset, length) => storage.read(image.position + offset, length)}, signal);
      // ODF clips the natural bitmap size, then fits the remainder to the frame.
      // Writer uses 96 dpi when the image has no physical resolution.
      const resolution = metadata.resolution;
      const inches = resolution?.unit === "inch" ? 1 : resolution?.unit === "cm" ? 2.54 : resolution?.unit === "meter" ? 0.0254 : 0;
      const width = metadata.width * 72 / (inches && resolution!.x > 0 ? resolution!.x * inches : 96);
      const height = metadata.height * 72 / (inches && resolution!.y > 0 ? resolution!.y * inches : 96);
      const [left, top, right, bottom] = image.crop;
      graphicProperties += ` fo:clip="rect(${top * height / 100000}pt, ${right * width / 100000}pt, ${bottom * height / 100000}pt, ${left * width / 100000}pt)"`;
    }
    if (image.border) graphicProperties += ` fo:border="${image.border.width.toFixed(2)}pt solid #${image.border.color.toString(16).padStart(6, "0")}"`;
    if (image.stroke) {
      const {width, color, opacity, preset} = image.stroke;
      if (preset) {
        pictureDashes.add(preset);
        graphicProperties += ` draw:stroke-dash="PictureDash_${preset}"`;
      }
      graphicProperties += ` draw:stroke="${preset ? "dash" : "solid"}" svg:stroke-width="${width}mm" svg:stroke-color="#${color.toString(16).padStart(6, "0")}"`;
      if (opacity !== 100) graphicProperties += ` svg:stroke-opacity="${opacity}%"`;
    }
    if (image.shadow) {
      const {x, y, color, opacity, blur} = image.shadow;
      graphicProperties += ` draw:shadow="visible" draw:shadow-offset-x="${x}mm" draw:shadow-offset-y="${y}mm" draw:shadow-color="#${color.toString(16).padStart(6, "0")}" draw:shadow-opacity="${opacity}%" loext:shadow-blur="${blur}mm"`;
    }
    if (image.glow) {
      const {radius, color, transparency} = image.glow;
      graphicProperties += ` loext:glow-radius="${radius}mm" loext:glow-color="#${color.toString(16).padStart(6, "0")}" loext:glow-transparency="${transparency}%"`;
    }
    if (image.softEdgeRadius !== undefined) graphicProperties += ` loext:softedge-radius="${image.softEdgeRadius}mm"`;
    if (!position && (rotation || image.shadow || image.softEdgeRadius !== undefined || image.glow || image.stroke)) graphicProperties += ' style:run-through="foreground"';
    let transform = "";
    if (rotation) {
      // Explicit mirroring makes Writer import this as a rotated graphic, not a
      // bitmap clipped to the original unrotated frame.
      if (Boolean(image.flipHorizontal) === Boolean(image.flipVertical) && image.rotation) graphicProperties += ' style:mirror="none"';
      const radians = rotation * Math.PI / 180;
      const cos = Math.abs(Math.cos(radians)) < 1e-12 ? 0 : Math.cos(radians);
      const sin = Math.abs(Math.sin(radians)) < 1e-12 ? 0 : Math.sin(radians);
      // ODF uses the opposite angle sign. Inline frames occupy the rotated bounds;
      // page-anchored frames keep the original center.
      const width = position ? image.width : Math.abs(image.width * cos) + Math.abs(image.height * sin);
      const height = position ? image.height : Math.abs(image.width * sin) + Math.abs(image.height * cos);
      const x = (position?.x ?? 0) + (width - image.width * cos + image.height * sin) / 2;
      const y = (position?.y ?? 0) + (height - image.width * sin - image.height * cos) / 2;
      transform = ` draw:transform="rotate (${-radians}) translate (${x}pt ${y}pt)"`;
    }
    // LibreOffice imports parentless automatic graphic styles as Draw shapes.
    // Plain unrotated frames keep Writer identity, including empty/glow effects.
    const drawShape = rotation || image.shadow || image.softEdgeRadius !== undefined;
    const graphicStyle = graphicProperties ? await style("graphic", `<style:graphic-properties${graphicProperties}/>`, "", drawShape ? "" : "Graphics") : "";
    const [width, height] = [image.width, image.height].map(size => {
      if (!drawShape) return `${size}pt`;
      const hundredthsMm = Math.round(size * 2540 / 72);
      const twips = Math.round(hundredthsMm * 72 / 127);
      // TRGetBaseGeometry uses an inclusive twip extent. ODF shape export
      // subtracts one hundredth-mm before rounding; its importer restores it.
      return `${Math.round((twips + 1) * 127 / 72 - 1) / 100}mm`;
    });
    let frameName = image.name;
    if (!frameName?.size || await frameNames.get(frameName)) {
      let number = firstFrameName, temporary = Boolean(frameName?.size);
      for (;;) {
        signal.throwIfAborted();
        const bytes = encoder.encode(`Image${number}`);
        frameName = {position: await storage.append(bytes), size: bytes.length};
        if (await frameNames.get(frameName)) {number++; continue;}
        if (temporary) {
          // SetFlyName sees the new frame's temporary first-free name while
          // resolving an authored collision. Renaming then frees that name.
          firstFrameName = number;
          number = Math.max(number + 1, nextFrameName);
          temporary = false;
          continue;
        }
        // Final names only accumulate. Both cursors move forward, so repeated
        // collisions do not rescan the occupied generated-name prefix.
        if (image.name?.size) nextFrameName = number + 1;
        else firstFrameName = number + 1;
        break;
      }
    }
    await frameNames.set(frameName, frameName);
    await append(output, '<draw:frame draw:name="');
    const decoder = new TextDecoder();
    for await (const bytes of read(frameName)) await append(output, escape(decoder.decode(bytes, {stream: true})).replaceAll("\t", "&#9;").replaceAll("\n", "&#10;"));
    await append(output, escape(decoder.decode()));
    await append(output, `"${graphicStyle ? ` draw:style-name="${graphicStyle}"` : ""} text:anchor-type="${position ? "char" : "as-char"}" svg:width="${width}" svg:height="${height}"${transform}${position ? ` svg:x="${position.x}pt" svg:y="${position.y}pt"` : ""}><draw:image xlink:href="${name}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/>`);
    for (const [name, value] of [["title", image.title], ["desc", image.description]] as const) {
      if (!value?.size) continue;
      await append(output, `<svg:${name}>`);
      const decoder = new TextDecoder();
      for await (const bytes of read(value)) await append(output, escape(decoder.decode(bytes, {stream: true})));
      await append(output, escape(decoder.decode()) + `</svg:${name}>`);
    }
    await append(output, "</draw:frame>");
  };
  const noteBody = async (output: RetainedSpans, note: NonNullable<Exclude<FootnoteLine, string>["content"]>) => {
    const blocks = new RetainedOfficeBlocks(storage, signal);
    const marks = readBookmarkRanges(storage, signal, note.bookmarks ?? {position: 0, size: 0})[Symbol.asyncIterator]();
    let mark = await marks.next();
    let start = 0, offset = 0, styleOffset = 0, paragraph = 0, pageBreak = false;
    let tableOffset = 0, row = 0, column = 0, table: DocxNoteTable | undefined;
    const tableBoundaries = async () => {
      while (note.tables && tableOffset < note.tables.size) {
        signal.throwIfAborted();
        const bytes = await storage.read(note.tables.position + tableOffset, 32), view = new DataView(bytes.buffer, bytes.byteOffset, 32);
        if (view.getFloat64(0) !== paragraph) break;
        tableOffset += 32;
        switch (view.getFloat64(8)) {
          case 0: {
            hasTables = true; row = 0;
            table = JSON.parse(new TextDecoder().decode(await storage.read(view.getFloat64(16), view.getFloat64(24)))) as DocxNoteTable;
            const width = table.widths.reduce((sum, width) => sum + width, 0);
            const frame = await style("graphic", '<style:graphic-properties fo:margin-left="0pt" fo:margin-right="0pt" fo:margin-top="0pt" fo:margin-bottom="0pt" style:vertical-pos="top" style:vertical-rel="baseline" fo:padding="0pt" fo:border="none"/>');
            const paragraphStyle = await style("paragraph", '<style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt"/>');
            const name = await style("table", `<style:table-properties table:align="left" style:width="${width}pt" table:border-model="collapsing"/>`);
            await append(output, `<text:p text:style-name="${paragraphStyle}"><draw:frame draw:style-name="${frame}" draw:name="NoteTable${++serial}" text:anchor-type="as-char" svg:width="${width}pt"><draw:text-box fo:min-height="0pt"><table:table table:name="NoteTable${serial}" table:style-name="${name}">`);
            for (const width of odtColumnWidths(table.widths)) {
              const name = await style("table-column", `<style:table-column-properties style:column-width="${width}pt"/>`);
              await append(output, `<table:table-column table:style-name="${name}"/>`);
            }
            break;
          }
          case 1: column = 0; await append(output, "<table:table-row>"); break;
          case 2: {
            let borders = "";
            for (const side of ["top", "right", "bottom", "left"] as const) {
              const edge = side === "top" ? row === 0 ? "top" : "insideH"
                : side === "bottom" ? row + 1 === table!.rows ? "bottom" : "insideH"
                : side === "left" ? column === 0 ? "left" : "insideV"
                : column + 1 === table!.widths.length ? "right" : "insideV";
              const border = table!.borders[edge];
              const pattern = border && ({single: "solid", dotted: "dotted", dashed: "dashed", double: "double", dotDash: "dash-dot", dotDotDash: "dash-dot-dot", dashSmallGap: "fine-dashed"} as const)[border.style];
              borders += ` fo:border-${side}="${border ? `${border.width}pt ${pattern} #${border.color}` : "none"}"`;
            }
            const name = await style("table-cell", `<style:table-cell-properties fo:padding-left="5.4pt" fo:padding-right="5.4pt" fo:padding-top="0pt" fo:padding-bottom="0pt"${borders}/>`);
            await append(output, `<table:table-cell table:style-name="${name}" office:value-type="string">`);
            break;
          }
          case 3: column++; await append(output, "</table:table-cell>"); break;
          case 4: row++; await append(output, "</table:table-row>"); break;
          case 5: table = undefined; await append(output, "</table:table></draw:text-box></draw:frame></text:p>"); break;
        }
      }
    };
    const emit = async (end: number, paragraphEnd = true) => {
      await tableBoundaries();
      const block = blocks.snapshot().count;
      const firstStyle = styleOffset;
      while (styleOffset < note.styles.size) {
        const bytes = await storage.read(note.styles.position + styleOffset, 8);
        if (new DataView(bytes.buffer, bytes.byteOffset, 8).getFloat64(0) >= end) break;
        styleOffset += 120;
      }
      await blocks.paragraph({position: note.text.position + start, size: end - start}, false,
        {position: note.styles.position + firstStyle, size: styleOffset - firstStyle}, -start);
      const bytes = await storage.read(note.paragraphs.position + paragraph * 104, 104), view = new DataView(bytes.buffer, bytes.byteOffset, 104);
      const before = view.getFloat64(0), after = view.getFloat64(8), line = view.getFloat64(16), rule = view.getFloat64(24), alignment = view.getFloat64(32);
      const fontSize = Number((view.getBigUint64(72) >> 5n) & 2047n) / 2, fontLength = view.getFloat64(96);
      const fontFamily = fontLength ? new TextDecoder().decode(await storage.read(view.getFloat64(88), fontLength)) : undefined;
      const name = await style("paragraph", `<style:paragraph-properties fo:margin-top="${before ? (before - 1) / 20 : 0}pt" fo:margin-bottom="${after ? (after - 1) / 20 : 0}pt" fo:margin-left="${view.getFloat64(40)}pt" fo:margin-right="${view.getFloat64(56)}pt" fo:text-indent="${view.getFloat64(48)}pt" fo:text-align="${alignment === 1 ? "center" : alignment === 2 ? "right" : alignment === 3 || alignment === 4 ? "justify" : "left"}"${pageBreak ? ' fo:break-before="page"' : ""}` +
        (alignment === 3 || alignment === 4 ? ' style:justify-single-word="false"' : "") + (alignment === 4 ? ' fo:text-align-last="justify"' : "") +
        (line && rule === 2 ? ` style:line-height-at-least="${line / 20}pt"` : ` fo:line-height="${!line ? "normal" : rule === 1 ? `${line / 20}pt` : `${Math.trunc(line * 100 / 240)}%`}"`) + "/>" +
        (fontSize || fontFamily ? `<style:text-properties${fontSize ? ` fo:font-size="${fontSize}pt"` : ""}${fontFamily ? ` fo:font-family="${escape(fontFamily)}"` : ""}/>` : ""));
      await append(output, `<text:p text:style-name="${name}">`);
      await styledText(output, blocks.streamBlock(blocks.snapshot(), block), blocks.styles(blocks.snapshot(), block), [], 0, undefined, (async function* () {
        while (!mark.done && mark.value.offset <= end) {
          yield {...mark.value, offset: Math.max(0, mark.value.offset - start)};
          mark = await marks.next();
        }
      })(), true);
      await append(output, "</text:p>");
      if (paragraphEnd) paragraph++;
      start = end + 1; pageBreak = false;
    };
    for await (const bytes of read(note.text)) {
      for (let index = 0; index < bytes.length; index++) {
        const end = offset + index;
        if (bytes[index] === 30) await emit(end);
        else if (bytes[index] === 11 || bytes[index] === 12) {
          if (end > start) await emit(end, false);
          start = end + 1; pageBreak = true;
        }
      }
      offset += bytes.length;
    }
    if (start < note.text.size || !paragraph) await emit(note.text.size);
    await tableBoundaries();
  };
  const styledText = async (output: RetainedSpans, source: AsyncIterable<Uint8Array>, runs: ReturnType<NonNullable<RetainedTextBlocks["styles"]>>, notes: FootnoteLine<unknown>[] = [], skip = 0, pictures?: {iterator: AsyncIterator<RetainedImage & {textOffset: number; paragraph: number; source: number}>; next: IteratorResult<RetainedImage & {textOffset: number; paragraph: number; source: number}>; offset: number; paragraph: number}, bookmarks?: AsyncIterable<RetainedBookmark>, bodyRuby = false) => {
    const iterator = runs[Symbol.asyncIterator](), decoder = new TextDecoder("utf-8", {ignoreBOM: true});
    const marks = bookmarks?.[Symbol.asyncIterator]();
    let mark = await marks?.next();
    const bodies = notes.flatMap(line => typeof line === "string" || !line.content ? [] : [line.content]);
    let noteIndex = 0, repeatedEndnote = false, currentProperties = "";
    let run = await iterator.next(), position = 0, opened = false, current: typeof run.value;
    let documentField: typeof current.documentField;
    let odtControl: typeof current.odtControl;
    let inputAnswer: RetainedSpans | undefined;
    let userField: Awaited<ReturnType<typeof openUserField>> | undefined;
    let citationTitle: RetainedSpans | undefined;
    let ruby: {id: number; annotation: RetainedSpans; name: string} | undefined;
    const finishRuby = async () => {
      if (!ruby) return;
      await append(output, `</text:ruby-base><text:ruby-text text:style-name="${ruby.name}">`);
      const annotationDecoder = new TextDecoder();
      for await (const bytes of read(await ruby.annotation.finish())) {
        await append(output, annotationDecoder.decode(bytes, {stream: true}));
        await yieldTurn(signal);
      }
      await append(output, annotationDecoder.decode() + "</text:ruby-text></text:ruby>");
      ruby = undefined;
    };
    const close = async () => {
      if (bodyRuby && current?.ruby?.annotation) {
        await append(ruby!.annotation, escape(decoder.decode()));
        return;
      }
      if (citationTitle) {
        await append(citationTitle, escape(decoder.decode()).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;"));
        // The cached result supplies both the title attribute and presentation.
        // Retain it once, without buffering an unbounded citation in memory.
        const title = await citationTitle.finish();
        await output.add(title);
        await append(output, '">');
        await output.add(title);
        citationTitle = undefined;
      } else if (inputAnswer) {
        await append(inputAnswer, escape(decoder.decode()).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;"));
        // Retain the escaped answer once and reuse it in both attributes. Its
        // hidden presentation is empty, regardless of answer size or chunking.
        const answer = await inputAnswer.finish();
        await output.add(answer);
        await append(output, '" office:value-type="string" office:string-value="');
        await output.add(answer);
        await append(output, '">');
        inputAnswer = undefined;
      } else if (userField) {
        if (userField.cache) {
          await append(userField.cache, escape(decoder.decode()).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;"));
          await finishUserField(output, userField);
        } else decoder.decode();
        userField = undefined;
      } else if (documentField?.name === "word-count" || documentField?.name === "character-count" || documentField?.name === "style-ref" || documentField?.name === "table-formula" && documentField.result !== undefined) decoder.decode();
      else await append(output, (documentField?.fixed || documentField?.name === "word-count" || documentField?.name === "character-count" || documentField?.name === "bibliography-mark" || documentField?.name === "conditional-text" || documentField?.name === "database-display" || documentField?.name === "style-ref" || documentField?.name === "text-input" || documentField?.name === "sequence" || documentField?.name === "user-defined" || documentField?.name === "table-formula" || documentField?.name === "variable-set" || documentField?.name === "variable-input" || documentField?.name === "variable-get" || documentField?.name === "user-field-get" || documentField?.name === "bookmark-ref" || documentField?.name === "bookmark-page") ? escape(decoder.decode()) : text(decoder.decode()));
      if (documentField?.fixed || documentField?.name === "word-count" || documentField?.name === "character-count" || documentField?.name === "bibliography-mark" || documentField?.name === "conditional-text" || documentField?.name === "database-display" || documentField?.name === "style-ref" || documentField?.name === "text-input" || documentField?.name === "sequence" || documentField?.name === "user-defined" || documentField?.name === "table-formula" || documentField?.name === "variable-set" || documentField?.name === "variable-input" || documentField?.name === "variable-get" || documentField?.name === "user-field-get" || documentField?.name === "bookmark-ref" || documentField?.name === "bookmark-page") {
        if (documentField.name === "sequence" && documentField.formulaFromCache) await append(output, '">');
        await append(output, `</${documentField.name === "style-ref" ? "loext" : "text"}:${documentField.name === "bookmark-page" ? "bookmark-ref" : documentField.name}>`);
        documentField = undefined;
      }
      if (current?.pageField === "PAGE") await append(output, "</text:page-number>");
      else if (current?.pageField === "NUMPAGES") await append(output, "</text:page-count>");
      if (repeatedEndnote) await append(output, "</text:note-ref>");
      else if (current?.footnoteReference || current?.endnote) {
        await append(output, "</text:note-citation><text:note-body>");
        const note = current.endnote ?? bodies[noteIndex++];
        if (!note) throw new Error("Missing retained DOCX footnote body");
        await noteBody(output, note);
        await append(output, "</text:note-body></text:note>");
      }
      if (opened) await append(output, current?.characterStyle ? "</text:span></text:span>" : "</text:span>");
      if (current?.uri) await append(output, "</text:a>");
      opened = false;
    };
    const activate = async (active: typeof current) => {
      // Writer imports these field caches from direct character data only.
      // Keep the retained closure formatting outside the whole field, including
      // when its cache crosses text chunks.
      if ((documentField?.fixed || documentField?.name === "word-count" || documentField?.name === "character-count" || documentField?.name === "bibliography-mark" || documentField?.name === "conditional-text" || documentField?.name === "database-display" || documentField?.name === "style-ref" || documentField?.name === "text-input" || documentField?.name === "sequence" || documentField?.name === "user-defined" || documentField?.name === "table-formula" || documentField?.name === "variable-set" || documentField?.name === "variable-input" || documentField?.name === "variable-get" || documentField?.name === "user-field-get" || documentField?.name === "bookmark-ref" || documentField?.name === "bookmark-page") && documentField.id === active?.documentField?.id) return;
      if (active !== current) {
        const nextRepeatedEndnote = active?.endnote ? Boolean(await endnotes.get(BigInt(active.endnote.id))) : false;
        let properties = "";
        if (active && !active.noteLabel && !active.image?.pagePosition) {
          const brackets = docxCombineBrackets[active.combineBrackets ?? "none"];
          const language = active.characterStyleLanguage ? undefined : active.language;
          const languageAsian = active.characterStyleLanguageAsian ? undefined : active.languageAsian;
          const languageComplex = active.characterStyleLanguageComplex ? undefined : active.languageComplex;
          const size = active.footnoteReference || active.endnote ? active.citationSize ?? active.size : active.escapementSize ?? active.size;
          const verticalAlign = active.verticalAlign ?? (active.escapementSize ? (active.baselineRise ?? 0) > 0 ? "superscript" : "subscript" : undefined);
          properties = (active.characterStyleItalic ? "" : `fo:font-style="${active.italic ? "italic" : "normal"}" style:font-style-asian="${active.italic ? "italic" : "normal"}"`) +
            (active.characterStyleBold ? "" : ` fo:font-weight="${active.bold ? "bold" : "normal"}" style:font-weight-asian="${active.bold ? "bold" : "normal"}"`) +
            (active.characterStyleHidden || active.hidden === undefined ? "" : ` text:display="${active.hidden ? "none" : "true"}"`) +
            (active.fontFamily && !active.characterStyleFont ? ` fo:font-family="${escape(active.sourceFontFamily ?? (active.fontFamily === "Courier" ? "Liberation Mono" : active.fontFamily === "Times-Roman" ? "Liberation Serif" : active.fontFamily === "Helvetica" ? "Liberation Sans" : active.fontFamily))}"` : "") +
            (active.characterStyleBoldCs ? "" : ` style:font-weight-complex="${active.boldCs ? "bold" : "normal"}"`) +
            (active.characterStyleItalicCs ? "" : ` style:font-style-complex="${active.italicCs ? "italic" : "normal"}"`) +
            (active.fontFamilyAsian && !active.characterStyleFontAsian ? ` style:font-family-asian="${escape(active.fontFamilyAsian)}"` : "") +
            (active.fontFamilyCs && !active.characterStyleFontCs ? ` style:font-family-complex="${escape(active.fontFamilyCs)}"` : "") +
            (active.sizeCs && !active.characterStyleSizeCs ? ` style:font-size-complex="${active.sizeCs}pt"` : "") +
            (size && !active.characterStyleSize ? ` fo:font-size="${size}pt" style:font-size-asian="${size}pt"` : "") + (active.characterStyleColor ? "" : active.automaticTextColor ? ' style:use-window-font-color="true"' : active.color ? ` fo:color="#${active.color}"` : "") +
            (active.characterStyleKerning ? "" : ` style:letter-kerning="${active.autoKerning ? "true" : "false"}"`) +
            (active.characterStyleSpacing ? "" : active.characterSpacing ? ` fo:letter-spacing="${active.characterSpacing / 20}pt"` : active.characterStyleSpacing === false ? ' fo:letter-spacing="normal"' : "") +
            (!active.characterStyleScale && active.horizontalScale ? ` style:text-scale="${active.horizontalScale}%"` : "") +
            (active.rotation !== undefined && !active.characterStyleRotation ? ` style:text-rotation-angle="${active.rotation === 270 ? 270 : active.rotation ? 90 : 0}" style:text-rotation-scale="line-height"` : "") +
            (!active.characterStyleCombine && active.combine !== undefined ? ` style:text-combine="${active.combine ? "lines" : "none"}"` : "") +
            (!active.characterStyleCombine && brackets ? ` style:text-combine-start-char="${escape(brackets[0]!)}" style:text-combine-end-char="${escape(brackets[1]!)}"` : "") +
            (!active.characterStyleEmphasis && active.emphasis !== undefined ? ` style:text-emphasize="${["none", "dot above", "circle above", "accent above", "dot below"][active.emphasis]}"` : "") +
            (active.characterStyleOutline ? "" : active.outline ? ' style:text-outline="true"' : active.characterStyleOutline === false ? ' style:text-outline="false"' : "") +
            (active.characterStyleShadow ? "" : active.shadow ? ' fo:text-shadow="1pt 1pt"' : active.characterStyleShadow === false ? ' fo:text-shadow="none"' : "") +
            ((active.characterStyleImprint || active.characterStyleEmboss) && active.characterStyleImprint !== false && active.characterStyleEmboss !== false ? "" : active.imprint ? ' style:font-relief="engraved"' : active.emboss ? ' style:font-relief="embossed"' : active.characterStyleImprint === false || active.characterStyleEmboss === false ? ' style:font-relief="none"' : "") +
            (active.characterStyleShading ? "" : active.highlight ? ` fo:background-color="#${typeof active.highlight === "string" ? active.highlight : "FFFF00"}"` : active.shadingNone ? ' fo:background-color="transparent"' : "") + (active.characterStyleUnderline ? "" : active.underline ? ` style:text-underline-style="${active.underline === 4 || active.underline === 16 || active.underline === 17 ? "wave" : active.underline === 5 || active.underline === 12 ? "dotted" : active.underline === 6 || active.underline === 11 ? "dash" : active.underline === 7 || active.underline === 15 ? "dot-dash" : active.underline === 8 || active.underline === 14 ? "dot-dot-dash" : active.underline === 9 || active.underline === 13 ? "long-dash" : "solid"}" style:text-underline-type="${active.underline === 2 || active.underline === 17 ? "double" : "single"}" style:text-underline-width="${active.underline === 9 || active.underline === 10 || active.underline === 11 || active.underline === 12 || active.underline === 14 || active.underline === 15 || active.underline === 16 ? "bold" : "auto"}"` : active.characterStyleUnderline === false ? ' style:text-underline-style="none"' : "") +
            ((active.underlineWordMode ?? active.underline === 3) ? ' style:text-underline-mode="skip-white-space" style:text-overline-mode="skip-white-space" style:text-line-through-mode="skip-white-space"' : "") +
            (active.underline && active.underlineColor && !active.characterStyleUnderlineColor ? ` style:text-underline-color="#${active.underlineColor}"` : "") +
            (active.characterStyleStrike ? "" : ` style:text-line-through-style="${active.strike ? "solid" : "none"}" style:text-line-through-type="${active.strike === "double" ? "double" : active.strike ? "single" : "none"}"`) + (active.characterStyleSmallCaps ? "" : active.smallCaps ? ' fo:font-variant="small-caps"' : active.characterStyleSmallCaps === false ? ' fo:font-variant="normal"' : "") +
            (active.characterStyleCaps ? "" : active.caps ? ' fo:text-transform="uppercase"' : active.characterStyleCaps === false ? ' fo:text-transform="none"' : "") +
            odtLanguage(language) + odtLanguage(languageAsian, "-asian") + odtLanguage(languageComplex, "-complex") +
            (active.position ? ` style:text-position="${active.position * 50 / (size ?? 11)}% 100%"` :
              active.characterStyleVerticalAlign && !nextRepeatedEndnote ? "" :
              active.baselineReset ? ' style:text-position="0% 100%"' :
              verticalAlign || nextRepeatedEndnote ? ` style:text-position="${nextRepeatedEndnote || verticalAlign === "superscript" ? "super" : "sub"} 58%"` : "");
          if (!active.characterStyleBorder) {
            if (active.border) properties += odtRunBorder(active.border);
            else if (active.borderNone) properties += ' loext:border="none" loext:padding="0pt"';
          }
        }
        // Keep adjacent text in one span when its formatting and retained link are identical.
        const coalesced = opened && properties === currentProperties && current?.characterStyle === active?.characterStyle &&
          current?.targetFrame?.position === active?.targetFrame?.position && current?.targetFrame?.size === active?.targetFrame?.size &&
          current?.tooltip?.position === active?.tooltip?.position && current?.tooltip?.size === active?.tooltip?.size &&
          current?.uri?.position === active?.uri?.position && current?.uri?.size === active?.uri?.size &&
          (!bodyRuby || current?.ruby?.id === active?.ruby?.id && current?.ruby?.annotation === active?.ruby?.annotation) &&
          current?.odtControl?.source === active?.odtControl?.source &&
          current?.documentField?.id === active?.documentField?.id &&
          !current?.image && !active?.image && !current?.pageField && !active?.pageField &&
          !current?.footnoteReference && !active?.footnoteReference && !current?.endnote && !active?.endnote;
        if (!coalesced) await close();
        if (odtControl?.source !== active?.odtControl?.source) {
          if (odtControl) await append(output, "</loext:content-control>");
          odtControl = active?.odtControl;
          if (odtControl) {
            await append(output, `<loext:content-control${odtControl.plain ? ' loext:plain-text="true"' : ""}`);
            if (odtControl.checkbox) {
              await append(output, ` loext:checkbox="true"${odtControl.checkbox.checked ? ' loext:checked="true"' : ""}`);
              for (const [name, value] of [["checked-state", odtControl.checkbox.checkedState], ["unchecked-state", odtControl.checkbox.uncheckedState]]) {
                if (value !== undefined) await append(output, ` loext:${name}="${escape(value).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;").replaceAll("\r", "&#13;")}"`);
              }
            }
            if (odtControl.date) await append(output, ' loext:date="true"');
            if (odtControl.picture) await append(output, ' loext:picture="true"');
            if (odtControl.combo) await append(output, ' loext:combobox="true"');
            if (odtControl.listItems) await append(output, ' loext:dropdown="true"');
            const attribute = async (name: string, value: SofficeSnapshot) => {
              await append(output, ` loext:${name}="`);
              const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
              for await (const bytes of read(value)) {
                await append(output, escape(decoder.decode(bytes, {stream: true})).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;").replaceAll("\r", "&#13;"));
                await yieldTurn(signal);
              }
              await append(output, escape(decoder.decode()) + '"');
            };
            for (const name of ["alias", "tag", "id", "current-date", "date-format", "date-rfc-language-tag"] as const) {
              const value = odtControl[name];
              if (value) await attribute(name, value);
            }
            await append(output, ">");
            if (odtControl.listItems) {
              for (let offset = 0; offset < odtControl.listItems.size; offset += 32) {
                signal.throwIfAborted();
                const bytes = await storage.read(odtControl.listItems.position + offset, 32);
                const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
                await append(output, "<loext:list-item");
                await attribute("display-text", {position: view.getFloat64(0), size: view.getFloat64(8)});
                await attribute("value", {position: view.getFloat64(16), size: view.getFloat64(24)});
                await append(output, "/>");
              }
            }
          }
        }
        if (documentField?.id !== active?.documentField?.id) {
          if (documentField) await append(output, (documentField.name === "form-text" || documentField.name === "section" || documentField.name === "noteref" || documentField.name === "section-pages") ? "<field:fieldmark-end/>" : `</${documentField.name === "style-ref" ? "loext" : "text"}:${documentField.name === "bookmark-page" ? "bookmark-ref" : documentField.name}>`);
          documentField = active?.documentField;
          if (documentField?.name === "section-pages") {
            await append(output, odtUnhandledFieldStart(documentField.instruction, 66));
          } else if (documentField?.name === "section" || documentField?.name === "noteref") {
            await append(output, odtUnhandledFieldStart(documentField.instruction, documentField.name === "noteref" ? 72 : 65));
          } else if (documentField?.name === "form-text") {
            await append(output, '<field:fieldmark-start field:type="vnd.oasis.opendocument.field.FORMTEXT"');
            const attribute = async (value: SofficeSnapshot) => {
              const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
              for await (const bytes of read(value)) {
                await append(output, escape(decoder.decode(bytes, {stream: true})).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;"));
                await yieldTurn(signal);
              }
              await append(output, escape(decoder.decode()));
            };
            if (documentField.form?.name?.size) {
              await append(output, ' text:name="');
              await attribute(documentField.form.name);
              await append(output, '"');
            }
            await append(output, ">");
            for (const name of ["Content", "Help", "Hint", "Type"] as const) {
              const value = documentField.form?.[name];
              if (!value?.size) continue;
              await append(output, `<field:param field:name="${name}" field:value="`);
              await attribute(value);
              await append(output, '"/>');
            }
            await append(output, "</field:fieldmark-start><field:fieldmark-separator/>");
          } else if (documentField && !documentField.fixed && documentField.name !== "word-count" && documentField.name !== "character-count" && documentField.name !== "bibliography-mark" && documentField.name !== "conditional-text" && documentField.name !== "database-display" && documentField.name !== "style-ref" && documentField.name !== "text-input" && documentField.name !== "sequence" && documentField.name !== "user-defined" && documentField.name !== "table-formula" && documentField.name !== "variable-set" && documentField.name !== "variable-input" && documentField.name !== "variable-get" && documentField.name !== "user-field-get" && documentField.name !== "bookmark-ref" && documentField.name !== "bookmark-page") await append(output, `<text:${documentField.name}>`);
        }
        if (bodyRuby && ruby && ruby.id !== active?.ruby?.id) await finishRuby();
        current = active;
        if (bodyRuby && active?.ruby) {
          if (!ruby) {
            const alignment = active.ruby.alignment === "distributeSpace" ? "distribute-space" : active.ruby.alignment === "distributeLetter" ? "distribute-letter" : active.ruby.alignment;
            const name = await style("ruby", `<style:ruby-properties style:ruby-align="${alignment}" style:ruby-position="above"/>`);
            ruby = {id: active.ruby.id, annotation: new RetainedSpans(storage, signal), name: ""};
            await append(output, `<text:ruby text:style-name="${name}"><text:ruby-base>`);
          }
          if (active.ruby.annotation) {
            if (!ruby.name) {
              ruby.name = `S${++serial}`;
              // Writer resolves RubyCharStyleName from named, not automatic, styles.
              await append(labelStyles, `<style:style style:name="${ruby.name}" style:family="text"><style:text-properties ${properties}/></style:style>`);
            }
            return;
          }
        }
        repeatedEndnote = nextRepeatedEndnote;
        currentProperties = properties;
        if (!coalesced) {
          if (active?.uri) {
            await append(output, '<text:a text:style-name="Hyperlink" text:visited-style-name="Hyperlink" xlink:type="simple" xlink:href="');
            const uriDecoder = new TextDecoder("utf-8", {ignoreBOM: true});
            for await (const bytes of read(inputPath ? await resolveDocxLink(storage, active.uri, inputPath, signal) : active.uri)) {
              await append(output, escape(uriDecoder.decode(bytes, {stream: true})));
              await yieldTurn(signal);
            }
            await append(output, `${escape(uriDecoder.decode())}"`);
            if (active.targetFrame) {
              await append(output, ' office:target-frame-name="');
              const frameDecoder = new TextDecoder("utf-8", {ignoreBOM: true});
              for await (const bytes of read(active.targetFrame)) {
                await append(output, escape(frameDecoder.decode(bytes, {stream: true})));
                await yieldTurn(signal);
              }
              const blank = active.targetFrame.size === 6 && new TextDecoder().decode(await storage.read(active.targetFrame.position, 6)) === "_blank";
              await append(output, `${escape(frameDecoder.decode())}" xlink:show="${blank ? "new" : "replace"}"`);
            }
            if (active.tooltip) {
              await append(output, ' office:name="');
              const tipDecoder = new TextDecoder("utf-8", {ignoreBOM: true});
              for await (const bytes of read(active.tooltip)) {
                await append(output, escape(tipDecoder.decode(bytes, {stream: true})));
                await yieldTurn(signal);
              }
              await append(output, `${escape(tipDecoder.decode())}"`);
            }
            await append(output, ">");
          }
          if (active && !active.noteLabel && !active.image?.pagePosition) {
            const name = await style("text", `<style:text-properties ${properties}/>`);
            if (active.characterStyle) await append(output, `<text:span text:style-name="C${active.characterStyle}">`);
            await append(output, `<text:span text:style-name="${name}">`); opened = true;
            if (active.endnote) {
              if (repeatedEndnote) await append(output, `<text:note-ref text:ref-name="Endnote${active.endnote.id}" text:reference-format="text">`);
              else {
                await endnotes.set(BigInt(active.endnote.id), 1n); endnoteCount++;
                await append(output, `<text:note text:id="Endnote${active.endnote.id}" text:note-class="endnote"><text:note-citation${active.customNoteLabel === undefined ? "" : ` text:label="${escape(active.customNoteLabel)}"`}>`);
              }
            } else if (active.footnoteReference) {
              hasFootnotes = true;
              await append(output, `<text:note text:id="Footnote${++serial}" text:note-class="footnote"><text:note-citation${active.customNoteLabel === undefined ? "" : ` text:label="${escape(active.customNoteLabel)}"`}>`);
            }
          }
          if (active?.pageField) {
            const tag = active.pageField === "PAGE" ? 'text:page-number text:select-page="current"' : "text:page-count";
            await append(output, `<${tag}${active.pageFieldFormat ? ` style:num-format="${["1", "i", "I", "a", "A"][docxPageNumberFormats.indexOf(active.pageFieldFormat)]}"` : ""}>`);
          }
          if (documentField?.name === "word-count" || documentField?.name === "character-count") {
            statistics ??= await countStatistics();
            await append(output, `<text:${documentField.name}>${documentField.name === "word-count" ? statistics.words : statistics.characters}`);
          } else if (documentField?.name === "bibliography-mark") {
            const identifier = escape(documentField.identifier).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
            await append(output, `<text:bibliography-mark text:identifier="${identifier}" text:bibliography-type="article" text:title="`);
            citationTitle = new RetainedSpans(storage, signal);
          } else if (documentField?.name === "user-defined") {
            dataStyles.add(documentField.dataStyle);
            const name = escape(documentField.property).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
            await append(output, `<text:user-defined text:name="${name}" style:data-style-name="${documentField.dataStyle}"${documentField.fixed ? ' text:fixed="true"' : ""}>`);
          } else if (documentField?.name === "variable-set" || documentField?.name === "variable-input") {
            await openStringVariable(output, documentField);
            if (documentField.name === "variable-input") inputAnswer = new RetainedSpans(storage, signal);
            else if (documentField.cache) {
              // Empty SET Content adopts its saved result. Reuse the hidden
              // input serialization without buffering the complete value.
              inputAnswer = new RetainedSpans(storage, signal);
              const cacheDecoder = new TextDecoder("utf-8", {ignoreBOM: true});
              for await (const bytes of read(documentField.cache))
                await append(inputAnswer, escape(cacheDecoder.decode(bytes, {stream: true})).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;"));
              await append(inputAnswer, escape(cacheDecoder.decode()));
            }
          } else if (documentField?.name === "user-field-get") {
            userField = await openUserField(output, documentField.variable);
          } else if (documentField?.name === "variable-get") {
            await append(output, `<text:variable-get text:name="${escape(documentField.variable)}">`);
          } else if (documentField?.name === "bookmark-page") {
            await append(output, `<text:bookmark-ref text:reference-format="page" text:ref-name="${escape(documentField.target)}">`);
          } else if (documentField?.name === "bookmark-ref") {
            await append(output, `<text:bookmark-ref text:reference-format="text" text:ref-name="${escape(documentField.target)}">`);
          } else if (documentField?.name === "table-formula") {
            dataStyles.add("N0");
            await append(output, `<text:table-formula text:formula="ooow:${escape(documentField.formula).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;")}" style:data-style-name="N0">`);
            if (documentField.result !== undefined) await append(output, escape(documentField.result));
          } else if (documentField?.name === "sequence") {
            await declareSequence(documentField.sequence);
            const format = documentField.numberFormat ?? (documentField.formulaFromCache ? undefined : "1");
            await append(output, `<text:sequence text:name="${escape(documentField.sequence)}"${format ? ` style:num-format="${escape(format)}"` : ""} text:formula="ooow:`);
            // AUTONUM's retained result streams into the formula attribute; its
            // ODT presentation is empty. Never evaluate or buffer the counter.
            if (!documentField.formulaFromCache) await append(output, `${escape(documentField.formula ?? `${documentField.sequence}+1`)}">`);
          } else if (documentField?.name === "conditional-text") {
            const {condition, whenTrue, whenFalse} = documentField.conditional;
            await append(output, `<text:conditional-text text:condition="ooow:${escape(condition)}" text:string-value-if-true="${escape(whenTrue)}" text:string-value-if-false="${escape(whenFalse)}">`);
          } else if (documentField?.name === "text-input") {
            await append(output, `<text:text-input text:description="${escape(documentField.description)}">`);
          } else if (documentField?.name === "style-ref") {
            await append(output, `<loext:style-ref text:reference-format="text" text:ref-name="${escape(documentField.style).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;")}">`);
            await styleReferenceText(output, documentField.style);
          } else if (documentField?.name === "database-display") {
            await append(output, `<text:database-display text:table-name="" text:table-type="table" text:column-name="${escape(documentField.column)}">`);
          } else if (documentField?.fixed) await append(output, `<text:${documentField.name} text:fixed="true">`);
        }
        if (active?.checkbox !== undefined) {
          await append(output, '<field:fieldmark field:type="vnd.oasis.opendocument.field.FORMCHECKBOX"');
          for (const name of ["name", "Help", "Hint"] as const) {
            const value = active.checkboxField?.[name];
            if (name === "name") {
              if (!value) { await append(output, ">"); }
              else await append(output, ' text:name="');
            } else if (value) await append(output, `<field:param field:name="${name}" field:value="`);
            if (value) {
              const decoder = new TextDecoder();
              for await (const bytes of read(value)) await append(output, escape(decoder.decode(bytes, {stream: true})).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;"));
              await append(output, escape(decoder.decode()) + (name === "name" ? '">' : '"/>'));
            }
            if (name === "name" && active.checkbox) await append(output, '<field:param field:name="Checkbox_Checked" field:value="true"/>');
          }
          await append(output, "</field:fieldmark>");
        }
        if (active?.image) await picture(output, active.image);
        if (active?.textBox) {
          const box = active.textBox, style = `TextBox${serial++}`;
          const [left, top, right, bottom] = box.padding;
          await append(styles, `<style:style style:name="${style}" style:family="graphic"><style:graphic-properties ${box.kind === "frame" ? 'draw:fill="solid" draw:fill-color="#ffffff" fo:border="0.06pt solid #000000"' : 'draw:stroke="none" draw:fill="none"'} draw:auto-grow-height="false" fo:padding-left="${left}pt" fo:padding-top="${top}pt" fo:padding-right="${right}pt" fo:padding-bottom="${bottom}pt" style:wrap="run-through" style:run-through="foreground" style:horizontal-pos="from-left" style:horizontal-rel="${escape(box.horizontal)}" style:vertical-pos="${box.anchor === "as-char" ? "top" : "from-top"}" style:vertical-rel="${box.anchor === "as-char" ? "baseline" : escape(box.vertical)}"/></style:style>`);
          await append(output, `<draw:${box.kind} draw:style-name="${style}" text:anchor-type="${box.anchor}" svg:width="${box.width}pt" svg:height="${box.height}pt"${box.anchor === "char" ? ` svg:x="${box.x}pt" svg:y="${box.y}pt"` : ""}>`);
          if (box.kind === "frame") await append(output, "<draw:text-box>");
          for (let offset = 0; offset < box.paragraphs.size; offset += 32) {
            signal.throwIfAborted();
            const bytes = await storage.read(box.paragraphs.position + offset, 32), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            await append(output, "<text:p>");
            await styledText(output, read({position: view.getFloat64(0), size: view.getFloat64(8)}), document.readStyles(view.getFloat64(16), view.getFloat64(24), 0));
            await append(output, "</text:p>");
          }
          if (box.kind === "frame") await append(output, "</draw:text-box>");
          else await append(output, '<draw:enhanced-geometry draw:type="rectangle" svg:viewBox="0 0 21600 21600" draw:enhanced-path="M 0 0 L 21600 0 21600 21600 0 21600 Z N"/>');
          await append(output, `</draw:${box.kind}>`);
        }
      }
    };
    const advanceRuns = async () => {
      while (!run.done && run.value.start + run.value.length <= position) {
        if (run.value.start === position && run.value.length === 0 && run.value.odtControl) {
          await activate(run.value);
          await activate(undefined);
        }
        if (run.value.start === position && run.value.documentField?.name === "form-dropdown") {
          await activate({...run.value, documentField: undefined});
          const field = run.value.documentField;
          const attribute = async (value: SofficeSnapshot) => {
            const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
            for await (const bytes of read(value)) {
              await append(output, escape(decoder.decode(bytes, {stream: true})).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;"));
              await yieldTurn(signal);
            }
            await append(output, escape(decoder.decode()));
          };
          await append(output, '<field:fieldmark field:type="vnd.oasis.opendocument.field.FORMDROPDOWN"');
          if (field.form.name?.size) {
            await append(output, ' text:name="'); await attribute(field.form.name); await append(output, '"');
          }
          await append(output, ">");
          for (let offset = 0; offset < field.entries.size; offset += 16) {
            signal.throwIfAborted();
            const bytes = await storage.read(field.entries.position + offset, 16), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            await append(output, '<field:param field:name="Dropdown_ListEntry" field:value="');
            await attribute({position: view.getFloat64(0), size: view.getFloat64(8)});
            await append(output, '"/>');
          }
          await append(output, `<field:param field:name="Dropdown_Selected" field:value="${field.selected}"/>`);
          for (const name of ["Help", "Hint"] as const) {
            const value = field.form[name];
            if (!value?.size) continue;
            await append(output, `<field:param field:name="${name}" field:value="`);
            await attribute(value); await append(output, '"/>');
          }
          await append(output, "</field:fieldmark>");
        }
        if (run.value.start === position && run.value.length === 0 && run.value.documentField?.name === "form-text") await activate(run.value);
        if (run.value.start === position && run.value.documentField?.name === "alphabetical-index-mark") {
          await close(); current = undefined; repeatedEndnote = false;
          const key = escape(run.value.documentField.key).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;").replaceAll("\r", "&#13;");
          await append(output, `<text:alphabetical-index-mark text:string-value=" " text:key1="${key}"/>`);
        }
        // Empty citations and field caches still own a semantic anchor, including at paragraph end.
        if (run.value.start === position && run.value.length === 0 && (run.value.endnote || run.value.documentField?.name === "section-pages" || run.value.documentField?.name === "section" || run.value.documentField?.name === "noteref" || run.value.documentField?.name === "word-count" || run.value.documentField?.name === "character-count" || run.value.documentField?.name === "bibliography-mark" || run.value.documentField?.name === "sequence" || run.value.documentField?.name === "text-input" || run.value.documentField?.name === "table-formula" || run.value.documentField?.name === "variable-set" || run.value.documentField?.name === "variable-input" || run.value.documentField?.name === "variable-get" || run.value.documentField?.name === "user-field-get" || run.value.documentField?.name === "bookmark-ref" || run.value.documentField?.name === "bookmark-page" || run.value.documentField?.name === "style-ref")) {
          // At a shared text offset, XML position orders empty anchors and pictures.
          if (run.value.endnote) await insertPictures(run.value.endnote.source);
          await activate(run.value);
          await close(); current = undefined; repeatedEndnote = false;
        }
        run = await iterator.next();
      }
    };
    const insertBookmarks = async () => {
      while (mark && !mark.done && mark.value.offset <= position) {
        await close(); current = undefined; repeatedEndnote = false;
        await append(output, `<text:${mark.value.kind} text:name="`);
        const nameDecoder = new TextDecoder("utf-8", {ignoreBOM: true});
        for await (const bytes of read(mark.value.name)) {
          await append(output, escape(nameDecoder.decode(bytes, {stream: true})));
          await yieldTurn(signal);
        }
        await append(output, `${escape(nameDecoder.decode())}"/>`);
        mark = await marks!.next();
      }
    };
    const insertPictures = async (beforeSource = Infinity) => {
      while (pictures && !pictures.next.done && pictures.next.value.paragraph === pictures.paragraph && pictures.next.value.textOffset <= pictures.offset + position &&
        (pictures.next.value.textOffset < pictures.offset + position || pictures.next.value.source < beforeSource)) {
        await close(); current = undefined; repeatedEndnote = false;
        await picture(output, pictures.next.value);
        pictures.next = await pictures.iterator.next();
      }
    };
    try {
      for await (const bytes of source) {
        let offset = Math.min(bytes.length, Math.max(0, skip - position));
        position += offset;
        while (offset < bytes.length) {
          await insertBookmarks();
          await advanceRuns();
          await insertPictures();
          const active = !run.done && run.value.start <= position ? run.value : undefined;
          await activate(active);
          const count = Math.min(bytes.length - offset, (active ? active.start + active.length : !run.done ? run.value.start : Infinity) - position,
            pictures && !pictures.next.done && pictures.next.value.paragraph === pictures.paragraph ? pictures.next.value.textOffset - pictures.offset - position : Infinity,
            mark && !mark.done ? mark.value.offset - position : Infinity);
          if (!active?.noteLabel && !active?.image && !active?.textBox && active?.checkbox === undefined) {
            const value = decoder.decode(bytes.subarray(offset, offset + count), {stream: true});
            if (bodyRuby && active?.ruby?.annotation) await append(ruby!.annotation, escape(value));
            else if (citationTitle) await append(citationTitle, escape(value).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;"));
            else if (inputAnswer) await append(inputAnswer, escape(value).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;"));
            else if (userField) {
              if (userField.cache) await append(userField.cache, escape(value).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;"));
            }
            else if (documentField?.name === "sequence" && documentField.formulaFromCache) await append(output, escape(value).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;"));
            else if (documentField?.name !== "style-ref" && documentField?.name !== "word-count" && documentField?.name !== "character-count" && (documentField?.name !== "table-formula" || documentField.result === undefined)) await append(output, (documentField?.fixed || documentField?.name === "word-count" || documentField?.name === "character-count" || documentField?.name === "bibliography-mark" || documentField?.name === "conditional-text" || documentField?.name === "database-display" || documentField?.name === "style-ref" || documentField?.name === "text-input" || documentField?.name === "sequence" || documentField?.name === "user-defined" || documentField?.name === "table-formula" || documentField?.name === "variable-set" || documentField?.name === "variable-input" || documentField?.name === "variable-get" || documentField?.name === "user-field-get" || documentField?.name === "bookmark-ref" || documentField?.name === "bookmark-page") ? escape(value) : text(value));
          }
          position += count; offset += count;
        }
        await yieldTurn(signal);
      }
      await insertBookmarks();
      await advanceRuns();
      await insertPictures();
      await close();
      await finishRuby();
      if (documentField) await append(output, (documentField.name === "form-text" || documentField.name === "section" || documentField.name === "noteref" || documentField.name === "section-pages") ? "<field:fieldmark-end/>" : `</${documentField.name === "style-ref" ? "loext" : "text"}:${documentField.name === "bookmark-page" ? "bookmark-ref" : documentField.name}>`);
      if (odtControl) await append(output, "</loext:content-control>");
      if (pictures) pictures.offset += position;
    } finally { try { await iterator.return?.(); } finally { await marks?.return?.(); } }
  };
  const story = async (parts: DocxStories<SofficeSnapshot>["header"]) => {
    let paragraphOpen = false, tableOpen = false;
    let textProperties = "";
    let characterStyle: number | undefined;
    let storyHref: SofficeSnapshot | undefined;
    let ruby: {id: number; annotation: RetainedSpans; name: string} | undefined;
    const finishRuby = async () => {
      if (!ruby) return;
      await append(masters, `</text:ruby-base><text:ruby-text text:style-name="${ruby.name}">`);
      await masters.add(await ruby.annotation.finish());
      await append(masters, "</text:ruby-text></text:ruby>");
      ruby = undefined;
    };
    for (const part of parts) {
      if (textProperties && (!("text" in part) || part.section || part.noteref || part.sectionPages || part.paragraphEnd || part.bookmarks || ruby?.id !== part.ruby?.id || part.ruby?.annotation || part.storyHref?.position !== storyHref?.position || part.storyHref?.size !== storyHref?.size)) {
        await append(masters, "</text:span>" + (characterStyle ? "</text:span>" : "") + (storyHref ? "</text:a>" : "")); textProperties = ""; characterStyle = undefined; storyHref = undefined;
      }
      if (ruby && (!("text" in part) || part.paragraphEnd || part.ruby?.id !== ruby.id)) await finishRuby();
      if (tableOpen && (!("row" in part) || !part.continuesTable)) {
        await append(masters, "</table:table>");
        tableOpen = false;
      }
      if (!paragraphOpen && !tableOpen && !("alignment" in part) && !("row" in part)) {
        await append(masters, "<text:p>"); paragraphOpen = true;
      }
      if ("alignment" in part) {
        const line = part.lineSpacing;
        // An empty collection suppresses reader-provided header/footer stops.
        const tabs = part.tabStops?.map(stop => {
          const leader = stop.leader === "dot" ? "." : stop.leader === "hyphen" ? "-" : stop.leader === "middleDot" ? "·" : stop.leader === "underscore" ? "_" : "";
          return `<style:tab-stop style:position="${stop.position}pt"${stop.alignment === "decimal" ? ' style:type="char" style:char="."' : ` style:type="${stop.alignment}"`}${leader ? ` style:leader-style="${leader === "." ? "dotted" : "solid"}" style:leader-text="${leader}"` : ""}/>`;
        }).join("");
        // Like body paragraphs, Writer rounds auto spacing to hundredths of a
        // millimetre before truncating the percentage of a single line (423).
        // Paragraph-style fonts remain named properties. Promoting them to
        // direct formatting changes Writer's shaping at equal-font run edges.
        const inheritedSize = part.paragraphFont?.inheritedSize && part.paragraphFont.size;
        const inheritedFamily = part.paragraphFont?.inheritedFamily && part.paragraphFont.sourceFontFamily;
        // Contextual spacing compares source style identity, even when two
        // styles have equal formatting or a paragraph directly resets the flag.
        const parent = part.context ? `DocxStoryParagraph${part.context.style}` : inheritedSize || inheritedFamily ? `StoryParagraph${++serial}` : "";
        if (parent && (!part.context || !await storyParagraphStyles.get(BigInt(part.context.style)))) {
          await append(labelStyles, `<style:style style:name="${parent}" style:family="paragraph">${inheritedSize || inheritedFamily ? `<style:text-properties${inheritedSize ? ` fo:font-size="${inheritedSize}pt"` : ""}${inheritedFamily ? ` fo:font-family="${escape(inheritedFamily)}"` : ""}/>` : ""}</style:style>`);
          if (part.context) await storyParagraphStyles.set(BigInt(part.context.style), 1n);
        }
        const justified = part.alignment === "both" || part.alignment === "distribute";
        const name = await style("paragraph", `<style:paragraph-properties fo:text-align="${justified ? "justify" : part.alignment}"${part.leftIndent === undefined ? "" : ` fo:margin-left="${part.leftIndent}pt"`}${part.rightIndent === undefined ? "" : ` fo:margin-right="${part.rightIndent}pt"`}${part.firstLineIndent === undefined ? "" : ` fo:text-indent="${part.firstLineIndent}pt"`} fo:margin-top="${part.before ?? 0}pt" fo:margin-bottom="${part.after ?? 0}pt"` +
          (justified ? ' style:justify-single-word="false"' : "") + (part.alignment === "distribute" ? ' fo:text-align-last="justify"' : "") +
          (part.context ? ` style:contextual-spacing="${part.context.enabled}"` : "") +
          (line?.rule === "atLeast" ? ` style:line-height-at-least="${line.line / 20}pt"` : ` fo:line-height="${!line ? "normal" : line.rule === "exact" ? `${line.line / 20}pt` : `${Math.trunc(Math.round(line.line * 127 / 72) * 100 / 423)}%`}"`) + `><style:tab-stops>${tabs ?? ""}</style:tab-stops></style:paragraph-properties>` +
          (part.paragraphFont?.size || part.paragraphFont?.sourceFontFamily ? `<style:text-properties${part.paragraphFont.size && !inheritedSize ? ` fo:font-size="${part.paragraphFont.size}pt"` : ""}${part.paragraphFont.sourceFontFamily && !inheritedFamily ? ` fo:font-family="${escape(part.paragraphFont.sourceFontFamily)}"` : ""}/>` : ""), "", parent);
        await append(masters, `${paragraphOpen ? "</text:p>" : ""}<text:p text:style-name="${name}">`);
        paragraphOpen = true;
      } else if ("text" in part) {
        // The paragraph container already represents this retained terminator.
        if (part.paragraphEnd) continue;
        if (part.noteref) {
          await append(masters, part.noteref.end ? "<field:fieldmark-end/>" : odtUnhandledFieldStart(part.noteref.instruction, 72));
          continue;
        }
        if (part.sectionPages) {
          await append(masters, part.sectionPages.end ? "<field:fieldmark-end/>" : odtUnhandledFieldStart(part.sectionPages.instruction, 66));
          continue;
        }
        if (part.section) {
          await append(masters, part.section.end ? "<field:fieldmark-end/>" : odtUnhandledFieldStart(part.section.instruction));
          continue;
        }
        if (part.bookmarks) {
          for await (const mark of readBookmarkRanges(storage, signal, part.bookmarks)) {
            await append(masters, `<text:${mark.kind} text:name="`);
            const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
            for await (const bytes of read(mark.name)) {
              await append(masters, escape(decoder.decode(bytes, {stream: true})));
              await yieldTurn(signal);
            }
            await append(masters, `${escape(decoder.decode())}"/>`);
          }
          continue;
        }
        const size = part.escapementSize ?? part.size;
        const properties = `<style:text-properties fo:font-weight="${part.bold ? "bold" : "normal"}" fo:font-style="${part.italic ? "italic" : "normal"}"${part.color ? ` fo:color="#${part.color}"` : ""}` +
          (part.highlight ? ` fo:background-color="#${typeof part.highlight === "string" ? part.highlight : "FFFF00"}"` : "") +
          ` style:font-weight-complex="${part.boldCs ? "bold" : "normal"}"` +
          ` style:font-style-complex="${part.italicCs ? "italic" : "normal"}"` +
          ` style:letter-kerning="${part.autoKerning ? "true" : "false"}"` +
          ` fo:letter-spacing="${part.characterSpacing ? `${part.characterSpacing / 20}pt` : "normal"}"` +
          ` style:text-scale="${part.horizontalScale ?? 100}%"` +
          (part.smallCaps ? ' fo:font-variant="small-caps"' : part.characterStyle ? ' fo:font-variant="normal"' : "") +
          (part.caps ? ' fo:text-transform="uppercase"' : part.characterStyle ? ' fo:text-transform="none"' : "") +
          (part.shadow ? ' fo:text-shadow="1pt 1pt"' : part.characterStyle ? ' fo:text-shadow="none"' : "") +
          (part.outline ? ' style:text-outline="true"' : part.characterStyle ? ' style:text-outline="false"' : "") +
          (part.imprint ? ' style:font-relief="engraved"' : part.emboss ? ' style:font-relief="embossed"' : part.characterStyle ? ' style:font-relief="none"' : "") +
          (size && (!part.inheritedSize || part.ruby) ? ` fo:font-size="${size}pt"` : "") +
          (part.position ? ` style:text-position="${part.position * 50 / (size ?? 11)}% 100%"` :
            part.baselineReset ? ' style:text-position="0% 100%"' :
            part.escapementSize ? ` style:text-position="${(part.baselineRise ?? 0) > 0 ? "super" : "sub"} 58%"` : "") +
          (part.hidden === undefined ? "" : ` text:display="${part.hidden ? "none" : "true"}"`) +
          (part.sizeCs ? ` style:font-size-complex="${part.sizeCs}pt"` : "") +
          (part.fontFamily && (!part.inheritedFamily || part.ruby?.annotation) ? ` fo:font-family="${escape(part.sourceFontFamily ?? (part.fontFamily === "Courier" ? "Liberation Mono" : part.fontFamily === "Times-Roman" ? "Liberation Serif" : part.fontFamily === "Helvetica" ? "Liberation Sans" : part.fontFamily))}"` : "") +
          (part.fontFamilyCs ? ` style:font-family-complex="${escape(part.fontFamilyCs)}"` : "") +
          (part.underline === true || part.underline === 1 || part.underline === 2 || part.underline === 3 || part.underline === 4 || part.underline === 5 || part.underline === 6 || part.underline === 10 ? ` style:text-underline-style="${part.underline === 4 ? "wave" : part.underline === 5 ? "dotted" : part.underline === 6 ? "dash" : "solid"}" style:text-underline-type="${part.underline === 2 ? "double" : "single"}" style:text-underline-width="${part.underline === 10 ? "bold" : "auto"}" style:text-underline-color="${part.underlineColor ? `#${part.underlineColor}` : "font-color"}"` : ' style:text-underline-style="none"') +
          (part.underline === 3 ? ' style:text-underline-mode="skip-white-space"' : "") +
          (part.strike ? ` style:text-line-through-style="solid" style:text-line-through-type="${part.strike === "double" ? "double" : "single"}" style:text-line-through-width="auto"` : ' style:text-line-through-style="none"') +
          (part.border ? odtRunBorder(part.border) : part.borderNone ? ' loext:border="none" loext:padding="0pt"' : "") + "/>";
        if (part.ruby) {
          if (!ruby) {
            const alignment = part.ruby.alignment === "distributeSpace" ? "distribute-space" : part.ruby.alignment === "distributeLetter" ? "distribute-letter" : part.ruby.alignment;
            const name = await style("ruby", `<style:ruby-properties style:ruby-align="${alignment}" style:ruby-position="above"/>`);
            ruby = {id: part.ruby.id, annotation: new RetainedSpans(storage, signal), name: ""};
            await append(masters, `<text:ruby text:style-name="${name}"><text:ruby-base>`);
          }
          if (part.ruby.annotation) {
            if (!ruby.name) {
              ruby.name = `S${++serial}`;
              // RubyCharStyleName resolves named character styles in Writer.
              await append(labelStyles, `<style:style style:name="${ruby.name}" style:family="text">${properties}</style:style>`);
            }
            await append(ruby.annotation, escape(part.text));
            continue;
          }
        }
        // Even equal formatting boundaries affect Writer's line metrics around
        // breaks. Compare the exported properties and stream one contiguous span.
        if (properties !== textProperties || characterStyle !== part.characterStyle) {
          if (textProperties) await append(masters, "</text:span>" + (characterStyle ? "</text:span>" : ""));
          if (!textProperties && part.storyHref) {
            storyHref = part.storyHref;
            await append(masters, '<text:a text:style-name="Hyperlink" text:visited-style-name="Hyperlink" xlink:type="simple" xlink:href="');
            const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
            for await (const bytes of read(inputPath ? await resolveDocxLink(storage, storyHref, inputPath, signal) : storyHref)) {
              await append(masters, escape(decoder.decode(bytes, {stream: true})));
              await yieldTurn(signal);
            }
            await append(masters, `${escape(decoder.decode())}">`);
          }
          const name = await style("text", properties);
          characterStyle = part.characterStyle;
          if (characterStyle) await append(masters, `<text:span text:style-name="C${characterStyle}">`);
          await append(masters, `<text:span text:style-name="${name}">`);
          textProperties = properties;
        }
        if (part.input) {
          await openStringVariable(masters, part.input);
          const answer = escape(part.input.value).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
          await append(masters, `${answer}" office:value-type="string" office:string-value="${answer}"></text:variable-input>`);
        } else if (part.assignment) {
          await openStringVariable(masters, part.assignment);
          await append(masters, "</text:variable-set>");
        } else if (part.reference !== undefined) {
          const name = escape(part.reference).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
          await append(masters, `<text:variable-get text:name="${name}">${escape(part.text)}</text:variable-get>`);
        } else if (part.bookmarkReference) {
          const name = escape(part.bookmarkReference).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
          await append(masters, `<text:bookmark-ref text:reference-format="text" text:ref-name="${name}">${escape(part.text)}</text:bookmark-ref>`);
        } else if (part.userVariable) {
          const field = await openUserField(masters, part.userVariable.variable);
          if (field.cache) {
            await append(field.cache, escape(part.text).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;"));
            await finishUserField(masters, field);
          }
          await append(masters, "</text:user-field-get>");
        } else if (part.custom) {
          dataStyles.add(part.custom.dataStyle);
          const name = escape(part.custom.property).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
          await append(masters, `<text:user-defined text:name="${name}" style:data-style-name="${part.custom.dataStyle}"${part.custom.fixed ? ' text:fixed="true"' : ""}>${escape(part.text)}</text:user-defined>`);
        } else if (part.conditional) {
          const {condition, whenTrue, whenFalse} = part.conditional;
          await append(masters, `<text:conditional-text text:condition="ooow:${escape(condition)}" text:string-value-if-true="${escape(whenTrue)}" text:string-value-if-false="${escape(whenFalse)}">${escape(part.text)}</text:conditional-text>`);
        } else if (part.pageReference) {
          const name = escape(part.pageReference).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
          await append(masters, `<text:bookmark-ref text:reference-format="page" text:ref-name="${name}">${escape(part.text)}</text:bookmark-ref>`);
        } else if (part.styleReference) {
          const name = escape(part.styleReference).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
          await append(masters, `<loext:style-ref text:reference-format="text" text:ref-name="${name}">${escape(part.text)}</loext:style-ref>`);
        } else if (part.mergefield) {
          await append(masters, `<text:database-display text:table-name="" text:table-type="table" text:column-name="${escape(part.mergefield)}">${escape(part.text)}</text:database-display>`);
        } else if (part.fillin !== undefined) {
          await append(masters, `<text:text-input text:description="${escape(part.fillin)}">${escape(part.text)}</text:text-input>`);
        } else if (part.sequence) {
          const format = part.numberFormat ?? (part.formulaFromCache ? undefined : "1");
          const formula = part.formulaFromCache ? part.text : part.formula ?? `${part.sequence}+1`;
          await append(masters, `<text:sequence text:name="${escape(part.sequence)}" text:formula="ooow:${escape(formula).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;")}"${format ? ` style:num-format="${escape(format)}"` : ""}>${part.formulaFromCache ? "" : escape(part.text)}</text:sequence>`);
        } else if (part.formula !== undefined) {
          dataStyles.add("N0");
          await append(masters, `<text:table-formula text:formula="ooow:${escape(part.formula).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;")}" style:data-style-name="N0">${escape(part.text)}</text:table-formula>`);
        } else await append(masters, text(part.text));
      }
      else if ("field" in part) {
        const properties = (part.size ? ` fo:font-size="${part.size}pt"` : "") +
          (part.bold ? ' fo:font-weight="bold"' : "") +
          (part.italic === undefined ? "" : ` fo:font-style="${part.italic ? "italic" : "normal"}"`) +
          (part.color ? ` fo:color="#${part.color}"` : "") +
          (part.underline === true || part.underline === 1 || part.underline === 2 || part.underline === 10 ? ` style:text-underline-style="solid" style:text-underline-type="${part.underline === 2 ? "double" : "single"}" style:text-underline-width="${part.underline === 10 ? "bold" : "auto"}" style:text-underline-color="font-color"` :
            part.underline === false || part.underline === 0 ? ' style:text-underline-style="none"' : "") +
          (part.strike ? ` style:text-line-through-style="solid" style:text-line-through-type="${part.strike === "double" ? "double" : "single"}" style:text-line-through-width="auto"` :
            part.strike === false ? ' style:text-line-through-style="none"' : "") +
          (part.fontFamily && !part.inheritedFamily ? ` fo:font-family="${escape(part.sourceFontFamily ?? (part.fontFamily === "Courier" ? "Liberation Mono" : part.fontFamily === "Times-Roman" ? "Liberation Serif" : part.fontFamily === "Helvetica" ? "Liberation Sans" : part.fontFamily))}"` : "");
        const name = properties ? await style("text", `<style:text-properties${properties}/>`) : "";
        if (part.characterStyle) await append(masters, `<text:span text:style-name="C${part.characterStyle}">`);
        if (name) await append(masters, `<text:span text:style-name="${name}">`);
        const tag = part.field === "PAGE" ? "text:page-number" : "text:page-count";
        await append(masters, `<${tag}${part.field === "PAGE" ? ' text:select-page="current"' : ""}${part.pageFieldFormat === "decimal" ? ' style:num-format="1"' : part.numberFormat ? ` style:num-format="${part.numberFormat === "ROMAN" ? "I" : part.numberFormat === "alphabetic" ? "a" : part.numberFormat === "ALPHABETIC" ? "A" : "i"}"` : ""}>1</${tag}>`);
        if (name) await append(masters, "</text:span>");
        if (part.characterStyle) await append(masters, "</text:span>");
      }
      else if ("image" in part) await picture(masters, {...part.image, width: part.width, height: part.height, ...(part.border ? {border: part.border} : {}), ...(part.softEdgeRadius === undefined ? {} : {softEdgeRadius: part.softEdgeRadius}), ...(part.rotation ? {rotation: part.rotation} : {}), ...(part.shadow ? {shadow: part.shadow} : {}), ...(part.flipHorizontal ? {flipHorizontal: true} : {}), ...(part.flipVertical ? {flipVertical: true} : {}), ...(part.crop ? {crop: part.crop} : {}), margins: part.margins, ...(part.pagePosition ? {pagePosition: part.pagePosition} : {}), ...(part.name ? {name: part.name} : {}), ...(part.title ? {title: part.title} : {}), ...(part.description ? {description: part.description} : {})});
      else {
        if (!tableOpen) {
          hasTables = true;
          const width = part.row.reduce((total, cell) => total + cell.width, 0);
          const name = await style("table", `<style:table-properties table:align="left" style:width="${width}pt"/>`);
          await append(masters, `${paragraphOpen ? "</text:p>" : ""}<table:table table:name="Story${++serial}" table:style-name="${name}">`);
          for (const width of odtColumnWidths(part.row.map(cell => cell.width))) {
            const column = await style("table-column", `<style:table-column-properties style:column-width="${width}pt"/>`);
            await append(masters, `<table:table-column table:style-name="${column}"/>`);
          }
          tableOpen = true; paragraphOpen = false;
        }
        await append(masters, "<table:table-row>");
        for (const cell of part.row) { await append(masters, "<table:table-cell>"); await story(cell.parts); await append(masters, "</table:table-cell>"); }
        await append(masters, "</table:table-row>");
      }
    }
    if (textProperties) await append(masters, "</text:span>" + (characterStyle ? "</text:span>" : "") + (storyHref ? "</text:a>" : ""));
    await finishRuby();
    if (tableOpen) await append(masters, "</table:table>");
    if (paragraphOpen) await append(masters, "</text:p>");
    else if (!parts.length) await append(masters, "<text:p/>");
  };
  const lists: {id: number; number: number; item: "list-item" | "list-header"}[] = [];
  const previousLists = new IntegerTable(storage);
  const listDefinitions = new RetainedSpans(storage, signal);
  const definitions: SofficeSnapshot[] = [];
  let listStyle = "";
  const closeLists = async (depth: number) => {
    while (lists.length > depth) await append(body, `</text:${lists.pop()!.item}></text:list>`);
    if (!lists.length && listStyle) {
      // All nested lists use one rule so unvisited ancestors retain their starts.
      await append(styles, `<text:list-style style:name="${listStyle}">`);
      for (const definition of definitions) await styles.add(definition);
      await append(styles, "</text:list-style>");
      definitions.length = 0;
      listStyle = "";
    }
  };
  const openList = async (list: NonNullable<Awaited<ReturnType<RetainedOfficeBlocks["docxList"]>>>, run: (Pick<DocxStoryStyle, "bold" | "italic" | "color" | "fontFamily" | "sourceFontFamily"> & {size?: number | undefined}) | undefined, tabs: DocxTabStop[]) => {
    const bullet = list.format === "bullet";
    await closeLists(list.level + 1);
    if (lists.some(active => active.id !== list.id)) await closeLists(0);
    const counterKey = BigInt((list.id * 9 + list.level) * 2 + 1);
    const previousNumber = await previousLists.get(counterKey);
    await previousLists.set(counterKey, BigInt(list.number));
    const active = lists.length === list.level + 1 ? lists.at(-1) : undefined;
    if (!active || active.item === "list-header") {
      // List levels resolve named character styles, unlike ordinary inline spans.
      const markerStyle = `S${++serial}`;
      // Numeric labels inherit uniform item formatting unless the level overrides it.
      const bold = bullet ? Boolean(run?.bold) : list.bold;
      const italic = bullet ? Boolean(run?.italic) : list.italic;
      await append(labelStyles, `<style:style style:name="${markerStyle}" style:family="text"><style:text-properties${bold === undefined ? "" : ` fo:font-weight="${bold ? "bold" : "normal"}"`}${italic === undefined ? "" : ` fo:font-style="${italic ? "italic" : "normal"}"`}${list.size === undefined ? "" : ` fo:font-size="${list.size}pt"`}${run?.color ? ` fo:color="#${run.color}"` : ""}${list.fontFamily ? ` fo:font-family="${escape(list.fontFamily)}"` : bullet && run?.fontFamily ? ` fo:font-family="${escape(run.sourceFontFamily ?? (run.fontFamily === "Helvetica" ? "Liberation Sans" : run.fontFamily === "Times-Roman" ? "Liberation Serif" : run.fontFamily === "Courier" ? "Liberation Mono" : run.fontFamily))}"` : ""}/></style:style>`);
      const formats: Record<string, string> = {decimal: "1", upperRoman: "I", lowerRoman: "i", upperLetter: "A", lowerLetter: "a"};
      let first = -1, last = -1, template = "";
      for (let index = 0; index < list.template.length; index++) {
        const digit = list.template[index + 1];
        if (list.template[index] === "%" && digit && digit >= "1" && digit <= "9") {
          if (first < 0) first = index;
          last = index;
          // ODF closes each number token with %, retaining all surrounding text.
          template += `%${digit}%`;
          index++;
        } else template += list.template[index];
      }
      const prefix = first < 0 ? list.template : list.template.slice(0, first), suffix = last < 0 ? "" : list.template.slice(last + 2);
      const displayed = first < 0 ? 1 : Math.max(1, Number(list.template[last + 1]) - Number(list.template[first + 1]) + 1);
      const indent = list.indent ?? {left: 0, firstLine: 0};
      const tab = tabs.find(stop => stop.alignment === "left" && stop.position >= indent.left)?.position ?? indent.left;
      for (let level = Math.min(lists.length, list.level) + 1; level <= list.level + 1; level++) {
        // Replace the provisional rule when its implicit ancestor first appears.
        if (!definitions[level - 1] || active?.item === "list-header") {
          const format = list.levelFormats[level - 1]!;
          const tag = bullet ? "text:list-level-style-bullet" : "text:list-level-style-number";
          const properties = bullet ? `text:bullet-char="${escape(list.template)}"` : `style:num-format="${formats[format] ?? "1"}" style:num-prefix="${escape(prefix)}" style:num-suffix="${escape(suffix)}" loext:num-list-format="${escape(template)}"${level === list.level + 1 && list.isLegal ? ' loext:is-legal="true"' : ""}${format.endsWith("Letter") ? ' style:num-letter-sync="true"' : ""} text:display-levels="${Math.min(level, displayed)}" text:start-value="${list.initialStarts[level - 1]}"`;
          const first = listDefinitions.count;
          await append(listDefinitions, `<${tag} text:level="${level}" text:style-name="${markerStyle}" ${properties}><style:list-level-properties text:list-level-position-and-space-mode="label-alignment" fo:text-align="${list.alignment === "center" ? "center" : list.alignment === "right" || list.alignment === "end" ? "right" : "left"}"><style:list-level-label-alignment text:label-followed-by="${list.suffix === "\t" ? "listtab" : list.suffix === " " ? "space" : "nothing"}" text:list-tab-stop-position="${tab}pt" fo:margin-left="${indent.left}pt" fo:text-indent="${indent.firstLine}pt"/></style:list-level-properties></${tag}>`);
          definitions[level - 1] = await listDefinitions.finish(first);
        }
      }
    }
    if (active) {
      await append(body, `</text:${active.item}><text:list-item${!bullet && list.number !== active.number + 1 ? ` text:start-value="${list.number}"` : ""}>`);
      active.number = list.number; active.item = "list-item";
      return;
    }
    while (lists.length <= list.level) {
      const level = lists.length + 1, name = `List${++serial}`, key = BigInt((list.id * 9 + level - 1) * 2);
      listStyle ||= name;
      const previous = await previousLists.get(key);
      await previousLists.set(key, BigInt(serial));
      const item = level === list.level + 1 ? "list-item" : "list-header";
      await append(body, `<text:list xml:id="${name}" text:style-name="${listStyle}"${bullet || previous === undefined ? "" : ` text:continue-list="List${previous}"`}><text:${item}${!bullet && item === "list-item" && (previousNumber === undefined || BigInt(list.number) !== previousNumber + 1n) ? ` text:start-value="${list.number}"` : ""}>`);
      lists.push({id: list.id, number: item === "list-item" ? list.number : list.initialStarts[level - 1]!, item});
    }
  };
  let bodyBlock = 0;
  let breakBefore: "page" | "column" | undefined;
  let bodyStarted = false, pendingMaster = "", activeMaster = "", pageLayout = 0, columnSection = false;
  let pageNumber = "";
  let previousPage: DocxPageSize | undefined;
  let pageNumberFormat = "decimal";
  let contentEnd = -1, contentTitleEnd = -1, contentStyles = false;
  let alphabeticalEnd = -1, alphabeticalStyles = false;
  let bibliographyEnd = -1, bibliographyStyles = false;
  let illustrationEnd = -1, illustrationStyles = false;
  for (let block = 0; block < snapshot.count; block++) {
    bodyBlock = block;
    signal.throwIfAborted();
    if (await document.endnoteSeparator(snapshot, block) !== undefined) continue;
    // Carry section offsets across break markers to their first rendered block.
    const pageNumberStart = await document.pageNumberStartAt(snapshot, block);
    if (pageNumberStart !== undefined) pageNumber = ` style:page-number="${pageNumberStart}"`;
    const page = await document.pageSizeAt(snapshot, block);
    const stories = document.stories;
    const margins = page.margins ??= stories?.margins ?? {top: 72, bottom: 72, left: 72, right: 72, header: 36, footer: 36};
    if (block === 0 && stories?.columnGap !== undefined && (stories.columnCount ?? 1) > 1) {
      const properties = odtColumnProperties(stories);
      const name = await style("section", properties);
      await append(body, `<text:section text:name="BodyColumns" text:style-name="${name}">`);
      columnSection = true;
    }
    const nextPageNumberFormat = await document.pageNumberFormatAt(snapshot, block) ?? pageNumberFormat;
    page.orientation ??= "portrait";
    const pageBreak = await document.pageBreak(snapshot, block);
    const sectionBreak = document.writerPageGeometry === true && previousPage !== undefined && previousPage.sectionIndex !== page.sectionIndex &&
      page.sectionType === undefined && pageBreak === "before";
    const newLayout = !previousPage || !sameDocxPageSize(previousPage, page) || previousPage.orientation !== page.orientation || nextPageNumberFormat !== pageNumberFormat ||
      previousPage.lineGrid?.pitch !== page.lineGrid?.pitch || previousPage.lineGrid?.lines !== page.lineGrid?.lines ||
      previousPage.lineGrid?.character?.width !== page.lineGrid?.character?.width || previousPage.lineGrid?.character?.snap !== page.lineGrid?.character?.snap;
    if (newLayout || sectionBreak) {
      pageNumberFormat = nextPageNumberFormat;
      // Replace Writer's built-in default so deleting the first block keeps its layout.
      activeMaster = pendingMaster = previousPage ? `Page${block}` : "Standard";
      if (sectionBreak && bodyStarted && !pageNumber) pageNumber = ' style:page-number="auto"';
      previousPage = page;
      if (newLayout) {
        pageLayout = block;
        // Writer imports the gutter separately and subtracts it from this augmented margin.
        const gutter = stories?.gutter ?? 0;
        // The page writing mode encodes the binding side, independently of text direction.
        const rightGutter = !gutterAtTop && stories?.rtlGutter;
        const grid = page.lineGrid;
        hasLineGrid ||= Boolean(grid);
        // Keep the imported effective count: a 24pt DOCX grid fits 26 lines, not 27.
        const gridProperties = grid ? ` style:layout-grid-mode="${grid.character ? "both" : "line"}"${grid.character ? ` style:layout-grid-base-width="${grid.character.width}pt" style:layout-grid-snap-to="${grid.character.snap}"` : ""} style:layout-grid-lines="${grid.lines}" style:layout-grid-base-height="${grid.pitch}pt" style:layout-grid-ruby-height="0pt" style:layout-grid-display="false" style:layout-grid-print="false"` : "";
        // Keep letter-sync before num-format: Writer merges these in import order.
        await append(styles, `<style:page-layout style:name="Layout${block}"${stories?.mirrorMargins ? ' style:page-usage="mirrored"' : ""}><style:page-layout-properties${pageNumberFormat === "lowerLetter" || pageNumberFormat === "upperLetter" ? ' style:num-letter-sync="true"' : ""} style:num-format="${["1", "i", "I", "a", "A"][docxPageNumberFormats.indexOf(pageNumberFormat)]}" fo:page-width="${page.width}pt" fo:page-height="${page.height}pt" style:print-orientation="${page.orientation}" fo:margin-top="${(stories?.header.length ? margins.header : margins.top) + (gutterAtTop ? gutter : 0)}pt" fo:margin-bottom="${stories?.footer.length ? margins.footer : margins.bottom}pt" fo:margin-left="${margins.left + (gutterAtTop || rightGutter ? 0 : gutter)}pt" fo:margin-right="${margins.right + (rightGutter ? gutter : 0)}pt"${gutter ? ` loext:margin-gutter="${gutter}pt"` : ""}${rightGutter ? ' style:writing-mode="lr-tb"' : ""}${gridProperties}/>`);
        if (stories?.header.length) await append(styles, `<style:header-style><style:header-footer-properties fo:min-height="${Math.max(0, margins.top - margins.header)}pt"/></style:header-style>`);
        if (stories?.footer.length) {
          // DOCX reserves the body-to-footer region, with at least 1mm of footer
          // content. Dynamic spacing lets longer footers consume the gap above it.
          const minimumFooterHeight = 72 / 25.4;
          const height = Math.max(minimumFooterHeight, margins.bottom - margins.footer);
          await append(styles, `<style:footer-style><style:header-footer-properties fo:min-height="${height}pt" fo:margin-top="${height - minimumFooterHeight}pt" style:dynamic-spacing="true"/></style:footer-style>`);
        }
        await append(styles, "</style:page-layout>");
      }
      await append(masters, `<style:master-page style:name="${pendingMaster}" style:page-layout-name="Layout${pageLayout}">`);
      if (stories) {
        const variants = [["", stories], ["-left", stories.even], ["-first", stories.titlePage ? stories.first : undefined]] as const;
        // ODT shares footer enablement across variants. An empty first-page
        // wrapper would switch off the authored footer on every page.
        const footerPresent = variants.some(([, selected]) => selected?.footerPresent || selected?.footer.length);
        for (const kind of ["header", "footer"] as const) for (const [suffix, selected] of variants) {
          if (!selected) continue;
          if (kind === "footer" ? footerPresent : selected.headerPresent || selected.header.length) {
            hasStories = true;
            await append(masters, `<style:${kind}${suffix}>`);
            // Story parts are already page-bounded; declare their counters before
            // paragraphs, including fields retained inside story table cells.
            const names = new Set(storySequences(selected[kind]));
            if (names.size) {
              await append(masters, "<text:sequence-decls>");
              for (const name of names) {
                await declareSequence(name);
                await append(masters, `<text:sequence-decl text:display-outline-level="0" text:name="${escape(name)}"/>`);
              }
              await append(masters, "</text:sequence-decls>");
            }
            await story(selected[kind]); await append(masters, `</style:${kind}${suffix}>`);
          } else await append(masters, `<style:${kind}${suffix} style:display="false"/>`);
        }
      }
      await append(masters, "</style:master-page>");
    }
    // Writer applies an offset only with a master selection, even for an unchanged layout.
    if (pageNumberStart !== undefined) pendingMaster = activeMaster;
    const illustration = await document.illustrationIndexes?.get(BigInt(block * 3));
    if (illustration !== undefined) {
      await closeLists(0);
      illustrationEnd = Number(illustration);
      const position = Number(await document.illustrationIndexes!.get(BigInt(block * 3 + 1)));
      const size = Number(await document.illustrationIndexes!.get(BigInt(block * 3 + 2)));
      const category = new TextDecoder().decode(await storage.read(position, size));
      if (!illustrationStyles) {
        if (!contentStyles) await append(labelStyles, '<style:style style:name="Index_20_Link" style:family="text"/>');
        for (const name of ["Heading", "1"])
          await append(labelStyles, `<style:style style:name="Figure_20_Index_20_${name}" style:family="paragraph"/>`);
        illustrationStyles = true;
      }
      await append(body, `<text:illustration-index text:name="IllustrationIndex${block}" text:protected="true"><text:illustration-index-source text:caption-sequence-name="${escape(category)}" text:caption-sequence-format="text"><text:index-title-template text:style-name="Figure_20_Index_20_Heading"/>`);
      // Writer normalizes caption lists, including Table and no-page fields.
      await append(body, '<text:illustration-index-entry-template text:style-name="Figure_20_Index_20_1"><text:index-entry-link-start text:style-name="Index_20_Link"/><text:index-entry-text/><text:index-entry-tab-stop style:type="right" style:leader-char="."/><text:index-entry-page-number/><text:index-entry-link-end/></text:illustration-index-entry-template></text:illustration-index-source><text:index-body>');
    }
    const bibliography = await document.bibliographies?.get(BigInt(block));
    if (bibliography !== undefined) {
      await closeLists(0);
      bibliographyEnd = Number(bibliography);
      if (!bibliographyStyles) {
        for (const name of ["Heading", "1"])
          await append(labelStyles, `<style:style style:name="Bibliography_20_${name}" style:family="paragraph"/>`);
        bibliographyStyles = true;
      }
      await append(body, `<text:bibliography text:name="Bibliography${block}" text:protected="true"><text:bibliography-source><text:index-title-template text:style-name="Bibliography_20_Heading"/>`);
      // Writer imports default templates; the saved entry paragraphs stay untouched.
      for (const type of ["article", "book", "booklet", "conference", "custom1", "custom2", "custom3", "custom4", "custom5", "email", "inbook", "incollection", "inproceedings", "journal", "manual", "mastersthesis", "misc", "phdthesis", "proceedings", "techreport", "unpublished", "www"]) {
        await append(body, `<text:bibliography-entry-template text:bibliography-type="${type}" text:style-name="Bibliography_20_1"><text:index-entry-bibliography text:bibliography-data-field="identifier"/><text:index-entry-span>: </text:index-entry-span><text:index-entry-bibliography text:bibliography-data-field="author"/><text:index-entry-span>, </text:index-entry-span><text:index-entry-bibliography text:bibliography-data-field="title"/><text:index-entry-span>, </text:index-entry-span><text:index-entry-bibliography text:bibliography-data-field="year"/>`);
        if (type === "misc") await append(body, '<text:index-entry-span>, </text:index-entry-span><text:index-entry-bibliography text:bibliography-data-field="url"/>');
        await append(body, "</text:bibliography-entry-template>");
      }
      await append(body, "</text:bibliography-source><text:index-body>");
    }
    const alphabetical = await document.alphabeticalIndexes?.get(BigInt(block * 3));
    if (alphabetical !== undefined) {
      await closeLists(0);
      alphabeticalEnd = Number(alphabetical);
      const separators = await document.alphabeticalIndexes!.get(BigInt(block * 3 + 1)) === 1n;
      const runIn = await document.alphabeticalIndexes!.get(BigInt(block * 3 + 2)) === 1n;
      if (!alphabeticalStyles) {
        for (const name of ["Heading", "Separator", "1", "2", "3"])
          await append(labelStyles, `<style:style style:name="Index_20_${name}" style:family="paragraph"/>`);
        alphabeticalStyles = true;
      }
      await append(body, `<text:alphabetical-index text:name="AlphabeticalIndex${block}" text:protected="true"><text:alphabetical-index-source text:ignore-case="true"${separators ? ' text:alphabetical-separators="true"' : ""} text:combine-entries="false" text:combine-entries-with-pp="false"${runIn ? ' text:comma-separated="true"' : ""} fo:language="zxx" fo:country=""><text:index-title-template text:style-name="Index_20_Heading"/><text:alphabetical-index-entry-template text:outline-level="separator" text:style-name="Index_20_Separator"><text:index-entry-text/></text:alphabetical-index-entry-template>`);
      for (let depth = 1; depth <= 3; depth++)
        await append(body, `<text:alphabetical-index-entry-template text:outline-level="${depth}" text:style-name="Index_20_${depth}"><text:index-entry-text/><text:index-entry-tab-stop style:type="right" style:leader-char="."/><text:index-entry-page-number/></text:alphabetical-index-entry-template>`);
      await append(body, "</text:alphabetical-index-source><text:index-body>");
    }
    const indexEnd = await document.tablesOfContents?.get(BigInt(block * 4));
    if (indexEnd !== undefined) {
      await closeLists(0);
      contentEnd = Number(indexEnd);
      contentTitleEnd = Number(await document.tablesOfContents!.get(BigInt(block * 4 + 1)));
      const level = Number(await document.tablesOfContents!.get(BigInt(block * 4 + 2)));
      const marks = await document.tablesOfContents!.get(BigInt(block * 4 + 3)) === 1n;
      if (!contentStyles) {
        await append(labelStyles, '<style:style style:name="Contents_20_Heading" style:family="paragraph"/>');
        if (!illustrationStyles) await append(labelStyles, '<style:style style:name="Index_20_Link" style:family="text"/>');
        for (let depth = 1; depth <= 10; depth++)
          await append(labelStyles, `<style:style style:name="Contents_20_${depth}" style:family="paragraph"/>`);
        contentStyles = true;
      }
      await append(body, `<text:table-of-content text:name="TableOfContents${block}" text:protected="true"><text:table-of-content-source text:outline-level="${level}"${marks ? "" : ' text:use-index-marks="false"'}><text:index-title-template text:style-name="Contents_20_Heading">`);
      for (let title = block; title < contentTitleEnd; title++) {
        const decoder = new TextDecoder();
        for await (const bytes of document.streamBlock(snapshot, title))
          await append(body, escape(decoder.decode(bytes, {stream: true})));
        await append(body, escape(decoder.decode()));
      }
      await append(body, "</text:index-title-template>");
      // Writer imports linked templates at all ten levels, even without TOC \h.
      for (let depth = 1; depth <= 10; depth++)
        await append(body, `<text:table-of-content-entry-template text:outline-level="${depth}" text:style-name="Contents_20_${depth}"><text:index-entry-link-start text:style-name="Index_20_Link"/><text:index-entry-chapter/><text:index-entry-text/><text:index-entry-tab-stop style:type="right" style:leader-char="."/><text:index-entry-page-number/><text:index-entry-link-end/></text:table-of-content-entry-template>`);
      await append(body, "</text:table-of-content-source><text:index-body>");
      if (contentTitleEnd > block) await append(body, `<text:index-title text:name="TableOfContentsTitle${block}">`);
    }
    if (pageBreak) {
      // The DOCX reader collapses hard breaks within each paragraph. Leading
      // markers and consecutive markers from separate paragraphs keep their blank line.
      if (pageBreak !== "before" && (breakBefore || !bodyStarted)) {
        await closeLists(0);
        const name = await style("paragraph", `<style:paragraph-properties${pageNumber}${breakBefore ? ` fo:break-before="${breakBefore}"` : ""}/>`, pendingMaster);
        await append(body, `<text:p text:style-name="${name}"/>`);
        bodyStarted = true; pendingMaster = ""; pageNumber = "";
      }
      if (!sectionBreak) breakBefore = pageBreak === "column" ? "column" : "page";
      await yieldTurn(signal);
      continue;
    }
    const image = await document.image(snapshot, block), table = await document.table(snapshot, block);
    const list = await document.docxList(snapshot, block);
    if (list && !image && !table) {
      const iterator = document.styles(snapshot, block)[Symbol.asyncIterator]();
      const marker = await iterator.next();
      await iterator.return?.();
      await openList(list, marker.done ? undefined : marker.value, await document.tabStops(snapshot, block));
    }
    else await closeLists(0);
    if (table) {
      hasTables = true;
      const columns = table.columnWidths ? odtColumnWidths(table.columnWidths) : table.columnWidths;
      const width = table.columnWidths?.reduce((total, width) => total + width, 0);
      const leftBorder = resolveDocxTableBorder(table.borders?.left, table.rows ? (await table.cellBorders?.(0, 0))?.left : undefined);
      const left = table.alignment === "left" ? table.indent : (leftBorder?.width ?? 0) / 2;
      const tableStyle = await style("table", `<style:table-properties${table.background ? ` fo:background-color="#${table.background}"` : ""}${pageNumber} table:align="${table.alignment ?? "left"}"${table.bidiVisual ? ' style:writing-mode="rl-tb"' : ""}${breakBefore ? ` fo:break-before="${breakBefore}"` : ""}${left ? ` fo:margin-left="${left}pt"` : ""} table:border-model="${table.cellBorderModel ?? "collapsing"}"${width === undefined ? "" : ` style:width="${width}pt"`}/>`, pendingMaster);
      await append(body, `<table:table table:name="Table${block}" table:style-name="${tableStyle}">`);
      for (let column = 0; column < table.columns; column++) {
        const width = columns?.[column];
        const name = await style("table-column", `<style:table-column-properties ${width === undefined ? 'style:rel-column-width="1*"' : `style:column-width="${width}pt"`}/>`);
        await append(body, `<table:table-column table:style-name="${name}"/>`);
      }
      for (let row = 0; row < table.rows; row++) {
        if (row === 0 && table.headerRows) await append(body, "<table:table-header-rows>");
        if (row === table.headerRows && row > 0) await append(body, "</table:table-header-rows>");
        const exact = await table.exactRowHeight?.(row), minimum = await table.minimumRowHeight?.(row);
        const height = exact ?? (minimum || undefined);
        const rowStyle = height === undefined ? undefined : await style("table-row", `<style:table-row-properties style:${exact === undefined ? "min-row-height" : "row-height"}="${height}pt"/>`);
        await append(body, `<table:table-row${rowStyle ? ` table:style-name="${rowStyle}"` : ""}>`);
        for (let column = 0, gridColumn = 0; column < await table.cells(row); column++) {
          const colSpan = await table.colSpan?.(row, column) ?? 1;
          const rowSpan = await table.rowSpan?.(row, column) ?? 1;
          if (rowSpan === 0) {
            for (let covered = 0; covered < colSpan; covered++) await append(body, "<table:covered-table-cell/>");
            gridColumn += colSpan;
            continue;
          }
          const cells = await table.cellBorders?.(row, column);
          let borders = "";
          for (const side of ["top", "right", "bottom", "left"] as const) {
            const edge = side === "top" ? row === 0 ? "top" : "insideH"
              : side === "bottom" ? row + 1 === table.rows ? "bottom" : "insideH"
              : side === "left" ? gridColumn === 0 ? "left" : "insideV"
              : gridColumn + colSpan === table.columns ? "right" : "insideV";
            const border = resolveDocxTableBorder(table.borders?.[edge], cells?.[side]);
            if (border === undefined) continue;
            const pattern = border && ({single: "solid", dotted: "dotted", dashed: "dashed", double: "double", inset: "inset", outset: "outset", groove: "groove", ridge: "ridge", dotDash: "dash-dot", dotDotDash: "dash-dot-dot", dashSmallGap: "fine-dashed"} as const)[border.style ?? "single"];
            borders += ` fo:border-${side}="${border ? `${border.width}pt ${pattern} #${border.color}` : "none"}"`;
          }
          gridColumn += colSpan;
          const margins = await table.vertical?.(row, column);
          const padding = margins ? `fo:padding-top="${margins.paddingTop ?? margins.top}pt" fo:padding-right="${margins.right ?? 0}pt" fo:padding-bottom="${margins.bottom}pt" fo:padding-left="${margins.left ?? 0}pt"` : 'fo:padding="0pt"';
          const direction = await table.direction?.(row, column);
          const writingMode = direction === "tbRl" ? ' style:writing-mode="tb-rl"' : direction === "btLr" ? ' loext:writing-mode="bt-lr"' : "";
          const fill = table.cellBackground ? await table.cellBackground(row, column) : await table.fill?.(row, column), name = await style("table-cell", `<style:table-cell-properties ${padding} style:vertical-align="${margins?.alignment === "center" ? "middle" : margins?.alignment ?? "top"}"${writingMode}${borders}${fill ? ` fo:background-color="#${fill}"` : ""}/>`);
          await append(body, `<table:table-cell table:style-name="${name}" office:value-type="string"${colSpan > 1 ? ` table:number-columns-spanned="${colSpan}"` : ""}${rowSpan > 1 ? ` table:number-rows-spanned="${rowSpan}"` : ""}>`);
          const iterator = table.images?.(row, column)[Symbol.asyncIterator]();
          const pictures = iterator ? {iterator, next: await iterator.next(), offset: 0, paragraph: 0} : undefined;
          try {
            let firstParagraph = true;
            for await (const paragraph of table.sourceParagraphs!(row, column)) {
              if (paragraph.list) await openList(paragraph.list, paragraph.list.markerStyle, paragraph.tabStops ?? []);
              else await closeLists(0);
              const alignment = paragraph.alignment === "both" ? "justify" : paragraph.alignment === "right" ? "end" : paragraph.alignment === "left" ? "start" : paragraph.alignment;
              const line = paragraph.lineSpacing;
              const name = await style("paragraph", `<style:paragraph-properties fo:text-align="${alignment}" style:writing-mode="${paragraph.direction === "rtl" ? "rl-tb" : "lr-tb"}" fo:margin-left="${paragraph.leftIndent ?? 0}pt" fo:text-indent="${paragraph.firstLineIndent ?? 0}pt" fo:margin-right="${paragraph.rightIndent ?? 0}pt"` +
                (paragraph.before !== undefined ? ` fo:margin-top="${paragraph.before}pt"` : "") +
                (paragraph.after !== undefined ? ` fo:margin-bottom="${paragraph.after}pt"` : "") +
                (line ? line.rule === "atLeast" ? ` style:line-height-at-least="${line.line / 20}pt"` : ` fo:line-height="${line.rule === "exact" ? `${line.line / 20}pt` : `${line.line / 240 * 100}%`}"` : "") + "/>" +
                (paragraph.size || paragraph.sourceFontFamily ? `<style:text-properties${paragraph.size ? ` fo:font-size="${paragraph.size}pt"` : ""}${paragraph.sourceFontFamily ? ` fo:font-family="${escape(paragraph.sourceFontFamily)}"` : ""}/>` : ""));
              await append(body, `<text:p text:style-name="${name}">`);
              firstParagraph = false;
              await styledText(body, paragraph.text, paragraph.styles, paragraph.notes, 0, pictures, paragraph.bookmarks, true);
              if (pictures) pictures.paragraph++;
              await append(body, "</text:p>");
            }
            if (firstParagraph) {
              await append(body, "<text:p>");
              await styledText(body, table.streamCell(row, column), table.styles!(row, column), [], 0, pictures, undefined, true);
              await append(body, "</text:p>");
            }
          } finally { await iterator?.return?.(); }
          await closeLists(0);
          await append(body, "</table:table-cell>");
          for (let covered = 1; covered < colSpan; covered++) await append(body, "<table:covered-table-cell/>");
        }
        await append(body, "</table:table-row>");
      }
      if (table.headerRows === table.rows && table.rows) await append(body, "</table:table-header-rows>");
      await append(body, "</table:table>");
    } else {
      const alignment = await document.alignment(snapshot, block), indent = list?.indent ?? await document.indent(snapshot, block), spacing = await document.paragraphSpacing(snapshot, block);
      const fill = await document.paragraphFill(snapshot, block), line = await document.lineSpacing(snapshot, block);
      const border = await document.bottomBorder(snapshot, block);
      const widows = await document.widowControl(snapshot, block) ? 2 : 0;
      const parent = spacing.context ? `Paragraph${spacing.context.style}` : "";
      for (let id = spacing.context?.style; id !== undefined && !await paragraphStyles.get(id);) {
        await paragraphStyles.set(id, 1n);
        const definition = await document.paragraphStyleDefinitions?.get(id);
        await append(labelStyles, `<style:style style:name="Paragraph${id}" style:family="paragraph"`);
        if (!definition) {await append(labelStyles, "/>"); break;}
        const bytes = await storage.read(Number(definition), 24), view = new DataView(bytes.buffer, bytes.byteOffset, 24);
        const inherited = view.getFloat64(16);
        await append(labelStyles, `${inherited ? ` style:parent-style-name="Paragraph${inherited}"` : ""} style:display-name="`);
        const decoder = new TextDecoder();
        for await (const chunk of read({position: view.getFloat64(0), size: view.getFloat64(8)}))
          await append(labelStyles, escape(decoder.decode(chunk, {stream: true})));
        await append(labelStyles, `${escape(decoder.decode())}"/>`);
        id = inherited ? BigInt(inherited) : undefined;
      }
      const textAlignment = await document.textAlignment(snapshot, block);
      const justified = alignment === "both" || alignment === "distribute";
      // Writer imports body auto spacing via rounded hundredths of a millimetre
      // (127/72 per twip), then truncates its ratio to the converted single line (423).
      const hangingPunctuation = await document.hangingPunctuation(snapshot, block);
      const properties = `${pageNumber} fo:text-align="${justified ? "justify" : alignment ?? "left"}" style:writing-mode="${await document.direction(snapshot, block) === "rtl" ? "rl-tb" : "lr-tb"}"` +
        (textAlignment ? ` style:vertical-align="${textAlignment === "center" ? "middle" : textAlignment}"` : "") +
        (justified ? ' style:justify-single-word="false"' : "") + (alignment === "distribute" ? ' fo:text-align-last="justify"' : "") +
        (indent ? ` fo:margin-left="${indent.left}pt" fo:margin-right="${indent.right ?? 0}pt" fo:text-indent="${indent.firstLine}pt"` : "") +
        (spacing.context ? ` style:contextual-spacing="${spacing.context.enabled}"` : "") +
        (spacing.before !== undefined ? ` fo:margin-top="${spacing.before}pt"` : "") + (spacing.after !== undefined ? ` fo:margin-bottom="${spacing.after}pt"` : "") +
        (border ? ` fo:border-bottom="${border.width}pt solid #${border.color}" fo:padding-bottom="${border.space}pt"` : "") +
        (fill ? ` fo:background-color="#${fill}"` : "") + (line ? line.rule === "atLeast" ? ` style:line-height-at-least="${line.line / 20}pt"` : ` fo:line-height="${line.rule === "exact" ? `${line.line / 20}pt` : `${Math.trunc(Math.round(line.line * 127 / 72) * 100 / 423)}%`}"` : "") +
        (await document.keepNext(snapshot, block) ? ' fo:keep-with-next="always"' : "") + (await document.keepLines(snapshot, block) ? ' fo:keep-together="always"' : "") +
        ` style:snap-to-layout-grid="${await document.snapToGrid(snapshot, block)}"` +
        (hangingPunctuation === undefined ? "" : ` style:punctuation-wrap="${hangingPunctuation ? "hanging" : "simple"}"`) +
        ` fo:widows="${widows}" fo:orphans="${widows}"` +
        (breakBefore ? ` fo:break-before="${breakBefore}"` : "");
      const tabs = (await document.tabStops(snapshot, block)).map(stop => {
        const leader = stop.leader === "dot" ? "." : stop.leader === "hyphen" ? "-" : stop.leader === "middleDot" ? "·" : stop.leader === "underscore" ? "_" : "";
        return `<style:tab-stop style:position="${stop.position}pt"${stop.alignment === "decimal" ? ' style:type="char" style:char="."' : ` style:type="${stop.alignment}"`}${leader ? ` style:leader-style="solid" style:leader-text="${leader}"` : ""}/>`;
      }).join("");
      const cap = await document.dropCap(snapshot, block);
      // Writer converts retained points through twips to hundredths of a millimetre before ODF
      // exports inches to four decimal places.
      const dropCap = cap ? `<style:drop-cap style:lines="${cap.lines}"${cap.length === 1 ? "" : ` style:length="${cap.length}"`}${cap.distance ? ` style:distance="${(Math.round(cap.distance * 20 * 127 / 72) / 2540).toFixed(4)}in"` : ""}/>` : "";
      const paragraphStyle = await style("paragraph", `<style:paragraph-properties ${properties}><style:tab-stops>${tabs}</style:tab-stops>${dropCap}</style:paragraph-properties><style:text-properties fo:hyphenate="${await document.autoHyphenation(snapshot, block)}"/>`, pendingMaster, parent);
      const outline = await document.outline(snapshot, block), tag = outline ? "text:h" : "text:p";
      await append(body, `<${tag} text:style-name="${paragraphStyle}"${outline ? ` text:outline-level="${outline.level}"` : ""}>`);
      if (image) await picture(body, image);
      else await styledText(body, document.streamBlock(snapshot, block), document.styles(snapshot, block), await document.footnotes(snapshot, block), list?.prefixBytes, undefined, document.bookmarkRanges?.(snapshot, block), true);
      await append(body, `</${tag}>`);
    }
    if (block + 1 === illustrationEnd) {
      await closeLists(0);
      await append(body, "</text:index-body></text:illustration-index>");
    }
    if (block + 1 === bibliographyEnd) {
      await closeLists(0);
      await append(body, "</text:index-body></text:bibliography>");
    }
    if (block + 1 === alphabeticalEnd) {
      await closeLists(0);
      await append(body, "</text:index-body></text:alphabetical-index>");
    }
    if (block + 1 === contentTitleEnd) {
      await closeLists(0);
      await append(body, "</text:index-title>");
    }
    if (block + 1 === contentEnd) {
      await closeLists(0);
      await append(body, "</text:index-body></text:table-of-content>");
    }
    breakBefore = undefined; bodyStarted = true; pendingMaster = ""; pageNumber = "";
    await yieldTurn(signal);
  }
  await closeLists(0);
  if (breakBefore) {
    const name = await style("paragraph", `<style:paragraph-properties${pageNumber} fo:break-before="${breakBefore}"/>`, pendingMaster);
    await append(body, `<text:p text:style-name="${name}"/>`);
  }
  if (columnSection) await append(body, "</text:section>");
  const bodySpan = await body.finish(), masterSpan = await masters.finish(), styleSpan = await styles.finish(), labelStyleSpan = await labelStyles.finish();
  const missing = await missingVariables.finish();
  const declared = document.docxVariables ? await retainDocxVariables(document.docxVariables, storage, signal, userNames) : undefined;
  const codec = createZipCodec(undefined, {utcDates: true});
  const limits = {maxArchiveBytes: Infinity, maxEntryBytes: Infinity, maxTotalBytes: Infinity, maxMembers: Infinity, maxPathBytes: Infinity, maxDepth: Infinity, maxPaxBytes: Infinity, maxTextBytes: Infinity, chunkSize: 16384};
  const writer = codec.createStagedWriter(storage, limits, signal);
  const attributes = {modified: new Date("1980-01-01T00:00:00Z"), mode: 0o100644, directory: false, symlink: false, compression: "store" as const};
  const mimetype = await codec.makeZipEntry("mimetype", encoder.encode(mime), attributes, limits, signal);
  mimetype.localExtra = new Uint8Array(); mimetype.centralExtra = new Uint8Array();
  await writer.add(mimetype);
  await writer.addSource("content.xml", (async function* () {
    yield encoder.encode(`<?xml version="1.0" encoding="UTF-8"?><office:document-content ${namespaces} office:version="1.3"><office:automatic-styles>`);
    yield* read(styleSpan);
    if (dataStyles.has("N0")) yield encoder.encode('<number:number-style style:name="N0"><number:number number:min-integer-digits="1"/></number:number-style>');
    if (dataStyles.has("N99")) yield encoder.encode('<number:boolean-style style:name="N99"><number:boolean/></number:boolean-style>');
    yield encoder.encode("</office:automatic-styles><office:body><office:text>");
    if (declared?.size || missing.size) {
      yield encoder.encode("<text:user-field-decls>");
      yield* read(missing);
      if (declared) yield* read(declared);
      yield encoder.encode("</text:user-field-decls>");
    }
    const assignments = await variableDeclarations.finish();
    if (assignments.size) {
      yield encoder.encode("<text:variable-decls>"); yield* read(assignments); yield encoder.encode("</text:variable-decls>");
    }
    const declarations = await sequenceDeclarations.finish();
    if (declarations.size) {
      yield encoder.encode("<text:sequence-decls>"); yield* read(declarations); yield encoder.encode("</text:sequence-decls>");
    }
    yield* read(bodySpan);
    yield encoder.encode("</office:text></office:body></office:document-content>");
  })(), attributes);
  await writer.addSource("styles.xml", (async function* () {
    yield encoder.encode(`<?xml version="1.0" encoding="UTF-8"?><office:document-styles ${namespaces} office:version="1.3"><office:styles><style:default-style style:family="paragraph">${document.defaultTabStop === undefined ? "" : `<style:paragraph-properties style:tab-stop-distance="${document.defaultTabStop}pt"/>`}<style:text-properties${document.defaultFont?.fontFamilyAsian ? ` style:font-family-asian="${escape(document.defaultFont.fontFamilyAsian)}"` : ""} fo:font-family="${escape(document.defaultFont?.sourceFontFamily ?? "Liberation Sans")}" fo:font-size="${document.defaultFont?.size ?? 11}pt"/></style:default-style><style:style style:name="Hyperlink" style:family="text"/><style:style style:name="Graphics" style:family="graphic"/>`);
    for (const preset of pictureDashes) {
      signal.throwIfAborted();
      const [length, dots, distance] = docxPictureDashes[preset];
      yield encoder.encode(`<draw:stroke-dash draw:name="PictureDash_${preset}" draw:style="rect" draw:dots1="1" draw:dots1-length="${length}%"${dots ? ` draw:dots2="${dots}" draw:dots2-length="100%"` : ""} draw:distance="${distance}%"/>`);
    }
    yield* read(labelStyleSpan);
    const definitions = document.characterStyleDefinitions;
    const emittedCharacterStyles = new IntegerTable(storage);
    for (let offset = 0; definitions && offset < definitions.size; offset += 154) {
      await yieldTurn(signal);
      const bytes = await storage.read(definitions.position + offset, 154), view = new DataView(bytes.buffer, bytes.byteOffset, 154);
      const combine = bytes[136]!;
      const brackets = docxCombineBrackets[Object.keys(docxCombineBrackets)[bytes[137]! - 1] ?? "none"];
      const borderKey = view.getBigUint64(126), border = unpackRunBorder(borderKey);
      const sizeCs = view.getUint16(134) / 2;
      const languagePosition = view.getFloat64(102);
      const languageAsianPosition = view.getFloat64(138);
      const languageComplexPosition = view.getFloat64(146);
      const languageAsian = languageAsianPosition ? new TextDecoder().decode(await storage.read(languageAsianPosition, (await storage.read(languageAsianPosition - 1, 1))[0]!)) : undefined;
      const languageComplex = languageComplexPosition ? new TextDecoder().decode(await storage.read(languageComplexPosition, (await storage.read(languageComplexPosition - 1, 1))[0]!)) : undefined;
      const language = languagePosition ? new TextDecoder().decode(await storage.read(languagePosition, (await storage.read(languagePosition - 1, 1))[0]!)) : undefined;
      const strike = bytes[101]!;
      const outline = bytes[95]! >> 4 & 3;
      const emboss = bytes[87]! >> 4 & 3;
      const emphasis = (bytes[96]! >> 2 & 7) - 1;
      const verticalAlign = bytes[96]! & 3;
      const rotation = bytes[96]! >> 5 & 3;
      const caps = bytes[95]! >> 6 & 3;
      const shading = view.getUint32(97);
      const hidden = bytes[95]! & 3, smallCaps = bytes[95]! >> 2 & 3;
      const scale = view.getUint16(93);
      const spacing = bytes[92] ? view.getInt32(88) : undefined;
      const imprint = bytes[87]! >> 6 & 3;
      const underlineColor = view.getUint32(67);
      const underline = bytes[64]! - 1, bold = bytes[65]! & 3, boldCs = bytes[65]! >> 2 & 3, italic = bytes[66]! & 3, italicCs = bytes[66]! >> 2 & 3, kerning = bytes[87]! & 3, shadow = bytes[87]! >> 2 & 3;
      const id = view.getFloat64(0), parent = view.getFloat64(24), color = view.getFloat64(32), size = view.getFloat64(40) / 2;
      // Body and stories index the same source catalog, including shared parents.
      if (await emittedCharacterStyles.get(BigInt(id))) continue;
      await emittedCharacterStyles.set(BigInt(id), 1n);
      yield encoder.encode(`<style:style style:name="C${id}" style:family="text"${parent ? ` style:parent-style-name="C${parent}"` : ""} style:display-name="`);
      const decoder = new TextDecoder();
      for await (const chunk of read({position: view.getFloat64(8), size: view.getFloat64(16)})) yield encoder.encode(escape(decoder.decode(chunk, {stream: true})));
      const font = view.getFloat64(56) ? new TextDecoder().decode(await storage.read(view.getFloat64(48), view.getFloat64(56))) : "";
      const asianFont = view.getFloat64(79) ? new TextDecoder().decode(await storage.read(view.getFloat64(71), view.getFloat64(79))) : "";
      const complexFont = view.getFloat64(118) ? new TextDecoder().decode(await storage.read(view.getFloat64(110), view.getFloat64(118))) : "";
      const properties = (combine ? ` style:text-combine="${combine === 2 ? "lines" : "none"}"` : "") +
        (brackets ? ` style:text-combine-start-char="${escape(brackets[0]!)}" style:text-combine-end-char="${escape(brackets[1]!)}"` : "") + (italicCs ? ` style:font-style-complex="${italicCs === 2 ? "italic" : "normal"}"` : "") + (sizeCs ? ` style:font-size-complex="${sizeCs}pt"` : "") + (emphasis >= 0 ? ` style:text-emphasize="${["none", "dot above", "circle above", "accent above", "dot below"][emphasis]}"` : "") + (border ? odtRunBorder(border) : borderKey === noRunBorder ? ' loext:border="none" loext:padding="0pt"' : "") + odtLanguage(language) + odtLanguage(languageAsian, "-asian") + odtLanguage(languageComplex, "-complex") + (emboss || imprint ? ` style:font-relief="${imprint === 2 ? "engraved" : emboss === 2 ? "embossed" : "none"}"` : "") + (shadow ? ` fo:text-shadow="${shadow === 2 ? "1pt 1pt" : "none"}"` : "") + (rotation ? ` style:text-rotation-angle="${rotation === 2 ? 90 : 0}" style:text-rotation-scale="line-height"` : "") + (outline ? ` style:text-outline="${outline === 2 ? "true" : "false"}"` : "") + (strike ? ` style:text-line-through-style="${strike > 1 ? "solid" : "none"}" style:text-line-through-type="${strike === 3 ? "double" : strike === 2 ? "single" : "none"}"` : "") + (caps ? ` fo:text-transform="${caps === 2 ? "uppercase" : "none"}"` : "") + (shading ? ` fo:background-color="${shading === 1 ? "transparent" : `#${(shading - 2).toString(16).padStart(6, "0")}`}"` : "") + (verticalAlign ? ` style:text-position="${verticalAlign === 3 ? "0% 100%" : `${verticalAlign === 1 ? "super" : "sub"} 58%`}"` : "") + (smallCaps ? ` fo:font-variant="${smallCaps === 2 ? "small-caps" : "normal"}"` : "") + (hidden ? ` text:display="${hidden === 2 ? "none" : "true"}"` : "") + (scale ? ` style:text-scale="${scale}%"` : "") + (spacing !== undefined ? ` fo:letter-spacing="${spacing ? `${spacing / 20}pt` : "normal"}"` : "") + (kerning ? ` style:letter-kerning="${kerning === 2 ? "true" : "false"}"` : "") + (asianFont ? ` style:font-family-asian="${escape(asianFont)}"` : "") + (complexFont ? ` style:font-family-complex="${escape(complexFont)}"` : "") + (italic ? ` fo:font-style="${italic === 2 ? "italic" : "normal"}" style:font-style-asian="${italic === 2 ? "italic" : "normal"}"` : "") + (boldCs ? ` style:font-weight-complex="${boldCs === 2 ? "bold" : "normal"}"` : "") + (bold ? ` fo:font-weight="${bold === 2 ? "bold" : "normal"}" style:font-weight-asian="${bold === 2 ? "bold" : "normal"}"` : "") + (font ? ` fo:font-family="${escape(font)}"` : "") + (color ? ` fo:color="#${((color - 1) & 0xffffff).toString(16).padStart(6, "0")}"${color === 0x1000001 ? ' style:use-window-font-color="true"' : ""}` : "") +
        (size ? ` fo:font-size="${size}pt" style:font-size-asian="${size}pt"` : "") +
        (underline === 3 ? ' style:text-underline-mode="skip-white-space" style:text-overline-mode="skip-white-space" style:text-line-through-mode="skip-white-space"' : "") +
        (underlineColor ? ` style:text-underline-color="#${(underlineColor - 1).toString(16).padStart(6, "0")}"` : "") +
        (underline > 0 ? ` style:text-underline-style="${underline === 4 || underline === 16 || underline === 17 ? "wave" : underline === 5 || underline === 12 ? "dotted" : underline === 6 || underline === 11 ? "dash" : underline === 7 || underline === 15 ? "dot-dash" : underline === 8 || underline === 14 ? "dot-dot-dash" : underline === 9 || underline === 13 ? "long-dash" : "solid"}" style:text-underline-type="${underline === 2 || underline === 17 ? "double" : "single"}" style:text-underline-width="${underline === 9 || underline === 10 || underline === 11 || underline === 12 || underline === 14 || underline === 15 || underline === 16 ? "bold" : "auto"}"` : underline === 0 ? ' style:text-underline-style="none"' : "");
      yield encoder.encode(`${escape(decoder.decode())}"${properties ? `><style:text-properties${properties}/></style:style>` : "/>"}`);
    }
    if (hasFootnotes || endnoteCount) {
      // Word derives the separator's height from Normal, independently of the
      // note paragraph and its runs. Writer reads the named Standard style.
      const font = document.defaultFont, family = font?.fontFamily;
      yield encoder.encode(`<style:style style:name="Standard" style:family="paragraph"><style:text-properties fo:font-size="${font?.size ?? 11}pt" fo:font-family="${escape(!family || family === "Helvetica" ? "Liberation Sans" : family === "Times-Roman" ? "Liberation Serif" : family === "Courier" ? "Liberation Mono" : family)}" fo:font-weight="${font?.bold ? "bold" : "normal"}" fo:font-style="${font?.italic ? "italic" : "normal"}"/></style:style>`);
    }
    if (endnoteCount) yield encoder.encode('<style:style style:name="EndnoteSymbol" style:family="text"/><style:style style:name="EndnoteAnchor" style:family="text"><style:text-properties style:text-position="super 58%"/></style:style>');
    for (const kind of ["footnote", "endnote"] as const) {
      if (kind === "footnote" ? !hasFootnotes : !endnoteCount) continue;
      const formats: Record<string, string> = {none: "", decimal: "1", upperRoman: "I", lowerRoman: "i", upperLetter: "A", lowerLetter: "a"};
      const numbering = document.noteNumbering[kind];
      const format = formats[numbering?.format ?? ""] ?? (kind === "endnote" ? "i" : "1");
      yield encoder.encode(`<text:notes-configuration text:note-class="${kind}"${kind === "endnote" ? ' text:citation-style-name="EndnoteSymbol" text:citation-body-style-name="EndnoteAnchor"' : ""} style:num-format="${format}"${format === "A" || format === "a" ? ' style:num-letter-sync="true"' : ""} text:start-value="${Math.max(0, (numbering?.start ?? 1) - 1)}"${kind === "footnote" ? ` text:start-numbering-at="${numbering?.restart === "eachPage" ? "page" : "document"}"` : ""}/>`);
    }
    if (hasLineGrid) yield encoder.encode('<style:default-page-layout><style:page-layout-properties style:layout-grid-standard-mode="true"/></style:default-page-layout>');
    yield encoder.encode('</office:styles><office:automatic-styles>');
    yield* read(styleSpan);
    if (dataStyles.has("N0")) yield encoder.encode('<number:number-style style:name="N0"><number:number number:min-integer-digits="1"/></number:number-style>');
    if (dataStyles.has("N99")) yield encoder.encode('<number:boolean-style style:name="N99"><number:boolean/></number:boolean-style>');
    yield encoder.encode("</office:automatic-styles><office:master-styles>"); yield* read(masterSpan);
    yield encoder.encode("</office:master-styles></office:document-styles>");
  })(), attributes);
  const properties = [["dc:title", document.documentTitle], ["dc:subject", document.documentSubject], ["dc:description", document.documentDescription], ["meta:initial-creator", document.documentAuthor], ["dc:creator", document.documentLastEditor], ["meta:editing-cycles", document.documentRevision], ["meta:creation-date", document.documentCreated], ["dc:date", document.documentModified], ["meta:print-date", document.documentLastPrinted], ["dc:language", document.documentLanguage], ["meta:keyword", document.documentKeywords]] as const;
  const hasMetadata = statistics !== undefined || document.documentCustomProperties?.size || properties.some(([, value]) => value?.size);
  if (hasMetadata) await writer.addSource("meta.xml", (async function* () {
    yield encoder.encode('<?xml version="1.0" encoding="UTF-8"?><office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" office:version="1.3"><office:meta>');
    if (statistics) yield encoder.encode(`<meta:document-statistic meta:word-count="${statistics.words}" meta:character-count="${statistics.characters}"/>`);
    for (const [name, value] of properties) {
      if (!value?.size) continue;
      if (name === "meta:keyword") {
        // The DOCX reader retains the compressed keyword list with comma-space
        // separators. Stream each entry without buffering even a long keyword.
        const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
        let open = false;
        for await (const bytes of read(value)) {
          let start = 0;
          for (let end = 0; end <= bytes.length; end++) {
            if (end < bytes.length && bytes[end] !== 44 && bytes[end] !== 32) continue;
            if (end > start) {
              if (!open) { yield encoder.encode("<meta:keyword>"); open = true; }
              yield encoder.encode(escape(decoder.decode(bytes.subarray(start, end), {stream: true})));
            }
            if (end < bytes.length && open) {
              yield encoder.encode(escape(decoder.decode()) + "</meta:keyword>"); open = false;
            }
            start = end + 1;
          }
        }
        if (open) yield encoder.encode(escape(decoder.decode()) + "</meta:keyword>");
        continue;
      }
      yield encoder.encode(`<${name}>`);
      const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
      for await (const bytes of read(value)) yield encoder.encode(escape(decoder.decode(bytes, {stream: true})));
      yield encoder.encode(escape(decoder.decode()));
      // ODF accepts the authored timezone and fractional precision. A date-only
      // W3CDTF value denotes midnight; never interpret it in the host timezone.
      if ((name === "meta:creation-date" || name === "dc:date" || name === "meta:print-date") && value.size === 10) yield encoder.encode("T00:00:00");
      yield encoder.encode(`</${name}>`);
    }
    if (document.documentCustomProperties) yield* read(document.documentCustomProperties);
    yield encoder.encode("</office:meta></office:document-meta>");
  })(), attributes);
  const hasSettings = hasFootnotes || endnoteCount || gutterAtTop || hasTables || hasStories || document.tabOverMargin !== undefined || document.addParaTableSpacing !== undefined || document.paintHellOverHeaderFooter !== undefined;
  if (hasSettings) await writer.addSource("settings.xml", (async function* () {
    // Word notes use a two-inch separator, clamped to the print width, at 60%
    // of the Normal font height. Preserve external leading so this compatibility
    // setting does not move body or note glyphs. Endnotes also stay below the body.
    yield encoder.encode('<?xml version="1.0" encoding="UTF-8"?><office:document-settings xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0" office:version="1.3"><office:settings><config:config-item-set config:name="ooo:configuration-settings" xmlns:ooo="http://openoffice.org/2004/office">');
    // Word trims inner rules at the inside edge of the outer table frame.
    if (hasTables) yield encoder.encode('<config:config-item config:name="TableRowKeep" config:type="boolean">true</config:config-item>');
    if (gutterAtTop) yield encoder.encode('<config:config-item config:name="GutterAtTop" config:type="boolean">true</config:config-item>');
    // Word includes the last paragraph's lower and line spacing in both stories.
    if (hasStories) yield encoder.encode('<config:config-item config:name="HeaderSpacingBelowLastPara" config:type="boolean">true</config:config-item>');
    // Word paints body-anchored background frames after header/footer text.
    if (document.paintHellOverHeaderFooter !== undefined) yield encoder.encode(`<config:config-item config:name="PaintHellOverHeaderFooter" config:type="boolean">${document.paintHellOverHeaderFooter}</config:config-item>`);
    // Older Word modes allow italic overhang as well as tabs beyond the margin.
    if (document.tabOverMargin !== undefined) yield encoder.encode(`<config:config-item config:name="TabOverMargin" config:type="boolean">${document.tabOverMargin}</config:config-item>`);
    // Word paints paragraph shading over behind-text drawings. Keep this
    // import default scoped to Word, including documents without settings.xml.
    if (document.tabOverMargin !== undefined) yield encoder.encode('<config:config-item config:name="BackgroundParaOverDrawings" config:type="boolean">true</config:config-item>');
    // Word ignores qualifying blanks when measuring lines around inline pictures.
    // The Word compatibility marker is set even without a source settings part.
    if (document.tabOverMargin !== undefined) yield encoder.encode('<config:config-item config:name="IgnoreTabsAndBlanksForLineCalculation" config:type="boolean">true</config:config-item>');
    // Word defaults to the larger adjacent margin, unless its compatibility
    // flag requests addition. Keep spacing at the start of pages unchanged.
    if (document.addParaTableSpacing !== undefined) yield encoder.encode(`<config:config-item config:name="AddParaTableSpacing" config:type="boolean">${document.addParaTableSpacing}</config:config-item><config:config-item config:name="AddParaTableSpacingAtStart" config:type="boolean">true</config:config-item>`);
    // With a settings part, omitted compatibility flags use legacy import
    // defaults. Preserve the modern defaults used by our settings-free ODTs.
    for (const [name, value] of Object.entries({
      ContinuousEndnotes: true, AddExternalLeading: true,
      PrinterIndependentLayout: "high-resolution", UseFormerLineSpacing: false,
      UseFormerObjectPositioning: false, UseFormerTextWrapping: false,
      UseOldNumbering: false, AddParaSpacingToTableCells: true,
      AddParaLineSpacingToTableCells: true, PropLineSpacingShrinksFirstLine: true,
      IgnoreHiddenCharsForLineCalculation: true, EmptyDbFieldHidesPara: true,
      SmallCapsPercentage66: false, TabOverflow: true, DropCapPunctuation: true,
      UnxForceZeroExtLeading: false, CollapseEmptyCellPara: true,
      DoNotJustifyLinesWithManualBreak: false, SubtractFlysAnchoredAtFlys: false,
      ClipAsCharacterAnchoredWriterFlyFrames: false, HyphenateURLs: false,
      DoNotResetParaAttrsForNumFont: false, IgnoreFirstLineIndentInNumbering: false,
      AutoFirstLineIndentDisregardLineSpace: true
    })) yield encoder.encode(`<config:config-item config:name="${name}" config:type="${typeof value}">${value}</config:config-item>`);
    yield encoder.encode('</config:config-item-set></office:settings></office:document-settings>');
  })(), attributes);
  for (let index = 0; index < imageCount; index++) {
    const position = Number(await images.get(BigInt(index * 3))), size = Number(await images.get(BigInt(index * 3 + 1)));
    const format = imageFormats[Number(await images.get(BigInt(index * 3 + 2)))]!;
    await writer.addSource(`Pictures/image${index + 1}.${format.extension}`, read({position, size}), attributes);
  }
  await writer.addSource("META-INF/manifest.xml", (async function* () {
    yield encoder.encode(`<?xml version="1.0"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:version="1.3" manifest:media-type="${mime}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/>`);
    if (hasMetadata) yield encoder.encode('<manifest:file-entry manifest:full-path="meta.xml" manifest:media-type="text/xml"/>');
    if (hasSettings) yield encoder.encode('<manifest:file-entry manifest:full-path="settings.xml" manifest:media-type="text/xml"/>');
    for (let index = 0; index < imageCount; index++) {
      const format = imageFormats[Number(await images.get(BigInt(index * 3 + 2)))]!;
      yield encoder.encode(`<manifest:file-entry manifest:full-path="Pictures/image${index + 1}.${format.extension}" manifest:media-type="${format.mediaType}"/>`);
    }
    yield encoder.encode("</manifest:manifest>");
  })(), attributes);
  return writer.seal();
}
