import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { encodeBase64Chunks } from "safe-bash-byte-codec-engine";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { htmlImageGeometry } from "./html-image-geometry.js";
import { htmlCreationDate } from "./html-metadata.js";
import { PdfMemoryBudget, escapeHtmlXml, PdfNameIndex, PdfFileSource, PdfRetainedDocument, PdfRetainedDecodedImage, PdfStagingStorage, PdfStagedOutputs, PdfError, PdfPasswordError,
  getPdfEncryptionInfo, renderRetainedPagePixels, encodeRetainedPng, encodeJpegChunks, streamHtmlPageText, type PdfOutputEntry, type PdfRetainedPage } from "@poe-code/pdf-ast";
import type { CommandContext } from "safe-bash-contracts/command";
import { InputByteBudget, readBytes, writeBytes, type ByteSink } from "safe-bash-contracts/io";
import { isFsError } from "safe-bash-contracts/errors";
import { resolvePath } from "safe-bash-contracts/path";
import { yieldTurn } from "safe-bash-contracts/yield";
import { encodeHtmlOutput } from "./output-encoding.js";
import { publishPdfOutput } from "./retained-output.js";
import { htmlNavigationBody, htmlPageHref } from "./complex-html.js";
import { textPageGeometry } from "./text-geometry.js";
import type { HtmlPlan } from "./html-arguments.js";

export async function executeRetainedHtml(context: CommandContext, plan: HtmlPlan, stdout: ByteSink, signal: AbortSignal, maxInputBytes = Infinity): Promise<{ exitCode: number }> {
  const encoder = new TextEncoder(), directory = resolvePath(context.cwd, context.env.TMPDIR || "/tmp");
  const charset = plan.encoding === "Latin1" ? "ISO-8859-1" : plan.encoding === "UTF-16" ? "UTF-16BE" : plan.encoding === "ASCII7" ? "UTF-8" : plan.encoding;
  const budget = new InputByteBudget(maxInputBytes, context.inputBudget);
  const maximum = Math.min(maxInputBytes, context.inputBudget?.maxBytes ?? Infinity);
  const memoryBudget = context.memoryBudget ? new PdfMemoryBudget(undefined, context.memoryBudget) : undefined;
  const storage = new PdfStagingStorage({ fs: context.fs, directory, ...(memoryBudget ? { memoryBudget } : {}) });
  const fontIndex = plan.xmlMode ? new PdfNameIndex(storage, Infinity, signal) : undefined;
  let source: PdfFileSource | undefined, document: PdfRetainedDocument | undefined, outputs: PdfStagedOutputs | undefined, failed = false;
  const error = async (message: string, exitCode: number) => {
    if (!plan.quiet) await writeBytes(context.stderr, encoder.encode(message), signal);
    return { exitCode };
  };
  try {
    await mkdirFusePath(context.fs, directory, { recursive: true, signal });
    try {
      if (plan.inputPath === "-") {
        async function* input() {
          for await (const bytes of readBytes(context.stdin, signal)) { budget.charge(bytes.length); yield bytes; }
        }
        source = await PdfFileSource.fromStream(storage.fs, directory, input(), { signal, maxInputBytes: maximum, ...(memoryBudget ? { memoryBudget } : {}) });
        if (!source.size) return await error("I/O Error: Couldn't open file '-'\n", 1);
      } else {
        const path = resolvePath(context.cwd, plan.inputPath);

        source = await PdfFileSource.open(context.fs, path, { signal, ...(memoryBudget ? { memoryBudget } : {}) });
        budget.charge(source.size);
      }
    } catch (failure) {
      signal.throwIfAborted(); budget.assertOpen();
      if (failure instanceof PdfError && failure.code === "E_LIMIT") throw failure;
      return await error(`I/O Error: Couldn't open file '${plan.inputPath}'\n`, 1);
    }
    let pageCount = 0;
    let authenticatedOwner = false;
    for (const [owner, password] of [[true, plan.ownerPassword], [false, plan.userPassword ?? ""]] as const) {
      if (password === undefined) continue;
      try { document = await PdfRetainedDocument.open(source, storage, { signal, recovery: "repair", password }); }
      catch (error) { signal.throwIfAborted(); if (error instanceof PdfPasswordError) continue; throw error; }
      const info = document.encryption ? getPdfEncryptionInfo(document.encryption) : undefined;
      if (!info || (owner ? info.ownerPasswordMatched : info.userPasswordMatched)) {
        authenticatedOwner = owner;
        break;
      }
      await document.close(); document = undefined;
    }
    if (!document) return await error("Command Line Error: Incorrect password\n", 1);
    if (!plan.nodrm && document.encryption && !document.encryption.permissions.copy && !authenticatedOwner) {
      return await error("Permission Error: Copying of text from this document is not allowed.\n", 1);
    }
    for await (const ignored of document.pages()) { void ignored; pageCount++; }
    const totalPages = Math.max(1, pageCount), endPage = plan.lastPage > 0 ? Math.min(totalPages, plan.lastPage) : totalPages;
    if (plan.firstPage > totalPages || (plan.lastPage > 0 && plan.firstPage > endPage)) {
      return await error(`Command Line Error: Wrong page range given: the first page (${plan.firstPage}) can not be after the last page (${endPage}).\n`, 99);
    }
    if (!pageCount) throw new PdfError("E_CAPABILITY", "Page index out of bounds: 0");
    const doc = document;
    async function* encodedImage(width: number, height: number, pixels: AsyncIterable<Uint8Array>) {
      // Admit codec scratch before starting either encoder or its pixel producer.
      // JPEG holds eight RGBA rows plus output/codec buffers; PNG holds DEFLATE
      // state and two chunks. Retained source caches have their own reservations.
      const release = memoryBudget?.reserve(plan.imageFmt === "jpg"
        ? width * Math.min(8, height) * 4 + 65536 * 2 : 1048576 + 65536 * 2 + 256);
      try {
        yield* plan.imageFmt === "jpg" ? encodeJpegChunks(width, height, pixels, { signal })
          : encodeRetainedPng(width, height, pixels, storage, { signal });
      } finally { release?.(); }
    }
    async function* images(firstPage: number, lastPage: number) {
      if (plan.singleDocument && !plan.xmlMode) {
        for await (const page of doc.pages()) {
          if (page.index + 1 < firstPage) continue;
          if (page.index + 1 > lastPage) break;
          const name = `${plan.imageBase}${String(page.index + 1).padStart(3, "0")}.${plan.imageFmt}`;
          async function* chunks() {
            const imageStorage = new PagedStorage({ fs: context.fs, cwd: directory, env: {}, signal, ...(memoryBudget ? { memoryBudget } : {}) }, 4);
            const pageMemory = memoryBudget ? new PdfMemoryBudget(undefined, memoryBudget) : undefined;
            let failed = false;
            try {
              const bitmap = await renderRetainedPagePixels(page, storage, { scale: plan.zoom, hideText: true, signal, imageStorage, tileSize: 256,
                ...(pageMemory ? { onAllocation: (bytes: number) => { pageMemory.reserve(bytes); } } : {}) });
              yield* encodedImage(bitmap.width, bitmap.height, bitmap.pixels);
            } catch (error) { failed = true; throw error; }
            finally {
              try { await imageStorage.close().catch(error => { if (!failed) throw error; }); }
              finally { pageMemory?.close(); }
            }
          }
          yield { name, background: true as const, chunks };
        }
        return;
      }
      let pageNumber = 0, number = 0;
      for await (const occurrence of doc.images({ firstPage, lastPage })) {
        await yieldTurn(signal);
        if (pageNumber !== occurrence.pageNumber) { pageNumber = occurrence.pageNumber; number = 0; }
        const name = `${plan.imageBase}-${pageNumber}_${++number}.${plan.imageFmt}`;
        const imageMemory = memoryBudget ? new PdfMemoryBudget(undefined, memoryBudget) : undefined;
        let decoded: PdfRetainedDecodedImage | undefined, imageFailed = false;
        try {
          const image = decoded = await PdfRetainedDecodedImage.open(doc, occurrence, storage, { signal, stencilAsBitmap: true,
            ...(imageMemory ? { onAllocation: (bytes: number) => { imageMemory.reserve(bytes); } } : {}) });
          yield { name, background: false as const, matrix: occurrence.matrix,
            chunks: () => encodedImage(image.width, image.height, image.rows()) };
        } catch (failure) { imageFailed = true; throw failure; }
        finally {
          try { await decoded?.close().catch(failure => { if (!imageFailed) throw failure; }); }
          finally { imageMemory?.close(); }
        }
      }
    }
    async function* imageMarkup(page: number, geometry: ReturnType<typeof textPageGeometry>) {
      if (plan.ignoreImages) return;
      for await (const image of images(page, page)) {
        // Publish stdout sidecars before emitting their references so a failed image
        // does not discard the document or leave a broken reference in its markup.
        if (plan.stdoutOutput && !plan.dataUrls) {
          const name = plan.imageDirectory + image.name;
          try { await publishPdfOutput(context, resolvePath(context.cwd, name), image.chunks(), signal); }
          catch (failure) {
            signal.throwIfAborted(); if (!isFsError(failure)) throw failure;
            await error(`I/O Error: Couldn't open html file '${name}'\n`, 0);
            continue;
          }
        }
        const { left, top, width, height, style } = image.background
          ? { left: 0, top: 0, width: Math.round(geometry.width * plan.zoom), height: Math.round(geometry.height * plan.zoom), style: "position:absolute;left:0px;top:0px;" }
          : htmlImageGeometry(image.matrix, geometry, plan.zoom);
        if (plan.xmlMode) yield `    <image top="${top}" left="${left}" width="${width}" height="${height}" src="`;
        else yield '  <img src="';
        if (plan.dataUrls) {
          yield `data:image/${plan.imageFmt === "jpg" ? "jpeg" : "png"};base64,`;
          yield* encodeBase64Chunks(image.chunks(), signal);
        } else {
          yield escapeHtmlXml(image.name);
        }
        yield plan.xmlMode ? '"/>\n' : !plan.singleDocument ? '"/><br/>\n' : `" width="${width}" height="${height}" style="${style}"/>\n`;
      }
    }
    async function* indent(level: number) {
      for (let left = level * 2; left > 0; left -= 2048) { signal.throwIfAborted(); yield " ".repeat(Math.min(left, 2048)); }
    }
    async function* outlines() {
      let depth = 0, skipLevel: number | undefined;
      for await (const item of doc.streamOutlineDetails({ includeUntitled: true, includeNameTitles: false })) {
        if (skipLevel !== undefined) { if (item.level > skipLevel) continue; skipLevel = undefined; }
        let hasTitle = false; for await (const part of item.title()) if (part) { hasTitle = true; break; }
        if (!hasTitle) { skipLevel = item.level; continue; }
        await yieldTurn(signal);
        if (!depth) yield plan.xmlMode ? "  <outline>\n" : '<hr/>\n<a name="outline"></a><h1>Document Outline</h1>\n<ul>\n';
        const level = Math.max(1, item.level);
        if (depth) {
          if (level > depth) { for (let at = depth; at < level; at++) { if (plan.xmlMode) yield* indent(at + 1); yield plan.xmlMode ? "<outline>\n" : "<ul>\n"; } }
          else {
            if (!plan.xmlMode) yield "</li>\n";
            for (let at = depth; at > level; at--) { if (plan.xmlMode) yield* indent(at); yield plan.xmlMode ? "</outline>\n" : "</ul>\n</li>\n"; }
          }
        }
        depth = level;
        if (plan.xmlMode) yield* indent(depth + 1);
        const page = item.pageIndex === undefined ? undefined : item.pageIndex + 1;
        const framed = plan.complex && !plan.noframes;
        const href = framed ? `${escapeHtmlXml(plan.outPath.slice(plan.outPath.lastIndexOf("/") + 1, -5))}-${page}.html#${page}` : `#${page}`;
        yield plan.xmlMode ? `<item${page === undefined ? "" : ` page="${page}"`}>` : page === undefined ? "<li>" : `<li><a href="${href}"${framed ? ' target="contents"' : ""}>`;
        for await (const part of item.title()) yield escapeHtmlXml(part);
        yield plan.xmlMode ? "</item>\n" : page === undefined ? "\n" : "</a>\n";
      }
      if (depth && !plan.xmlMode) yield "</li>\n";
      for (let at = depth; at > 0; at--) { if (plan.xmlMode) yield* indent(at); yield plan.xmlMode ? "</outline>\n" : at > 1 ? "</ul>\n</li>\n" : "</ul>\n"; }
    }
    async function* title(fallback = plan.inputPath) {
      let hasTitle = false;
      for await (const part of doc.streamInfoValue("Title")) { hasTitle = true; yield escapeHtmlXml(part); }
      if (!hasTitle) for (let at = 0; at < fallback.length; at += 2048) yield escapeHtmlXml(fallback.slice(at, at + 2048));
    }
    async function* navigation(index: boolean, hasOutline = false) {
      yield `<!DOCTYPE html>\n<html>\n<head><meta charset="${charset}"/><title>`;
      if (!index) yield* title(plan.outPath.slice(plan.outPath.lastIndexOf("/") + 1, -5));
      yield '</title>';
      if (!index && plan.complex) {
        let opened = false;
        for await (const part of doc.streamInfoValue("Author")) {
          if (!part) continue;
          if (!opened) { yield '\n<meta name="author" content="'; opened = true; }
          yield escapeHtmlXml(part);
        }
        if (opened) yield '"/>\n';
      }
      yield '</head>\n';
      yield* htmlNavigationBody(plan.outPath.slice(0, -5), plan.firstPage, endPage, index, plan.complex, hasOutline);
    }
    async function* markup(pages: AsyncIterable<PdfRetainedPage> | Iterable<PdfRetainedPage> = doc.pages()) {
      if (plan.xmlMode) yield `<?xml version="1.0" encoding="${charset}"?>\n<!DOCTYPE pdf2xml SYSTEM "pdf2xml.dtd">\n<pdf2xml producer="@poe-code/pdf-ast" version="24.08.0">\n`;
      else {
        yield '<!DOCTYPE html>\n<html>\n<head><title>';
        yield* title();
        yield `</title>\n<meta http-equiv="Content-Type" content="text/html; charset=${charset}"/>\n<meta name="generator" content="pdftohtml 0.36"/>\n`;
        for (const key of ["Author", "Keywords", "CreationDate", "Subject"]) {
          if (key === "CreationDate") {
            let raw = "";
            for (const dateKey of ["ModDate", "CreationDate"]) {
              let present = false;
              for await (const part of doc.streamInfoValue(dateKey)) {
                present = true;
                raw += part.slice(0, 32 - raw.length);
                if (raw.length === 32) break;
              }
              if (present) break;
            }
            const date = htmlCreationDate(raw);
            if (date) yield `<meta name="date" content="${date}"/>\n`;
          } else {
            let opened = false;
            for await (const part of doc.streamInfoValue(key)) {
              if (!part) continue;
              if (!opened) { yield `<meta name="${key.toLowerCase()}" content="`; opened = true; }
              yield escapeHtmlXml(part);
            }
            if (opened) yield '"/>\n';
          }
        }
        yield "</head>\n<body>\n";
      }
      for await (const page of pages) {
        await yieldTurn(signal);
        const number = page.index + 1;
        if (number < plan.firstPage) continue; if (number > endPage) break;
        const { mediaBox, rotation } = await page.attributes();
        const geometry = textPageGeometry(mediaBox, rotation);
        const { width, height, textTransform, pageBounds } = geometry;
        yield plan.xmlMode ? `  <page number="${number}" position="absolute" top="0" left="0" height="${Math.trunc(height * plan.zoom)}" width="${Math.trunc(width * plan.zoom)}">\n`
          : !plan.singleDocument ? `<a name=${number}></a><a id="page${number}"></a>\n` : `<a name=${number}></a><a id="page${number}"></a>\n<div class="page" id="page${number}-div" style="position:relative;width:${Math.trunc(width * plan.zoom)}px;height:${Math.trunc(height * plan.zoom)}px;">\n`;
        const pageMemory = memoryBudget ? new PdfMemoryBudget(undefined, memoryBudget) : undefined;
        try {
          const index = await page.indexText(storage, { ...(pageMemory ? { onAllocation: (bytes: number) => { pageMemory.reserve(bytes); } } : {}), textTransform, pageBounds, mode: plan.xmlMode || plan.singleDocument ? "logical" : "layout", preserveSpaces: true, preserveMirroredOrder: !plan.xmlMode && plan.singleDocument, discardInvisible: !plan.hidden, wordBreakThreshold: plan.wordBreakThreshold, retainFontNames: true, signal }); let pageFailed = false;
          try { yield* streamHtmlPageText(doc, page, index, storage, { xml: plan.xmlMode, noMerge: plan.noMerge, convertPdfLinks: plan.convertPdfLinks, ...(!plan.xmlMode ? { pageHref: (page: number) => htmlPageHref(page, plan.firstPage, endPage, plan.complex && !plan.noframes ? plan.outPath.slice(0, -5) : undefined) } : {}), ...(fontIndex ? { fontIndex } : {}), flowing: !plan.singleDocument, fontFullName: plan.fontFullName, noRoundCoord: plan.noRoundCoord, zoom: plan.zoom, height, textTransform, signal, images: () => imageMarkup(number, geometry) }); }
          catch (failure) { pageFailed = true; throw failure; }
          finally { await index.close().catch(failure => { if (!pageFailed) throw failure; }); }
        } finally { pageMemory?.close(); }
        yield plan.xmlMode ? "  </page>\n" : plan.singleDocument ? "</div>\n" : "<hr/>\n";
      }
      if ((!Array.isArray(pages) || pages.length > 0) && (!plan.complex || plan.noframes)) yield* outlines(); yield plan.xmlMode ? "</pdf2xml>\n" : "</body>\n</html>\n";
    }
    async function* encoded(parts: AsyncIterable<string> | Iterable<string>) {
      let high = "";
      for await (const part of parts) {
        let text = high + part; high = "";
        const last = text.charCodeAt(text.length - 1);
        if (last >= 0xd800 && last <= 0xdbff) { high = text.slice(-1); text = text.slice(0, -1); }
        if (text) yield encodeHtmlOutput(text, plan.encoding);
      }
      if (high) yield encodeHtmlOutput(high, plan.encoding);
    }
    let inputReplaced = plan.outPath === plan.inputPath;
    let outlinePath: string | undefined;
    async function* entries(): AsyncGenerator<PdfOutputEntry> {
      // Reserve the input's original map position without retaining its bytes.
      // If an output replaces it, last-payload selection preserves publication order.
      if (!plan.stdoutOutput) yield { name: plan.inputPath, chunks: [] };
      if (!plan.stdoutOutput && !plan.ignoreImages && !plan.dataUrls) {
        for await (const image of images(plan.firstPage, endPage)) {
          const name = plan.imageDirectory + image.name;
          if (name === plan.inputPath) inputReplaced = true;
          yield { name, chunks: image.chunks() };
        }
      }
      if (plan.companionPath) {
        if (plan.companionPath === plan.inputPath) inputReplaced = true;
        yield { name: plan.companionPath, chunks: encoded(markup([])) };
      }
      if (!plan.noframes && !plan.xmlMode && !plan.stdoutOutput && (plan.complex || !plan.singleDocument)) {
        const stem = plan.outPath.slice(0, -5);
        let hasOutline = false;
        {
          const parts = outlines();
          try {
            const first = await parts.next();
            hasOutline = !first.done;
            if (hasOutline && plan.complex) {
              const name = stem + "-outline.html";
              outlinePath = name;
              if (name === plan.inputPath) inputReplaced = true;
              async function* outlineDocument() {
                yield `<!DOCTYPE html>\n<html>\n<head><meta charset="${charset}"/><title>Document Outline</title></head>\n<body>\n`;
                yield first.value!;
                yield* parts;
                yield "</body>\n</html>\n";
              }
              yield { name, chunks: encoded(outlineDocument()) };
            }
          } finally { await parts.return(); }
        }
        if (stem + "_ind.html" === plan.inputPath) inputReplaced = true;
        yield { name: plan.outPath, chunks: encoded(navigation(false)) };
        yield { name: stem + "_ind.html", chunks: encoded(navigation(true, hasOutline)) };
        if (!plan.complex) {
          const name = stem + "s.html";
          if (name === plan.inputPath) inputReplaced = true;
          yield { name, chunks: encoded(markup()) };
        } else for await (const page of doc.pages()) {
          if (page.index + 1 < plan.firstPage) continue;
          if (page.index + 1 > endPage) break;
          const name = `${stem}-${page.index + 1}.html`;
          if (name === plan.inputPath) inputReplaced = true;
          yield { name, chunks: encoded(markup([page])) };
        }
      } else yield { name: plan.outPath, chunks: encoded(markup()) };
    }
    outputs = await PdfStagedOutputs.create(storage, entries(), { signal });
    let outlineFailed = false;
    for await (const output of outputs.entries()) {
      if (!plan.stdoutOutput && output.name === plan.inputPath && !inputReplaced) continue;
      if (plan.stdoutOutput && output.name === plan.outPath) for await (const bytes of output.contents()) await writeBytes(stdout, bytes, signal);
      else try {
        const stem = plan.outPath.slice(0, -5);
        // Navigation was staged before publication; omit the optional link if its target failed.
        const contents = outlineFailed && output.name === stem + "_ind.html"
          ? encoded(navigation(true)) : output.contents();
        await publishPdfOutput(context, resolvePath(context.cwd, output.name), contents, signal);
      }
      catch (failure) {
        signal.throwIfAborted();
        if (failure instanceof PdfError && failure.code === "E_LIMIT") throw failure;
        if (!(failure instanceof Error) || !("code" in failure)) throw failure;
        const result = await error(`I/O Error: Couldn't open html file '${output.name}'\n`, 0);
        if (output.name !== outlinePath) return result;
        outlineFailed = true;
      }
    }
    if (plan.complex && !plan.quiet) {
      for (let page = plan.firstPage; page <= endPage; page++) await writeBytes(stdout, encoder.encode(`Page-${page}\n`), signal);
    }
    return { exitCode: 0 };
  } catch (failure) {
    failed = true;
    signal.throwIfAborted();
    if (failure instanceof PdfError && (failure.code === "E_PARSE" || failure.code === "E_CAPABILITY")) {
      return await error(`pdftohtml: '${plan.inputPath}': PDF Error: ${failure.message}\n`, 1);
    }
    throw failure;
  }
  finally {
    try {
      const closed = await Promise.allSettled([fontIndex?.close(), outputs?.close(), document?.close(), source?.close()]);
      if (!failed) for (const result of closed) if (result.status === "rejected") await Promise.reject(result.reason);
    } finally { memoryBudget?.close(); }
  }
}
