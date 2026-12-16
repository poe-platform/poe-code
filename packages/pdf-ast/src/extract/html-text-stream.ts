import { PagedStorage } from "@poe-code/safe-fs/storage";
import { mergeBBox } from "./text-glyphs.js";
import type { ExtractTextOptions } from "./text.js";
import { decodePdfString, decodeStoredPdfString, type PdfCosNode, type PdfCosDict, type PdfLinkAnnotation, type PdfRect } from "../ast.js";
import { readRawPdfDictionaryEntries, readPdfDictionaryValue } from "../content/stored-dictionary.js";
import { PdfNameIndex } from "../cos/name-index.js";
import type { PdfIndexStorage } from "../cos/object-index.js";
import type { PdfRetainedDocument, PdfRetainedPage } from "../retained-document.js";
import type { PdfRawTextIndex, PdfStoredTextLine, PdfStoredTextWord } from "./raw-text-index.js";

export interface PdfHtmlPageTextOptions {
  readonly xml?: boolean;
  /** Keep adjacent paragraph lines separate. XML always disables merging. */
  readonly noMerge?: boolean;
  /** Convert explicit remote PDF destinations to HTML file/page links. */
  readonly convertPdfLinks?: boolean;
  /** Shared XML font identities across pages; the caller owns and closes this index. */
  readonly fontIndex?: PdfNameIndex;
  /** Emit flowing HTML lines instead of positioned paragraphs. */
  readonly flowing?: boolean;
  /** Preserve style suffixes in font family names. */
  readonly fontFullName?: boolean;
  /** Emit XML text coordinates with six decimal places. */
  readonly noRoundCoord?: boolean;
  readonly zoom?: number;
  readonly height: number;
  /** Match annotations in the same displayed coordinates as the text index. */
  readonly textTransform?: ExtractTextOptions["textTransform"];
  readonly signal?: AbortSignal;
  /** Image markup belongs after XML font definitions and before page text. */
  readonly images?: () => AsyncIterable<string>;
  /** Resolve internal page destinations; undefined leaves the linked text unwrapped. */
  readonly pageHref?: (pageNumber: number) => string | undefined;
}
/** Poppler joins left-aligned lines separated by less than half a line height. */
export function htmlParagraphLineHeight(previous: PdfRect, next: PdfRect, zoom: number): number | undefined {
  const height = previous[3] - previous[1], gap = previous[1] - next[3];
  if (Math.abs(previous[0] - next[0]) * zoom >= 0.4 || gap < 0 || gap >= height * 0.5) return undefined;
  const advance = previous[1] - next[1];
  return advance > height * 0.5 ? Math.round(advance * zoom) : undefined;
}

export function htmlLinkUri(annotation: PdfLinkAnnotation, convertPdfLinks = false): string | undefined {
  const { uri, remoteDestinationPage } = annotation;
  if (!convertPdfLinks || uri === undefined || remoteDestinationPage === undefined) return uri;
  const file = uri.endsWith(".pdf") || uri.endsWith(".PDF") ? uri.slice(0, -4) + ".html" : uri;
  return `${file}#${remoteDestinationPage}`;
}

export function escapeHtmlXml(text: string): string {
  let valid = "";
  for (const char of text) {
    const cp = char.codePointAt(0)!;
    // XML 1.0 forbids these characters even as numeric references.
    if (cp === 9 || cp === 10 || cp === 13 || (cp >= 0x20 && cp <= 0xd7ff) ||
        (cp >= 0xe000 && cp <= 0xfffd) || cp >= 0x10000) valid += char;
  }
  return valid.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

/** Format styled text with replayable caller-backed word and font indexes.
 * Build the index with preserveSpaces and retainFontNames to distinguish source
 * spaces from inferred positioning gaps and retain style geometry.
 * The caller owns the document and text index throughout consumption. */
export async function* streamHtmlPageText(document: PdfRetainedDocument, page: PdfRetainedPage, index: PdfRawTextIndex,
  storage: PdfIndexStorage, options: PdfHtmlPageTextOptions): AsyncGenerator<string, void, void> {
  const { signal, xml = false, height } = options, zoom = options.zoom ?? 1;
  signal?.throwIfAborted();
  const names = options.fontIndex ?? new PdfNameIndex(storage, Infinity, signal);
  const fontClass = (id: number) => `ft${page.index}${id}`;
  const color = (word: PdfStoredTextWord | undefined) => "#" + [word?.color?.r ?? 0, word?.color?.g ?? 0, word?.color?.b ?? 0]
    .map(value => Math.max(0, Math.min(255, Math.round(value * 255))).toString(16).padStart(2, "0")).join("");
  let failed = false;
  async function* chunks(text: string) {
    let count = 0;
    for (let at = 0; at < text.length;) {
      if (++count % 32 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      let end = Math.min(text.length, at + 2048);
      const last = text.charCodeAt(end - 1);
      if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
      signal?.throwIfAborted(); yield text.slice(at, end); at = end;
    }
  }
  async function* rawName(word: PdfStoredTextWord | undefined) {
    if (!word?.fontName) { yield "Helvetica"; return; }
    let first = true;
    for await (let text of word.fontName()) {
      signal?.throwIfAborted();
      if (first && text.length) { first = false; if (!xml && text.startsWith("/")) text = text.slice(1); }
      yield text;
    }
  }
  async function matches(word: PdfStoredTextWord | undefined, name: string) {
    let at = 0;
    for await (const part of rawName(word)) { if (name.slice(at, at + part.length) !== part) return false; at += part.length; }
    return at === name.length;
  }
  async function value(dict: PdfCosDict, key: string) {
    return (await document.lookup(await readPdfDictionaryValue(dict, key, signal, { preserveDeferred: true })))?.value;
  }
  const resources = (await page.attributes()).resources;
  const fonts = await value(resources, "Font");
  async function* family(word: PdfStoredTextWord | undefined) {
    let selected: PdfCosNode | undefined, work = 0;
    if (fonts?.kind === "dict") for await (const entry of readRawPdfDictionaryEntries(fonts, signal)) {
      if (++work % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      signal?.throwIfAborted();
      if (!await matches(word, entry.key.decoded)) continue;
      const definition = (await document.lookup(entry.value))?.value;
      const base = definition?.kind === "dict" ? await document.lookup(
        await readPdfDictionaryValue(definition, "BaseFont", signal, { preserveDeferred: true })
          ?? await readPdfDictionaryValue(definition, "Name", signal, { preserveDeferred: true })) : undefined;
      // XML's resource map ignores invalid entries; HTML's direct dictionary
      // lookup selects the final entry even when it has no usable family.
      if (!xml || base?.value.kind === "name" || base?.value.kind === "string") selected = base?.value;
    }
    if (selected?.kind === "name") yield* chunks(selected.decoded);
    else if (selected?.kind === "string") {
      if (selected.storedBytes) yield* decodeStoredPdfString(selected.storedBytes, signal);
      else yield* chunks(decodePdfString(selected));
    } else yield* rawName(word);
  }
  async function* outputFamily(word: PdfStoredTextWord | undefined) {
    if (xml && options.fontFullName) { yield* family(word); return; }
    // Match Poppler's ordered, last-occurrence style removal without retaining
    // arbitrarily large stored font names.
    const suffixes = ["-Regular", "-Bold", "-BoldOblique", "-BoldItalic", "-Oblique", "-Italic", "-Roman",
      // PDFMaker also separates family and style with a comma. Normalize that
      // syntax for quoted CSS families, while preserving XML font reporting.
      ...(!xml ? [",Regular", ",Bold", ",BoldOblique", ",BoldItalic", ",Oblique", ",Italic", ",Roman"] : [])];
    const positions = suffixes.map(() => -1);
    let offset = 0, tail = "";
    for await (const part of family(word)) {
      const text = tail + part;
      for (let i = 0; i < suffixes.length; i++) {
        const position = text.lastIndexOf(suffixes[i]!);
        if (position >= 0) positions[i] = offset - tail.length + position;
      }
      offset += part.length;
      tail = text.slice(-11);
    }
    let remaining = positions.find(position => position >= 0) ?? offset;
    for await (const part of family(word)) {
      if (remaining <= 0) return;
      yield part.slice(0, remaining);
      remaining -= part.length;
    }
  }
  async function* fontKey(word: PdfStoredTextWord | undefined, size: number) {
    for await (const part of family(word)) for (let i = 0; i < part.length; i++) yield part.charCodeAt(i);
    for (const char of `:${size}${color(word)}${!xml && !options.flowing ? word?.htmlTransform?.join(",") ?? "" : ""}`) yield char.charCodeAt(0);
  }
  // Store each resolved link once in annotation order. The shared storage cache bounds
  // resident geometry/URI data; membership scans skip nonmatching URI bytes.
  let links: PagedStorage | undefined, linksEnd = 0;
  async function link(word: PdfStoredTextWord) {
    if (!links) {
      links = new PagedStorage({ ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), fs: storage.fs, cwd: storage.directory, env: {}, signal: signal ?? new AbortController().signal });
      const bytes = new Uint8Array(4096), view = new DataView(bytes.buffer);
      for await (const annotation of page.annotations()) {
        signal?.throwIfAborted();
        const uri = annotation.destinationPage !== undefined && options.pageHref
          ? options.pageHref(annotation.destinationPage) : htmlLinkUri(annotation, options.convertPdfLinks);
        if (!uri) continue;
        let rect = annotation.rect;
        if (options.textTransform) {
          const [a, b, c, d, e, f] = options.textTransform, [x0, y0, x1, y1] = rect;
          rect = [a * x0 + c * y0 + e, b * x0 + d * y0 + f, a * x1 + c * y1 + e, b * x1 + d * y1 + f];
        }
        [Math.min(rect[0], rect[2]), Math.min(rect[1], rect[3]), Math.max(rect[0], rect[2]), Math.max(rect[1], rect[3]), uri.length]
          .forEach((value, i) => view.setFloat64(i * 8, value));
        await links.append(bytes.subarray(0, 40));
        for (let at = 0; at < uri.length; at += 2048) {
          if (at && at % 131072 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
          signal?.throwIfAborted();
          const count = Math.min(2048, uri.length - at);
          for (let i = 0; i < count; i++) view.setUint16(i * 2, uri.charCodeAt(at + i));
          await links.append(bytes.subarray(0, count * 2));
        }
      }
      linksEnd = links.allocate(0);
    }
    const [x0, y0, x1, y1] = word.bbox, x = (x0 + x1) / 2, y = (y0 + y1) / 2;
    for (let at = 8, work = 0; at < linksEnd;) {
      if (++work % 256 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      signal?.throwIfAborted();
      const bytes = await links.read(at, 40), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const units = view.getFloat64(32);
      at += 40;
      if (x >= view.getFloat64(0) && x < view.getFloat64(16) && y >= view.getFloat64(8) && y < view.getFloat64(24)) {
        let uri = "";
        for (let offset = 0; offset < units; offset += 2048) {
          if (offset && offset % 131072 === 0) { await new Promise<void>(resolve => setTimeout(resolve, 0)); signal?.throwIfAborted(); }
          const bytes = await links.read(at + offset * 2, Math.min(2048, units - offset) * 2), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          for (let i = 0; i < bytes.length; i += 2) uri += String.fromCharCode(view.getUint16(i));
        }
        return uri;
      }
      at += units * 2;
    }
    return undefined;
  }
  async function* fragments(line: PdfStoredTextLine) {
    let firstWord = true;
    for await (const word of line.words()) {
      let spaceBefore = !firstWord; firstWord = false;
      if (word.runs) for await (const run of word.runs()) { yield { word: run, spaceBefore }; spaceBefore = false; }
      else yield { word, spaceBefore };
    }
  }
  // Scan geometry ahead of a second cursor that streams the corresponding text.
  // Both cursors keep fixed state even for arbitrarily long mixed-style lines.
  async function* runs(line: PdfStoredTextLine) {
    const replay = fragments(line);
    let group: { word: PdfStoredTextWord; identity: number; spaceBefore: boolean; uri: string | undefined } | undefined, count = 0;
    let previous: PdfStoredTextWord | undefined;
    async function* text() {
      for (let i = 0; i < count; i++) {
        const next = await replay.next(); if (next.done) return;
        if (i && next.value.spaceBefore) yield " ";
        yield* next.value.word.text();
      }
    }
    try {
      for await (const fragment of fragments(line)) {
        const { word } = fragment, size = Math.max(1, Math.round(Math.abs(word.fontSize) * zoom));
        const identity = (await names.intern(fontKey(word, size))).index;
        const uri = await link(word);
        // HTML extraction retains source spaces. A word boundary without one
        // is an inferred geometric gap, whose position a browser space loses.
        const columnGap = (xml || !options.flowing) && previous
          && (fragment.spaceBefore || word.bbox[0] - previous.bbox[2] > Math.max(previous.fontSize, word.fontSize) * 0.7);
        if (group && (group.identity !== identity || group.word.fontSize !== word.fontSize || group.uri !== uri || columnGap)) {
          yield { ...group, text }; group = undefined; count = 0;
        }
        if (!group) group = { ...fragment, word: { ...word, bbox: word.htmlBBox ?? word.bbox }, identity, uri };
        else group = { ...group, word: { ...group.word, bbox: mergeBBox(group.word.bbox, word.htmlBBox ?? word.bbox) } };
        count++;
        previous = word;
      }
      if (group) yield { ...group, text };
    } finally { await replay.return(); }
  }
  async function* pageRuns() {
    let lineNumber = 0;
    for await (const block of index.blocks()) for await (const line of block.lines()) {
      for await (const run of runs(line)) yield { ...run, lineNumber };
      lineNumber++;
    }
  }
  // A second geometry cursor supplies one run of lookahead without retaining text.
  const ahead = pageRuns();
  try {
    if (xml || !options.flowing) {
      if (!xml) yield '<style type="text/css">\np {margin: 0; padding: 0;}\n';
      for await (const block of index.blocks()) for await (const line of block.lines()) for await (const { word } of fragments(line)) {
        signal?.throwIfAborted();
        const size = Math.max(1, Math.round(Math.abs(word?.fontSize ?? 12) * zoom));
        const identity = await names.intern(fontKey(word, size));
        if (!identity.added) continue;
        if (xml) {
          yield `    <fontspec id="${identity.index}" size="${size}" family="`;
          for await (const part of outputFamily(word)) yield escapeHtmlXml(part);
          yield `" color="${color(word)}"/>\n`;
        } else {
          yield `.${fontClass(identity.index)}{font-size:${size}px;font-family:"`;
          for await (const part of outputFamily(word)) yield part.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\a ").replaceAll("\r", "\\d ").replaceAll("\f", "\\c ").replaceAll("<", "\\3c ");
          yield `";color:${color(word)};${word.htmlTransform ? `transform:matrix(${word.htmlTransform.join(",")},0,0);transform-origin:left 75%;` : ""}}\n`;
        }
      }
      if (!xml) yield "</style>\n";
    }
    if (options.images) yield* options.images();
    await ahead.next();
    let paragraphOpen = false, lineHeight: number | undefined, previousSpace = false, previousLine = -1;
    for await (const run of pageRuns()) {
        signal?.throwIfAborted();
        const following = await ahead.next(), next = following.done ? undefined : following.value;
        if (run.lineNumber !== previousLine) previousSpace = false;
        previousLine = run.lineNumber;
        const spacing = !xml && !options.noMerge && next && next.lineNumber !== run.lineNumber
          && !run.word.htmlTransform && !next.word.htmlTransform
          && (options.flowing || run.identity === next.identity)
          ? htmlParagraphLineHeight(run.word.bbox, next.word.bbox, zoom) : undefined;
        const mergeNext: boolean = spacing !== undefined && (options.flowing || !paragraphOpen || spacing === lineHeight);
        if (!paragraphOpen) lineHeight = mergeNext ? spacing : undefined;
        const { word, uri } = run;
        const [x0, y0, x1, y1] = word.bbox;
        const [anchorX, anchorY] = !xml && word.htmlAnchor ? word.htmlAnchor : [x0, y1];
        const top = xml && options.noRoundCoord ? ((height - y1) * zoom).toFixed(6) : Math.max(0, Math.round((height - anchorY) * zoom)), left = xml && options.noRoundCoord ? (x0 * zoom).toFixed(6) : Math.max(0, Math.round(anchorX * zoom));
        let bold = false, italic = false, tail = "";
        for await (const part of family(word)) {
          const text = tail + part.toLowerCase(); bold ||= text.includes("bold"); italic ||= text.includes("italic") || text.includes("oblique"); tail = text.slice(-6);
        }
        if (xml) {
          yield `    <text top="${top}" left="${left}" width="${xml && options.noRoundCoord ? ((x1 - x0) * zoom).toFixed(6) : Math.max(1, Math.round((x1 - x0) * zoom))}" height="${xml && options.noRoundCoord ? ((y1 - y0) * zoom).toFixed(6) : Math.max(1, Math.round((y1 - y0) * zoom))}" font="${run.identity}">`;
        } else if (!options.flowing && !paragraphOpen) {
          yield `  <p style="position:absolute;top:${top}px;left:${left}px;white-space:pre;margin:0;${lineHeight === undefined ? "" : `line-height:${lineHeight}px;`}" class="${fontClass(run.identity)}">`;
        }
        if (!options.flowing || xml) previousSpace = false;
        if (options.flowing && !xml && run.spaceBefore) { yield previousSpace ? "&#160;" : " "; previousSpace = true; }
        if (uri) { yield '<a href="'; for await (const part of chunks(uri)) yield escapeHtmlXml(part); yield '">'; }
        if (bold) yield "<b>"; if (italic) yield "<i>";
        for await (const part of run.text()) {
          signal?.throwIfAborted();
          if (xml) { yield escapeHtmlXml(part); continue; }
          let escaped = escapeHtmlXml(part);
          if (previousSpace && escaped.startsWith(" ")) escaped = "&#160;" + escaped.slice(1);
          escaped = escaped.replaceAll("  ", " &#160;");
          if (escaped) previousSpace = escaped.endsWith(" ");
          yield escaped;
        }
        if (italic) yield "</i>"; if (bold) yield "</b>"; if (uri) yield "</a>";
        if (xml) yield "</text>\n";
        else if (!options.flowing) yield mergeNext ? "<br/>" : "</p>\n";
        else if (!next || next.lineNumber !== run.lineNumber) yield mergeNext ? "<br/>" : "<br/>\n";
        paragraphOpen = !options.flowing && mergeNext;
    }
  } catch (error) { failed = true; throw error; }
  finally {
    const results = await Promise.allSettled([ahead.return(), links?.close(), ...(!options.fontIndex ? [names.close()] : [])]);
    if (!failed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason);
  }
}
